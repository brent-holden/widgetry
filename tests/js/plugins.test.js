import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {approve, pluginApprovalId, revoke} from '../../gnome-extension/lib/approvals.js';
import {liveModel} from '../../gnome-extension/lib/livecards.js';
import {BLOCKED, Online} from '../../gnome-extension/lib/online.js';
import {
    formatArgv, listPluginsSync, loadPlugin, permissionsChanged, reviewLines, validateManifest,
} from '../../gnome-extension/lib/plugins.js';
import {assert, assertEqual, describe, it} from './harness.js';
import {sleep} from './helpers.js';

const PROJECT = GLib.path_get_dirname(GLib.path_get_dirname(GLib.path_get_dirname(
    GLib.filename_from_uri(import.meta.url)[0])));

function read(path) {
    return new TextDecoder().decode(GLib.file_get_contents(path)[1]);
}

// Installs the example plugin into a private data and state folder. GLib
// reads XDG_DATA_HOME once per process, so every test shares one sandbox.
function sandbox(id) {
    const root = GLib.dir_make_tmp('widgetry-plugins-XXXXXX');
    const manifest = read(`${PROJECT}/plugins/${id}/manifest.json`);
    GLib.mkdir_with_parents(`${root}/data/widgetry/plugins/${id}`, 0o700);
    GLib.mkdir_with_parents(`${root}/state/widgetry`, 0o700);
    GLib.file_set_contents(`${root}/data/widgetry/plugins/${id}/manifest.json`, manifest);
    const sha256 = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256,
        read(`${PROJECT}/plugins/${id}/manifest.json`), -1);
    GLib.file_set_contents(`${root}/state/widgetry/plugins.json`,
        JSON.stringify({version: 1, plugins: {[id]: {sha256}}}));
    return root;
}

// Adds a reviewed plugin to an existing sandbox (the GLib user-data dir is
// process-wide, so the loopback plugin lives in the shared first sandbox).
function installManifest(root, id, manifest) {
    const text = JSON.stringify(manifest);
    GLib.mkdir_with_parents(`${root}/data/widgetry/plugins/${id}`, 0o700);
    GLib.mkdir_with_parents(`${root}/state/widgetry`, 0o700);
    GLib.file_set_contents(`${root}/data/widgetry/plugins/${id}/manifest.json`, text);
    const sha256 = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, text, -1);
    let state = {version: 1, plugins: {}};
    try {
        state = JSON.parse(read(`${root}/state/widgetry/plugins.json`));
    } catch (_error) {
        // First plugin in this sandbox.
    }
    state.plugins[id] = {sha256};
    GLib.file_set_contents(`${root}/state/widgetry/plugins.json`, JSON.stringify(state));
}

function redirectServer() {
    const server = new Soup.Server({});
    const hits = [];
    const bytes = text => new TextEncoder().encode(text);
    server.add_handler('/ok', (_server, msg) => {
        hits.push('/ok');
        msg.set_status(200, null);
        msg.set_response('application/json', Soup.MemoryUse.COPY, bytes('{"hits":[]}'));
    });
    server.add_handler('/redirect', (_server, msg, _path, query) => {
        hits.push('/redirect');
        msg.set_status(302, null);
        msg.get_response_headers().append('Location', query?.to ?? '/ok');
    });
    server.listen_local(0, Soup.ServerListenOptions.IPV4_ONLY);
    return {
        hits,
        port: server.get_uris()[0].get_port(),
        base: `http://127.0.0.1:${server.get_uris()[0].get_port()}`,
        stop: () => server.disconnect(),
    };
}

// tests/headless.sh runs in a network namespace where even loopback is down.
function loopbackWorks(port) {
    try {
        new Gio.SocketClient({timeout: 2}).connect_to_host('127.0.0.1', port, null).close(null);
        return true;
    } catch (_error) {
        print('# skipped: no loopback network here');
        return false;
    }
}

let ROOT = null;
const shared = () => (ROOT ??= sandbox('hacker-news'));

async function withDirs(root, body) {
    const names = ['XDG_DATA_HOME', 'XDG_STATE_HOME', 'WIDGETRY_WEATHER_OFFLINE', 'WIDGETRY_NO_HOST_ACCESS'];
    const saved = names.map(name => [name, GLib.getenv(name)]);
    GLib.setenv('XDG_DATA_HOME', `${root}/data`, true);
    GLib.setenv('XDG_STATE_HOME', `${root}/state`, true);
    GLib.unsetenv('WIDGETRY_WEATHER_OFFLINE');
    GLib.unsetenv('WIDGETRY_NO_HOST_ACCESS');
    try {
        await body();
    } finally {
        for (const [name, value] of saved) {
            if (value === null)
                GLib.unsetenv(name);
            else
                GLib.setenv(name, value, true);
        }
    }
}

