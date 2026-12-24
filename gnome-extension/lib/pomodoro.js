// Focus timers for the Pomodoro widget.
//
// The desktop owns the timers: card buttons call act(), and check() (once a
// second) ends sessions that ran out. Every change is published to
// $XDG_RUNTIME_DIR/widgetry/pomodoro.json (private, gone at logout) so a
// restarted Shell resumes, and the editor preview (readOnly) shows the same
// timer. The view model is livecards.js `pomodoro`.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {LatestWriter, ensurePrivateDir, readTextAsync} from './io.js';
import {pomodoroDurations} from './livecards.js';

const PHASES = ['work', 'short', 'long'];
const MAX_BYTES = 65536;

export function pomodoroPath() {
    return GLib.build_filenamev([GLib.get_user_runtime_dir(), 'widgetry', 'pomodoro.json']);
}

export function freshState() {
    return {phase: 'work', running: false, ends_at: null, remaining: null, round: 1};
}

// A usable state from untrusted JSON, or null.
export function cleanState(raw) {
    if (!raw || typeof raw !== 'object' || !PHASES.includes(raw.phase))
        return null;
    const number = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
    const running = raw.running === true && number(raw.ends_at) !== null;
    return {
        phase: raw.phase, running,
        ends_at: running ? number(raw.ends_at) : null,
        remaining: running ? null : number(raw.remaining),
        round: Math.max(1, Math.min(12, Math.trunc(number(raw.round) ?? 1))),
    };
}

// The session after `state`'s, waiting to be started.
export function nextPhase(state, options) {
    const durations = pomodoroDurations(options);
    let phase = 'work';
    let round = state.round;
    if (state.phase === 'work')
        phase = state.round >= options.rounds ? 'long' : 'short';
    else
        round = state.phase === 'long' ? 1 : state.round + 1;
    return {phase, running: false, ends_at: null, remaining: durations[phase], round};
}

// A button press: 'toggle' (start or pause), 'skip' or 'reset'.
export function applyAction(state, action, options, now) {
    const durations = pomodoroDurations(options);
    const current = state ?? freshState();
    switch (action) {
    case 'toggle':
        if (current.running) {
            return {
                ...current, running: false, ends_at: null,
                remaining: Math.max(0, current.ends_at - now),
            };
        }
        return {
            ...current, running: true, remaining: null,
            ends_at: now + Math.min(current.remaining ?? durations[current.phase], durations[current.phase]),
        };
    case 'skip':
        return nextPhase(current, options);
    case 'reset':
        return freshState();
    default:
        return current;
    }
}

export const expired = (state, now) => Boolean(state?.running && now >= state.ends_at);

const MESSAGES = {
    work: ['Focus session done', 'Time for a break.'],
    short: ['Break over', 'Ready for the next focus session?'],
    long: ['Long break over', 'Ready to start a new set?'],
};

export class PomodoroTimers {
    // onChange() runs after any change (including one read from the file).
    // onExpire(widget, title, body) runs when a running session ends.
    constructor({onChange = () => {}, onExpire = () => {}, readOnly = false, path = pomodoroPath()} = {}) {
        this._onChange = onChange;
        this._onExpire = onExpire;
        this._readOnly = readOnly;
        this._path = path;
        this._states = new Map();
        this._cancellable = new Gio.Cancellable();
        this._writer = new LatestWriter();
        this._monitor = null;
        this._monitorId = 0;
        if (readOnly) {
            try {
                this._monitor = Gio.File.new_for_path(path).monitor_file(Gio.FileMonitorFlags.NONE,
                    this._cancellable);
                this._monitorId = this._monitor.connect('changed', () => this._load());
            } catch (_error) {
                this._monitor = null;
            }
        }
        this._load();
    }

    _load() {
        readTextAsync(this._path, this._cancellable).then(text => {
            if (this._cancellable.is_cancelled() || text === null || text.length > MAX_BYTES)
                return;
            let data;
            try {
                data = JSON.parse(text);
            } catch (_error) {
                return;
            }
            const timers = data?.timers && typeof data.timers === 'object' ? data.timers : {};
            // The desktop only restores timers it has not touched since starting.
            for (const [id, raw] of Object.entries(timers)) {
                const state = cleanState(raw);
                if (state && (this._readOnly || !this._states.has(id)))
                    this._states.set(id, state);
            }
            if (this._readOnly) {
                for (const id of [...this._states.keys()]) {
                    if (!(id in timers))
                        this._states.delete(id);
                }
            }
            this._onChange?.();
        });
    }

    _save() {
        if (this._readOnly)
            return;
        const text = JSON.stringify({version: 1, timers: Object.fromEntries(this._states)});
        const directory = GLib.path_get_dirname(this._path);
        // Saves queue in order, so an older state never lands after a newer one.
        this._dirReady ??= ensurePrivateDir(directory, this._cancellable);
        this._dirReady.then(() => this._writer.write(this._path, text, this._cancellable))
            .catch(error => {
                this._dirReady = null; // try the directory again next time
                if (!this._cancellable.is_cancelled())
                    console.warn(`Widgetry: could not save the focus timers: ${error}`);
            });
    }

    state(id) {
        return this._states.get(id) ?? null;
    }

    act(widget, action, now = GLib.get_real_time() / 1e6) {
        if (this._readOnly)
            return;
        this._states.set(widget.id, applyAction(this.state(widget.id), action, widget.options, now));
        this._save();
        this._onChange?.();
    }

    // Ends sessions that ran out; forgets timers of removed widgets.
    check(widgets, now = GLib.get_real_time() / 1e6) {
        if (this._readOnly)
            return;
        let changed = false;
        const ids = new Set();
        for (const widget of widgets) {
            if (widget.type !== 'pomodoro')
                continue;
            ids.add(widget.id);
            const state = this.state(widget.id);
            if (!expired(state, now))
                continue;
            this._states.set(widget.id, nextPhase(state, widget.options));
            changed = true;
            if (widget.options.notify)
                this._onExpire?.(widget, ...MESSAGES[state.phase]);
        }
        for (const id of [...this._states.keys()]) {
            if (!ids.has(id)) {
                this._states.delete(id);
                changed = true;
            }
        }
        if (changed) {
            this._save();
            this._onChange?.();
        }
    }

    destroy() {
        this._cancellable.cancel();
        if (this._monitor) {
            this._monitor.disconnect(this._monitorId);
            this._monitor.cancel();
        }
        this._monitor = null;
        this._onChange = null;
        this._onExpire = null;
    }
}
