// Widgetry desktop renderer.
//
// GNOME/Wayland does not let regular application windows place themselves on
// the desktop. This extension therefore draws the configured widgets in the
// background actor, below normal windows. Configuration lives in the
// extension's Settings (prefs.js); shell/desktop.js only reads it.

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {Desktop} from './shell/desktop.js';

export default class WidgetryExtension extends Extension {
    enable() {
        this._desktop = new Desktop();
    }

    disable() {
        this._desktop?.destroy();
        this._desktop = null;
    }
}