function commandManifest() {
    const argv = ['my-script', '--json'];
    return {
        api: 2,
        id: 'command-demo',
        name: 'Command Demo',
        description: '',
        version: '1.0.0',
        author: '',
        homepage: '',
        icon: 'application-x-addon-symbolic',
        refresh: 600,
        permissions: {hosts: [], files: [], commands: [argv]},
        settings: [],
        source: {type: 'command', argv, format: 'json'},
        view: {layout: 'big', value: '{data.value}'},
    };
}

function throwsPlugin(fn) {
    try {
        fn();
    } catch (error) {
        return error.message;
    }
    return null;
}

async function until(predicate) {
    for (let i = 0; i < 100 && !predicate(); i++)
        await sleep(10);
}

describe('plugin API 2', () => {
    it('accepts a declared command and rejects API 1 command permissions', () => {
        const manifest = validateManifest(commandManifest());
        assertEqual(manifest.permissions.commands, [['my-script', '--json']]);
        assertEqual(manifest.source, {type: 'command', argv: ['my-script', '--json'], format: 'json'});
        const review = reviewLines(manifest);
        assertEqual(review.includes('Runs: ["my-script","--json"]'), true);
        assertEqual(review.includes('Runs on this computer with your user permissions.'), true);
        assertEqual(review.includes('It can read your files and secrets and use the network.'), true);
        assertEqual(review.some(line => /^May (contact|read)/.test(line) || line.includes('cannot')), false);
        assertEqual(formatArgv(['tool', '--opt value']), '["tool","--opt value"]');
        assertEqual(formatArgv(['a\u2028b']), '["a\\u2028b"]');
        assertEqual(permissionsChanged(null, manifest), true);
        assertEqual(permissionsChanged(manifest, manifest), false);

        const api1 = commandManifest();
        api1.api = 1;
        assertEqual(throwsPlugin(() => validateManifest(api1)),
            'permissions may only list hosts and files');
        const api1Empty = commandManifest();
        api1Empty.api = 1;
        api1Empty.permissions = {hosts: [], files: [], commands: []};
        assertEqual(throwsPlugin(() => validateManifest(api1Empty)),
            'permissions may only list hosts and files');
        const api1Source = commandManifest();
        api1Source.api = 1;
        api1Source.permissions = {hosts: [], files: []};
        api1Source.source = {type: 'command', argv: ['my-script', '--json'], format: 'json'};
        assertEqual(throwsPlugin(() => validateManifest(api1Source)),
            'source.type must be http-json or file');
        const api2Empty = commandManifest();
        api2Empty.permissions = {hosts: ['example.com'], files: [], commands: []};
        api2Empty.source = {type: 'http-json', url: 'https://example.com/data'};
        assertEqual(validateManifest(api2Empty).permissions.commands, []);
    });

    it('rejects undeclared or malformed command argv', () => {
        const notListed = commandManifest();
        notListed.permissions.commands = [['other']];
        assertEqual(throwsPlugin(() => validateManifest(notListed)),
            'source.argv must be one of permissions.commands');
        const tooMany = commandManifest();
        tooMany.permissions.commands = [['my-script', '--json'], ['a'], ['b'], ['c'], ['d']];
        assertEqual(throwsPlugin(() => validateManifest(tooMany)),
            'permissions.commands must be up to 4 argument lists');
        const empty = commandManifest();
        empty.permissions.commands = [[]];
        assertEqual(throwsPlugin(() => validateManifest(empty)),
            'each command must be 1-16 arguments');
        const tooManyArgs = commandManifest();
        tooManyArgs.permissions.commands = [Array.from({length: 17}, (_unused, i) => `a${i}`)];
        assertEqual(throwsPlugin(() => validateManifest(tooManyArgs)),
            'each command must be 1-16 arguments');
        const emptyArg = commandManifest();
        emptyArg.permissions.commands = [['x', '']];
        assertEqual(throwsPlugin(() => validateManifest(emptyArg)),
            'command arguments must be 1-512 printable characters');
        const notAList = commandManifest();
        notAList.permissions.commands = 'my-script';
        assertEqual(throwsPlugin(() => validateManifest(notAList)),
            'permissions.commands must be up to 4 argument lists');
        const unknownType = commandManifest();
        unknownType.source = {type: 'carrier-pigeon'};
        assertEqual(throwsPlugin(() => validateManifest(unknownType)),
            'source.type must be http-json, file or command');
        for (const char of ['\u00ad', '\u061c', '\u180e', '\u200b', '\u202e', '\ufeff', '\ud800']) {
            const bad = commandManifest();
            bad.permissions.commands = [['x', `a${char}b`]];
            bad.source.argv = ['x', `a${char}b`];
            assertEqual(throwsPlugin(() => validateManifest(bad)),
                'command arguments must be 1-512 printable characters');
        }
    });

    it('runs an approved command source and never spawns before approval', async () => {
        const root = sandbox('hacker-news');
        const manifest = commandManifest();
        const argv = manifest.source.argv;
        await withDirs(root, async () => {
            installManifest(root, 'command-demo', manifest);
            const calls = [];
            const online = new Online(() => {}, {
                command: (received, timeout) => {
                    calls.push([received, timeout]);
                    return Promise.resolve([0, '{"value":42}']);
                },
            });
            const widget = {
                id: 'command-widget', type: 'plugin', refresh: 600,
                options: {plugin: 'command-demo', settings: {}},
            };
            online.data(widget);
            for (let i = 0; i < 50 && !online.data(widget); i++)
                await sleep(10);
            assertEqual(online.data(widget).error, 'command-not-approved');
            assertEqual(calls, []);
            const problem = liveModel('plugin', widget.options, new Date(),
                online.data(widget), '24h');
            assertEqual([problem.value, problem.primary],
                ['Command not approved', 'Approve it with widgetry plugin approve <id>']);

            assert(approve(pluginApprovalId('command-demo'), argv));
            online.refresh(widget);
            online.data(widget);
            for (let i = 0; i < 50 && !online.data(widget)?.manifest; i++)
                await sleep(10);
            const data = online.data(widget);
            assertEqual(data.json, {value: 42});
            assertEqual(calls, [[argv, 15]]);
            // Cached reads do not spawn; an explicit refresh runs once more.
            for (let i = 0; i < 3; i++)
                assertEqual(online.data(widget).json, {value: 42});
            assertEqual(calls, [[argv, 15]]);
            online.refresh(widget);
            online.data(widget);
            for (let i = 0; i < 50 && calls.length < 2; i++)
                await sleep(10);
            assertEqual(calls, [[argv, 15], [argv, 15]]);
            online.destroy();
            revoke(pluginApprovalId('command-demo'));
        });
    });

    it('keeps approval across same-argv updates and requires it for a changed argv', async () => {
        const root = sandbox('hacker-news');
        const manifest = commandManifest();
        const argv = manifest.source.argv;
        await withDirs(root, async () => {
            installManifest(root, 'command-demo', manifest);
            const calls = [];
            const online = new Online(() => {}, {
                command: (received, timeout) => {
                    calls.push([received, timeout]);
                    return Promise.resolve([0, '{"value":42}']);
                },
            });
            const widget = {
                id: 'command-update', type: 'plugin', refresh: 600,
                options: {plugin: 'command-demo', settings: {}},
            };
            assert(approve(pluginApprovalId('command-demo'), argv));
            online.data(widget);
            await until(() => online.data(widget)?.json);
            assertEqual(calls, [[argv, 15]]);

            // A metadata-only update keeps the exact-argv grant.
            const updated = commandManifest();
            updated.name = 'Command Demo 2';
            updated.version = '1.1.0';
            installManifest(root, 'command-demo', updated);
            online.refresh(widget);
            online.data(widget);
            await until(() => calls.length === 2);
            assertEqual(calls, [[argv, 15], [argv, 15]]);

            // A different argv is a different capability: no spawn until
            // it is approved on its own.
            const changed = commandManifest();
            changed.permissions.commands = [argv, ['other', '--flag']];
            changed.source = {type: 'command', argv: ['other', '--flag'], format: 'json'};
            installManifest(root, 'command-demo', changed);
            online.refresh(widget);
            online.data(widget);
            await until(() => online.data(widget)?.error === 'command-not-approved');
            assertEqual(calls.length, 2);
            assert(approve(pluginApprovalId('command-demo'), ['other', '--flag']));
            online.refresh(widget);
            online.data(widget);
            await until(() => calls.length === 3);
            assertEqual(calls[2], [['other', '--flag'], 15]);
            online.destroy();
            revoke(pluginApprovalId('command-demo'));
        });
    });
});

