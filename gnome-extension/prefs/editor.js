// The preferences window (PARITY_PLAN.md 5.4). buildPreferences adds its
// pages synchronously (GNOME 46 does not await fillPreferencesWindow), loads
// the configuration in the background, saves every change at once through
// lib/store.js, and releases everything on close-request: the prefs host
// exits 2 s after its last window closes.

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {ArtLoader} from '../lib/art.js';
import {BackdropManager} from '../lib/backdrop.js';
import {CalendarCopy} from '../lib/calendar-copy.js';
import {decodeUtf8, parseConky} from '../lib/conky.js';
import {forgetSecrets} from '../lib/credentials.js';
import {PRESETS, newWidget, onlyPositionsChanged, presetWidgets} from '../lib/config.js';
import {CONFIGURATOR_PATH, CONFIGURATOR_PREFS_NAME, CONFIGURATOR_XML} from '../lib/editorlink.js';
import {MAX_BUNDLE_BYTES, dumps, exportBundle, importBundle, parseBundleText} from '../lib/layouts.js';
import {readBytesAsync, readBytesLimitedAsync, writeTextAsync} from '../lib/io.js';
import {WIDGET_TYPES} from '../lib/optionspec.js';
import {Online} from '../lib/online.js';
import {PhotoFolders} from '../lib/photos.js';
import {PomodoroTimers} from '../lib/pomodoro.js';
import {Providers} from '../lib/providers.js';
import {History, palette, paletteFor} from '../lib/render.js';
import {Scene, nextOpenPosition} from '../lib/scene.js';
import {DiskReader, GpuReader, StatsProvider, needsFor} from '../lib/stats.js';
import {ConfigStore, ops, zoneExists} from '../lib/store.js';
import {VERSION} from '../lib/version.js';
import {PlaceSearch, WeatherService} from '../lib/weather.js';
import {loadZones} from '../lib/zones.js';
import {DesktopCanvas, displayGeometries, workArea} from './canvas.js';
import {
    addWidgetDialog, confirmEnableAll, confirmImportLayout, confirmPreset, confirmRemove,
} from './dialogs.js';
import {ANCHOR_LABELS, commonGroups, optionsGroup} from './forms.js';
import {Registry} from './registry.js';
import {startTestChild, testMode, writeProbe} from './testhooks.js';

const TEXT_SAVE_MS = 300; // typing pauses this long before a text field saves

const THEMES = [['auto', 'Follow system'], ['light', 'Light'], ['dark', 'Dark'], ['transparent', 'Transparent']];
const ACCENTS = ['blue', 'teal', 'green', 'yellow', 'orange', 'red', 'purple'];
const RELOAD_DELAY_MS = 150;
const TICK_MS = 250;
const ACTIVE = 1; // ExtensionState.ACTIVE

function rowSubtitle(widget) {
    const corner = ANCHOR_LABELS[widget.anchor];
    const kind = WIDGET_TYPES[widget.type][0];
    return widget.title !== kind ? `${kind} · ${corner}` : corner;
}

// pathlib.Path(path).stem for the file names people give Conky configs.
function fileStem(path) {
    const name = GLib.path_get_basename(path);
    const dot = name.lastIndexOf('.');
    if (dot <= 0)
        return name;
    const prefix = name.slice(0, dot);
    // A leading run of dots is not a suffix: '..foo' and '...x' have no
    // suffix in pathlib, while '.a.b' and 'a.' do.
    return /[^.]/.test(prefix) ? prefix : name;
}

function settingsFor(schema) {
    const source = Gio.SettingsSchemaSource.get_default();
    return source?.lookup(schema, true) ? new Gio.Settings({schema_id: schema}) : null;
}

// One configurator service per prefs process, shared by any open windows.
// The extension watches PREFS_NAME and sends desktop drops here; this process
// stays the writer, so its store's locking and conflict handling apply.
const configuratorEditors = new Set();
let configuratorObject = null;
let configuratorOwner = 0;

function currentConfiguratorEditor() {
    return [...configuratorEditors].at(-1) ?? null;
}

function registerConfigurator(editor) {
    configuratorEditors.add(editor);
    if (configuratorObject === null && Gio.DBus.session) {
        try {
            configuratorObject = Gio.DBusExportedObject.wrapJSObject(CONFIGURATOR_XML, {
                PlaceWidget(id, monitor, anchor, x, y) {
                    const current = currentConfiguratorEditor();
                    return current ? current.placeFromDesktop(id, monitor, anchor, x, y) : false;
                },
                ResizeWidget(id, width, x, y) {
                    const current = currentConfiguratorEditor();
                    return current ? current.resizeFromDesktop(id, width, x, y) : false;
                },
            });
            configuratorObject.export(Gio.DBus.session, CONFIGURATOR_PATH);
            configuratorOwner = Gio.bus_own_name_on_connection(
                Gio.DBus.session, CONFIGURATOR_PREFS_NAME, Gio.BusNameOwnerFlags.NONE, null, null);
        } catch (error) {
            console.warn(`Widgetry: could not export the configurator: ${error}`);
            configuratorObject = null;
            configuratorOwner = 0;
        }
    }
    let registered = true;
    return () => {
        if (!registered)
            return;
        registered = false;
        configuratorEditors.delete(editor);
        if (configuratorEditors.size || configuratorObject === null)
            return;
        if (configuratorOwner)
            Gio.bus_unown_name(configuratorOwner);
        configuratorObject.unexport();
        configuratorObject = null;
        configuratorOwner = 0;
    };
}

