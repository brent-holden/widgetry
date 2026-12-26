// Focused unit tests for the GJS CLI's own modules (D1b2).
//
// These cover the plugin state helpers and errno text directly; the
// subprocess-level command behaviour lives in cli.test.js.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {errnoError, pythonOSError} from '../../cli/errno.js';
import {
    PluginError, PluginManager, digest, grantsPath, manifestPath, pluginsDir,
    readGrants, updateSource, writeGrants,
} from '../../cli/plugins.js';
import * as approvals from '../../gnome-extension/lib/approvals.js';
import * as http from '../../gnome-extension/lib/http.js';
import * as io from '../../gnome-extension/lib/io.js';
import * as layouts from '../../gnome-extension/lib/layouts.js';
import * as pluginsLib from '../../gnome-extension/lib/plugins.js';
import {assert, assertEqual, assertThrows, describe, it} from './harness.js';

const LIBS = {plugins: pluginsLib, http, approvals, layouts, io};

function manager(overrides = {}) {
    return new PluginManager({...LIBS, ...overrides});
}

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

// cli/plugins.js resolves XDG paths from the environment at call time. Keep
// every test in its own private HOME/XDG tree and restore the process env.
async function withPrivateDirs(body) {
    const root = GLib.dir_make_tmp('widgetry-cli-units-XXXXXX');
    const names = [
        'HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME',
        'XDG_STATE_HOME', 'XDG_RUNTIME_DIR',
    ];
    const saved = names.map(name => [name, GLib.getenv(name)]);
    const dirs = {
        root,
        home: `${root}/home`,
        config: `${root}/config`,
        data: `${root}/data`,
        cache: `${root}/cache`,
        state: `${root}/state`,
        runtime: `${root}/runtime`,
    };
    for (const directory of Object.values(dirs))
        GLib.mkdir_with_parents(directory, 0o700);
    GLib.setenv('HOME', dirs.home, true);
    GLib.setenv('XDG_CONFIG_HOME', dirs.config, true);
    GLib.setenv('XDG_DATA_HOME', dirs.data, true);
    GLib.setenv('XDG_CACHE_HOME', dirs.cache, true);
    GLib.setenv('XDG_STATE_HOME', dirs.state, true);
    GLib.setenv('XDG_RUNTIME_DIR', dirs.runtime, true);
    try {
        return await body(dirs);
    } finally {
        for (const [name, value] of saved) {
            if (value === null)
                GLib.unsetenv(name);
            else
                GLib.setenv(name, value, true);
        }
        removeTree(root);
    }
}

function demoManifest() {
    return {
        api: 1,
        id: 'demo',
        name: 'Demo',
        description: 'A demo',
        version: '1.0.0',
        author: '',
        homepage: '',
        icon: 'application-x-addon-symbolic',
        refresh: 600,
        permissions: {hosts: [], files: ['~/.cache/demo.txt']},
        settings: [],
        source: {type: 'file', path: '~/.cache/demo.txt', format: 'text'},
        view: {layout: 'list', items: 'data.lines', row: {label: '{item}'}, empty: 'Nothing'},
    };
}

describe('cli errno text', () => {
    it('maps directory and non-directory failures like Python', () => {
        const cases = [
            [new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.IS_DIRECTORY, 'x'),
                '21] Is a directory'],
            [new GLib.Error(GLib.FileError, GLib.FileError.ISDIR, 'x'),
                '21] Is a directory'],
            [new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_DIRECTORY, 'x'),
                '20] Not a directory'],
            [new GLib.Error(GLib.FileError, GLib.FileError.NOTDIR, 'x'),
                '20] Not a directory'],
            [new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND, 'x'),
                '2] No such file or directory'],
            [new GLib.Error(GLib.FileError, GLib.FileError.NOENT, 'x'),
                '2] No such file or directory'],
            [new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.PERMISSION_DENIED, 'x'),
                '13] Permission denied'],
            [new GLib.Error(GLib.FileError, GLib.FileError.ACCES, 'x'),
                '13] Permission denied'],
        ];
        for (const [error, expected] of cases)
            assertEqual(pythonOSError('/tmp/a path', error), `[Errno ${expected}: '/tmp/a path'`);
        assertEqual(errnoError('/tmp/a path', cases[0][0]).message,
            "[Errno 21] Is a directory: '/tmp/a path'");
    });
});

