// Dialogs: the widget catalog, and confirmations for removing a widget,
// applying a preset and turning extensions back on. libadwaita 1.5 API.

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {CATEGORIES, PHOTO_SUFFIXES, search, signalsFrom, suggest} from '../lib/gallery.js';
import {WIDGET_TYPES} from '../lib/optionspec.js';
import {drawCard} from '../lib/render.js';

// What this computer has, for suggestions: installed apps and local facts
// only, never the network.
function exists(path) {
    return GLib.file_test(path, GLib.FileTest.EXISTS);
}

function hasBattery() {
    const base = '/sys/class/power_supply';
    try {
        const dir = Gio.File.new_for_path(base).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        for (let info = dir.next_file(null); info; info = dir.next_file(null)) {
            const read = name => {
                try {
                    return new TextDecoder().decode(GLib.file_get_contents(`${base}/${info.get_name()}/${name}`)[1]).trim();
                } catch (_error) {
                    return null;
                }
            };
            if (read('type') === 'Battery' && read('scope') !== 'Device')
                return true;
        }
    } catch (_error) {
        // no power supplies
    }
    return false;
}

function hasPhotos(folder) {
    try {
        const dir = Gio.File.new_for_path(folder).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        let seen = 0;
        for (let info = dir.next_file(null); info && seen < 200; info = dir.next_file(null), seen++) {
            const name = info.get_name().toLowerCase();
            if (PHOTO_SUFFIXES.some(suffix => name.endsWith(suffix)))
                return true;
        }
    } catch (_error) {
        // no folder
    }
    return false;
}

export function gatherSignals() {
    const home = GLib.get_home_dir();
    const state = GLib.getenv('XDG_STATE_HOME') || `${home}/.local/state`;
    const apps = Gio.AppInfo.get_all().map(app => app.get_id()).filter(Boolean);
    const pictures = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) || `${home}/Pictures`;
    return signalsFrom(apps, {
        battery: hasBattery(),
        nvidia: GLib.find_program_in_path('nvidia-smi') !== null,
        bluetooth: exists('/sys/class/bluetooth'),
        syncthing: exists(`${state}/syncthing/config.xml`) || exists(`${GLib.get_user_config_dir()}/syncthing/config.xml`),
        todo_txt: exists(`${home}/todo.txt`) || exists(`${home}/Documents/todo.txt`),
        pictures: hasPhotos(pictures),
    });
}

