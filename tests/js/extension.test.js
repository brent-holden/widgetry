// D1b3: bundled-extension installation and Shell login-queue support.
//
// Ports the behavioural coverage of test_flatpak.py's install test and the
// extension-directory/queue pieces of test_packaging.py. Everything runs in
// private temporary directories; no real GNOME session is touched.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    EXTENSION_UUID, bundledExtensionPath, copyTree, enable, extensionDirs,
    extensionVersion, inFlatpak, installBundledExtension, installedPath,
    isMountPoint, listDirectory, movePath, pathExists, queueForLogin,
    queuedForLogin, removePath, state, userExtensionDir,
} from '../../cli/extension.js';
import {assert, assertEqual, describe, it} from './harness.js';
import {withEnv} from './helpers.js';

function removeTree(path) {
    const file = Gio.File.new_for_path(path);
    let type;
    try {
        type = file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    } catch (_error) {
        return;
    }
    if (type === Gio.FileType.DIRECTORY) {
        const children = file.enumerate_children(
            'standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        let info;
        while ((info = children.next_file(null)) !== null)
            removeTree(`${path}/${info.get_name()}`);
        children.close(null);
    }
    try {
        file.delete(null);
    } catch (_error) {
        // already gone
    }
}

function tempDir(prefix = 'widgetry-extension-test-') {
    return GLib.dir_make_tmp(`${prefix}XXXXXX`);
}

function write(path, text) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
    GLib.file_set_contents(path, text);
}

function read(path) {
    const [ok, bytes] = GLib.file_get_contents(path);
    assert(ok, `could not read ${path}`);
    return new TextDecoder().decode(bytes);
}

