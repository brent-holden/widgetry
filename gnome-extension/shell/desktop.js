// The desktop: widget actors in the Shell's background group, driven by
// ~/.config/widgetry/config.json. Created by extension.js enable() and
// destroyed by disable().
//
// Nothing here waits for the disk on the main loop: the configuration, the
// statistics and every cache are read asynchronously (see lib/io.js).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {cardDescription, highContrast, readingOrder, stackTarget, stepFocus, targetLabel} from '../lib/a11y.js';
import {ArtLoader} from '../lib/art.js';
import {BackdropManager} from '../lib/backdrop.js';
import {actionAtFor, actionTargetsFor} from '../lib/cards.js';
import {ClipboardHistory} from '../lib/clipboard.js';
import {MAX_CONFIG_BYTES, defaultConfig, normalizeConfig, onlyPositionsChanged} from '../lib/config.js';
import {CONFIGURATOR_APP_ID, CONFIGURATOR_INTERFACE, CONFIGURATOR_PATH,
    CONFIGURATOR_PREFS_NAME} from '../lib/editorlink.js';
import {decodeText, queryInfoAsync} from '../lib/io.js';
import {Online} from '../lib/online.js';
import {PhotoFolders} from '../lib/photos.js';
import {PomodoroTimers} from '../lib/pomodoro.js';
import {allCovered, pace} from '../lib/power.js';
import {Providers} from '../lib/providers.js';
import {
    SHADOW, drawCard, drawResizeHandles, palette, paletteFor, resizeHandleAt, rounded, zoomFor,
} from '../lib/render.js';
import {
    Scene, cardOrigin, gravitySnap, marginsFor, nearestAnchor, placeCard, resizeWidget, stackPlacements,
} from '../lib/scene.js';
import {DiskReader, GpuReader, StatsProvider, roundHalfEven} from '../lib/stats.js';
import {WeatherService} from '../lib/weather.js';
import {ShellCalendar} from './calendar.js';
import {PowerWatch} from './power.js';

const TICK_MS = 250;
const RELOAD_DELAY_MS = 120;
const CONFIG_POLL_SECONDS = 10;
const DRAG_SNAP = 4;
const DRAG_THRESHOLD = 2;

