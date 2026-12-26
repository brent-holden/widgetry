// Asynchronous file helpers and the weather cache, in a temporary directory.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    LatestWriter, ensurePrivateDir, listDirAsync, readBytesAsync, readBytesLimitedAsync,
    readTextAsync, writePrivateAsync, writeTextAsync,
} from '../../gnome-extension/lib/io.js';
import {WeatherService, cacheKey} from '../../gnome-extension/lib/weather.js';
import {assert, assertEqual, describe, it} from './harness.js';
import {settle, sleep, withEnv} from './helpers.js';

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

    it('reads a bounded prefix and reports oversized files', async () => {
        const root = scratch();
        try {
            const path = `${root}/big.bin`;
            GLib.file_set_contents(path, new Uint8Array(200000).fill(65));
            const limited = await readBytesLimitedAsync(path, 1000);
            assertEqual(limited, {bytes: new Uint8Array(0), tooLarge: true});
            const all = await readBytesLimitedAsync(path, 300000);
            assertEqual(all.tooLarge, false);
            assertEqual(all.bytes.length, 200000);
            assertEqual((await readBytesAsync(path)).length, 200000);
            assertEqual(await readBytesLimitedAsync(`${root}/missing`, 10), null);
            const exact = `${root}/exact.bin`;
            GLib.file_set_contents(exact, new Uint8Array(10).fill(66));
            assertEqual((await readBytesLimitedAsync(exact, 10)).tooLarge, false);
            assertEqual((await readBytesLimitedAsync(exact, 9)).tooLarge, true);
        } finally {
            remove(root);
        }
    });

    it('writes shared exports with the requested mode', async () => {
        const root = scratch();
        try {
            const path = `${root}/layout.json`;
            await writeTextAsync(path, '{"layout":true}\n');
            assertEqual(mode(path), 0o644);
            assertEqual(await readTextAsync(path), '{"layout":true}\n');
            await writeTextAsync(path, 'private', 0o600);
            assertEqual(mode(path), 0o600);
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

describe('LatestWriter', () => {
    it('never overlaps writes and ends with the newest text', async () => {
        const started = [];
        const finish = [];
        let active = 0;
        let overlap = false;
        const writer = new LatestWriter((path, text) => {
            started.push(text);
            active++;
            overlap ||= active > 1;
            return new Promise(resolve => finish.push(() => {
                active--;
                resolve();
            }));
        });
        const first = writer.write('/c', 'one');
        writer.write('/c', 'two');
        const last = writer.write('/c', 'three');
        await settle();
        assertEqual(started, ['one']);
        finish.shift()();
        await settle();
        assertEqual(started, ['one', 'three']); // 'two' was superseded
        finish.shift()();
        await Promise.all([first, last]);
        assert(!overlap, 'writes overlapped');
    });

    it('writes the newest text to disk', async () => {
        const root = scratch();
        try {
            const writer = new LatestWriter();
            await Promise.all(['a', 'b', 'c', 'd'].map(text => writer.write(`${root}/x`, text)));
            assertEqual(await readTextAsync(`${root}/x`), 'd');
        } finally {
            remove(root);
        }
    });
});

describe('WeatherService cache reload', () => {
    it('reads a file again when it changes during a read', () => withEnv('WIDGETRY_WEATHER_OFFLINE', '1', async () => {
        const root = scratch(); // keeps the service away from the real cache directory
        await withEnv('WIDGETRY_CACHE_DIR', root, () => reloadCheck());
        remove(root);
    }));
});

async function reloadCheck() {
    {
        const pending = [];
        const service = new WeatherService(() => {}, {
            read: () => new Promise(resolve => pending.push(resolve)),
        });
        const key = cacheKey(59.91, 10.75, 'celsius');
        await settle();
        pending.splice(0); // the initial directory listing may have queued reads
        service._loading.clear();
        service._load(key);
        service._load(key); // the editor replaced the file while it was being read
        assertEqual(pending.length, 1);
        pending.shift()(JSON.stringify({temperature: 1, fetched_at: 100}));
        await settle();
        assertEqual(pending.length, 1, 'the changed file is read again');
        pending.shift()(JSON.stringify({temperature: 2, fetched_at: 200}));
        await settle();
        assertEqual(service._data.get(key).temperature, 2);
        service.destroy();
    }
}