// ctx.uuid comes from the host (ExtensionPreferences.uuid).
export function buildPreferences(window, {uuid}) {
    return new Editor(window, uuid);
}

export class Editor {
    constructor(window, uuid) {
        this.window = window;
        this.uuid = uuid;
        this.registry = new Registry();
        this._releaseConfigurator = registerConfigurator(this);
        this.registry.own({destroy: () => this._releaseConfigurator()});
        this.toasts = [];
        this.rows = new Map();
        this.editing = null; // {id, page}
        this._later = new Map(); // key -> {cancel, run}: debounced text saves
        this.zones = [];
        this.loaded = false;
        this.closed = false;
        window.set_default_size(1100, 720);
        window.set_search_enabled(false);

        const registry = this.registry;
        this._interface = settingsFor('org.gnome.desktop.interface');
        this._shell = settingsFor('org.gnome.shell');
        this.store = new ConfigStore({
            tool: 'prefs',
            onChange: () => this._externalChange(),
            onStatus: status => this._status(status),
        });
        this.stats = registry.own(new StatsProvider());
        this.providers = registry.own(new Providers(type => this.scene?.refreshType(type)));
        this.online = registry.own(new Online(type => this.scene?.refreshType(type), {
            command: (argv, timeout) => this.providers.run(argv, timeout),
        }));
        this.weather = registry.own(new WeatherService(() => this.scene?.refreshType('weather')));
        this.calendar = registry.own(new CalendarCopy(() => {
            this.scene?.refreshType('calendar');
            this.scene?.refreshType('next_meeting');
        }));
        this.disks = registry.own(new DiskReader());
        this.gpu = registry.own(new GpuReader());
        this.places = registry.own(new PlaceSearch());
        this.art = registry.own(new ArtLoader(() => this.scene?.refreshType('now_playing')));
        this.photoArt = registry.own(new ArtLoader(() => {
            this.scene?.refreshType('photo');
            this.scene?.refreshType('radar');
        }, {size: 720, maxCached: 8}));
        this.photos = registry.own(new PhotoFolders(() => this.scene?.refreshType('photo')));
        // The desktop's timers, read from $XDG_RUNTIME_DIR; the card's buttons work on the desktop.
        this.timers = registry.own(new PomodoroTimers({
            readOnly: true, onChange: () => this.scene?.refreshType('pomodoro'),
        }));
        this.backdrops = this._interface
            ? registry.own(new BackdropManager(this._interface, () => this._redraw()))
            : null;
        this.scene = registry.own(new Scene({
            stats: this.stats, disks: this.disks, gpu: this.gpu, providers: this.providers,
            online: this.online, weather: this.weather, calendar: this.calendar,
            art: path => this.art.surface(path),
            timers: this.timers, photos: this.photos, photoArt: path => this.photoArt.surface(path),
            clockFormat: () => this._interface?.get_string('clock-format') ?? '24h',
            onUpdate: () => this._redraw(),
            // The prefs calendar is CalendarCopy, whose data() is a pure
            // getter. The shell's Scene must not opt in: ShellCalendar.data()
            // starts its event-source watch and publishes the copy.
            previewCalendar: true,
        }));
        // The gallery's previews sample local stats independently of the
        // scene's provider. Sharing it would coalesce with desktop ticks and
        // could drop either caller's needs or clear per-interface network
        // data. The preview history is separate for the same reason.
        this.previewStats = registry.own(new StatsProvider());
        this.previewHistory = new History();
        this.testChild = startTestChild(this.providers);
        writeProbe();

        this._buildWidgetsPage();
        this._buildAppearancePage();
        window.add(this.widgetsPage);
        window.add(this.appearancePage);
        this.canvas = this._canvas(400);
        this.canvasPage = this._canvasPage();

        registry.connect(window, 'close-request', () => {
            this.close();
            return false; // never keep the window: the host has already released it
        });
        registry.every(TICK_MS, () => this.scene.tick());
        if (this._shell) {
            registry.connect(this._shell, 'changed::enabled-extensions', () => this.checkExtension());
            registry.connect(this._shell, 'changed::disable-user-extensions', () => this.checkExtension());
        }
        if (this._interface)
            registry.connect(this._interface, 'changed::color-scheme', () => this._redraw());
        this._watchConfig();
        this.checkExtension();
        loadZones().then(zones => {
            this.zones = zones;
        });
        this.ready = this.store.load().then(() => {
            if (this.registry.disposed)
                return;
            this.loaded = true;
            this._configChanged({structure: true});
            writeProbe({loaded: true, widgets: this.rows.size, pages: [this.widgetsPage.get_title(),
                this.appearancePage.get_title()]});
        });
    }