describe('plugins on the desktop', () => {
    it('loads only plugins whose review still matches', async () => {
        const root = shared();
        await withDirs(root, async () => {
            const {manifest, error} = await loadPlugin('hacker-news');
            assertEqual([manifest?.name, error], ['Hacker News', null]);
            assertEqual(listPluginsSync().map(item => item.id), ['hacker-news']);
            assertEqual((await loadPlugin('missing')).error, 'no-plugin');
            assertEqual((await loadPlugin('../etc')).error, 'no-plugin');
            // Edited after its review: ignored until reviewed again.
            const path = `${root}/data/widgetry/plugins/hacker-news/manifest.json`;
            GLib.file_set_contents(path, read(path).replace('"refresh": 900', '"refresh": 60'));
            assertEqual((await loadPlugin('hacker-news')).error, 'not-approved');
            assertEqual(listPluginsSync(), []);
        });
    });

    it('fetches the declared address and builds the card data', async () => {
        const root = shared();
        GLib.file_set_contents(`${root}/data/widgetry/plugins/hacker-news/manifest.json`,
            read(`${PROJECT}/plugins/hacker-news/manifest.json`));
        await withDirs(root, async () => {
            const calls = [];
            const options = [];
            const fetch = (url, opts = {}) => {
                calls.push(url);
                options.push(opts);
                // Real soupFetch returns bytes; the runtime must decode before JSON.parse.
                return Promise.resolve([200, new TextEncoder().encode(
                    JSON.stringify({hits: [{title: 'A', points: 1, objectID: '7'}]}))]);
            };
            const online = new Online(() => {}, {fetch});
            const widget = {id: 'p', type: 'plugin', refresh: 600, options: {plugin: 'hacker-news', settings: {}}};
            online.data(widget);
            for (let i = 0; i < 50 && !online.data(widget); i++)
                await sleep(10);
            const data = online.data(widget);
            assertEqual(calls, ['https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=10']);
            assertEqual(options[0].allowedHosts, ['hn.algolia.com']);
            assertEqual([data.manifest.id, data.json.hits[0].title], ['hacker-news', 'A']);
            online.destroy();
        });
    });

    it('maps a refused redirect to a clean blocked failure', async () => {
        const root = sandbox('hacker-news');
        await withDirs(root, async () => {
            const online = new Online(() => {}, {
                fetch: () => Promise.resolve([BLOCKED, new Uint8Array()]),
            });
            const widget = {id: 'p', type: 'plugin', refresh: 600, options: {plugin: 'hacker-news', settings: {}}};
            online.data(widget);
            for (let i = 0; i < 50 && !online.data(widget); i++)
                await sleep(10);
            assertEqual(online.data(widget).error, 'blocked');
            online.destroy();
        });
    });

    it('follows same-host plugin redirects and refuses a host escape', async () => {
        const root = shared();
        const server = redirectServer();
        if (!loopbackWorks(server.port)) {
            server.stop();
            return;
        }
        try {
            const host = `127.0.0.1:${server.port}`;
            const manifest = JSON.parse(read(`${PROJECT}/plugins/hacker-news/manifest.json`));
            manifest.id = 'loopback';
            manifest.name = 'Loopback';
            manifest.permissions = {hosts: [host]};
            await withDirs(root, async () => {
                // Same-host hop: the real soupFetch bytes must reach the card.
                manifest.source = {type: 'http-json', url: `${server.base}/redirect?to=/ok`};
                installManifest(root, 'loopback', manifest);
                const online = new Online(() => {});
                const widget = {
                    id: 'loop-ok', type: 'plugin', refresh: 600,
                    options: {plugin: 'loopback', settings: {}},
                };
                online.data(widget);
                for (let i = 0; i < 100 && !online.data(widget); i++)
                    await sleep(10);
                const data = online.data(widget);
                assertEqual(data.manifest.id, 'loopback');
                assertEqual(data.json, {hits: []});
                assertEqual(server.hits, ['/redirect', '/ok']);
                online.destroy();

                // Cross-host hop: refused before the target is requested.
                server.hits.length = 0;
                manifest.source = {
                    type: 'http-json',
                    url: `${server.base}/redirect?to=${encodeURIComponent(`http://localhost:${server.port}/ok`)}`,
                };
                installManifest(root, 'loopback', manifest);
                const blockedOnline = new Online(() => {});
                const blockedWidget = {
                    id: 'loop-blocked', type: 'plugin', refresh: 600,
                    options: {plugin: 'loopback', settings: {}},
                };
                blockedOnline.data(blockedWidget);
                for (let i = 0; i < 100 && !blockedOnline.data(blockedWidget); i++)
                    await sleep(10);
                const blocked = blockedOnline.data(blockedWidget);
                assertEqual(blocked.error, 'blocked');
                assertEqual(server.hits, ['/redirect']);  // the target was never requested
                const model = liveModel('plugin', blockedWidget.options, new Date(), blocked, '24h');
                assertEqual([model.value, model.primary],
                    ['Redirect blocked', 'The plugin tried to leave its declared hosts']);
                blockedOnline.destroy();
            });
        } finally {
            server.stop();
        }
    });
});