// WIDGETRY_DEBUG_TIMING=<ms> logs callbacks slower than <ms> (see
// docs/manual-tests.md). Read once per enable().
function timingThreshold() {
    const value = GLib.getenv('WIDGETRY_DEBUG_TIMING');
    const number = value === null || value.trim() === '' ? NaN : Number(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
}

// The Shell clipboard, in the shape lib/clipboard.js expects.
function shellClipboard() {
    const clipboard = St.Clipboard.get_default();
    const type = St.ClipboardType.CLIPBOARD;
    return {
        getText: callback => clipboard.get_text(type, (_clipboard, text) => callback(text)),
        setText: text => clipboard.set_text(type, text),
        mimeTypes: () => clipboard.get_mimetypes(type),
    };
}

function watchClipboard(callback) {
    const selection = global.display.get_selection();
    const id = selection.connect('owner-changed', (_selection, type) => {
        if (type === Meta.SelectionType.SELECTION_CLIPBOARD)
            callback();
    });
    return () => selection.disconnect(id);
}

const MEDIA_METHODS = {previous: 'Previous', playpause: 'PlayPause', next: 'Next'};
const FORWARD_KEYS = new Set([Clutter.KEY_Tab, Clutter.KEY_Right, Clutter.KEY_Down]);
const BACKWARD_KEYS = new Set([Clutter.KEY_ISO_Left_Tab, Clutter.KEY_Left, Clutter.KEY_Up]);
const ACTIVATE_KEYS = new Set([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space]);

// Settings from a schema that older GNOME releases may not ship.
function optionalSettings(schemaId) {
    const schema = Gio.SettingsSchemaSource.get_default()?.lookup(schemaId, true);
    return schema ? new Gio.Settings({settings_schema: schema}) : null;
}

export class Desktop {
    constructor() {
        this._destroyed = false;
        this._timing = timingThreshold();
        const timer = (name, body) => this._time(name, body);
        this._cancellable = new Gio.Cancellable();
        this._provider = new StatsProvider({timer});
        this._disks = new DiskReader();
        this._gpu = new GpuReader();
        this._colors = null;
        this._actors = new Map();
        this._weather = new WeatherService(() => this._refreshType('weather'));
        this._providers = new Providers(type => this._refreshType(type));
        this._online = new Online(type => this._refreshType(type), {
            command: (argv, timeout) => this._providers.run(argv, timeout),
        });
        this._art = new ArtLoader(() => this._refreshType('now_playing'));
        this._photoArt = new ArtLoader(() => {
            this._refreshType('photo');
            this._refreshType('radar');
        }, {size: 720, maxCached: 8});
        this._photos = new PhotoFolders(() => this._refreshType('photo'));
        this._timers = new PomodoroTimers({
            onChange: () => this._refreshType('pomodoro'),
            onExpire: (_widget, title, body) => this._notify(title, body),
        });
        this._clipboard = new ClipboardHistory({
            clipboard: shellClipboard(), watch: watchClipboard,
            onChange: () => this._refreshType('clipboard'),
        });
        this._calendar = new ShellCalendar(() => {
            this._refreshType('calendar');
            this._refreshType('next_meeting');
        });
        this._scene = new Scene({
            stats: this._provider, disks: this._disks, gpu: this._gpu, providers: this._providers,
            online: this._online, weather: this._weather, calendar: this._calendar,
            art: path => this._art.surface(path), clockFormat: () => this._clockFormat(), timer,
            timers: this._timers, clipboard: this._clipboard, photos: this._photos,
            photoArt: path => this._photoArt.surface(path),
            onUpdate: entry => this._entryUpdated(entry),
        });
        this._paused = false;
        this._power = new PowerWatch(() => this._applyPace());
        this._config = null;
        this._configText = null;
        this._configStamp = null;
        this._configLoading = false;
        this._configReload = false;
        this._configMonitor = null;
        this._reloadSource = 0;
        this._editMode = false;
        this._hidden = false;
        this._editorNames = new Set();
        this._editWatchIds = [];
        this._drag = null;
        this._stackPlacements = new Map();
        this._stackLeaders = new Map();
        this._stackMembers = new Map();
        this._stackRotation = new Map();
        this._stackHidden = new Set();
        this._stackTimer = 0;
        this._dragGrab = null;
        this._dragMotionId = 0;
        this._dragReleaseId = 0;
        this._dragSerial = 0;
        this._guideActor = null;
        this._guideMonitor = null;
        this._guides = [];
        this._interfaceSettings = new Gio.Settings({
            schema_id: 'org.gnome.desktop.interface',
        });
        this._colorSchemeId = this._interfaceSettings.connect(
            'changed::color-scheme', () => this._rebuild());
        this._themeNameId = this._interfaceSettings.connect(
            'changed::gtk-theme', () => this._rebuild());
        this._clockFormatId = this._interfaceSettings.connect(
            'changed::clock-format', () => this._rebuild());
        this._a11ySettings = optionalSettings('org.gnome.desktop.a11y.interface');
        this._highContrastId = this._a11ySettings?.settings_schema.has_key('high-contrast')
            ? this._a11ySettings.connect('changed::high-contrast', () => this._repaintAll()) : 0;
        // Keyboard focus: {id, index} into a card's action targets.
        this._focus = null;
        // Ctrl+Alt+Tab offers "Desktop Widgets" while a card can be used.
        this._focusAnchor = new St.Widget({width: 0, height: 0, visible: false});
        (Main.layoutManager._backgroundGroup || global.window_group).add_child(this._focusAnchor);
        Main.ctrlAltTabManager.addGroup(this._focusAnchor, 'Desktop Widgets', 'shell-focus-desktop-symbolic', {
            focusCallback: () => this._moveFocus(1, true),
        });
        this._monitorsId = Main.layoutManager.connect(
            'monitors-changed', () => {
                this._publishWorkAreas();
                this._rebuild();
            });
        // The top bar, docks and panels change the work area after start-up.
        this._workAreasId = global.display.connect(
            'workareas-changed', () => {
                this._publishWorkAreas();
                this._reposition();
            });
        this._overviewShowingId = Main.overview.connect(
            'showing', () => this._setActorsVisible(false));
        this._overviewHiddenId = Main.overview.connect(
            'hidden', () => this._setActorsVisible(true));

        this._backdrops = new BackdropManager(
            this._interfaceSettings, () => this._repaintAll());
        this._configPath = GLib.build_filenamev([
            GLib.get_user_config_dir(), 'widgetry', 'config.json',
        ]);
        this._startConfigMonitor();
        this._loadConfig();
        this._watchConfigurators();
        this._publishWorkAreas();
        this._stackTimer = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT, 1, () => {
                if (this._config)
                    this._timers.check(this._config.widgets);
                this._rotateStacks();
                return GLib.SOURCE_CONTINUE;
            });

        this._tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TICK_MS, () => {
            this._time('tick', () => this._tick());
            return GLib.SOURCE_CONTINUE;
        });
        // A fallback for file systems without change notification.
        this._configPollId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT, CONFIG_POLL_SECONDS, () => {
                this._pollConfig();
                return GLib.SOURCE_CONTINUE;
            });
    }

    destroy() {
        this._destroyed = true;
        this._cancelDrag();
        for (const id of this._editWatchIds.splice(0))
            Gio.bus_unwatch_name(id);
        this._editorNames.clear();
        if (this._tickId) {
            GLib.source_remove(this._tickId);
            this._tickId = 0;
        }
        if (this._stackTimer) {
            GLib.source_remove(this._stackTimer);
            this._stackTimer = 0;
        }
        if (this._configPollId) {
            GLib.source_remove(this._configPollId);
            this._configPollId = 0;
        }
        if (this._reloadSource) {
            GLib.source_remove(this._reloadSource);
            this._reloadSource = 0;
        }
        this._cancellable.cancel();
        if (this._configMonitor) {
            this._configMonitor.cancel();
            this._configMonitor = null;
        }
        this._interfaceSettings.disconnect(this._colorSchemeId);
        this._interfaceSettings.disconnect(this._themeNameId);
        this._interfaceSettings.disconnect(this._clockFormatId);
        if (this._highContrastId)
            this._a11ySettings.disconnect(this._highContrastId);
        this._a11ySettings = null;
        this._focusAnchor.destroy(); // also leaves Ctrl+Alt+Tab
        this._focusAnchor = null;
        Main.layoutManager.disconnect(this._monitorsId);
        global.display.disconnect(this._workAreasId);
        Main.overview.disconnect(this._overviewShowingId);
        Main.overview.disconnect(this._overviewHiddenId);
        this._power.destroy();
        this._power = null;
        this._destroyActors();
        this._actors = null;
        this._scene.destroy();
        this._scene = null;
        this._weather.destroy();
        this._weather = null;
        this._providers.destroy();
        this._providers = null;
        this._online.destroy();
        this._online = null;
        this._art.destroy();
        this._art = null;
        this._photoArt.destroy();
        this._photoArt = null;
        this._photos.destroy();
        this._photos = null;
        this._timers.destroy();
        this._timers = null;
        this._clipboard.destroy();
        this._clipboard = null;
        this._disks.destroy();
        this._disks = null;
        this._gpu.destroy();
        this._gpu = null;
        this._provider.destroy();
        this._provider = null;
        this._calendar.destroy();
        this._calendar = null;
        this._backdrops.destroy();
        this._backdrops = null;
        this._colors = null;
        this._interfaceSettings = null;
        this._config = null;
        this._configText = null;
        this._configPath = null;
        this._editorNames = null;
        this._editWatchIds = null;
    }

    _time(name, body) {
        if (this._timing === null)
            return body();
        const start = GLib.get_monotonic_time();
        try {
            return body();
        } finally {
            const elapsed = (GLib.get_monotonic_time() - start) / 1000;
            if (elapsed >= this._timing)
                console.log(`Widgetry timing: ${name} ${elapsed.toFixed(3)}`);
        }
    }

    // -- Configuration --------------------------------------------------
    _startConfigMonitor() {
        try {
            const file = Gio.File.new_for_path(this._configPath);
            this._configMonitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
        } catch (_error) {
            this._configMonitor = null; // the 10 s poll still notices changes
            return;
        }
        this._configMonitor.connect('changed', () => {
            if (this._reloadSource)
                GLib.source_remove(this._reloadSource);
            this._reloadSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RELOAD_DELAY_MS, () => {
                this._reloadSource = 0;
                this._loadConfig();
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    async _stamp() {
        const info = await queryInfoAsync(this._configPath, 'time::modified,time::modified-usec,standard::size',
            Gio.FileQueryInfoFlags.NONE, this._cancellable);
        if (!info)
            return 'missing';
        return `${info.get_attribute_uint64('time::modified')}.` +
            `${info.get_attribute_uint32('time::modified-usec')}:${info.get_size()}`;
    }

    async _pollConfig() {
        const stamp = await this._stamp();
        if (!this._destroyed && stamp !== this._configStamp)
            this._loadConfig();
    }

    async _loadConfig() {
        if (this._configLoading) {
            this._configReload = true;
            return;
        }
        this._configLoading = true;
        const stamp = await this._stamp();
        if (this._destroyed)
            return;
        const text = await new Promise(resolve => {
            Gio.File.new_for_path(this._configPath).load_contents_async(this._cancellable, (file, result) => {
                try {
                    const [, contents] = file.load_contents_finish(result);
                    // Too large: unusable like a broken edit (keeps the last good layout).
                    resolve(contents.length > MAX_CONFIG_BYTES ? '' : decodeText(contents));
                } catch (_error) {
                    resolve(null);
                }
            });
        });
        this._configLoading = false;
        if (this._destroyed)
            return;
        this._configStamp = stamp;
        this._applyConfigText(text);
        if (this._configReload) {
            this._configReload = false;
            this._loadConfig();
        }
    }

    _applyConfigText(text) {
        if (this._config && text === this._configText)
            return;
        this._configText = text;
        let parsed = null;
        if (text !== null) {
            try {
                parsed = normalizeConfig(JSON.parse(text));
            } catch (_error) {
                parsed = null;
            }
        }
        // An unreadable edit keeps the last good layout; no file means the starter.
        if (!parsed && this._config && text !== null)
            return;
        const config = parsed ?? defaultConfig();
        const previous = this._config;
        this._config = config;
        if (onlyPositionsChanged(previous, config))
            this._reposition();
        else
            this._rebuild();
    }

    // -- Configurator presence ------------------------------------------
    // The app owns its application name; the Settings window owns a second
    // name while it is open. Either one makes the desktop widgets draggable.
    _watchConfigurators() {
        const watch = name => Gio.bus_watch_name(
            Gio.BusType.SESSION, name, Gio.BusNameWatcherFlags.NONE,
            () => {
                if (this._destroyed)
                    return;
                this._editorNames.add(name);
                this._setEditMode(true);
            },
            () => {
                if (this._destroyed)
                    return;
                this._editorNames.delete(name);
                this._setEditMode(this._editorNames.size > 0);
            });
        this._editWatchIds.push(watch(CONFIGURATOR_APP_ID), watch(CONFIGURATOR_PREFS_NAME));
    }

    _setEditMode(enabled) {
        if (this._destroyed)
            return;
        enabled = Boolean(enabled);
        if (this._editMode === enabled)
            return;
        this._editMode = enabled;
        if (!enabled)
            this._cancelDrag();
        for (const entry of this._actors.values())
            this._setActorEditMode(entry);
        // Edit mode lays out every stack member so each one can be dragged.
        this._reposition();
        this._repaintAll();
        this._applyPace(); // never paused while the configurator is open
    }

    _setActorEditMode(entry) {
        entry.actor.reactive = this._editMode || this._interactive(entry);
        entry.actor.track_hover = this._editMode;
        this._updateAccessible(entry);
    }

    // Rotating stacks take clicks even without links or buttons, so they can be
    // turned by hand. The leader's stack_rotate decides, matching _layoutStacks.
    _turnable(entry) {
        const widget = entry?.widget;
        if (!widget?.stack)
            return false;
        const members = this._stackMembers.get(widget.stack);
        return Boolean(members && members.length >= 2 &&
            (members[0].widget.stack_rotate || 0) > 0);
    }

    // Cards with links or buttons take clicks; turnable stacks do too. The
    // rest let clicks through to the desktop.
    _interactive(entry) {
        if (this._turnable(entry))
            return true;
        return Boolean(entry.model) &&
            actionTargetsFor(entry.model, entry.widget.width, entry.height,
                zoomFor(entry.widget.width, entry.widget.font_scale ?? 1)).length > 0;
    }

    // -- Actor lifecycle ------------------------------------------------
    _destroyActors() {
        this._cancelDrag();
        this._focus = null;
        for (const entry of this._actors.values())
            entry.actor.destroy();
        this._actors.clear();
    }

    _setActorsVisible(visible) {
        this._hidden = !visible;
        for (const entry of this._actors.values())
            entry.actor.visible = visible && !this._stackHidden.has(entry.widget.id);
        if (visible && this._config)
            this._scene.updateDue(GLib.get_monotonic_time() / 1000, true);
    }

    _isDark() {
        const scheme = this._interfaceSettings.get_string('color-scheme');
        const themeName = this._interfaceSettings.get_string('gtk-theme');
        return scheme === 'prefer-dark' || /-dark$/i.test(themeName);
    }

    _clockFormat() {
        return this._interfaceSettings.get_string('clock-format');
    }

    // Vertical flow groups: the first member leads, the rest follow below it
    // (above it for bottom anchors). Positions are in monitor pixels.
    _layoutStacks() {
        if (!this._config)
            return;
        const scale = this._config.appearance.scale;
        // Rotating stacks show one member at a time at the first member's place.
        this._stackMembers = new Map();
        for (const entry of this._scene.entries()) {
            const stack = entry.widget.stack;
            if (!stack)
                continue;
            if (!this._stackMembers.has(stack))
                this._stackMembers.set(stack, []);
            this._stackMembers.get(stack).push(entry);
        }
        this._stackHidden = new Set();
        const visibleEntries = [];
        const leaders = new Map();
        for (const [stack, members] of this._stackMembers) {
            const rotate = members[0].widget.stack_rotate || 0;
            if (rotate <= 0 || members.length < 2 || this._editMode) {
                visibleEntries.push(...members);
                continue;
            }
            const index = (this._stackRotation.get(stack)?.index ?? 0) % members.length;
            leaders.set(stack, members[0]);
            members.forEach((member, memberIndex) => {
                if (memberIndex === index)
                    visibleEntries.push(member);
                else
                    this._stackHidden.add(member.widget.id);
            });
        }
        for (const entry of this._scene.entries()) {
            if (!entry.widget.stack)
                visibleEntries.push(entry);
        }
        this._stackPlacements = stackPlacements(
            visibleEntries,
            index => Main.layoutManager.getWorkAreaForMonitor(index),
            scale, 12, leaders,
        );
        this._stackLeaders = new Map();
        for (const [id, placement] of this._stackPlacements) {
            const leader = this._actors.get(placement.leaderId);
            if (leader)
                this._stackLeaders.set(id, leader);
        }
        for (const entry of this._actors.values())
            entry.actor.visible = !this._hidden && !this._stackHidden.has(entry.widget.id);
    }

    _rotateStacks() {
        if (this._destroyed || this._hidden || this._editMode || this._drag || this._reducedMotion())
            return;
        const now = GLib.get_monotonic_time() / 1e6;
        let changed = false;
        for (const [stack, members] of this._stackMembers) {
            const rotate = members[0]?.widget.stack_rotate || 0;
            if (rotate <= 0 || members.length < 2)
                continue;
            const state = this._stackRotation.get(stack) ?? {index: 0, at: now};
            if (now - state.at >= rotate) {
                state.index = (state.index + 1) % members.length;
                state.at = now;
                changed = true;
            }
            this._stackRotation.set(stack, state);
        }
        if (changed)
            this._reposition();
    }

    cycleStack(widgetId, step = 1) {
        const widget = this._actors.get(widgetId)?.widget;
        const members = widget?.stack ? this._stackMembers.get(widget.stack) : null;
        if (!members || members.length < 2)
            return false;
        const state = this._stackRotation.get(widget.stack) ?? {index: 0, at: 0};
        state.index = (state.index + step + members.length) % members.length;
        state.at = GLib.get_monotonic_time() / 1e6;
        this._stackRotation.set(widget.stack, state);
        this._reposition();
        return true;
    }

    // Turning hides the focused member; move focus to the member that takes
    // its place so repeated PageUp/PageDown (and a click or scroll while the
    // card has focus) keeps working.
    _turnStack(entry, step) {
        const hadFocus = Boolean(entry?.actor?.has_key_focus());
        const previous = this._focus;
        if (!this.cycleStack(entry.widget.id, step))
            return false;
        if (!hadFocus)
            return true;
        const members = this._stackMembers.get(entry.widget.stack) ?? [];
        const visible = members.find(member => !this._stackHidden.has(member.widget.id));
        if (!visible?.actor || visible === entry)
            return true;
        const wasStackTarget = previous?.id === entry.widget.id &&
            this._targets(entry)[previous.index]?.action?.kind === 'stack';
        const count = this._targets(visible).length;
        if (!count)
            return true;
        const index = wasStackTarget ? count - 1 : Math.min(previous?.index ?? 0, count - 1);
        this._focus = {id: visible.widget.id, index};
        visible.actor.grab_key_focus();
        this._updateAccessible(visible);
        visible.actor.queue_repaint();
        return true;
    }

    // Tells the GTK editors the real work area, so their previews match panels
    // that are hidden or on another edge.
    _publishWorkAreas() {
        const monitors = (Main.layoutManager.monitors || []).map((monitor, index) => {
            const area = Main.layoutManager.getWorkAreaForMonitor(index);
            return {
                x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height,
                workArea: {x: area.x, y: area.y, width: area.width, height: area.height},
            };
        });
        const directory = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'widgetry']);
        GLib.mkdir_with_parents(directory, 0o700);
        const path = GLib.build_filenamev([directory, 'workarea.json']);
        const bytes = new GLib.Bytes(new TextEncoder().encode(JSON.stringify({monitors})));
        try {
            Gio.File.new_for_path(path).replace_contents_bytes_async(
                bytes, null, false, Gio.FileCreateFlags.PRIVATE, null,
                (file, result) => {
                    try {
                        file.replace_contents_finish(result);
                    } catch (error) {
                        if (!this._destroyed)
                            console.warn(`Widgetry: could not publish work areas: ${error}`);
                    }
                });
        } catch (error) {
            console.warn(`Widgetry: could not publish work areas: ${error}`);
        }
    }

    // Moves the existing actors (after an edit that only changed positions,
    // or a work-area change).
    _reposition() {
        if (!this._config)
            return;
        this._scene.moveWidgets(this._config);
        this._layoutStacks();
        for (const entry of this._actors.values())
            this._position(entry);
    }

    _rebuild() {
        if (this._config)
            this._time('rebuild', () => this._rebuildActors());
    }

    _rebuildActors() {
        this._destroyActors();
        this._backdrops.reload();
        const appearance = this._config.appearance;
        this._colors = palette(
            appearance.theme, appearance.accent, appearance.opacity, this._isDark());
        const parent = Main.layoutManager._backgroundGroup || global.window_group;
        for (const entry of this._scene.setConfig(this._config)) {
            entry.actor = new St.DrawingArea({reactive: this._editMode});
            entry.actor.track_hover = this._editMode;
            entry.actor.connect('repaint', area => this._paint(entry, area));
            entry.actor.connect('button-press-event', (actor, event) =>
                this._onWidgetButtonPress(entry, actor, event));
            entry.actor.connect('button-release-event', (actor, event) =>
                this._onWidgetButtonRelease(entry, actor, event));
            entry.actor.connect('scroll-event', (actor, event) =>
                this._onWidgetScroll(entry, actor, event));
            entry.actor.connect('key-press-event', (_actor, event) => this._onWidgetKey(entry, event));
            entry.actor.connect('key-focus-out', () => this._focusLeft(entry));
            parent.add_child(entry.actor);
            this._actors.set(entry.widget.id, entry);
        }
        this._layoutStacks();
        this._applyPace();
        // Copied text is watched only while a clipboard card is on the desktop.
        this._clipboard.setActive(this._scene.entries().some(entry => entry.widget.type === 'clipboard'));
        // Within the tick budget; cards left over are due at the next tick.
        this._scene.updateDue(GLib.get_monotonic_time() / 1000, true);
        // setConfig cleared the models, and stackPlacements skips model-less
        // entries. Lay the stacks out again now that the first models exist;
        // _entryUpdated keeps them correct as the rest arrive.
        this._layoutStacks();
        this._reposition();
    }

    // The scene rebuilt an entry's model: size, place and repaint its actor.
    _entryUpdated(entry) {
        if (!entry.actor)
            return;
        const scale = this._config.appearance.scale;
        const width = Math.ceil((entry.widget.width + SHADOW * 2) * scale);
        const height = Math.ceil((entry.height + SHADOW * 2) * scale);
        if (entry.actor.width !== width || entry.actor.height !== height)
            entry.actor.set_size(width, height);
        entry.actor.reactive = this._editMode || this._interactive(entry);
        this._updateAccessible(entry);
        if (entry.widget.stack || this._stackPlacements.size) {
            // A rebuild resets models before stack layout runs. Recompute
            // the stack as each member's model arrives, otherwise members
            // fall back to their own anchors and overlap.
            this._layoutStacks();
            this._reposition();
        } else {
            this._position(entry);
        }
        entry.actor.queue_repaint();
    }

    _paint(entry, area) {
        if (!entry.model || !this._colors)
            return;
        const cr = area.get_context();
        try {
            this._time(`paint:${entry.widget.type}`, () => {
                const scale = this._config.appearance.scale;
                const contrast = this._highContrast();
                let colors = paletteFor(entry.widget, this._config.appearance, this._isDark());
                if (contrast)
                    colors = highContrast(colors);
                cr.scale(scale, scale);
                cr.translate(SHADOW, SHADOW);
                drawCard(cr, entry.model, entry.widget.width, colors, contrast ? null : this._backdropFor(entry));
                const focused = this._focusedTarget(entry);
                if (focused) {
                    rounded(cr, focused.x + 1, focused.y + 1, focused.width - 2, focused.height - 2, 10);
                    cr.setSourceRGBA(...(contrast ? colors.fg.slice(0, 3) : colors.accent), 1);
                    cr.setLineWidth(2);
                    cr.stroke();
                }
                if (this._editMode) {
                    // A visible affordance that the desktop itself is editable.
                    rounded(cr, 0, 0, entry.widget.width, entry.height, 22);
                    cr.setSourceRGBA(...this._colors.accent, 0.9);
                    cr.setLineWidth(2 / scale);
                    cr.stroke();
                    // Stack members share their leader's width/position, so
                    // only the leader (or a non-stacked card) gets handles.
                    if (this._isResizeLeader(entry)) {
                        // Handles live in the zoomed card's logical space, so
                        // they stay on the visual edges and scale with the card.
                        const zoom = zoomFor(entry.widget.width, entry.widget.font_scale ?? 1);
                        cr.save();
                        cr.scale(zoom, zoom);
                        drawResizeHandles(
                            cr, entry.widget.width / zoom, entry.height / zoom, colors);
                        cr.restore();
                    }
                }
            });
        } catch (error) {
            console.error(`Widgetry: could not draw ${entry.widget.type}: ${error}`);
        } finally {
            cr.$dispose();
        }
    }

    _position(entry) {
        const monitors = Main.layoutManager.monitors || [];
        if (monitors.length === 0)
            return;
        const stacked = this._stackPlacements.get(entry.widget.id);
        if (stacked) {
            const monitor = monitors[Math.min(stacked.monitor, monitors.length - 1)];
            const scale = this._config.appearance.scale;
            const margin = SHADOW * scale;
            const width = Math.ceil(stacked.width + SHADOW * 2 * scale);
            const height = Math.ceil(stacked.height + SHADOW * 2 * scale);
            if (entry.actor.width !== width || entry.actor.height !== height)
                entry.actor.set_size(width, height);
            entry.actor.set_position(
                Math.round(stacked.x - margin), Math.round(stacked.y - margin));
            entry.monitor = monitor;
            entry.cardX = stacked.x - monitor.x;
            entry.cardY = stacked.y - monitor.y;
            return;
        }
        const index = Math.min(entry.widget.monitor, monitors.length - 1);
        const area = Main.layoutManager.getWorkAreaForMonitor(index);
        const scale = this._config.appearance.scale;
        const place = placeCard(entry.widget, entry.height, area, scale);
        // Width can change without the measured height changing (fixed
        // layouts), and Scene.update() then skips _onUpdate. Keep the actor
        // allocation in step here so the card and its handles are not clipped.
        const width = Math.ceil((entry.widget.width + SHADOW * 2) * scale);
        const height = Math.ceil((entry.height + SHADOW * 2) * scale);
        if (entry.actor.width !== width || entry.actor.height !== height)
            entry.actor.set_size(width, height);
        entry.actor.set_position(place.actorX, place.actorY);
        const monitor = monitors[index];
        entry.monitor = monitor;
        entry.cardX = place.cardX - monitor.x;
        entry.cardY = place.cardY - monitor.y;
    }

    _backdropFor(entry) {
        if (!this._config.appearance.blur || !entry.monitor)
            return null;
        const monitor = entry.monitor;
        const backdrop = this._backdrops.forMonitor(monitor.width, monitor.height);
        if (!backdrop)
            return null;
        const scale = this._config.appearance.scale;
        return {
            surface: backdrop.surface,
            x: (backdrop.x - entry.cardX) / scale,
            y: (backdrop.y - entry.cardY) / scale,
            scale: backdrop.scale / scale,
            scaleY: (backdrop.scaleY ?? backdrop.scale) / scale,
        };
    }

    _repaintAll() {
        for (const entry of this._actors.values())
            entry.actor.queue_repaint();
    }

    _refreshType(type) {
        if (!this._destroyed && !this._hidden)
            this._scene.refreshType(type);
    }

    // -- Interactive cards ------------------------------------------------
    _onWidgetButtonRelease(entry, _actor, event) {
        if (this._editMode || !entry.model || !entry.monitor || event.get_button() !== 1)
            return false;
        const [x, y] = event.get_coords();
        const scale = this._config.appearance.scale;
        const localX = (x - (entry.monitor.x + entry.cardX)) / scale;
        const localY = (y - (entry.monitor.y + entry.cardY)) / scale;
        const action = actionAtFor(entry.model, entry.widget.width, entry.height,
            zoomFor(entry.widget.width, entry.widget.font_scale ?? 1), localX, localY);
        if (action) {
            this._activate(entry, action);
            return true;
        }
        // A click that hits no link/button turns the stack; Shift turns back.
        if (this._turnable(entry)) {
            const backwards = (event.get_state() & Clutter.ModifierType.SHIFT_MASK) !== 0;
            this._turnStack(entry, backwards ? -1 : 1);
            return true;
        }
        return false;
    }

    _onWidgetScroll(entry, _actor, event) {
        if (this._editMode || !this._turnable(entry))
            return Clutter.EVENT_PROPAGATE;
        const direction = event.get_scroll_direction();
        let step = 0;
        if (direction === Clutter.ScrollDirection.UP || direction === Clutter.ScrollDirection.LEFT)
            step = -1;
        else if (direction === Clutter.ScrollDirection.DOWN || direction === Clutter.ScrollDirection.RIGHT)
            step = 1;
        else if (direction === Clutter.ScrollDirection.SMOOTH &&
                 typeof event.get_scroll_delta === 'function') {
            const [dx, dy] = event.get_scroll_delta();
            const dominant = Math.abs(dy) >= Math.abs(dx) ? dy : dx;
            step = dominant < 0 ? -1 : dominant > 0 ? 1 : 0;
        }
        if (!step)
            return Clutter.EVENT_PROPAGATE;
        this._turnStack(entry, step);
        return Clutter.EVENT_STOP;
    }

    _activate(entry, action) {
        switch (action.kind) {
        case 'media':
            this._providers.mpris(entry.model.busName, MEDIA_METHODS[action.id]);
            break;
        case 'link':
            this._openLink(action.uri);
            break;
        case 'button':
            this._pressButton(entry, action.id);
            break;
        case 'refresh':
            this._online.refresh(entry.widget);
            this._scene.update(entry);
            break;
        case 'stack':
            this._turnStack(entry, 1);
            break;
        }
    }

    // -- Keyboard and screen readers ----------------------------------------
    _highContrast() {
        return this._highContrastId ? this._a11ySettings.get_boolean('high-contrast') : false;
    }

    // Stacks stop turning by themselves when animations are off.
    _reducedMotion() {
        if (!this._interfaceSettings.get_boolean('enable-animations'))
            return true;
        return this._a11ySettings?.settings_schema.has_key('reduced-motion')
            ? this._a11ySettings.get_string('reduced-motion') === 'reduce' : false;
    }

    _targets(entry) {
        const targets = entry.model
            ? actionTargetsFor(entry.model, entry.widget.width, entry.height,
                zoomFor(entry.widget.width, entry.widget.font_scale ?? 1)) : [];
        // Last, so real action targets keep priority for clicks and focus.
        if (this._turnable(entry))
            targets.push(stackTarget(entry.widget.width, entry.height));
        return targets;
    }

    _focusedTarget(entry) {
        if (this._editMode || this._focus?.id !== entry.widget.id || !entry.actor.has_key_focus())
            return null;
        return this._targets(entry)[this._focus.index] ?? null;
    }

    // Cards the keyboard can reach, in reading order.
    _focusableCards() {
        if (this._editMode || this._hidden)
            return [];
        return [...this._actors.values()]
            .filter(entry => entry.actor.visible && entry.monitor)
            .map(entry => ({entry, count: this._targets(entry).length,
                monitor: entry.monitor.index ?? 0, x: entry.cardX ?? 0, y: entry.cardY ?? 0}))
            .filter(card => card.count > 0)
            .sort(readingOrder)
            .map(card => ({id: card.entry.widget.id, count: card.count}));
    }

    _moveFocus(step, restart = false) {
        const next = stepFocus(this._focusableCards(), restart ? null : this._focus, step);
        if (!next)
            return false;
        const previous = this._focus && this._actors.get(this._focus.id);
        this._focus = next;
        const entry = this._actors.get(next.id);
        entry.actor.grab_key_focus();
        if (previous && previous !== entry) {
            this._updateAccessible(previous);
            previous.actor.queue_repaint();
        }
        this._updateAccessible(entry);
        entry.actor.queue_repaint();
        return true;
    }

    _onWidgetKey(entry, event) {
        const key = event.get_key_symbol();
        if (FORWARD_KEYS.has(key))
            return this._moveFocus(1) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        if (BACKWARD_KEYS.has(key))
            return this._moveFocus(-1) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        if (key === Clutter.KEY_Escape) {
            global.stage.set_key_focus(null);
            return Clutter.EVENT_STOP;
        }
        if (key === Clutter.KEY_Page_Up && this._turnable(entry))
            return this._turnStack(entry, -1) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        if (key === Clutter.KEY_Page_Down && this._turnable(entry))
            return this._turnStack(entry, 1) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        if (ACTIVATE_KEYS.has(key)) {
            const target = this._focusedTarget(entry);
            if (target) {
                this._activate(entry, target.action);
                return Clutter.EVENT_STOP;
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _focusLeft(entry) {
        if (this._destroyed)
            return;
        if (this._focus?.id === entry.widget.id)
            this._focus = null;
        this._updateAccessible(entry);
        entry.actor.queue_repaint();
    }

    // What a screen reader says: the focused control, then the card.
    _updateAccessible(entry) {
        const description = cardDescription(entry.model);
        const target = this._focus?.id === entry.widget.id ? this._targets(entry)[this._focus.index] : null;
        const name = target ? `${targetLabel(entry.model, target)}. ${description}` : description;
        if (entry.actor.accessible_name !== name)
            entry.actor.accessible_name = name;
        if (this._focusAnchor) {
            this._focusAnchor.visible = !this._editMode && !this._hidden &&
                [...this._actors.values()].some(item => item.actor.reactive && item.actor.visible);
        }
    }

    // http(s) and file:// links open in their default app; app:ID launches
    // an installed app. Anything else in a model is ignored (actionTargets).
    _openLink(uri) {
        try {
            if (uri.startsWith('app:')) {
                const app = Shell.AppSystem.get_default().lookup_app(`${uri.slice(4)}.desktop`);
                app?.activate();
                return;
            }
            Gio.AppInfo.launch_default_for_uri_async(uri, global.create_app_launch_context(0, -1), null,
                (_source, result) => {
                    try {
                        Gio.AppInfo.launch_default_for_uri_finish(result);
                    } catch (error) {
                        console.warn(`Widgetry: could not open ${uri}: ${error.message}`);
                    }
                });
        } catch (error) {
            console.warn(`Widgetry: could not open ${uri}: ${error.message}`);
        }
    }

    _pressButton(entry, id) {
        const widget = entry.widget;
        if (widget.type === 'pomodoro') {
            this._timers.act(widget, id);
        } else if (widget.type === 'photo' && id === 'next') {
            this._photos.next(widget);
        } else if (widget.type === 'clipboard') {
            const match = /^copy:(\d+)$/.exec(id);
            if (match)
                this._clipboard.copy(Number(match[1]));
            else if (id === 'clear')
                this._clipboard.clear();
        }
        this._scene.update(entry);
    }

    _notify(title, body) {
        try {
            Main.notify(title, body);
        } catch (error) {
            console.warn(`Widgetry: could not show a notification: ${error}`);
        }
    }

    // -- Desktop dragging ------------------------------------------------
    _onWidgetButtonPress(entry, _actor, event) {
        if (!this._editMode || this._drag || event.get_button() !== 1)
            return false;
        const [x, y] = event.get_coords();
        const handle = this._resizeHandleAt(entry, x, y);
        if (handle)
            return this._beginResize(entry, handle, x, y);
        return this._beginDrag(entry, x, y);
    }

    // Stack members are laid out at their leader's anchor/x/width, so only
    // the leader (or a non-stacked card) can be resized directly.
    _isResizeLeader(entry) {
        const leader = this._stackLeaders.get(entry.widget.id);
        return !leader || leader === entry;
    }

    // The resize handle under a stage point, in the card's zoomed logical
    // space (the same space _paint draws the handles in).
    _resizeHandleAt(entry, x, y) {
        if (!entry?.model || !entry.monitor || !this._config || !this._isResizeLeader(entry))
            return null;
        const scale = this._config.appearance.scale;
        const localX = (x - (entry.monitor.x + entry.cardX)) / scale;
        const localY = (y - (entry.monitor.y + entry.cardY)) / scale;
        const zoom = zoomFor(entry.widget.width, entry.widget.font_scale ?? 1);
        return resizeHandleAt(
            entry.widget.width / zoom, entry.height / zoom,
            localX / zoom, localY / zoom);
    }

    _beginDrag(entry, x, y) {
        if (!this._editMode || this._drag || !entry?.actor || !this._config)
            return false;
        // Dragging any member moves the whole stack by its leader.
        entry = this._stackLeaders.get(entry.widget.id) ?? entry;
        const monitors = Main.layoutManager.monitors || [];
        if (!monitors.length)
            return false;
        const monitor = Math.min(entry.widget.monitor, monitors.length - 1);
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor);
        const scale = this._config.appearance.scale;
        const place = placeCard(entry.widget, entry.height, area, scale);
        this._drag = {
            entry, monitor, area, scale,
            startX: x, startY: y,
            cardX: place.cardX, cardY: place.cardY,
            original: {
                monitor: entry.widget.monitor,
                anchor: entry.widget.anchor,
                x: entry.widget.x,
                y: entry.widget.y,
            },
            moved: false,
            serial: ++this._dragSerial,
        };
        this._captureDrag(entry);
        return true;
    }

    // Starts a horizontal resize from an edge/corner handle. The drag state
    // snapshots every field the D-Bus rollback may need to restore.
    _beginResize(entry, handle, x, y) {
        if (!this._editMode || this._drag || !entry?.actor || !this._config)
            return false;
        // A stack is laid out at its leader's anchor/x/width, so resizing
        // any member resizes the leader (like a move drag).
        entry = this._stackLeaders.get(entry.widget.id) ?? entry;
        const monitors = Main.layoutManager.monitors || [];
        if (!monitors.length)
            return false;
        const monitor = Math.min(entry.widget.monitor, monitors.length - 1);
        this._drag = {
            resize: {
                id: entry.widget.id, handle,
                startWidth: entry.widget.width, startX: entry.widget.x,
            },
            entry, monitor,
            area: Main.layoutManager.getWorkAreaForMonitor(monitor),
            scale: this._config.appearance.scale,
            startPointerX: x, startPointerY: y,
            original: {
                width: entry.widget.width, x: entry.widget.x,
                y: entry.widget.y, size: entry.widget.size,
            },
            moved: false,
            serial: ++this._dragSerial,
        };
        this._captureDrag(entry);
        return true;
    }

    // Stage grab + motion/release, shared by move and resize drags.
    _captureDrag(entry) {
        try {
            this._dragGrab = global.stage.grab(entry.actor);
        } catch (_error) {
            this._dragGrab = null;
        }
        this._dragMotionId = global.stage.connect('motion-event', (_actor, event) => {
            if (!this._drag)
                return false;
            const [px, py] = event.get_coords();
            this._moveDrag(px, py);
            return true;
        });
        this._dragReleaseId = global.stage.connect('button-release-event', (_actor, event) => {
            if (!this._drag)
                return false;
            const [px, py] = event.get_coords();
            this._finishDrag(px, py);
            return true;
        });
    }

    _dragOrigin(drag, x, y) {
        const {area, scale} = drag;
        const cardW = drag.entry.widget.width * scale;
        const cardH = drag.entry.height * scale;
        const dx = x - drag.startX;
        const dy = y - drag.startY;
        let cx = area.x + roundHalfEven((drag.cardX + dx - area.x) / DRAG_SNAP) * DRAG_SNAP;
        let cy = area.y + roundHalfEven((drag.cardY + dy - area.y) / DRAG_SNAP) * DRAG_SNAP;
        const maxX = Math.max(area.x, area.x + area.width - cardW);
        const maxY = Math.max(area.y, area.y + area.height - cardH);
        cx = Math.min(Math.max(cx, area.x), maxX);
        cy = Math.min(Math.max(cy, area.y), maxY);
        const [snappedX, snappedY, guides] = gravitySnap(
            cx, cy, cardW, cardH, this._gravityRects(drag), area);
        drag.guides = guides;
        return [snappedX, snappedY];
    }

    // Other cards' rendered rects on the dragged monitor, for alignment
    // gravity. Stack members move together, so they never attract the drag.
    _gravityRects(drag) {
        const {area, scale} = drag;
        const rects = [];
        for (const entry of this._scene.entries()) {
            const widget = entry.widget;
            if (widget.id === drag.entry.widget.id || widget.monitor !== drag.entry.widget.monitor)
                continue;
            if (drag.entry.widget.stack && widget.stack === drag.entry.widget.stack)
                continue;
            if (!entry.model || entry.height <= 0)
                continue;
            const stacked = this._stackPlacements.get(widget.id);
            if (stacked) {
                rects.push([stacked.x, stacked.y, stacked.width, stacked.height]);
                continue;
            }
            const width = widget.width * scale;
            const height = entry.height * scale;
            const [x, y] = cardOrigin(widget, width, height, area);
            rects.push([x, y, width, height]);
        }
        return rects;
    }

    _moveDrag(x, y) {
        const drag = this._drag;
        if (!drag)
            return;
        if (drag.resize) {
            this._moveResize(x, y);
            return;
        }
        if (!drag.moved &&
            Math.abs(x - drag.startX) + Math.abs(y - drag.startY) <= DRAG_THRESHOLD)
            return;
        drag.moved = true;
        const {entry, area, scale} = drag;
        const [cx, cy] = this._dragOrigin(drag, x, y);
        const cardW = entry.widget.width * scale;
        const cardH = entry.height * scale;
        [entry.widget.x, entry.widget.y] =
            marginsFor(entry.widget.anchor, cx, cy, cardW, cardH, area);
        this._position(entry);
        entry.actor.queue_repaint();
        this._showGuides(drag);
    }

    // Horizontal resize: the dragged edge follows the pointer, the opposite
    // edge stays fixed. Width/x are computed from the drag's starting values
    // so repeated motion events do not accumulate.
    _moveResize(x, y) {
        const drag = this._drag;
        if (!drag?.resize)
            return;
        if (!drag.moved && Math.abs(x - drag.startPointerX) <= DRAG_THRESHOLD)
            return;
        drag.moved = true;
        const {entry, area, scale} = drag;
        if (this._actors.get(entry.widget.id) !== entry)
            return;
        const base = {...entry.widget, width: drag.resize.startWidth, x: drag.resize.startX};
        const result = resizeWidget(
            base, drag.resize.handle, x - drag.startPointerX, area, scale);
        const changed = result.width !== drag.resize.startWidth;
        if (changed) {
            entry.widget.width = result.width;
            entry.widget.x = result.x;
            entry.widget.size = null;
        } else {
            // Back at the starting geometry: restore the size preset too.
            entry.widget.width = drag.resize.startWidth;
            entry.widget.x = drag.resize.startX;
            entry.widget.size = drag.original.size;
        }
        this._scene.update(entry);
        // Scene.update() skips _onUpdate when only the width changed and the
        // layout has a fixed height; _entryUpdated sets the actor allocation
        // unconditionally.
        this._entryUpdated(entry);
    }

    _finishDrag(x, y) {
        const drag = this._drag;
        if (!drag)
            return;
        if (drag.resize) {
            this._finishResize(x, y);
            return;
        }
        this._moveDrag(x, y);
        let placement = null;
        if (drag.moved) {
            const {entry, area, scale} = drag;
            const [cx, cy] = this._dragOrigin(drag, x, y);
            const cardW = entry.widget.width * scale;
            const cardH = entry.height * scale;
            const anchor = nearestAnchor(cx, cy, cardW, cardH, area);
            const [mx, my] = marginsFor(anchor, cx, cy, cardW, cardH, area);
            entry.widget.anchor = anchor;
            entry.widget.x = mx;
            entry.widget.y = my;
            this._position(entry);
            placement = {monitor: entry.widget.monitor, anchor, x: mx, y: my};
        }
        this._endDrag();
        if (placement)
            this._sendPlacement(drag, placement);
    }

    _finishResize(x, y) {
        const drag = this._drag;
        if (!drag?.resize)
            return;
        this._moveResize(x, y);
        const changed = drag.entry.widget.width !== drag.resize.startWidth;
        let resize = null;
        if (drag.moved && changed) {
            resize = {
                id: drag.entry.widget.id,
                width: drag.entry.widget.width,
                x: drag.entry.widget.x,
                y: drag.entry.widget.y,
            };
        }
        const current = this._actors.get(drag.entry.widget.id) === drag.entry;
        this._endDrag();
        if (resize && current)
            this._sendResize(drag, resize);
    }

    _endDrag() {
        if (this._dragGrab) {
            this._dragGrab.dismiss();
            this._dragGrab = null;
        }
        if (this._dragMotionId) {
            global.stage.disconnect(this._dragMotionId);
            this._dragMotionId = 0;
        }
        if (this._dragReleaseId) {
            global.stage.disconnect(this._dragReleaseId);
            this._dragReleaseId = 0;
        }
        this._drag = null;
        this._hideGuides();
    }

    _cancelDrag() {
        const drag = this._drag;
        if (!drag)
            return;
        if (drag.resize)
            this._restoreResize(drag);
        else
            this._restoreDrag(drag);
        this._endDrag();
    }

    _restoreDrag(drag) {
        const {entry, original} = drag;
        if (this._destroyed || !this._actors || !entry?.widget)
            return;
        if (this._actors.get(entry.widget.id) !== entry)
            return;
        entry.widget.monitor = original.monitor;
        entry.widget.anchor = original.anchor;
        entry.widget.x = original.x;
        entry.widget.y = original.y;
        this._position(entry);
        entry.actor.queue_repaint();
    }

    // A refused/failed resize restores every field it touched (M5): width,
    // both margins and size. The move rollback only covers placement.
    _restoreResize(drag) {
        const {entry, original} = drag;
        if (this._destroyed || !this._actors || !entry?.widget)
            return;
        if (this._actors.get(entry.widget.id) !== entry)
            return;
        entry.widget.width = original.width;
        entry.widget.x = original.x;
        entry.widget.y = original.y;
        entry.widget.size = original.size;
        this._scene.update(entry);
        this._entryUpdated(entry);
    }

    // Transient alignment guides above the cards while dragging. The overlay
    // is monitor-sized and non-reactive, so it never takes input from the drag.
    _showGuides(drag) {
        const guides = drag.guides ?? [];
        const monitor = Main.layoutManager.monitors[drag.monitor];
        if (!guides.length || !monitor) {
            this._hideGuides();
            return;
        }
        if (!this._guideActor) {
            const area = new St.DrawingArea({reactive: false});
            area.set_size(monitor.width, monitor.height);
            area.set_position(monitor.x, monitor.y);
            area.connect('repaint', actor => this._paintGuides(actor));
            const parent = Main.layoutManager._backgroundGroup || global.window_group;
            parent.add_child(area);
            parent.set_child_above_sibling(area, null);
            this._guideActor = area;
        }
        this._guideMonitor = monitor;
        this._guides = guides;
        this._guideActor.queue_repaint();
    }

    _hideGuides() {
        if (this._guideActor) {
            this._guideActor.destroy();
            this._guideActor = null;
        }
        this._guideMonitor = null;
        this._guides = [];
    }

    _paintGuides(area) {
        const cr = area.get_context();
        try {
            const monitor = this._guideMonitor;
            if (!monitor)
                return;
            const accent = this._colors?.accent ?? [0.2, 0.5, 0.9];
            cr.setSourceRGBA(accent[0], accent[1], accent[2], 0.9);
            cr.setLineWidth(1);
            for (const [axis, at] of this._guides) {
                if (axis === 'x') {
                    const px = Math.round(at - monitor.x) + 0.5;
                    cr.moveTo(px, 0);
                    cr.lineTo(px, monitor.height);
                } else {
                    const py = Math.round(at - monitor.y) + 0.5;
                    cr.moveTo(0, py);
                    cr.lineTo(monitor.width, py);
                }
            }
            cr.stroke();
        } finally {
            cr.$dispose();
        }
    }

    _sendPlacement(drag, placement) {
        const name = this._editorNames.size ? [...this._editorNames].at(-1) : null;
        if (!name || !Gio.DBus.session) {
            this._restoreDrag(drag);
            return;
        }
        const {entry} = drag;
        const parameters = new GLib.Variant('(sisii)', [
            entry.widget.id, placement.monitor, placement.anchor, placement.x, placement.y,
        ]);
        Gio.DBus.session.call(
            name, CONFIGURATOR_PATH, CONFIGURATOR_INTERFACE, 'PlaceWidget',
            parameters, new GLib.VariantType('(b)'), Gio.DBusCallFlags.NO_AUTO_START,
            2000, null,
            (connection, result) => {
                let saved = false;
                try {
                    [saved] = connection.call_finish(result).recursiveUnpack();
                } catch (error) {
                    console.warn(`Widgetry: could not save the desktop drag: ${error}`);
                }
                // A newer drag owns the actor now; do not undo it.
                if (!saved && !this._destroyed && drag.serial === this._dragSerial)
                    this._restoreDrag(drag);
            });
    }

    // Sends the final width to the configurator. PlaceWidget is deliberately
    // unchanged; an older configurator has no ResizeWidget, so the call fails
    // and the actor rolls back to its pre-drag width/x/y/size (M5).
    _sendResize(drag, resize) {
        const name = this._editorNames.size ? [...this._editorNames].at(-1) : null;
        if (!name || !Gio.DBus.session) {
            this._restoreResize(drag);
            return;
        }
        const parameters = new GLib.Variant('(siii)', [
            resize.id, resize.width, resize.x, resize.y,
        ]);
        Gio.DBus.session.call(
            name, CONFIGURATOR_PATH, CONFIGURATOR_INTERFACE, 'ResizeWidget',
            parameters, new GLib.VariantType('(b)'), Gio.DBusCallFlags.NO_AUTO_START,
            2000, null,
            (connection, result) => {
                let saved = false;
                try {
                    [saved] = connection.call_finish(result).recursiveUnpack();
                } catch (error) {
                    console.warn(`Widgetry: could not save the desktop resize: ${error}`);
                }
                if (saved)
                    return;
                console.warn('Widgetry: the configurator refused the desktop resize');
                // A newer drag owns the actor now; do not undo it.
                if (!this._destroyed && drag.serial === this._dragSerial)
                    this._restoreResize(drag);
            });
    }

    // -- Rendering ------------------------------------------------------
    _tick() {
        if (!this._hidden && !this._paused)
            this._scene.tick(GLib.get_monotonic_time() / 1000);
    }

    // Battery, idle and fullscreen windows set how hard the desktop works.
    _applyPace() {
        if (this._destroyed || !this._config)
            return;
        const monitors = new Set(this._scene.entries().map(entry =>
            Math.min(entry.widget.monitor, Math.max(0, global.display.get_n_monitors() - 1))));
        const {paused, factor} = pace({
            enabled: this._config.appearance.power_saving !== false && !this._editMode,
            onBattery: this._power.onBattery, idle: this._power.idle,
            covered: allCovered(monitors, this._power.fullscreenMonitors()),
        });
        this._scene.setPace(factor);
        this._online.setPace(factor);
        const resumed = this._paused && !paused;
        this._paused = paused;
        if (resumed && !this._hidden)
            this._scene.updateDue(GLib.get_monotonic_time() / 1000, true);
    }
}
