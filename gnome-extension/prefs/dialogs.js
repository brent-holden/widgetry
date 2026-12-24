// Dialogs: the widget catalog, and confirmations for removing a widget,
// applying a preset and turning extensions back on. libadwaita 1.5 API.

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {CATEGORIES, PHOTO_SUFFIXES, search, signalsFrom, suggest} from '../lib/gallery.js';
import {WIDGET_TYPES} from '../lib/optionspec.js';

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
export function addWidgetDialog(onPick, existing = [], signals = null) {
    const dialog = new Adw.Dialog({title: 'Add Widget', content_width: 480, content_height: 640});
    const view = new Adw.ToolbarView();
    const header = new Adw.HeaderBar();
    const entry = new Gtk.SearchEntry({placeholder_text: 'Search widgets', hexpand: true});
    entry.update_property([Gtk.AccessibleProperty.LABEL], ['Search widgets']);
    header.set_title_widget(entry);
    view.add_top_bar(header);
    const page = new Adw.PreferencesPage();
    dialog.rows = {};
    const allRows = [];
    const pick = type => {
        // libadwaita 1.5 ignores a close during the open animation; picking
        // that fast leaves the catalog open (the widget is still added).
        dialog.close();
        onPick(type);
    };
    const makeRow = (type, subtitle = null) => {
        const [name, description, icon] = WIDGET_TYPES[type];
        const row = new Adw.ActionRow({title: name, subtitle: subtitle ?? description, activatable: true,
            use_markup: false});
        row.add_prefix(new Gtk.Image({icon_name: icon}));
        row.add_suffix(new Gtk.Image({icon_name: 'list-add-symbolic'}));
        row.connect('activated', () => pick(type));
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
    const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
    box.append(page);
    box.append(empty);
    view.set_content(box);
    dialog.set_child(view);
    dialog.set_focus(entry);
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
