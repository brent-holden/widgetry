// Finds the installed GNOME Shell extension and loads its shared library.
//
// The CLI is installed separately from the extension (the EGO zip contains no
// CLI), so commands that need the configuration load lib/store.js from the
// active extension. A LIB_API mismatch is a hard error: the CLI must never
// guess at a library it does not understand.
//
// This module also owns the Shell-facing launcher support ported from
// widgetry/shell.py: extension discovery, the bundled-extension installer,
// Flatpak detection, the org.gnome.shell login queue, and the Shell D-Bus
// calls used by `widgetry gui`.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const EXTENSION_UUID = 'widgetry@brent-holden.github.io';
export const REQUIRED_LIB_API = 1;

export const SHELL_NAME = 'org.gnome.Shell';
export const SHELL_PATH = '/org/gnome/Shell';
export const SHELL_IFACE = 'org.gnome.Shell.Extensions';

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

// -- Extension discovery -----------------------------------------------------

// The directories GNOME Shell searches, user first. This mirrors
// widgetry/shell.py::extension_dirs().
export function extensionDirs() {
    const dataHome = GLib.getenv('XDG_DATA_HOME') ||
        GLib.build_filenamev([GLib.get_home_dir(), '.local', 'share']);
    const dataDirs = GLib.getenv('XDG_DATA_DIRS') || '/usr/local/share:/usr/share';
    const roots = [dataHome, ...dataDirs.split(':').filter(Boolean)];
    return [...new Set(roots.map(root => normalise(GLib.build_filenamev([
        root, 'gnome-shell', 'extensions', EXTENSION_UUID,
    ]))))];
}