function inode(path) {
    const info = Gio.File.new_for_path(path).query_info(
        Gio.FILE_ATTRIBUTE_UNIX_INODE, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    return info.get_attribute_uint64(Gio.FILE_ATTRIBUTE_UNIX_INODE);
}

function tempNames(parent) {
    if (!pathExists(parent))
        return [];
    return listDirectory(parent)
        .filter(name => name.includes('.new-') || name.includes('.old-'));
}

function fixture(root, version, extra = {}) {
    const dir = `${root}/bundled`;
    write(`${dir}/metadata.json`, JSON.stringify({version, name: 'Widgetry'}));
    write(`${dir}/extension.js`, `// bundled v${version}\n`);
    write(`${dir}/prefs.js`, '// prefs\n');
    write(`${dir}/lib/store.js`, `export const LIB_API = ${version};\n`);
    for (const [name, contents] of Object.entries(extra))
        write(`${dir}/${name}`, contents);
    return dir;
}

function keyfileSettings(root) {
    const backend = Gio.keyfile_settings_backend_new(`${root}/keyfile`, '/', 'root');
    return Gio.Settings.new_with_backend('org.gnome.shell', backend);
}

describe('bundled extension install', () => {
    it('copies the bundled tree into the user extension directory', () => {
        const root = tempDir();
        try {
            const source = fixture(root, 5);
            const target = `${root}/data/gnome-shell/extensions/${EXTENSION_UUID}`;
            const result = installBundledExtension({source, target});
            assertEqual(result.installed, true, result.message);
            assertEqual(result.path, target);
            assertEqual(read(`${target}/extension.js`), '// bundled v5\n');
            assertEqual(read(`${target}/lib/store.js`), 'export const LIB_API = 5;\n');
            assertEqual(extensionVersion(target), 5);
        } finally {
            removeTree(root);
        }
    });

    it('never replaces a newer user-installed extension', () => {
        const root = tempDir();
        try {
            const source = fixture(root, 5);
            const target = `${root}/data/gnome-shell/extensions/${EXTENSION_UUID}`;
            write(`${target}/metadata.json`, '{"version": 6}');
            write(`${target}/extension.js`, '// newer user copy\n');
            const result = installBundledExtension({source, target});
            assertEqual(result.ok, true);
            assertEqual(result.installed, false);
            assertEqual(result.reason, 'newer');
            assert(/newer/.test(result.message), result.message);
            assertEqual(read(`${target}/extension.js`), '// newer user copy\n');
            assertEqual(extensionVersion(target), 6);
            assertEqual(tempNames(GLib.path_get_dirname(target)), []);
        } finally {
            removeTree(root);
        }
    });

    it('replaces an older or equal version and leaves no temporary directories', () => {
        const root = tempDir();
        try {
            const source = fixture(root, 5, {'new.txt': 'new\n'});
            const target = `${root}/data/gnome-shell/extensions/${EXTENSION_UUID}`;
            write(`${target}/metadata.json`, '{"version": 5}');
            write(`${target}/old.txt`, 'old\n');
            const result = installBundledExtension({source, target});
            assertEqual(result.installed, true, result.message);
            assertEqual(read(`${target}/new.txt`), 'new\n');
            assert(!pathExists(`${target}/old.txt`), 'the old tree was not replaced');
            const parent = GLib.path_get_dirname(target);
            const children = Gio.File.new_for_path(parent).enumerate_children(
                'standard::name', Gio.FileQueryInfoFlags.NONE, null);
            const names = [];
            let info;
            while ((info = children.next_file(null)) !== null)
                names.push(info.get_name());
            children.close(null);
            assertEqual(names.filter(name => name.includes('.new-') || name.includes('.old-')), []);
        } finally {
            removeTree(root);
        }
    });

    it('uses the rename/swap fast path for a normal directory', () => {
        const root = tempDir();
        try {
            const source = fixture(root, 5, {'new.txt': 'new\n'});
            const target = `${root}/data/gnome-shell/extensions/${EXTENSION_UUID}`;
            write(`${target}/metadata.json`, '{"version": 4}');
            write(`${target}/extension.js`, '// previous\n');
            write(`${target}/stale.txt`, 'stale\n');
            const copies = [];
            const moves = [];
            const io = {
                copyTree(from, to) {
                    copies.push([from, to]);
                    return copyTree(from, to);
                },
                move(from, to) {
                    moves.push([from, to]);
                    return movePath(from, to);
                },
                remove: removePath,
                exists: pathExists,
                version: extensionVersion,
                list: listDirectory,
                isMountPoint: () => false,
            };
            const result = installBundledExtension({source, target, io});
            assertEqual(result.ok, true, result.message);
            assertEqual(result.installed, true);
            assert(moves.some(([from, to]) => from === target && to.includes('.old-')),
                JSON.stringify(moves));
            assert(moves.some(([from, to]) => from.includes('.new-') && to === target),
                JSON.stringify(moves));
            assert(!copies.some(([from, to]) =>
                from.includes('.new-') && to.startsWith(`${target}/`)),
            JSON.stringify(copies));
            assertEqual(read(`${target}/extension.js`), '// bundled v5\n');
            assertEqual(read(`${target}/new.txt`), 'new\n');
            assert(!pathExists(`${target}/stale.txt`), 'stale files were not removed');
            assertEqual(tempNames(GLib.path_get_dirname(target)), []);
        } finally {
            removeTree(root);
        }
    });

    it('restores the previous tree if the final rename fails', () => {
        const root = tempDir();
        try {
            const source = fixture(root, 5);
            const target = `${root}/data/gnome-shell/extensions/${EXTENSION_UUID}`;
            write(`${target}/metadata.json`, '{"version": 4}');
            write(`${target}/extension.js`, '// previous\n');
            const io = {
                copyTree,
                move(from, to) {
                    if (to === target && from.includes('.new-'))
                        throw new Error('simulated rename failure');
                    return movePath(from, to);
                },
                remove: removePath,
                exists: pathExists,
                version: extensionVersion,
            };
            const result = installBundledExtension({source, target, io});
            assertEqual(result.installed, false);
            assert(/simulated/.test(result.message), result.message);
            assertEqual(read(`${target}/extension.js`), '// previous\n');
            const parent = GLib.path_get_dirname(target);
            const children = Gio.File.new_for_path(parent).enumerate_children(
                'standard::name', Gio.FileQueryInfoFlags.NONE, null);
            const names = [];
            let info;
            while ((info = children.next_file(null)) !== null)
                names.push(info.get_name());
            children.close(null);
            assertEqual(names.filter(name => name.includes('.new-') || name.includes('.old-')),
                []);
        } finally {
            removeTree(root);
        }
    });

    it('leaves the target intact when the first swap rename fails', () => {
        const root = tempDir();
        try {
            const source = fixture(root, 5);
            const target = `${root}/data/gnome-shell/extensions/${EXTENSION_UUID}`;
            write(`${target}/metadata.json`, '{"version": 4}');
            write(`${target}/extension.js`, '// previous\n');
            write(`${target}/stale.txt`, 'stale\n');
            const io = {
                copyTree,
                move(from, to) {
                    if (from === target && to.includes('.old-'))
                        throw new Error('simulated backup failure');
                    return movePath(from, to);
                },
                remove: removePath,
                exists: pathExists,
                version: extensionVersion,
                list: listDirectory,
                isMountPoint: () => false,
            };
            const result = installBundledExtension({source, target, io});
            assertEqual(result.ok, false);
            assertEqual(result.installed, false);
            assertEqual(result.reason, 'error');
            assert(/simulated backup failure/.test(result.message), result.message);
            assertEqual(read(`${target}/extension.js`), '// previous\n');
            assertEqual(read(`${target}/stale.txt`), 'stale\n');
            assertEqual(extensionVersion(target), 4);
            assertEqual(tempNames(GLib.path_get_dirname(target)), []);
        } finally {
            removeTree(root);
        }
    });

    it('copies over a non-renameable target and preserves its inode', () => {
        const root = tempDir();
        try {
            const source = fixture(root, 5, {'new.txt': 'new\n'});
            const target = `${root}/data/gnome-shell/extensions/${EXTENSION_UUID}`;
            write(`${target}/metadata.json`, '{"version": 4}');
            write(`${target}/extension.js`, '// previous\n');
            write(`${target}/stale.txt`, 'stale\n');
            const before = inode(target);
            const io = {
                copyTree,
                move(from, to) {
                    if (from === target && to.includes('.old-'))
                        throw new Error('rename: Device or resource busy (EBUSY)');
                    return movePath(from, to);
                },
                remove: removePath,
                exists: pathExists,
                version: extensionVersion,
                list: listDirectory,
                isMountPoint: () => false,
            };
            const result = installBundledExtension({source, target, io});
            assertEqual(result.ok, true, result.message);
            assertEqual(result.installed, true);
            assertEqual(inode(target), before);
            assertEqual(read(`${target}/extension.js`), '// bundled v5\n');
            assertEqual(read(`${target}/new.txt`), 'new\n');
            assert(!pathExists(`${target}/stale.txt`), 'stale files were not removed');
            assertEqual(tempNames(GLib.path_get_dirname(target)), []);
        } finally {
            removeTree(root);
        }
    });

    it('uses copy-over for a mount point without renaming the directory', () => {
        const root = tempDir();
        try {
            const source = fixture(root, 5, {'new.txt': 'new\n'});
            const target = `${root}/data/gnome-shell/extensions/${EXTENSION_UUID}`;
            write(`${target}/metadata.json`, '{"version": 4}');
            write(`${target}/stale.txt`, 'stale\n');
            const before = inode(target);
            let targetRenamed = false;
            const io = {
                copyTree,
                move(from, to) {
                    if (from === target)
                        targetRenamed = true;
                    return movePath(from, to);
                },
                remove: removePath,
                exists: pathExists,
                version: extensionVersion,
                list: listDirectory,
                isMountPoint: path => path === target,
            };
            const result = installBundledExtension({source, target, io});
            assertEqual(result.ok, true, result.message);
            assertEqual(result.installed, true);
            assertEqual(targetRenamed, false);
            assertEqual(inode(target), before);
            assertEqual(read(`${target}/new.txt`), 'new\n');
            assert(!pathExists(`${target}/stale.txt`), 'stale files were not removed');
            assertEqual(tempNames(GLib.path_get_dirname(target)), []);
        } finally {
            removeTree(root);
        }
    });

    it('installs over a real bind-mounted extension directory when unshare allows it', () => {
        const unshare = GLib.find_program_in_path('unshare');
        const gjs = GLib.find_program_in_path('gjs');
        if (!unshare || !gjs) {
            print('SKIP bind-mount test: unshare or gjs is unavailable');
            return;
        }
        const root = tempDir();
        try {
            const helper = GLib.build_filenamev([
                GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]),
                'bind-install-helper.js',
            ]);
            const command = [unshare, '-rm', gjs, '-m', helper, root]
                .map(part => GLib.shell_quote(part)).join(' ');
            const [ok, stdout, stderr, status] = GLib.spawn_command_line_sync(command);
            const out = new TextDecoder().decode(stdout);
            const err = new TextDecoder().decode(stderr);
            if (!ok || status !== 0) {
                print(`SKIP bind-mount test: ${err || out}`);
                return;
            }
            const lines = out.trim().split('\n');
            const payload = JSON.parse(lines[lines.length - 1]);
            assertEqual(payload.result.ok, true, payload.result.message);
            assertEqual(payload.result.installed, true);
            assertEqual(payload.inodeBefore, payload.inodeAfter);
            assertEqual(payload.stale, null);
            assertEqual(payload.version, 5);
            assert(/busy/i.test(payload.renameError), payload.renameError);
        } finally {
            removeTree(root);
        }
    });

    it('restores the target contents when copy-over fails', () => {
        const root = tempDir();
        try {
            const source = fixture(root, 5, {'new.txt': 'new\n'});
            const target = `${root}/data/gnome-shell/extensions/${EXTENSION_UUID}`;
            write(`${target}/metadata.json`, '{"version": 4}');
            write(`${target}/extension.js`, '// previous\n');
            write(`${target}/stale.txt`, 'stale\n');
            const before = inode(target);
            let failed = false;
            const io = {
                copyTree(from, to) {
                    if (!failed && from.includes('.new-') && to.startsWith(target)) {
                        failed = true;
                        throw new Error('simulated copy-over failure');
                    }
                    return copyTree(from, to);
                },
                move: movePath,
                remove: removePath,
                exists: pathExists,
                version: extensionVersion,
                list: listDirectory,
                isMountPoint: () => true,
            };
            const result = installBundledExtension({source, target, io});
            assertEqual(result.ok, false);
            assertEqual(result.installed, false);
            assertEqual(result.reason, 'error');
            assert(/simulated/.test(result.message), result.message);
            assertEqual(inode(target), before);
            assertEqual(extensionVersion(target), 4);
            assertEqual(read(`${target}/extension.js`), '// previous\n');
            assertEqual(read(`${target}/stale.txt`), 'stale\n');
            assert(!pathExists(`${target}/new.txt`), 'partial copy was not rolled back');
            assertEqual(tempNames(GLib.path_get_dirname(target)), []);
        } finally {
            removeTree(root);
        }
    });

    it('reports a missing bundled source without touching the target', () => {
        const root = tempDir();
        try {
            const target = `${root}/data/gnome-shell/extensions/${EXTENSION_UUID}`;
            write(`${target}/metadata.json`, '{"version": 4}');
            write(`${target}/extension.js`, '// previous\n');
            const result = installBundledExtension({
                source: `${root}/does-not-exist`, target,
            });
            assertEqual(result.ok, false);
            assertEqual(result.installed, false);
            assertEqual(result.reason, 'no-bundle');
            assert(/does not bundle/.test(result.message), result.message);
            assertEqual(extensionVersion(target), 4);
            assertEqual(read(`${target}/extension.js`), '// previous\n');
            assertEqual(tempNames(GLib.path_get_dirname(target)), []);
        } finally {
            removeTree(root);
        }
    });
});