// The widget gallery: suggestions, then every type by category, with search.
// onPick(type) adds one; existing lists the types already on the desktop.
// options.preview(type) returns {widget, model, height, colors} for the side
// pane, and options.registry tracks the one-second refresh source.
export function addWidgetDialog(onPick, existing = [], signals = null, options = {}) {
    const {preview = null, sample = null, registry = null} = options;
    const dialog = new Adw.Dialog({title: 'Add Widget', content_width: 860, content_height: 640});
    const view = new Adw.ToolbarView();
    const header = new Adw.HeaderBar();
    const entry = new Gtk.SearchEntry({placeholder_text: 'Search widgets', hexpand: true});
    entry.update_property([Gtk.AccessibleProperty.LABEL], ['Search widgets']);
    header.set_title_widget(entry);
    view.add_top_bar(header);
    const page = new Adw.PreferencesPage({hexpand: true});
    dialog.rows = {};
    const allRows = [];

    // -- Preview pane ---------------------------------------------------------
    const area = new Gtk.DrawingArea({content_width: 300, content_height: 240});
    const nameLabel = new Gtk.Label({xalign: 0, wrap: true, css_classes: ['title-2']});
    const descriptionLabel = new Gtk.Label({xalign: 0, wrap: true});
    const addButton = new Gtk.Button({label: 'Add Widget', css_classes: ['suggested-action'],
        halign: Gtk.Align.START});
    let currentType = null;
    let currentPreview = null;
    let refreshSource = 0;
    let releaseSource = null;

    const drawPreview = () => {
        if (currentType === null)
            return null;
        let result = null;
        try {
            result = preview?.(currentType) ?? null;
        } catch (error) {
            console.warn(`Widgetry: could not preview ${currentType}: ${error}`);
        }
        currentPreview = result;
        dialog.previewModel = result?.model ?? null;
        dialog.previewHeight = result?.height ?? 0;
        dialog.previewWidget = result?.widget ?? null;
        dialog.previewColors = result?.colors ?? null;
        area.set_content_height(Math.max(240, Math.ceil(result?.height ?? 0) + 24));
        area.queue_draw();
        return result;
    };
    // Samples local stats for the selected type (when the caller supplied a
    // sampler), then redraws. Scene.preview itself never samples.
    const refreshPreview = () => {
        if (currentType === null || !preview)
            return;
        let pending = null;
        if (typeof sample === 'function') {
            try {
                pending = sample(currentType);
            } catch (error) {
                console.warn(`Widgetry: could not sample ${currentType} preview: ${error}`);
                return;
            }
        }
        Promise.resolve(pending).then(() => drawPreview()).catch(error => {
            console.warn(`Widgetry: could not refresh ${currentType} preview: ${error}`);
        });
    };
    const showType = type => {
        if (typeof type !== 'string' || !Object.hasOwn(WIDGET_TYPES, type))
            return null;
        currentType = type;
        dialog.currentType = type;
        const [name, description] = WIDGET_TYPES[type];
        nameLabel.set_label(name);
        descriptionLabel.set_label(description);
        const result = drawPreview();
        refreshPreview();
        return result;
    };
    const pick = type => {
        // libadwaita 1.5 ignores a close during the open animation; picking
        // that fast leaves the catalog open (the widget is still added).
        dialog.close();
        onPick(type);
    };
    const addType = type => {
        if (type !== null && type !== undefined &&
            (typeof type !== 'string' || !Object.hasOwn(WIDGET_TYPES, type)))
            return;
        const chosen = type ?? currentType;
        if (chosen !== null && chosen !== undefined)
            pick(chosen);
    };
    // Adw.Dialog is a Gtk.Widget, whose show() means "make visible". Keep
    // that behavior for no-argument calls while exposing show(type) for the
    // gallery's selection API.
    const widgetShow = dialog.show?.bind(dialog);
    dialog.show = type => {
        if (typeof type !== 'string' || !Object.hasOwn(WIDGET_TYPES, type))
            return widgetShow?.();
        return showType(type);
    };
    dialog.add = type => {
        addType(type);
    };
    dialog.redrawPreview = drawPreview;
    dialog.refreshPreview = refreshPreview;

    area.set_draw_func((_area, cr) => {
        if (!currentPreview?.model)
            return;
        cr.save();
        cr.translate(16, 12);
        drawCard(cr, currentPreview.model, currentPreview.widget.width, currentPreview.colors);
        cr.restore();
    });
    addButton.connect('clicked', () => addType());

    const stopRefresh = () => {
        if (releaseSource) {
            releaseSource();
            releaseSource = null;
        } else if (refreshSource) {
            GLib.source_remove(refreshSource);
        }
        refreshSource = 0;
    };
    const startRefresh = () => {
        if (refreshSource || currentType === null || !preview)
            return;
        refreshSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
            refreshPreview();
            return GLib.SOURCE_CONTINUE;
        });
        if (registry && !registry.disposed)
            releaseSource = registry.source(refreshSource);
    };
    dialog.connect('map', startRefresh);
    dialog.connect('unmap', stopRefresh);
    dialog.connect('closed', stopRefresh);

    const makeRow = (type, subtitle = null) => {
        const [name, description, icon] = WIDGET_TYPES[type];
        const row = new Adw.ActionRow({title: name, subtitle: subtitle ?? description, activatable: true,
            use_markup: false});
        row.add_prefix(new Gtk.Image({icon_name: icon}));
        const add = new Gtk.Button({icon_name: 'list-add-symbolic', valign: Gtk.Align.CENTER,
            tooltip_text: `Add ${name}`, has_frame: false});
        add.update_property([Gtk.AccessibleProperty.LABEL], [`Add ${name}`]);
        add.connect('clicked', () => pick(type));
        row.add_suffix(add);
        row.addButton = add;
        row.connect('activated', () => showType(type));
        allRows.push([type, row]);
        return row;
    };
    const picks = suggest(signals ?? gatherSignals(), existing);
    const suggested = new Adw.PreferencesGroup({title: 'Suggested for You'});
    for (const [type, reason] of picks)
        suggested.add(makeRow(type, reason));
    if (picks.length)
        page.add(suggested);
    const groups = [];
    for (const [, label, types] of CATEGORIES) {
        const group = new Adw.PreferencesGroup({title: GLib.markup_escape_text(label, -1)});
        for (const type of types) {
            const row = makeRow(type);
            dialog.rows[type] = row;
            group.add(row);
        }
        page.add(group);
        groups.push([group, types]);
    }
    const empty = new Adw.StatusPage({icon_name: 'edit-find-symbolic', title: 'No Widgets Found',
        description: 'Try another word, such as weather, music or disk.', visible: false, vexpand: true});
    dialog.search = query => {
        const found = new Set(search(query));
        for (const [type, row] of allRows)
            row.visible = found.has(type);
        suggested.visible = !query.trim() && picks.length > 0;
        for (const [group, types] of groups)
            group.visible = types.some(type => found.has(type));
        page.visible = found.size > 0;
        empty.visible = found.size === 0;
        return [...found];
    };
    entry.connect('search-changed', () => dialog.search(entry.get_text()));
    entry.connect('activate', () => {
        const found = search(entry.get_text());
        if (found.length && entry.get_text().trim())
            pick(found[0]);
    });

    const list = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, hexpand: true});
    list.append(page);
    list.append(empty);
    const side = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 12,
        width_request: 332, margin_top: 18, margin_bottom: 18, margin_start: 16, margin_end: 16});
    // A many-core card can be much taller than the dialog. Let the preview
    // scroll instead of pushing the Add Widget button off-screen.
    const previewScroll = new Gtk.ScrolledWindow({
        hscrollbar_policy: Gtk.PolicyType.NEVER,
        vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
        min_content_width: 300,
        max_content_height: 420,
        propagate_natural_height: true,
    });
    previewScroll.set_child(area);
    side.append(previewScroll);
    side.append(nameLabel);
    side.append(descriptionLabel);
    side.append(new Gtk.Box({vexpand: true}));
    side.append(addButton);
    const box = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL});
    box.append(list);
    box.append(new Gtk.Separator({orientation: Gtk.Orientation.VERTICAL}));
    box.append(side);
    view.set_content(box);
    dialog.set_child(view);
    dialog.set_focus(entry);
    showType(picks[0]?.[0] ?? CATEGORIES[0][2][0]);
    return dialog;
}

