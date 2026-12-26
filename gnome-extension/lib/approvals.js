// Per-user Command approvals. The file and HMAC scheme match
// widgetry/approvals.py: config.json can be written by any editor, so it must
// never be able to approve a command on its own.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

function stateDir() {
    return GLib.build_filenamev([GLib.get_user_state_dir(), 'widgetry']);
}

function keyPath() {
    return GLib.build_filenamev([stateDir(), 'approval-key']);
}

function approvalsPath() {
    return GLib.build_filenamev([stateDir(), 'approvals.json']);
}

function writePrivate(path, bytes) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700);
    const file = Gio.File.new_for_path(path);
    file.replace_contents(bytes, null, false, Gio.FileCreateFlags.PRIVATE, null);
}

function readKey(create = false) {
    try {
        const [ok, bytes] = GLib.file_get_contents(keyPath());
        if (ok && bytes.length >= 32)
            return bytes;
    } catch (_error) {
        // Missing or unreadable: only an interactive editor creates it.
    }
    if (!create)
        return null;
    let key;
    try {
        const stream = Gio.File.new_for_path('/dev/urandom').read(null);
        key = stream.read_bytes(32, null).toArray();
        stream.close(null);
    } catch (_error) {
        key = Uint8Array.from({length: 32}, () => GLib.random_int_range(0, 256));
    }
    try {
        writePrivate(keyPath(), key);
    } catch (_error) {
        return null;
    }
    return key;
}

function tokenFor(id, argv, key) {
    const message = new TextEncoder().encode([id, ...argv].join('\n'));
    return GLib.compute_hmac_for_data(GLib.ChecksumType.SHA256, key, message);
}

function load() {
    try {
        const [ok, bytes] = GLib.file_get_contents(approvalsPath());
        if (!ok)
            return {version: 1, approvals: {}};
        const data = JSON.parse(new TextDecoder().decode(bytes));
        return data && typeof data.approvals === 'object'
            ? data : {version: 1, approvals: {}};
    } catch (_error) {
        return {version: 1, approvals: {}};
    }
}

// A plugin command approval is namespaced: widget ids cannot contain ':'.
export function pluginApprovalId(id) {
    return `plugin:${id}`;
}

export function isApproved(id, argv) {
    const key = readKey(false);
    if (!key)
        return false;
    const entry = load().approvals[tokenFor(id, argv, key)];
    return Boolean(entry && entry.id === id &&
        JSON.stringify(entry.argv) === JSON.stringify(argv));
}

export function approve(id, argv) {
    const key = readKey(true);
    if (!key)
        return false;
    const data = load();
    data.approvals[tokenFor(id, argv, key)] = {
        id, argv: [...argv], approved_at: Math.floor(GLib.get_real_time() / 1e6),
    };
    try {
        writePrivate(approvalsPath(), new TextEncoder().encode(`${JSON.stringify(data)}\n`));
        return true;
    } catch (_error) {
        return false;
    }
}

export function revoke(id) {
    const data = load();
    for (const [token, entry] of Object.entries(data.approvals)) {
        if (entry?.id === id)
            delete data.approvals[token];
    }
    try {
        writePrivate(approvalsPath(), new TextEncoder().encode(`${JSON.stringify(data)}\n`));
    } catch (_error) {
        // Nothing to revoke.
    }
}