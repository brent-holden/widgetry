// Dialogs: the widget catalog, and confirmations for removing a widget,
// applying a preset and turning extensions back on. libadwaita 1.5 API.

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk?version=4.0';

import {WIDGET_TYPES} from '../lib/optionspec.js';

// The catalog of the 23 widget types; onPick(type) adds one.
export function addWidgetDialog(onPick) {
    const dialog = new Adw.Dialog({title: 'Add Widget', content_width: 460, content_height: 600});
    const view = new Adw.ToolbarView();
    view.add_top_bar(new Adw.HeaderBar());
    const page = new Adw.PreferencesPage();
    const list = new Adw.PreferencesGroup();
    dialog.rows = {};
    for (const [type, [name, description, icon]] of Object.entries(WIDGET_TYPES)) {
        const row = new Adw.ActionRow({title: name, subtitle: description, activatable: true, use_markup: false});
        row.add_prefix(new Gtk.Image({icon_name: icon}));
        row.connect('activated', () => {
            // libadwaita 1.5 ignores a close during the open animation; picking
            // that fast leaves the catalog open (the widget is still added).
            dialog.close();
            onPick(type);
        });
        dialog.rows[type] = row;
        list.add(row);
    }
    page.add(list);
    view.set_content(page);
    dialog.set_child(view);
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