// CLI-only candidates in front of GNOME's order: an explicit override and the
// checkout sibling. Used to load lib/, not to decide where to install.
export function discoveryDirs() {
    const dirs = [];
    const override = GLib.getenv('WIDGETRY_EXTENSION_DIR');
    if (override)
        dirs.push(normalise(override));
    const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
    dirs.push(normalise(GLib.build_filenamev([here, '..', 'gnome-extension'])));
    dirs.push(...extensionDirs());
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
    for (const dir of discoveryDirs()) {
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
        const searched = discoveryDirs().join(', ');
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

// -- Bundled extension installation -----------------------------------------

export function userExtensionDir() {
    return extensionDirs()[0];
}

export function installedPath() {
    for (const path of extensionDirs()) {
        if (GLib.file_test(GLib.build_filenamev([path, 'metadata.json']),
            GLib.FileTest.IS_REGULAR))
            return path;
    }
    return null;
}

// The extension shipped inside a Flatpak (or an explicit test fixture).
export function bundledExtensionPath() {
    const override = GLib.getenv('WIDGETRY_BUNDLED_EXTENSION');
    if (override)
        return normalise(override);
    const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
    const candidate = normalise(GLib.build_filenamev([here, '..', 'extension']));
    return GLib.file_test(GLib.build_filenamev([candidate, 'metadata.json']),
        GLib.FileTest.IS_REGULAR) ? candidate : null;
}

export function extensionVersion(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(
            GLib.build_filenamev([path, 'metadata.json']));
        if (!ok)
            return 0;
        const metadata = JSON.parse(new TextDecoder().decode(bytes));
        const version = Number.parseInt(metadata.version, 10);
        return Number.isFinite(version) ? version : 0;
    } catch (_error) {
        return 0;
    }
}

function fileType(path) {
    try {
        return Gio.File.new_for_path(path).query_file_type(
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    } catch (_error) {
        return Gio.FileType.UNKNOWN;
    }
}

export function pathExists(path) {
    return GLib.file_test(path, GLib.FileTest.EXISTS) ||
        GLib.file_test(path, GLib.FileTest.IS_SYMLINK);
}

export function removePath(path) {
    const type = fileType(path);
    if (type === Gio.FileType.UNKNOWN && !pathExists(path))
        return;
    const file = Gio.File.new_for_path(path);
    if (type === Gio.FileType.DIRECTORY) {
        const children = file.enumerate_children(
            'standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        let info;
        while ((info = children.next_file(null)) !== null)
            removePath(GLib.build_filenamev([path, info.get_name()]));
        children.close(null);
    }
    file.delete(null);
}

export function copyTree(source, target) {
    const type = fileType(source);
    if (type === Gio.FileType.DIRECTORY) {
        if (GLib.mkdir_with_parents(target, 0o755) !== 0)
            throw new Error(`could not create ${target}`);
        const children = Gio.File.new_for_path(source).enumerate_children(
            'standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        let info;
        while ((info = children.next_file(null)) !== null) {
            const name = info.get_name();
            copyTree(GLib.build_filenamev([source, name]),
                GLib.build_filenamev([target, name]));
        }
        children.close(null);
        return;
    }
    Gio.File.new_for_path(source).copy(
        Gio.File.new_for_path(target),
        Gio.FileCopyFlags.NOFOLLOW_SYMLINKS | Gio.FileCopyFlags.OVERWRITE,
        null, null);
}

export function movePath(source, target) {
    Gio.File.new_for_path(source).move(
        Gio.File.new_for_path(target), Gio.FileCopyFlags.NONE, null, null);
}

export function listDirectory(path) {
    const names = [];
    const children = Gio.File.new_for_path(path).enumerate_children(
        'standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    let info;
    while ((info = children.next_file(null)) !== null)
        names.push(info.get_name());
    children.close(null);
    return names;
}

// A Flatpak extension directory is a bind mount; renaming it fails EBUSY.
export function isMountPoint(path) {
    try {
        const info = Gio.File.new_for_path(path).query_info(
            Gio.FILE_ATTRIBUTE_UNIX_IS_MOUNTPOINT,
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        return info.get_attribute_boolean(Gio.FILE_ATTRIBUTE_UNIX_IS_MOUNTPOINT);
    } catch (_error) {
        return false;
    }
}

function renameFallback(error) {
    return /EBUSY|EXDEV|busy|cross-device/i.test(String(error?.message ?? error));
}

const DEFAULT_IO = {
    copyTree,
    move: movePath,
    remove: removePath,
    exists: pathExists,
    version: extensionVersion,
    list: listDirectory,
    isMountPoint,
};

// Copy a staged tree over an existing directory without renaming the
// directory itself. The target inode survives (required for a bind mount),
// stale files are removed, and a failure restores the previous contents.
function copyOver(staging, target, backup, io) {
    if (io.exists(backup))
        io.remove(backup);
    io.copyTree(target, backup);
    const restore = () => {
        for (const name of io.list(target))
            io.remove(GLib.build_filenamev([target, name]));
        for (const name of io.list(backup))
            io.copyTree(GLib.build_filenamev([backup, name]),
                GLib.build_filenamev([target, name]));
    };
    try {
        for (const name of io.list(target))
            io.remove(GLib.build_filenamev([target, name]));
        for (const name of io.list(staging))
            io.copyTree(GLib.build_filenamev([staging, name]),
                GLib.build_filenamev([target, name]));
    } catch (error) {
        try {
            restore();
        } catch (_restoreError) {
            // Best effort; report the original failure.
        }
        if (io.exists(backup))
            io.remove(backup);
        throw error;
    }
    if (io.exists(backup))
        io.remove(backup);
    if (io.exists(staging))
        io.remove(staging);
}

// Port of widgetry/shell.py::install_extension().
//
// Flatpak grants write access only to our own UUID directory, and that
// directory is a bind mount: renaming it fails EBUSY. Normal directories use
// the rename/swap fast path; a mount point (or EBUSY/EXDEV) uses copy-over,
// which keeps the target directory inode. A newer user-installed extension is
// never replaced by the bundled copy.
export function installBundledExtension({source = bundledExtensionPath(),
    target = userExtensionDir(), io = {}} = {}) {
    const ops = {...DEFAULT_IO, ...io};
    if (!source || !ops.exists(GLib.build_filenamev([source, 'metadata.json'])))
        return {ok: false, installed: false, reason: 'no-bundle',
            message: 'This build does not bundle the desktop extension'};
    let staging = null;
    try {
        const parent = GLib.path_get_dirname(target);
        if (GLib.mkdir_with_parents(parent, 0o755) !== 0)
            throw new Error(`could not create ${parent}`);
        if (ops.exists(target) && ops.version(target) > ops.version(source))
            return {ok: true, installed: false, reason: 'newer',
                message: 'A newer desktop extension is already installed'};
        staging = GLib.build_filenamev([
            parent, `.${GLib.path_get_basename(target)}.new-${GLib.uuid_string_random()}`,
        ]);
        const backup = GLib.build_filenamev([
            parent, `.${GLib.path_get_basename(target)}.old-${GLib.uuid_string_random()}`,
        ]);
        for (const path of [staging, backup]) {
            if (ops.exists(path))
                ops.remove(path);
        }
        ops.copyTree(source, staging);
        if (!ops.exists(target)) {
            ops.move(staging, target);
            return {ok: true, installed: true, path: target, message: target};
        }
        if (ops.isMountPoint(target)) {
            copyOver(staging, target, backup, ops);
            return {ok: true, installed: true, path: target, message: target};
        }
        let movedTarget = false;
        try {
            ops.move(target, backup);
            movedTarget = true;
            ops.move(staging, target);
        } catch (error) {
            if (movedTarget) {
                if (ops.exists(target))
                    ops.remove(target);
                if (ops.exists(backup))
                    ops.move(backup, target);
            }
            if (!renameFallback(error))
                throw error;
            copyOver(staging, target, backup, ops);
        }
        if (movedTarget && ops.exists(backup))
            ops.remove(backup);
        return {ok: true, installed: true, path: target, message: target};
    } catch (error) {
        if (staging !== null) {
            try {
                if (ops.exists(staging))
                    ops.remove(staging);
            } catch (_cleanupError) {
                // Best effort; the original failure is the useful one.
            }
        }
        return {ok: false, installed: false, reason: 'error',
            message: error?.message ?? String(error)};
    }
}

// Short alias matching widgetry/shell.py's function name.
export const installExtension = installBundledExtension;

// -- Flatpak and host settings ----------------------------------------------

export function inFlatpak() {
    const override = GLib.getenv('WIDGETRY_FLATPAK');
    if (override === '1')
        return true;
    if (override === '0')
        return false;
    return GLib.file_test('/.flatpak-info', GLib.FileTest.IS_REGULAR);
}

// The sandbox's org.gnome.shell settings are not the host's, so Flatpak never
// uses them for the login queue or for disable-user-extensions.
export function shellSettings() {
    if (inFlatpak())
        return null;
    const source = Gio.SettingsSchemaSource.get_default();
    if (!source || source.lookup('org.gnome.shell', true) === null)
        return null;
    return new Gio.Settings({schema_id: 'org.gnome.shell'});
}

export function queuedForLogin({settings, flatpak = inFlatpak()} = {}) {
    if (flatpak)
        return false;
    const target = settings === undefined ? shellSettings() : settings;
    return target !== null && target !== undefined &&
        target.get_strv('enabled-extensions').includes(EXTENSION_UUID);
}

export function queueForLogin({settings, flatpak = inFlatpak()} = {}) {
    if (flatpak)
        return false;
    const target = settings === undefined ? shellSettings() : settings;
    if (target === null || target === undefined)
        return false;
    const enabled = target.get_strv('enabled-extensions');
    if (!enabled.includes(EXTENSION_UUID)) {
        enabled.push(EXTENSION_UUID);
        if (!target.set_strv('enabled-extensions', enabled))
            return false;
    }
    const disabled = target.get_strv('disabled-extensions')
        .filter(uuid => uuid !== EXTENSION_UUID);
    target.set_strv('disabled-extensions', disabled);
    Gio.Settings.sync();
    return true;
}

// -- Shell D-Bus -------------------------------------------------------------

export async function callShell(method, parameters, replyType, {
    connection = null, timeout = 2000,
} = {}) {
    const bus = connection ?? Gio.DBus.session;
    if (!bus)
        throw new Error('no session bus');
    const reply = await new Promise((resolve, reject) => {
        bus.call(SHELL_NAME, SHELL_PATH, SHELL_IFACE, method, parameters,
            replyType ? new GLib.VariantType(replyType) : null,
            Gio.DBusCallFlags.NONE, timeout, null, (connection_, result) => {
                try {
                    resolve(connection_.call_finish(result));
                } catch (error) {
                    reject(error);
                }
            });
    });
    return reply.recursiveUnpack();
}

export async function getExtensionInfo(uuid = EXTENSION_UUID, options = {}) {
    const [info] = await callShell('GetExtensionInfo',
        new GLib.Variant('(s)', [uuid]), '(a{sv})', options);
    return info ?? {};
}

export async function enableExtension(uuid = EXTENSION_UUID, options = {}) {
    const [enabled] = await callShell('EnableExtension',
        new GLib.Variant('(s)', [uuid]), '(b)', options);
    return Boolean(enabled);
}

export async function openExtensionPrefs(uuid = EXTENSION_UUID, options = {}) {
    await callShell('OpenExtensionPrefs',
        new GLib.Variant('(ssa{sv})', [uuid, '', {}]), '()', options);
    return true;
}

function gnomeExtensions() {
    return GLib.find_program_in_path('gnome-extensions');
}

// Run a short-lived helper with a hard timeout. GLib.spawn_sync has no
// timeout, and a wedged gnome-extensions must not hang the launcher.
function runCapture(argv, timeoutSeconds) {
    return new Promise(resolve => {
        let child;
        try {
            child = new Gio.Subprocess({
                argv,
                flags: Gio.SubprocessFlags.STDOUT_PIPE |
                    Gio.SubprocessFlags.STDERR_PIPE,
            });
            child.init(null);
        } catch (_error) {
            resolve({ok: false, status: -1, stdout: ''});
            return;
        }
        let settled = false;
        let timer = 0;
        const finish = result => {
            if (settled)
                return;
            settled = true;
            if (timer) {
                GLib.source_remove(timer);
                timer = 0;
            }
            resolve(result);
        };
        child.communicate_utf8_async(null, null, (self, result) => {
            try {
                const [, stdout] = self.communicate_utf8_finish(result);
                finish({ok: true, status: self.get_exit_status(), stdout: stdout ?? ''});
            } catch (_error) {
                finish({ok: false, status: -1, stdout: ''});
            }
        });
        timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            Math.max(1, Math.round(timeoutSeconds * 1000)), () => {
                timer = 0;
                try {
                    child.force_exit();
                } catch (_error) {
                    // already gone
                }
                finish({ok: false, status: -1, stdout: '', timedOut: true});
                return GLib.SOURCE_REMOVE;
            });
    });
}

// Port of widgetry/shell.py::state().
export async function state({connection = null, settings,
    executable = gnomeExtensions(), installed = installedPath(),
    queued = null, infoTimeout = 3} = {}) {
    if (executable !== null) {
        const result = await runCapture(
            [executable, 'info', EXTENSION_UUID], infoTimeout);
        if (result.ok) {
            if (result.status !== 0) {
                if (installed === null)
                    return 'not-installed';
                const waiting = queued ?? queuedForLogin({settings});
                return waiting ? 'queued' : 'pending';
            }
            const output = result.stdout.toUpperCase().replace(/ /g, '');
            if (output.includes('STATE:ACTIVE'))
                return 'active';
            if (output.includes('STATE:ENABLED') || output.includes('ENABLED:YES'))
                return 'enabled';
            return 'disabled';
        }
        // Timeout or spawn failure: fall through to D-Bus like shell.py.
    }
    let info;
    try {
        info = await getExtensionInfo(EXTENSION_UUID, {connection});
    } catch (_error) {
        info = null;
    }
    if (info !== null) {
        if (Object.keys(info).length === 0)
            return installed !== null ? 'pending' : 'not-installed';
        if (info.state === 1)
            return 'active';
        if (info.enabled)
            return 'enabled';
        return 'disabled';
    }
    if (executable === null)
        return installed === null ? 'missing-tool' : 'pending';
    return 'unknown';
}

// Port of widgetry/shell.py::enable().
export async function enable({connection = null, settings,
    executable = gnomeExtensions(), installed = installedPath(),
    enableTimeout = 5} = {}) {
    if (executable !== null) {
        const result = await runCapture(
            [executable, 'enable', EXTENSION_UUID], enableTimeout);
        if (result.ok && result.status === 0)
            return 'enabled';
    }
    try {
        await getExtensionInfo(EXTENSION_UUID, {connection});
        if (await enableExtension(EXTENSION_UUID, {connection}))
            return 'enabled';
    } catch (_error) {
        // Fall back to the login queue.
    }
    if (inFlatpak())
        return installed !== null ? 'pending' : 'failed';
    return queueForLogin({settings}) ? 'queued' : 'failed';
}