// Shared helpers for tests/js (not a test file).
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export function sleep(ms) {
    return new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}

// Lets pending promise callbacks run.
export function settle() {
    return sleep(20);
}

export function marker() {
    return `${1000 + Math.floor(Math.random() * 8000)}.${Math.floor(Math.random() * 1e6)}`;
}

// PIDs whose command line contains `needle` (local processes only).
export function processesMatching(needle) {
    const found = [];
    const enumerator = Gio.File.new_for_path('/proc').enumerate_children(
        'standard::name', Gio.FileQueryInfoFlags.NONE, null);
    let info;
    while ((info = enumerator.next_file(null)) !== null) {
        const name = info.get_name();
        if (!/^\d+$/.test(name))
            continue;
        try {
            const [, bytes] = GLib.file_get_contents(`/proc/${name}/cmdline`);
            if (new TextDecoder().decode(bytes).includes(needle))
                found.push(Number(name));
        } catch (_error) {
            // The process exited while we looked.
        }
    }
    enumerator.close(null);
    return found;
}

// A controllable stand-in for runCommand that records every call.
export class FakeRunner {
    constructor(respond = () => [0, '']) {
        this.calls = [];
        this.pending = [];
        this._respond = respond;
    }

    run(argv) {
        this.calls.push(argv);
        const answer = this._respond(argv, this.calls.length);
        if (answer !== 'pending')
            return Promise.resolve(answer);
        return new Promise(resolve => this.pending.push(resolve));
    }
}

// Runs body with an environment variable set (value) or unset (null).
export async function withEnv(name, value, body) {
    const saved = GLib.getenv(name);
    if (value === null)
        GLib.unsetenv(name);
    else
        GLib.setenv(name, value, true);
    try {
        return await body();
    } finally {
        if (saved === null)
            GLib.unsetenv(name);
        else
            GLib.setenv(name, saved, true);
    }
}
