import GLib from 'gi://GLib';

import {PlaceSearch, geocodingUrl, parseGeocoding} from '../../gnome-extension/lib/weather.js';
import {assertEqual, assertThrows, describe, it} from './harness.js';
import {withEnv} from './helpers.js';

const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const fixture = name => GLib.file_get_contents(`${here}/../fixtures/geocoding/${name}.json`)[1];

describe('geocoding', () => {
    it('builds the Open-Meteo search URL like urlencode', () => {
        assertEqual(geocodingUrl('New York'),
            'https://geocoding-api.open-meteo.com/v1/search?name=New+York&count=6&language=en&format=json');
    });

    it('parses results and skips malformed ones', () => {
        const places = parseGeocoding(JSON.parse(new TextDecoder().decode(fixture('portland'))));
        assertEqual(places.map(place => place.label),
            ['Portland, Oregon, United States', 'Portland, Maine, United States', 'Portland, Australia']);
        assertEqual(parseGeocoding(null), []);
    });

    it('parses malformed and unicode fixtures like weather.py', () => {
        const parse = name => parseGeocoding(JSON.parse(new TextDecoder().decode(fixture(name))));
        assertEqual(parse('malformed'), [
            {name: 'Kept', region: '', label: 'Kept', latitude: 0, longitude: 0},
        ]);
        assertEqual(parse('unicode'), [
            {name: 'São Paulo', region: 'São Paulo, Brazil', label: 'São Paulo, São Paulo, Brazil',
                latitude: -23.5475, longitude: -46.63611},
            {name: 'Zürich', region: 'Switzerland', label: 'Zürich, Switzerland',
                latitude: 47.36667, longitude: 8.55},
            {name: 'Nameless', region: '', label: 'Nameless', latitude: 1, longitude: 2},
        ]);
    });

    // The offline switch stays set; these searches are told they may use
    // their fake fetch (nothing here can reach the network).
    it('searches through the injected fetch', async () => {
        const urls = [];
        const search = new PlaceSearch({offline: () => false, fetch: url => {
            urls.push(url);
            return Promise.resolve(fixture('portland'));
        }});
        assertEqual((await search.search(' Portland ')).length, 3);
        assertEqual(urls, [geocodingUrl('Portland')]);
        await assertThrows(() => search.search('  '), /enter a city name/);
        await assertThrows(() => search.search('x'.repeat(121)), /too long/);
        search.destroy();
    });

    it('makes no request in offline mode', () => withEnv('WIDGETRY_WEATHER_OFFLINE', '1', async () => {
        let requests = 0;
        const search = new PlaceSearch({fetch: () => {
            requests++;
            return Promise.resolve(fixture('portland'));
        }});
        await assertThrows(() => search.search('Portland'), /offline/);
        assertEqual(requests, 0);
        search.destroy();
    }));

    it('refuses oversized responses and reports cancellation', async () => {
        const big = new PlaceSearch({offline: () => false, fetch: () => Promise.resolve(new Uint8Array(512 * 1024 + 1))});
        await assertThrows(() => big.search('x'), /too large/);
        let release;
        const slow = new PlaceSearch({offline: () => false, fetch: () => new Promise(resolve => {
            release = resolve;
        })});
        const pending = slow.search('Portland');
        slow.destroy();
        release(fixture('portland'));
        await assertThrows(() => pending, /cancelled/);
    });
});