describe('extension directories and login queue', () => {
    it('uses XDG user and system directories like shell.py', async () => {
        const root = tempDir();
        try {
            await withEnv('XDG_DATA_HOME', `${root}/data`, async () => {
                await withEnv('XDG_DATA_DIRS', `${root}/local:${root}/usr`, async () => {
                    assertEqual(extensionDirs(), [
                        `${root}/data/gnome-shell/extensions/${EXTENSION_UUID}`,
                        `${root}/local/gnome-shell/extensions/${EXTENSION_UUID}`,
                        `${root}/usr/gnome-shell/extensions/${EXTENSION_UUID}`,
                    ]);
                    assertEqual(userExtensionDir(),
                        `${root}/data/gnome-shell/extensions/${EXTENSION_UUID}`);
                    assertEqual(installedPath(), null);
                    write(`${root}/usr/gnome-shell/extensions/${EXTENSION_UUID}/metadata.json`, '{}');
                    assertEqual(installedPath(),
                        `${root}/usr/gnome-shell/extensions/${EXTENSION_UUID}`);
                });
            });
        } finally {
            removeTree(root);
        }
    });

    it('queues through keyfile settings and clears disabled-extensions', () => {
        const root = tempDir();
        try {
            const settings = keyfileSettings(root);
            settings.set_strv('enabled-extensions', ['other@example']);
            settings.set_strv('disabled-extensions', [EXTENSION_UUID, 'other@example']);
            assertEqual(queuedForLogin({settings, flatpak: false}), false);
            assertEqual(queueForLogin({settings, flatpak: false}), true);
            assert(settings.get_strv('enabled-extensions').includes(EXTENSION_UUID));
            assertEqual(settings.get_strv('disabled-extensions'), ['other@example']);
            assertEqual(queuedForLogin({settings, flatpak: false}), true);
        } finally {
            removeTree(root);
        }
    });

    it('never queues through sandbox settings in Flatpak mode', async () => {
        const root = tempDir();
        try {
            const settings = keyfileSettings(root);
            settings.set_strv('enabled-extensions', []);
            settings.set_strv('disabled-extensions', [EXTENSION_UUID]);
            await withEnv('WIDGETRY_FLATPAK', '1', async () => {
                assertEqual(inFlatpak(), true);
                assertEqual(queueForLogin({settings}), false);
                assertEqual(queuedForLogin({settings}), false);
            });
            assertEqual(settings.get_strv('enabled-extensions'), []);
            assertEqual(settings.get_strv('disabled-extensions'), [EXTENSION_UUID]);
        } finally {
            removeTree(root);
        }
    });

    it('finds a bundled extension beside the CLI or from the environment', async () => {
        const root = tempDir();
        try {
            const source = fixture(root, 5);
            await withEnv('WIDGETRY_BUNDLED_EXTENSION', source, async () => {
                assertEqual(bundledExtensionPath(), source);
            });
        } finally {
            removeTree(root);
        }
    });
});

