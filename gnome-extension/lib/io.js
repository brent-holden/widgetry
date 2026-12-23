// File and text helpers shared by the extension modules.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

let decoder = null;

// Created on first use: modules must not construct objects at import time.
export function decodeText(bytes) {
    decoder ??= new TextDecoder();
    return decoder.decode(bytes);
}

export function readText(path) {
    try {
        const [ok, contents] = GLib.file_get_contents(path);
        return ok ? decodeText(contents) : null;
    } catch (_error) {
        return null;
    }
}

export function listDirectory(path) {
    const names = [];
    let enumerator = null;
    try {
        const directory = Gio.File.new_for_path(path);
        enumerator = directory.enumerate_children(
            'standard::name,standard::type',
            Gio.FileQueryInfoFlags.NONE,
            null
        );
        let info;
        while ((info = enumerator.next_file(null)) !== null)
            names.push(info.get_name());
    } catch (_error) {
        return [];
    } finally {
        if (enumerator)
            enumerator.close(null);
    }
    return names.sort();
}
