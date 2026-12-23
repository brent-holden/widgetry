// Asynchronous file helpers and the weather cache, in a temporary directory.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ensurePrivateDir, listDirAsync, readTextAsync, writePrivateAsync} from '../../gnome-extension/lib/io.js';
import {WeatherService, cacheKey} from '../../gnome-extension/lib/weather.js';
import {assert, assertEqual, describe, it} from './harness.js';
import {sleep, withEnv} from './helpers.js';

function mode(path) {
    return Gio.File.new_for_path(path).query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null)
        .get_attribute_uint32('unix::mode') & 0o777;
}

function scratch() {
    return GLib.dir_make_tmp('widgetry-io-XXXXXX');
}

function remove(path) {
    const file = Gio.File.new_for_path(path);
    if (file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.DIRECTORY) {
        const children = file.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        let info;
        while ((info = children.next_file(null)) !== null)
            remove(`${path}/${info.get_name()}`);
    }
    file.delete(null);
}

describe('io helpers', () => {
    it('reads, lists and writes privately', async () => {
        const root = scratch();
        try {
            const directory = `${root}/a/b`;
            await ensurePrivateDir(directory);
            assertEqual(mode(directory), 0o700);
            await writePrivateAsync(`${directory}/x.json`, 'héllo');
            assertEqual(mode(`${directory}/x.json`), 0o600);
            assertEqual(await readTextAsync(`${directory}/x.json`), 'héllo');
            assertEqual(await readTextAsync(`${directory}/missing`), null);
            assertEqual(await listDirAsync(directory), ['x.json']);
            assertEqual(await listDirAsync(`${root}/nope`), []);
        } finally {
            remove(root);
        }
    });

    it('tightens an existing 0755 directory to 0700', async () => {
        const root = scratch();
        try {
            GLib.mkdir_with_parents(`${root}/weather`, 0o755);
            assertEqual(mode(`${root}/weather`), 0o755);
            await ensurePrivateDir(`${root}/weather`);
            assertEqual(mode(`${root}/weather`), 0o700);
        } finally {
            remove(root);
        }
    });
});

describe('WeatherService', () => {
    const widget = {type: 'weather', refresh: 900,
        options: {location: 'Oslo', latitude: 59.91, longitude: 10.75, units: 'celsius'}};

    it('answers from memory and loads the cache asynchronously', () => withEnv('WIDGETRY_WEATHER_OFFLINE', '1', async () => {
        const root = scratch();
        try {
            await withEnv('WIDGETRY_CACHE_DIR', root, async () => {
                const directory = `${root}/weather`;
                GLib.mkdir_with_parents(directory, 0o700);
                const key = cacheKey(59.91, 10.75, 'celsius');
                const cached = {temperature: 3, code: 1, daily: [], fetched_at: GLib.get_real_time() / 1e6};
                GLib.file_set_contents(`${directory}/${key}.json`, JSON.stringify(cached));
                let updates = 0;
                const service = new WeatherService(() => updates++);
                await sleep(100);
                assert(updates >= 1, 'loading the cache should refresh the card');
                assertEqual(service.get(widget).temperature, 3);
                // The editor fetched a newer forecast: the monitor picks it up.
                GLib.file_set_contents(`${directory}/${key}.json`,
                    JSON.stringify({...cached, temperature: 4, fetched_at: cached.fetched_at + 60}));
                for (let wait = 0; wait < 30 && service.get(widget).temperature !== 4; wait++)
                    await sleep(100);
                assertEqual(service.get(widget).temperature, 4);
                service.destroy();
            });
        } finally {
            remove(root);
        }
    }));
});
