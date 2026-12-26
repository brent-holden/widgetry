// Finds the installed GNOME Shell extension and loads its shared library.
//
// The CLI is installed separately from the extension (the EGO zip contains no
// CLI), so commands that need the configuration load lib/store.js from the
// active extension. A LIB_API mismatch is a hard error: the CLI must never
// guess at a library it does not understand.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const EXTENSION_UUID = 'widgetry@brent-holden.github.io';
export const REQUIRED_LIB_API = 1;

export class ExtensionError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ExtensionError';
    }
}

function existingDirectory(path) {
    return Boolean(path) && GLib.file_test(path, GLib.FileTest.IS_DIR);
}

function hasStore(path) {
    return existingDirectory(path) &&
        GLib.file_test(GLib.build_filenamev([path, 'lib', 'store.js']), GLib.FileTest.IS_REGULAR);
}

function normalise(path) {
    return GLib.canonicalize_filename(path, null);
}

// Candidate extension directories, in the order GNOME Shell itself uses:
// WIDGETRY_EXTENSION_DIR, checkout sibling, XDG_DATA_HOME, XDG_DATA_DIRS,
// /usr/share.
export function extensionDirs() {
    const dirs = [];
    const override = GLib.getenv('WIDGETRY_EXTENSION_DIR');
    if (override)
        dirs.push(normalise(override));
    const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
    dirs.push(normalise(GLib.build_filenamev([here, '..', 'gnome-extension'])));
    const dataHome = GLib.getenv('XDG_DATA_HOME') ||
        GLib.build_filenamev([GLib.get_home_dir(), '.local', 'share']);
    dirs.push(normalise(GLib.build_filenamev([
        dataHome, 'gnome-shell', 'extensions', EXTENSION_UUID,
    ])));
    const dataDirs = GLib.getenv('XDG_DATA_DIRS') || '/usr/local/share:/usr/share';
    for (const entry of dataDirs.split(':')) {
        if (entry)
            dirs.push(normalise(GLib.build_filenamev([
                entry, 'gnome-shell', 'extensions', EXTENSION_UUID,
            ])));
    }
    dirs.push(normalise(GLib.build_filenamev([
        '/usr', 'share', 'gnome-shell', 'extensions', EXTENSION_UUID,
    ])));
    return [...new Set(dirs)];
}

export function findExtension() {
    // An explicit override is authoritative: a broken override must not
    // silently fall back to a different extension than the one requested.
    const override = GLib.getenv('WIDGETRY_EXTENSION_DIR');
    if (override) {
        const dir = normalise(override);
        return hasStore(dir) ? dir : null;
    }
    for (const dir of extensionDirs()) {
        if (hasStore(dir))
            return dir;
    }
    return null;
}

function moduleUri(path) {
    return Gio.File.new_for_path(path).get_uri();
}

// The CLI parser needs Python's numeric grammar before it knows whether an
// extension command will run. Load just the shared text helpers when an
// extension is available; --version/path/help must still work without one.
export async function loadPythonHelpers() {
    const dir = findExtension();
    if (!dir)
        return null;
    try {
        return await import(moduleUri(GLib.build_filenamev([dir, 'lib', 'python.js'])));
    } catch (_error) {
        return null;
    }
}

export async function loadLibrary() {
    const dir = findExtension();
    if (!dir) {
        const searched = extensionDirs().join(', ');
        throw new ExtensionError(
            `could not find the Widgetry extension library (looked in: ${searched})`);
    }
    let store;
    try {
        store = await import(moduleUri(GLib.build_filenamev([dir, 'lib', 'store.js'])));
    } catch (error) {
        throw new ExtensionError(`could not load ${dir}/lib/store.js: ${error.message}`);
    }
    if (store.LIB_API !== REQUIRED_LIB_API) {
        throw new ExtensionError(
            `${dir}/lib/store.js provides LIB_API ${store.LIB_API ?? 'unknown'}; ` +
            `this CLI requires LIB_API ${REQUIRED_LIB_API}`);
    }
    let config;
    try {
        config = await import(moduleUri(GLib.build_filenamev([dir, 'lib', 'config.js'])));
    } catch (error) {
        throw new ExtensionError(`could not load ${dir}/lib/config.js: ${error.message}`);
    }
    let python;
    try {
        python = await import(moduleUri(GLib.build_filenamev([dir, 'lib', 'python.js'])));
    } catch (error) {
        throw new ExtensionError(`could not load ${dir}/lib/python.js: ${error.message}`);
    }
    return {dir, store, config, python};
}