    // -- Pages ----------------------------------------------------------------
    _buildWidgetsPage() {
        this.widgetsPage = new Adw.PreferencesPage({title: 'Widgets', icon_name: 'view-grid-symbolic'});
        const banners = new Adw.PreferencesGroup();
        this.offBanner = new Adw.Banner({title: 'Desktop widgets are off', button_label: 'Enable'});
        this.offBanner.connect('button-clicked', () => this._enableClicked());
        this.readOnlyBanner = new Adw.Banner({title: '', use_markup: false});
        banners.add(this.offBanner);
        banners.add(this.readOnlyBanner);
        this.widgetsPage.add(banners);

        const preview = new Adw.PreferencesGroup();
        this.previewRow = new Adw.ActionRow({
            title: 'Desktop preview',
            subtitle: 'Drag widgets to place them. Your desktop updates as you move them.',
            activatable: true,
        });
        this.previewRow.add_suffix(new Gtk.Image({icon_name: 'go-next-symbolic'}));
        this.previewRow.connect('activated', () => this.window.push_subpage(this.canvasPage));
        preview.add(this.previewRow);
        this.widgetsPage.add(preview);

        this.listGroup = new Adw.PreferencesGroup({title: 'Widgets'});
        this.addButton = new Gtk.Button({
            child: new Adw.ButtonContent({icon_name: 'list-add-symbolic', label: 'Add Widget'}),
            css_classes: ['flat'],
        });
        this.addButton.connect('clicked', () => this.showAddDialog());
        this.listGroup.set_header_suffix(this.addButton);
        this.placeholder = new Adw.ActionRow({title: 'Loading…'});
        this.listGroup.add(this.placeholder);
        this.widgetsPage.add(this.listGroup);

        const layout = new Adw.PreferencesGroup({
            title: 'Layout',
            description: 'Share this layout as a file, or import one.',
        });
        this.exportRow = new Adw.ActionRow({title: 'Export Layout…', activatable: true});
        this.exportRow.add_suffix(new Gtk.Image({icon_name: 'document-save-symbolic'}));
        this.exportRow.connect('activated', () => this.showExportLayout());
        layout.add(this.exportRow);
        this.importRow = new Adw.ActionRow({title: 'Import Layout…', activatable: true});
        this.importRow.add_suffix(new Gtk.Image({icon_name: 'document-open-symbolic'}));
        this.importRow.connect('activated', () => this.showImportLayout());
        layout.add(this.importRow);
        this.conkyRow = new Adw.ActionRow({title: 'Import Conky Config…', activatable: true});
        this.conkyRow.add_suffix(new Gtk.Image({icon_name: 'text-x-generic-symbolic'}));
        this.conkyRow.connect('activated', () => this.showImportConky());
        layout.add(this.conkyRow);
        this.widgetsPage.add(layout);

        const presets = new Adw.PreferencesGroup({
            title: 'Presets',
            description: 'A preset replaces the widget layout and keeps the appearance.',
        });
        this.presetRows = {};
        for (const name of PRESETS) {
            const label = name[0].toUpperCase() + name.slice(1);
            const row = new Adw.ActionRow({title: `${label} layout`, activatable: true});
            row.connect('activated', () => this.showPresetDialog(name));
            this.presetRows[name] = row;
            presets.add(row);
        }
        const folder = new Adw.ActionRow({title: 'Open configuration folder', activatable: true});
        folder.add_suffix(new Gtk.Image({icon_name: 'folder-open-symbolic'}));
        folder.connect('activated', () => this._openFolder());
        presets.add(folder);
        this.aboutRow = new Adw.ActionRow({title: 'About Widgetry', activatable: true});
        this.aboutRow.add_suffix(new Gtk.Image({icon_name: 'help-about-symbolic'}));
        this.aboutRow.connect('activated', () => this.showAbout());
        presets.add(this.aboutRow);
        this.widgetsPage.add(presets);
    }

    _buildAppearancePage() {
        this.appearancePage = new Adw.PreferencesPage({title: 'Appearance', icon_name: 'applications-graphics-symbolic'});
        this.appearanceGroup = new Adw.PreferencesGroup({
            title: 'Appearance', description: 'These settings apply to every widget on the desktop.',
        });
        this.appearanceGroup.add(new Adw.ActionRow({title: 'Loading…'}));
        this.appearancePage.add(this.appearanceGroup);
    }

