// Tokens and passwords for online widgets (the file and rules of
// widgetry/credentials.py). Secrets live in
// ~/.local/state/widgetry/credentials.json (mode 0600), keyed by widget id,
// and are bound to the address they were entered for: when a widget's URL or
// server changes, the secret is withheld rather than sent to the new host.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

function path() {
    return GLib.build_filenamev([GLib.get_user_state_dir(), 'widgetry', 'credentials.json']);
}

function load() {
    try {
        const [ok, bytes] = GLib.file_get_contents(path());
        if (ok) {
            const data = JSON.parse(new TextDecoder().decode(bytes));
            if (data && typeof data.widgets === 'object' && !Array.isArray(data.widgets))
                return data;
        }
    } catch (_error) {
        // Missing or unreadable: no secrets.
    }
    return {version: 1, widgets: {}};
}

function save(data) {
    const file = path();
    GLib.mkdir_with_parents(GLib.path_get_dirname(file), 0o700);
    const keys = value => (value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, keys(value[key])])) : value);
    Gio.File.new_for_path(file).replace_contents(
        new TextEncoder().encode(`${JSON.stringify(keys(data))}\n`),
        null, false, Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
}

// Cards ask for secrets on every refresh; keep the parsed file for a few
// seconds so GNOME Shell isn't reading it on each frame.
const CACHE_SECONDS = 5;
let cached = null;
let cachedAt = 0;

function loadCached() {
    const now = GLib.get_monotonic_time() / 1e6;
    if (!cached || now - cachedAt > CACHE_SECONDS) {
        cached = load();
        cachedAt = now;
    }
    return cached;
}

export function getSecret(id, name, bound = '') {
    const entry = loadCached().widgets[id]?.[name];
    if (!entry || typeof entry.value !== 'string' || (entry.bound ?? '') !== bound)
        return null;
    return entry.value || null;
}

export function hasSecret(id, name, bound = '') {
    return getSecret(id, name, bound) !== null;
}

export function putSecret(id, name, value, bound = '') {
    cached = null;
    const data = load();
    data.widgets[id] ??= {};
    if (value) {
        data.widgets[id][name] = {value, bound};
    } else {
        delete data.widgets[id][name];
        if (!Object.keys(data.widgets[id]).length)
            delete data.widgets[id];
    }
    try {
        save(data);
        return true;
    } catch (_error) {
        return false;
    }
}

export function forgetSecrets(id) {
    cached = null;
    const data = load();
    if (!(id in data.widgets))
        return;
    delete data.widgets[id];
    try {
        save(data);
    } catch (_error) {
        // Nothing to forget.
    }
}
