// Reads the calendar copy the extension publishes (shell/calendar.js) at
// $XDG_RUNTIME_DIR/widgetry/calendar.json, for the preferences preview, which
// cannot see GNOME Shell's event list. Asynchronous and monitored.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {readTextAsync} from './io.js';

const MAX_BYTES = 1024 * 1024;

export function calendarCopyPath() {
    return GLib.build_filenamev([GLib.get_user_runtime_dir(), 'widgetry', 'calendar.json']);
}

// The copy's JSON text as {hasCalendars, events}, or null if unusable.
export function parseCalendarCopy(text) {
    if (text === null || text.length > MAX_BYTES)
        return null;
    let data;
    try {
        data = JSON.parse(text);
    } catch (_error) {
        return null;
    }
    if (!data || !Array.isArray(data.events))
        return null;
    const events = [];
    for (const event of data.events.slice(0, 200)) {
        const start = Number(event?.start);
        const end = Number(event?.end);
        if (event && Number.isFinite(start) && Number.isFinite(end))
            events.push({summary: String(event.summary ?? '').slice(0, 200), start, end});
    }
    return {hasCalendars: data.has_calendars !== false, events};
}

export class CalendarCopy {
    // The calendar card shows this until the desktop has published a copy.
    missingHint = 'Events appear after the desktop shows this calendar';

    constructor(onChanged, path = calendarCopyPath()) {
        this._onChanged = onChanged;
        this._path = path;
        this._data = null;
        this._cancellable = new Gio.Cancellable();
        this._monitor = null;
        this._monitorId = 0;
        try {
            this._monitor = Gio.File.new_for_path(path).monitor_file(Gio.FileMonitorFlags.NONE,
                this._cancellable);
            this._monitorId = this._monitor.connect('changed', () => this._load());
        } catch (_error) {
            this._monitor = null;
        }
        this._load();
    }

    _load() {
        readTextAsync(this._path, this._cancellable).then(text => {
            if (this._cancellable.is_cancelled())
                return;
            this._data = parseCalendarCopy(text);
            this._onChanged?.();
        });
    }

    data() {
        return this._data;
    }

    destroy() {
        this._cancellable.cancel();
        if (this._monitor) {
            this._monitor.disconnect(this._monitorId);
            this._monitor.cancel();
        }
        this._monitor = null;
        this._onChanged = null;
    }
}