    _fillAppearance() {
        const page = this.appearancePage;
        page.remove(this.appearanceGroup);
        const appearance = this.store.config.appearance;
        const set = (key, value) => this.apply(ops.setAppearance(key, value));
        const group = new Adw.PreferencesGroup({
            title: 'Appearance', description: 'These settings apply to every widget on the desktop.',
        });
        const theme = new Adw.ComboRow({title: 'Theme', model: Gtk.StringList.new(THEMES.map(([, label]) => label))});
        theme.set_selected(THEMES.findIndex(([value]) => value === appearance.theme));
        theme.connect('notify::selected', () => set('theme', THEMES[theme.get_selected()][0]));
        const accent = new Adw.ComboRow({
            title: 'Accent', model: Gtk.StringList.new(ACCENTS.map(name => name[0].toUpperCase() + name.slice(1))),
        });
        accent.set_selected(ACCENTS.indexOf(appearance.accent));
        accent.connect('notify::selected', () => set('accent', ACCENTS[accent.get_selected()]));
        const spin = (title, min, max, value, key) => {
            const row = Adw.SpinRow.new_with_range(min, max, 0.05);
            row.set_title(title);
            row.set_digits(2);
            row.set_value(value);
            row.connect('notify::value', () => set(key, Math.round(row.get_value() * 100) / 100));
            return row;
        };
        const blur = new Adw.SwitchRow({title: 'Frosted glass', active: appearance.blur});
        blur.connect('notify::active', () => set('blur', blur.get_active()));
        const power = new Adw.SwitchRow({
            title: 'Save power', active: appearance.power_saving !== false,
            subtitle: 'Update less often on battery; pause while idle or under a fullscreen app',
        });
        power.connect('notify::active', () => set('power_saving', power.get_active()));
        this.appearanceRows = {theme, accent, scale: spin('Scale', 0.75, 2, appearance.scale, 'scale'),
            opacity: spin('Opacity', 0.25, 1, appearance.opacity, 'opacity'), blur, power};
        for (const row of Object.values(this.appearanceRows))
            group.add(row);
        this.appearanceGroup = group;
        page.add(group);
    }

    _canvas(minHeight) {
        return new DesktopCanvas({
            scene: this.scene, store: this.store, backdrops: this.backdrops,
            colors: widget => this._colors(widget), scale: () => this.store.config.appearance.scale,
            monitors: displayGeometries,
            onSelect: id => this._selected(id),
            onMoved: id => this._moved(id),
        }, {minHeight, registry: this.registry});
    }