function confirm(heading, body, action, label, destructive, onConfirm) {
    const dialog = new Adw.AlertDialog({heading, body});
    dialog.add_response('cancel', 'Cancel');
    dialog.add_response(action, label);
    dialog.set_response_appearance(action,
        destructive ? Adw.ResponseAppearance.DESTRUCTIVE : Adw.ResponseAppearance.SUGGESTED);
    dialog.set_default_response('cancel');
    dialog.set_close_response('cancel');
    dialog.connect('response', (_dialog, response) => {
        if (response === action)
            onConfirm();
    });
    return dialog;
}

export function confirmRemove(title, onRemove) {
    return confirm(`Remove ${title}?`, 'The widget disappears from your desktop.', 'remove', 'Remove',
        true, onRemove);
}

export function confirmPreset(name, onApply) {
    return confirm(`Apply the ${name} preset?`,
        'This replaces the current widget layout. Your appearance settings stay the same.',
        'apply', 'Apply Preset', false, onApply);
}

export function confirmEnableAll(onEnable) {
    return confirm('Turn on extensions?',
        'All extensions are turned off. Turning them on starts every extension you enabled, including Widgetry.',
        'enable', 'Turn On', false, onEnable);
}

// Importing a whole layout: add its widgets to this one, or replace the
// layout and appearance (the Python editor's Import Layout dialog).
export function confirmImportLayout(count, onChoose) {
    const dialog = new Adw.AlertDialog({
        heading: 'Import Layout',
        body: `The file has ${count} widget(s). Add them to this layout, ` +
            'or replace this layout and its appearance?',
    });
    dialog.add_response('cancel', 'Cancel');
    dialog.add_response('replace', 'Replace');
    dialog.add_response('add', 'Add Widgets');
    dialog.set_response_appearance('replace', Adw.ResponseAppearance.DESTRUCTIVE);
    dialog.set_response_appearance('add', Adw.ResponseAppearance.SUGGESTED);
    dialog.set_default_response('add');
    dialog.set_close_response('cancel');
    dialog.connect('response', (_dialog, response) => {
        if (response === 'add' || response === 'replace')
            onChoose(response);
    });
    return dialog;
}
