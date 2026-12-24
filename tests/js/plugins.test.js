import GLib from 'gi://GLib';

import {Online} from '../../gnome-extension/lib/online.js';
import {listPluginsSync, loadPlugin} from '../../gnome-extension/lib/plugins.js';
import {assertEqual, describe, it} from './harness.js';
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
            const fetch = url => {
                calls.push(url);
                return Promise.resolve([200, JSON.stringify({hits: [{title: 'A', points: 1, objectID: '7'}]})]);
            };
            const online = new Online(() => {}, {fetch});
            const widget = {id: 'p', type: 'plugin', refresh: 600, options: {plugin: 'hacker-news', settings: {}}};
            online.data(widget);
            for (let i = 0; i < 50 && !online.data(widget); i++)
                await sleep(10);
            const data = online.data(widget);
            assertEqual(calls, ['https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=10']);
            assertEqual([data.manifest.id, data.json.hits[0].title], ['hacker-news', 'A']);
            online.destroy();
        });
    });
});
