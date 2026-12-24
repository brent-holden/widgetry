import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';

import {cardModel} from '../../gnome-extension/lib/cards.js';
import {Online} from '../../gnome-extension/lib/online.js';
import {assert, assertEqual, describe, it} from './harness.js';
import {sleep, withEnv} from './helpers.js';

function png(rgba) {
    const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, 256, 256);
    pixbuf.fill(rgba);
    const [ok, bytes] = pixbuf.save_to_bufferv('png', [], []);
    assert(ok, 'encoded a test tile');
    return bytes;
}

const MAPS = JSON.stringify({
    host: 'https://tiles.example', radar: {past: [{time: 1798125600, path: '/v2/radar/abc'}]},
});

describe('rain radar', () => {
    it('composes basemap and radar tiles into one cached picture', async () => {
        const root = GLib.dir_make_tmp('widgetry-radar-XXXXXX');
        await withEnv('XDG_CACHE_HOME', root, () => withEnv('WIDGETRY_WEATHER_OFFLINE', null, () =>
            withEnv('WIDGETRY_NO_HOST_ACCESS', null, async () => {
                const base = png(0x203040FF), rain = png(0x00FF0080);
                const urls = [];
                const fetch = url => {
                    urls.push(url);
                    if (url.includes('rainviewer'))
                        return Promise.resolve([200, new TextEncoder().encode(MAPS)]);
                    if (url.startsWith('https://gibs.earthdata.nasa.gov/'))
                        return Promise.resolve([200, base]);
                    if (url.startsWith('https://tiles.example/v2/radar/abc/256/7/'))
                        return Promise.resolve([200, rain]);
                    return Promise.resolve([404, new Uint8Array()]);
                };
                let updates = 0;
                const online = new Online(() => updates++, {fetch});
                const widget = {
                    id: 'r1', type: 'radar', refresh: 600,
                    options: {location: 'Boston', latitude: 42.3601, longitude: -71.0589, area: 'local', basemap: 'dark'},
                };
                assertEqual(online.data(widget), null);
                for (let i = 0; i < 50 && !updates; i++)
                    await sleep(20);
                const data = online.data(widget);
                assert(data?.path?.startsWith(`${root}/widgetry/radar/`), `composed ${JSON.stringify(data)}`);
                assertEqual(data.time, 1798125600);
                const picture = GdkPixbuf.Pixbuf.new_from_file(data.path);
                assertEqual([picture.get_width(), picture.get_height()], [512, 320]);
                const tiles = urls.filter(url => url.startsWith('https://gibs.earthdata.nasa.gov/')).length;
                assert(tiles >= 4 && tiles <= 9, `fetched ${tiles} basemap tiles`);
                assert(GLib.file_test(`${root}/widgetry/tiles/dark/7`, GLib.FileTest.IS_DIR), 'basemap cached');

                // The same frame again: no new picture, and basemap tiles come from disk.
                urls.length = 0;
                online.refresh(widget);
                online.data(widget);
                for (let i = 0; i < 50 && !urls.length; i++)
                    await sleep(20);
                await sleep(50);
                assertEqual(urls.filter(url => !url.includes('rainviewer')), []);

                const model = cardModel(widget, null, null, new Date(1798126200 * 1000), data);
                assertEqual([model.layout, model.marker, model.caption], ['photo', true, 'Boston · 10 min ago']);
                assertEqual(model.link, 'https://www.rainviewer.com/map.html?loc=42.3601,-71.0589,7');
                online.destroy();
            })));
    });

    it('reports an unreachable radar service', async () => {
        await withEnv('WIDGETRY_WEATHER_OFFLINE', null, () => withEnv('WIDGETRY_NO_HOST_ACCESS', null, async () => {
            let done = false;
            const online = new Online(() => {
                done = true;
            }, {fetch: () => Promise.resolve([null, new Uint8Array()])});
            const widget = {
                id: 'r2', type: 'radar', refresh: 600,
                options: {location: '', latitude: 52.52, longitude: 13.405, area: 'wide', basemap: 'light'},
            };
            online.data(widget);
            for (let i = 0; i < 50 && !done; i++)
                await sleep(20);
            assertEqual(online.data(widget)?.error, 'unreachable');
            online.destroy();
        }));
    });
});