describe('cli plugin state helpers', () => {
    it('strips only the index prefix when updating a source', () => {
        assertEqual(updateSource('index:demo'), 'demo');
        assertEqual(updateSource('index:'), '');
        assertEqual(updateSource('/tmp/demo'), '/tmp/demo');
        assertEqual(updateSource('https://example.com/manifest.json'),
            'https://example.com/manifest.json');
        assertEqual(updateSource('index:https://example.com/manifest.json'),
            'https://example.com/manifest.json');
    });

    it('validates ids and treats prototype names as ordinary grant keys', async () => {
        await withPrivateDirs(async () => {
            assertEqual(manifestPath('constructor'),
                `${pluginsDir()}/constructor/manifest.json`);
            for (const id of ['toString', 'hasOwnProperty', 'valueOf', '__proto__', '../x', '']) {
                const error = await assertThrows(() => manifestPath(id));
                assert(error instanceof PluginError);
                assert(error.message.startsWith('not a plugin id: '), error.message);
            }

            const path = grantsPath();
            GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700);
            // Raw JSON: an object literal would treat __proto__ specially.
            GLib.file_set_contents(path,
                '{"version":1,"plugins":{"constructor":{"source":"index:constructor"},' +
                '"__proto__":{"source":"bad"},"toString":{"source":"bad"}}}');
            const grants = readGrants();
            assert(Object.hasOwn(grants, 'constructor'));
            assert(Object.hasOwn(grants, '__proto__'));
            assertEqual(grants.constructor.source, 'index:constructor');
            assertEqual(Object.getPrototypeOf(grants), Object.prototype);
            assertEqual({}.source, undefined);
        });
    });

    it('rejects BOM-prefixed manifests and indexes', async () => {
        await withPrivateDirs(async dirs => {
            const managerUnderTest = manager();
            const payload = new TextEncoder().encode(JSON.stringify(demoManifest()));
            assertEqual(managerUnderTest.parseManifest(payload).id, 'demo');

            const bom = new Uint8Array([0xEF, 0xBB, 0xBF, ...payload]);
            const manifestError = await assertThrows(
                () => managerUnderTest.parseManifest(bom));
            assert(manifestError.message.includes('Unexpected UTF-8 BOM'),
                manifestError.message);

            const index = `${dirs.root}/index.json`;
            const body = JSON.stringify({
                format: 'widgetry-plugin-index',
                version: 1,
                plugins: [{
                    id: 'demo', name: 'Demo', description: 'd',
                    manifest: 'https://example.com/manifest.json', sha256: 'abc',
                }],
            });
            GLib.file_set_contents(index, body);
            assertEqual(await managerUnderTest.readIndex(index), [{
                id: 'demo', name: 'Demo', description: 'd',
                manifest: 'https://example.com/manifest.json', sha256: 'abc',
            }]);

            GLib.file_set_contents(index, `﻿${body}`);
            const indexError = await assertThrows(() => managerUnderTest.readIndex(index));
            assertEqual(indexError.message, 'the plugin index is not valid JSON');
        });
    });

    it('reads file sources and removes a prototype-named install with revocation', async () => {
        const revoked = [];
        const fakeApprovals = {
            pluginApprovalId: id => `plugin:${id}`,
            revoke: id => revoked.push(id),
        };
        await withPrivateDirs(async dirs => {
            const managerUnderTest = manager({approvals: fakeApprovals});
            const folder = `${dirs.root}/plugin`;
            GLib.mkdir_with_parents(folder, 0o700);
            const payload = new TextEncoder().encode(JSON.stringify(demoManifest()));
            GLib.file_set_contents(`${folder}/manifest.json`, payload);

            const [fromDirectory, directorySource] = await managerUnderTest.fetch(folder);
            assertEqual(digest(fromDirectory), digest(payload));
            assertEqual(directorySource, layouts.resolvePath(`${folder}/manifest.json`));
            const [fromFile, fileSource] = await managerUnderTest.fetch(
                `${folder}/manifest.json`);
            assertEqual(digest(fromFile), digest(payload));
            assertEqual(fileSource, layouts.resolvePath(`${folder}/manifest.json`));

            const installed = `${pluginsDir()}/constructor`;
            GLib.mkdir_with_parents(installed, 0o700);
            const manifest = {...demoManifest(), id: 'constructor', name: 'Constructor'};
            const installedPayload = new TextEncoder().encode(JSON.stringify(manifest));
            GLib.file_set_contents(`${installed}/manifest.json`, installedPayload);
            await writeGrants(io, {
                constructor: {
                    sha256: digest(installedPayload), source: 'index:constructor',
                    version: '1.0.0', reviewed_at: 0,
                },
            });

            await managerUnderTest.remove('constructor');
            assert(!GLib.file_test(installed, GLib.FileTest.EXISTS));
            assert(!Object.hasOwn(readGrants(), 'constructor'));
            assertEqual(revoked, ['plugin:constructor']);

            const missing = await assertThrows(() => managerUnderTest.remove('constructor'));
            assertEqual(missing.message, 'constructor is not installed');
        });
    });
});