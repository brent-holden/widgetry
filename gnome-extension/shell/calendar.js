// Events from GNOME Shell's own calendar menu.
//
// GNOME Shell already keeps the events shown in its calendar menu. Reading
// that list (rather than calling the calendar server ourselves) avoids
// changing the server's single shared date range under the Shell.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export class ShellCalendar {
    constructor(onChanged) {
        this._onChanged = onChanged;
        this._source = null;
        this._changedId = 0;
        this._publishedText = null;
    }

    destroy() {
        if (this._source && this._changedId)
            this._source.disconnect(this._changedId);
        this._source = null;
        this._changedId = 0;
        this._onChanged = null;
    }

    _watch() {
        let source = null;
        try {
            source = Main.panel.statusArea.dateMenu?._eventSource ?? null;
        } catch (_error) {
            source = null;
        }
        if (!source || typeof source.getEvents !== 'function')
            return null;
        if (source !== this._source) {
            if (this._source && this._changedId)
                this._source.disconnect(this._changedId);
            this._source = source;
            this._changedId = source.connect('changed', () => this._onChanged?.());
        }
        return source;
    }

    // {hasCalendars, events: [{summary, start, end}]} or null.
    data(widget) {
        const source = this._watch();
        if (!source)
            return null;
        const now = new Date();
        const begin = new Date(now.getFullYear(), now.getMonth(), 1);
        const horizon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + widget.options.days + 1);
        const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1);
        const until = horizon > monthEnd ? horizon : monthEnd;
        let events = [];
        try {
            events = source.getEvents(begin, until).map(event => ({
                summary: String(event.summary || ''),
                start: event.date.getTime() / 1000,
                end: event.end.getTime() / 1000,
            }));
        } catch (_error) {
            events = [];
        }
        const data = {hasCalendars: source.hasCalendars !== false, events};
        this._publish(data);
        return data;
    }

    // The editor cannot see the Shell's events; share a private copy (0600).
    _publish(data) {
        const text = JSON.stringify({has_calendars: data.hasCalendars, events: data.events});
        if (text === this._publishedText)
            return;
        this._publishedText = text;
        try {
            const directory = GLib.build_filenamev([GLib.get_user_cache_dir(), 'widgetry']);
            GLib.mkdir_with_parents(directory, 0o700);
            const file = Gio.File.new_for_path(GLib.build_filenamev([directory, 'calendar.json']));
            file.replace_contents(new TextEncoder().encode(text), null, false,
                Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        } catch (_error) {
            // The preview copy is optional.
        }
    }
}
