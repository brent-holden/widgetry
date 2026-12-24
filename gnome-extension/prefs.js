// Widgetry's preferences: a shim around prefs/editor.js. GNOME 46 does not
// await fillPreferencesWindow and needs pages added before it returns, so
// buildPreferences adds them synchronously and this returns undefined.

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {buildPreferences} from './prefs/editor.js';

export default class WidgetryPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        this._editor = buildPreferences(window, {uuid: this.uuid, path: this.path});
    }
}