    _canvasPage() {
        const view = new Adw.ToolbarView();
        view.add_top_bar(new Adw.HeaderBar());
        const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 6});
        box.append(this.canvas.widget);
        box.append(new Gtk.Label({
            label: 'Drag widgets to place them. Your desktop updates as you move them.',
            css_classes: ['dim-label'], margin_bottom: 12,
        }));
        view.set_content(box);
        return new Adw.NavigationPage({title: 'Desktop preview', tag: 'canvas', child: view});
    }

    // The editor subpage for one widget: a reduced canvas above clamped groups.
    openEditor(id) {
        const widget = this._widget(id);
        if (!widget)
            return null;
        const canvas = this._canvas(220);
        canvas.select(id);
        const content = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 12});
        content.append(canvas.widget);
        const clamp = new Adw.Clamp({maximum_size: 720, margin_start: 12, margin_end: 12, margin_bottom: 24});
        const groups = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 24});
        clamp.set_child(groups);
        content.append(clamp);
        const scroller = new Gtk.ScrolledWindow({child: content, hscrollbar_policy: Gtk.PolicyType.NEVER, vexpand: true});
        const view = new Adw.ToolbarView();
        view.add_top_bar(new Adw.HeaderBar());
        view.set_content(scroller);
        const page = new Adw.NavigationPage({title: widget.title, tag: `widget-${id}`, child: view});
        this.editing = {id, page, canvas, groups, clamp};
        this._fillEditor();
        page.connect('hidden', () => {
            this.flushLater();
            canvas.destroy();
            if (this.editing?.page === page)
                this.editing = null;
        });
        this.window.push_subpage(page);
        this.canvas.select(id);
        return page;
    }

    _fillEditor() {
        const editing = this.editing;
        const widget = this._widget(editing.id);
        let child;
        while ((child = editing.groups.get_first_child()))
            editing.groups.remove(child);
        const ctx = {
            apply: op => this.apply(op),
            toast: message => this.toast(message),
            zones: this.zones,
            monitors: displayGeometries().length,
            appearance: this.store.config.appearance,
            current: id => this._widget(id),
            anchor: (id, anchor) => this.placeAtAnchor(id, anchor),
            refresh: () => this._fillEditor(),
            later: (key, run) => this.later(key, run),
            cancel: key => this._later.get(key)?.cancel(),
            search: query => this.places.search(query),
            disposed: () => this.registry.disposed,
            present: dialog => {
                this.dialog = dialog;
                dialog.present(this.window);
            },
        };
        const common = commonGroups(widget, ctx);
        for (const group of common)
            editing.groups.append(group);
        editing.enabledRow = common[0].enabledRow;
        const options = optionsGroup(widget, ctx);
        if (options)
            editing.groups.append(options);
        const actions = new Gtk.Box({spacing: 8});
        const up = new Gtk.Button({label: 'Move Up'});
        up.connect('clicked', () => this.move(editing.id, -1));
        const down = new Gtk.Button({label: 'Move Down'});
        down.connect('clicked', () => this.move(editing.id, 1));
        const remove = new Gtk.Button({label: 'Remove Widget', css_classes: ['destructive-action'], hexpand: true,
            halign: Gtk.Align.END});
        remove.connect('clicked', () => this.showRemoveDialog(editing.id));
        actions.append(up);
        actions.append(down);
        actions.append(remove);
        editing.groups.append(actions);
        editing.page.set_title(widget.title);
    }

    // -- List ----------------------------------------------------------------
    _refreshList() {
        for (const row of this.rows.values())
            this.listGroup.remove(row);
        this.rows.clear();
        if (this.placeholder) {
            this.listGroup.remove(this.placeholder);
            this.placeholder = null;
        }
        for (const widget of this.store.config.widgets) {
            const row = new Adw.ActionRow({title: widget.title, subtitle: rowSubtitle(widget), activatable: true,
                use_markup: false});
            row.add_prefix(new Gtk.Image({icon_name: WIDGET_TYPES[widget.type][2]}));
            const toggle = new Gtk.Switch({active: widget.enabled, valign: Gtk.Align.CENTER});
            toggle.handlerId = toggle.connect('notify::active',
                () => this.apply(ops.setField(widget.id, 'enabled', toggle.get_active())));
            const up = new Gtk.Button({icon_name: 'go-up-symbolic', valign: Gtk.Align.CENTER, css_classes: ['flat'],
                tooltip_text: 'Move up'});
            up.connect('clicked', () => this.move(widget.id, -1));
            const down = new Gtk.Button({icon_name: 'go-down-symbolic', valign: Gtk.Align.CENTER, css_classes: ['flat'],
                tooltip_text: 'Move down'});
            down.connect('clicked', () => this.move(widget.id, 1));
            row.add_suffix(up);
            row.add_suffix(down);
            row.add_suffix(toggle);
            row.connect('activated', () => this.openEditor(widget.id));
            Object.assign(row, {toggle, upButton: up, downButton: down});
            this.rows.set(widget.id, row);
            this.listGroup.add(row);
        }
    }

    _updateRows() {
        for (const widget of this.store.config.widgets) {
            const row = this.rows.get(widget.id);
            if (!row)
                continue;
            row.set_title(widget.title);
            row.set_subtitle(rowSubtitle(widget));
            // Keep the list switch and the editor's "Show on desktop" in step
            // without re-saving (the signal is blocked while syncing).
            if (row.toggle.get_active() !== widget.enabled) {
                row.toggle.block_signal_handler(row.toggle.handlerId);
                row.toggle.set_active(widget.enabled);
                row.toggle.unblock_signal_handler(row.toggle.handlerId);
            }
        }
        const editing = this.editing;
        const widget = editing && this._widget(editing.id);
        if (widget && editing.enabledRow && editing.enabledRow.get_active() !== widget.enabled) {
            const row = editing.enabledRow;
            row.block_signal_handler(row.handlerId);
            row.set_active(widget.enabled);
            row.unblock_signal_handler(row.handlerId);
        }
    }

    // Debounces a text save; flushLater() (on close or leaving the page)
    // runs whatever is still waiting.
    later(key, run) {
        this._later.get(key)?.cancel();
        const entry = {run};
        entry.cancel = this.registry.once(TEXT_SAVE_MS, () => {
            this._later.delete(key);
            run();
        });
        const cancel = entry.cancel;
        entry.cancel = () => {
            cancel();
            this._later.delete(key);
        };
        this._later.set(key, entry);
    }

    flushLater() {
        for (const entry of [...this._later.values()]) {
            entry.cancel();
            entry.run();
        }
    }

    // -- Changes -------------------------------------------------------------
    // Applies and saves an operation; refreshes the preview and the list.
    apply(op, {structure = false} = {}) {
        if (!this.loaded)
            return false;
        const before = JSON.parse(JSON.stringify(this.store.config));
        if (!this.store.apply(op))
            return false;
        this._configChanged({structure, before});
        return true;
    }

    _configChanged({structure = false, before = null, external = false} = {}) {
        const config = this.store.config;
        if (before && onlyPositionsChanged(before, config)) {
            this.scene.moveWidgets(config);
        } else {
            this.scene.setConfig(config);
            this.scene.updateDue(GLib.get_monotonic_time() / 1000, true);
        }
        if (structure || external)
            this._refreshList();
        else
            this._updateRows();
        if (!this.appearanceRows || external)
            this._fillAppearance();
        if (this.editing) {
            if (!this._widget(this.editing.id))
                this.window.pop_subpage();
            else if (external || structure)
                this._fillEditor();
            else
                this.editing.page.set_title(this._widget(this.editing.id).title);
        }
        this._applyReadOnly();
        this._redraw();
    }

    _externalChange() {
        if (!this.loaded || this.registry.disposed)
            return;
        this._configChanged({external: true});
        if (!this.store.readOnly)
            this.toast('Configuration reloaded after an external change');
    }

    _moved(id) {
        const row = this.rows.get(id);
        const widget = this._widget(id);
        if (row && widget)
            row.set_subtitle(rowSubtitle(widget));
        for (const canvas of [this.canvas, this.editing?.canvas])
            canvas?.queueDraw();
    }

    // A drop on the desktop itself, sent by the extension while this window is
    // open. The store applies the same validation and writes the file.
    placeFromDesktop(id, monitor, anchor, x, y) {
        if (!this.loaded || this.store.readOnly || !Object.hasOwn(ANCHOR_LABELS, anchor))
            return false;
        if (!this._widget(id))
            return false;
        const placed = this.apply(ops.place(id, {
            monitor: Math.max(0, Math.min(15, Math.trunc(Number(monitor)) || 0)),
            anchor,
            x: Math.max(0, Math.trunc(Number(x)) || 0),
            y: Math.max(0, Math.trunc(Number(y)) || 0),
        }));
        if (placed) {
            this._selected(id);
            this._moved(id);
        }
        return placed;
    }

    // A desktop resize. The extension only moves/resizes its actor while
    // dragging; this window stays the writer and applies the final width.
    resizeFromDesktop(id, width, x, y) {
        if (!this.loaded || this.store.readOnly || !this._widget(id))
            return false;
        const w = Math.trunc(Number(width));
        const mx = Math.trunc(Number(x));
        const my = Math.trunc(Number(y));
        if (!Number.isInteger(w) || w < 140 || w > 640 || mx < 0 || my < 0)
            return false;
        const resized = this.apply(ops.place(id, {width: w, x: mx, y: my, size: null}));
        if (resized) {
            this._selected(id);
            this._moved(id);
        }
        return resized;
    }

    _selected(id) {
        this.canvas.select(id);
        this.editing?.canvas.select(id);
    }

    move(id, offset) {
        return this.apply(ops.move(id, offset), {structure: true});
    }

    _nextOpenPosition(widget) {
        const monitors = displayGeometries();
        const index = Math.min(widget.monitor, monitors.length - 1);
        const monitor = monitors[index] ?? monitors[0];
        const area = workArea(monitor, index);
        const scale = this.store.config.appearance.scale;
        // Scene entries are the enabled cards; disabled ones are placed when
        // they are switched back on.
        return nextOpenPosition(
            widget, this.scene.measure(widget), this.scene.entries(), area, scale);
    }

    placeAtAnchor(id, anchor) {
        const widget = this._widget(id);
        if (!widget)
            return false;
        const candidate = {...widget, anchor};
        const {x, y} = this._nextOpenPosition(candidate);
        return this.apply(ops.place(id, {anchor, x, y}));
    }

    addWidget(type) {
        const widget = newWidget(type);
        const {x, y} = this._nextOpenPosition(widget);
        widget.x = x;
        widget.y = y;
        if (!this.apply(ops.addWidget(widget), {structure: true}))
            return null;
        this.toast(`Added ${widget.title}`);
        return widget.id;
    }

    removeWidget(id) {
        const removed = this.apply(ops.removeWidget(id), {structure: true});
        if (removed)
            forgetSecrets(id);
        return removed;
    }

    applyPreset(name) {
        if (this.apply(ops.applyPreset(presetWidgets(name)), {structure: true}))
            this.toast(`Applied the ${name} preset`);
    }

    // -- Dialogs ---------------------------------------------------------------
    showAddDialog() {
        this._previewType = null;
        this._previewSnapshot = null;
        this.previewHistory = new History();
        // Network previews sample exactly the interfaces their card selects;
        // other cards keep the config's union so a template/aggregate preview
        // sees the same per-interface data as the desktop.
        const previewInterfaces = widget => {
            if (widget.type === 'network')
                return [...new Set(widget.options.interfaces ?? [])];
            const interfaces = new Set();
            for (const candidate of this.store.config?.widgets ?? []) {
                if (candidate.type !== 'network')
                    continue;
                for (const name of candidate.options.interfaces ?? [])
                    interfaces.add(name);
            }
            return [...interfaces].sort();
        };
        this.dialog = addWidgetDialog(type => this.addWidget(type),
            (this.store.config?.widgets ?? []).map(widget => widget.type), null, {
                preview: type => {
                    const widget = newWidget(type);
                    widget.width = Math.min(widget.width, 260);
                    if (this._previewType !== type) {
                        this._previewType = type;
                        this._previewSnapshot = null;
                        this.previewHistory = new History();
                    }
                    const {model, height} = this.scene.preview(
                        widget, this._previewSnapshot, 1, this.previewHistory);
                    return {widget, model, height, colors: this._colors(widget)};
                },
                sample: type => {
                    const widget = newWidget(type);
                    const needs = needsFor([type]);
                    const interfaces = previewInterfaces(widget);
                    return this.previewStats.sample(needs, {interfaces}).then(snapshot => {
                        if (this._previewType !== type)
                            return;
                        this._previewSnapshot = snapshot;
                        this.previewHistory.record(snapshot);
                        if (needs.has('network'))
                            this.previewHistory.recordInterfaces(snapshot.networkInterfaces);
                    });
                },
                registry: this.registry,
            });
        this.dialog.present(this.window);
        return this.dialog;
    }

    showRemoveDialog(id) {
        const widget = this._widget(id);
        if (!widget)
            return null;
        this.dialog = confirmRemove(widget.title, () => this.removeWidget(id));
        this.dialog.present(this.window);
        return this.dialog;
    }

    showPresetDialog(name) {
        this.dialog = confirmPreset(name, () => this.applyPreset(name));
        this.dialog.present(this.window);
        return this.dialog;
    }

    // -- Layout files ---------------------------------------------------------
    showExportLayout() {
        const dialog = new Gtk.FileDialog({
            title: 'Export Layout',
            initial_name: 'widgetry-layout.json',
        });
        dialog.save(this.window, null, (source, result) => {
            let file;
            try {
                file = source.save_finish(result);
            } catch (_error) {
                return; // cancelled
            }
            const path = file?.get_path();
            if (path)
                this.exportLayoutTo(path);
        });
        return dialog;
    }

    // Writes the shareable bundle (no secrets, no local files or commands).
    async exportLayoutTo(path) {
        try {
            const payload = dumps(exportBundle(this.store.config));
            await writeTextAsync(path, payload, 0o644);
            this.toast(`Exported ${this.store.config.widgets.length} widget(s), ` +
                'without passwords or local files');
            return true;
        } catch (error) {
            this.toast(`Could not export the layout: ${error.message}`);
            return false;
        }
    }

    showImportLayout() {
        const dialog = new Gtk.FileDialog({title: 'Import Layout'});
        dialog.open(this.window, null, (source, result) => {
            let file;
            try {
                file = source.open_finish(result);
            } catch (_error) {
                return; // cancelled
            }
            const path = file?.get_path();
            if (!path)
                return;
            this.readLayoutBundle(path).then(bundle => {
                if (!bundle || this.registry.disposed)
                    return;
                this.dialog = confirmImportLayout(bundle.widgets.length, response => {
                    this.applyLayoutBundle(bundle, {replace: response === 'replace'});
                });
                this.dialog.present(this.window);
            });
        });
        return dialog;
    }

    // Reads and validates a bundle; returns null after explaining the problem.
    async readLayoutBundle(path) {
        const result = await readBytesLimitedAsync(path, MAX_BUNDLE_BYTES);
        if (result === null) {
            this.toast(`Could not read the layout: ${path}`);
            return null;
        }
        if (result.tooLarge) {
            this.toast('Could not read the layout: the file is too large');
            return null;
        }
        try {
            const text = new TextDecoder('utf-8', {fatal: true}).decode(result.bytes);
            return parseBundleText(text, {zoneExists});
        } catch (error) {
            this.toast(`Could not read the layout: ${error.message}`);
            return null;
        }
    }

    async importLayoutFrom(path, {replace = false} = {}) {
        const bundle = await this.readLayoutBundle(path);
        if (!bundle)
            return false;
        return this.applyLayoutBundle(bundle, {replace});
    }

    // The import itself is a store operation, so the write goes through the
    // store's locking/validation like every other edit. Removed widgets take
    // their stored secrets with them.
    applyLayoutBundle(bundle, {replace = false} = {}) {
        const before = new Set(this.store.config.widgets.map(widget => widget.id));
        let notes = [];
        let applied;
        try {
            applied = this.apply(config => {
                notes = importBundle(config, bundle, {replace, zoneExists});
                return true;
            }, {structure: true});
        } catch (error) {
            this.toast(`Could not import the layout: ${error.message}`);
            return false;
        }
        if (!applied) {
            this.toast('Could not import the layout');
            return false;
        }
        const after = new Set(this.store.config.widgets.map(widget => widget.id));
        for (const id of before) {
            if (!after.has(id)) {
                try {
                    forgetSecrets(id);
                } catch (_error) {
                    // A missing secret store is fine.
                }
            }
        }
        let message = `Imported ${bundle.widgets.length} widget(s)`;
        if (notes.length)
            message += `; ${notes.join('; ')}`;
        this.toast(message);
        return true;
    }

    showImportConky() {
        const dialog = new Gtk.FileDialog({title: 'Import Conky Config'});
        dialog.open(this.window, null, (source, result) => {
            let file;
            try {
                file = source.open_finish(result);
            } catch (_error) {
                return; // cancelled
            }
            const path = file?.get_path();
            if (path)
                this.importConkyFrom(path);
        });
        return dialog;
    }

    async importConkyFrom(path) {
        let parsed;
        try {
            const bytes = await readBytesAsync(path);
            if (bytes === null)
                throw new Error('the file could not be read');
            parsed = parseConky(decodeUtf8(bytes));
        } catch (error) {
            this.toast(`Could not import Conky config: ${error.message}`);
            return null;
        }
        const stem = fileStem(path);
        const widget = newWidget('template', {
            title: [...stem].slice(0, 80).join('') || 'Conky',
            anchor: parsed.anchor,
            x: parsed.x,
            y: parsed.y,
            width: parsed.width,
            refresh: parsed.refresh,
            options: {template: parsed.template, align: 'left'},
        });
        if (!this.apply(ops.addWidget(widget), {structure: true})) {
            this.toast('Could not import Conky config');
            return null;
        }
        let message = `Imported ${widget.title}`;
        if (parsed.warnings.length)
            message += ` (${parsed.warnings.length} warning(s)): ${parsed.warnings.join('; ')}`;
        this.toast(message);
        return widget.id;
    }

    showAbout() {
        const about = new Adw.AboutWindow({
            transient_for: this.window,
            application_name: 'Widgetry',
            application_icon: 'io.github.brent_holden.Widgetry',
            version: VERSION,
            developer_name: 'Widgetry contributors',
            comments: 'Friendly, configurable desktop widgets for Fedora and GNOME.',
            website: 'https://github.com/brent-holden/widgetry',
            issue_url: 'https://github.com/brent-holden/widgetry/issues',
            license_type: Gtk.License.MIT_X11,
        });
        this.about = about;
        about.present();
        return about;
    }

    _openFolder() {
        if (testMode())
            return;
        const folder = Gio.File.new_for_path(GLib.path_get_dirname(this.store.path));
        Gio.AppInfo.launch_default_for_uri_async(folder.get_uri(), null, null, null);
    }

    // -- Banners -------------------------------------------------------------------
    _applyReadOnly() {
        const readOnly = this.store.readOnly;
        this.readOnlyBanner.set_title(readOnly
            ? `The configuration can't be edited here: ${this.store.readOnlyReason}. Fix or remove the file to continue.`
            : '');
        this.readOnlyBanner.set_revealed(readOnly);
        for (const widget of [this.listGroup, this.appearanceGroup, this.canvas.widget, this.editing?.clamp]) {
            widget?.set_sensitive(!readOnly);
        }
    }

    // "Desktop widgets are off": asks GNOME Shell whether Widgetry is enabled.
    checkExtension() {
        if (this.registry.disposed)
            return Promise.resolve();
        if (this._shell?.get_boolean('disable-user-extensions')) {
            this._showOff('All extensions are turned off', 'Turn On', 'all');
            return Promise.resolve();
        }
        return new Promise(resolve => {
            Gio.DBus.session.call('org.gnome.Shell', '/org/gnome/Shell', 'org.gnome.Shell.Extensions',
                'GetExtensionInfo', new GLib.Variant('(s)', [this.uuid]), new GLib.VariantType('(a{sv})'),
                Gio.DBusCallFlags.NO_AUTO_START, 2000, null, (connection, result) => {
                    if (this.registry.disposed) {
                        resolve();
                        return;
                    }
                    try {
                        const [info] = connection.call_finish(result).recursiveUnpack();
                        if (Object.keys(info).length && (info.enabled === false || info.state !== ACTIVE))
                            this._showOff('Desktop widgets are off', 'Enable', 'one');
                        else
                            this.offBanner.set_revealed(false);
                    } catch (_error) {
                        this.offBanner.set_revealed(false); // no GNOME Shell to ask
                    }
                    resolve();
                });
        });
    }

    _showOff(title, button, action) {
        this.offBanner.set_title(title);
        this.offBanner.set_button_label(button);
        this.offBanner.action = action;
        this.offBanner.set_revealed(true);
    }

    _enableClicked() {
        if (this.offBanner.action === 'all') {
            this.dialog = confirmEnableAll(() => {
                this._shell.set_boolean('disable-user-extensions', false);
                this.checkExtension();
            });
            this.dialog.present(this.window);
            return;
        }
        Gio.DBus.session.call('org.gnome.Shell', '/org/gnome/Shell', 'org.gnome.Shell.Extensions',
            'EnableExtension', new GLib.Variant('(s)', [this.uuid]), new GLib.VariantType('(b)'),
            Gio.DBusCallFlags.NO_AUTO_START, 2000, null, (connection, result) => {
                try {
                    connection.call_finish(result);
                } catch (error) {
                    if (!this.registry.disposed)
                        this.toast(`Could not turn on Widgetry: ${error.message}`);
                }
                this.checkExtension();
            });
    }

    // -- Helpers -------------------------------------------------------------
    _widget(id) {
        return this.store.config.widgets.find(widget => widget.id === id) ?? null;
    }

    _colors(widget = null) {
        const appearance = this.store.config.appearance;
        const dark = this._interface?.get_string('color-scheme') === 'prefer-dark';
        return widget
            ? paletteFor(widget, appearance, dark)
            : palette(appearance.theme, appearance.accent, appearance.opacity, dark);
    }

    _redraw() {
        if (this.registry.disposed)
            return;
        this.canvas?.queueDraw();
        this.editing?.canvas.queueDraw();
    }

    _watchConfig() {
        const file = Gio.File.new_for_path(this.store.path);
        let monitor;
        try {
            monitor = file.monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
        } catch (_error) {
            return;
        }
        this.registry.monitor(monitor);
        let pending = null;
        this.registry.connect(monitor, 'changed', () => {
            pending?.();
            pending = this.registry.once(RELOAD_DELAY_MS, () => {
                pending = null;
                this.store.reload();
            });
        });
    }

    _status({kind, message}) {
        if (this.registry.disposed)
            return;
        if (kind === 'readonly') {
            this._applyReadOnly();
            return;
        }
        if (kind !== 'saved')
            this.toast(message);
    }

    toast(message) {
        this.toasts.push(message);
        if (!this.registry.disposed)
            this.window.add_toast(new Adw.Toast({title: GLib.markup_escape_text(message, -1), timeout: 4}));
    }

    // Called on close-request: starts writing anything still pending, kills
    // child processes and releases every source, monitor and signal. Returns
    // the pending write.
    close() {
        if (this.closed)
            return this.saving;
        this.closed = true;
        this.flushLater(); // text typed in the last 300 ms
        this.saving = this.store.close();
        this.registry.dispose();
        return this.saving;
    }
}