describe('shell state and enable', () => {
    function fakeTool(root, body) {
        const path = `${root}/gnome-extensions`;
        write(path, `#!/bin/sh\n${body}\n`);
        GLib.chmod(path, 0o755);
        return path;
    }

    it('parses gnome-extensions info output', async () => {
        const root = tempDir();
        try {
            const active = fakeTool(root, 'printf "State: ACTIVE\\n"');
            assertEqual(await state({executable: active, installed: null}), 'active');
            const enabled = fakeTool(root, 'printf "Enabled: Yes\\nState: INITIALIZED\\n"');
            assertEqual(await state({executable: enabled, installed: null}), 'enabled');
            const disabled = fakeTool(root, 'printf "Enabled: No\\nState: INACTIVE\\n"');
            assertEqual(await state({executable: disabled, installed: null}), 'disabled');
        } finally {
            removeTree(root);
        }
    });

    it('reports pending/queued when the Shell has not seen the extension', async () => {
        const root = tempDir();
        try {
            const missing = fakeTool(root, 'exit 2');
            assertEqual(await state({executable: missing, installed: null}), 'not-installed');
            assertEqual(await state({executable: missing, installed: '/tmp/ext', queued: false}),
                'pending');
            assertEqual(await state({executable: missing, installed: '/tmp/ext', queued: true}),
                'queued');
        } finally {
            removeTree(root);
        }
    });

    it('reports missing-tool or pending without gnome-extensions', async () => {
        const noBus = {call() { throw new Error('no session bus'); }};
        assertEqual(await state({executable: null, installed: null, connection: noBus}),
            'missing-tool');
        assertEqual(await state({executable: null, installed: '/tmp/ext', connection: noBus}),
            'pending');
    });

    it('enables through gnome-extensions when it succeeds', async () => {
        const root = tempDir();
        try {
            const tool = fakeTool(root, 'exit 0');
            assertEqual(await enable({executable: tool, installed: null}), 'enabled');
        } finally {
            removeTree(root);
        }
    });

    it('times out a wedged gnome-extensions info and falls back to D-Bus', async () => {
        const root = tempDir();
        try {
            const tool = fakeTool(root, 'sleep 5');
            const noBus = {call() { throw new Error('no session bus'); }};
            const started = Date.now();
            const result = await state({
                executable: tool, installed: null, connection: noBus, infoTimeout: 0.2,
            });
            assertEqual(result, 'unknown');
            assert(Date.now() - started < 2500, 'info did not time out promptly');
        } finally {
            removeTree(root);
        }
    });

    it('times out a wedged gnome-extensions enable and falls back', async () => {
        const root = tempDir();
        try {
            const tool = fakeTool(root, 'sleep 5');
            const noBus = {call() { throw new Error('no session bus'); }};
            const started = Date.now();
            const result = await enable({
                executable: tool, installed: null, settings: null,
                connection: noBus, enableTimeout: 0.2,
            });
            assertEqual(result, 'failed');
            assert(Date.now() - started < 2500, 'enable did not time out promptly');
        } finally {
            removeTree(root);
        }
    });

    it('queues for login when a wedged gnome-extensions enable times out', async () => {
        const root = tempDir();
        try {
            const tool = fakeTool(root, 'sleep 5');
            const settings = keyfileSettings(root);
            settings.set_strv('enabled-extensions', []);
            settings.set_strv('disabled-extensions', [EXTENSION_UUID]);
            const noBus = {call() { throw new Error('no session bus'); }};
            const started = Date.now();
            await withEnv('WIDGETRY_FLATPAK', '0', async () => {
                const result = await enable({
                    executable: tool, installed: '/tmp/ext', settings,
                    connection: noBus, enableTimeout: 0.2,
                });
                assertEqual(result, 'queued');
            });
            assert(Date.now() - started < 2500, 'enable did not time out promptly');
            assert(settings.get_strv('enabled-extensions').includes(EXTENSION_UUID));
            assertEqual(settings.get_strv('disabled-extensions'), []);
        } finally {
            removeTree(root);
        }
    });
});
