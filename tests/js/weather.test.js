import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {airQualityUrl, cloudsUrl} from '../../gnome-extension/lib/sources.js';
import {VERSION} from '../../gnome-extension/lib/version.js';
import {
    FRESH_SECONDS, PlaceSearch, USER_AGENT, WeatherService, cacheKey, forecastUrl,
    geocodingUrl, parseForecast, parseGeocoding,
} from '../../gnome-extension/lib/weather.js';
import {openMeteo, providerCacheKey} from '../../gnome-extension/lib/weatherproviders.js';
import {assert, assertEqual, assertThrows, describe, it} from './harness.js';
import {sleep, withEnv} from './helpers.js';

// Exact pre-abstraction Open-Meteo URLs: these are the compatibility contract.
const FORECAST_CELSIUS =
    'https://api.open-meteo.com/v1/forecast?latitude=52.5200&longitude=13.4050' +
    '&current=temperature_2m%2Capparent_temperature%2Crelative_humidity_2m%2Cweather_code%2Cis_day%2C' +
    'wind_speed_10m%2Cwind_direction_10m%2Cwind_gusts_10m' +
    '&hourly=wind_speed_10m%2Cwind_direction_10m%2Cwind_gusts_10m' +
    '&daily=weather_code%2Ctemperature_2m_max%2Ctemperature_2m_min' +
    '&timezone=auto&forecast_days=4&forecast_hours=24&temperature_unit=celsius&wind_speed_unit=kmh';
const FORECAST_FAHRENHEIT =
    'https://api.open-meteo.com/v1/forecast?latitude=52.5200&longitude=-13.4050' +
    '&current=temperature_2m%2Capparent_temperature%2Crelative_humidity_2m%2Cweather_code%2Cis_day%2C' +
    'wind_speed_10m%2Cwind_direction_10m%2Cwind_gusts_10m' +
    '&hourly=wind_speed_10m%2Cwind_direction_10m%2Cwind_gusts_10m' +
    '&daily=weather_code%2Ctemperature_2m_max%2Ctemperature_2m_min' +
    '&timezone=auto&forecast_days=4&forecast_hours=24&temperature_unit=fahrenheit&wind_speed_unit=mph';
const AIR_QUALITY =
    'https://air-quality-api.open-meteo.com/v1/air-quality?latitude=45.5234&longitude=-122.6762' +
    '&current=us_aqi,european_aqi,pm2_5,pm10,ozone,grass_pollen,birch_pollen,alder_pollen,' +
    'ragweed_pollen,mugwort_pollen,olive_pollen&timezone=auto';
const CLOUDS =
    'https://api.open-meteo.com/v1/forecast?latitude=45.5234&longitude=-122.6762' +
    '&hourly=cloud_cover&forecast_days=2&timeformat=unixtime&timezone=auto';

const fakeProvider = {
    id: 'fake',
    name: 'Fake',
    forecastUrl: (latitude, longitude, units) =>
        `https://fake.invalid/forecast?lat=${latitude}&lon=${longitude}&units=${units}`,
    parseForecast: (payload, units, fetchedAt) => ({
        temperature: payload?.marker === 'fake-forecast' ? 42 : -1,
        units, fetched_at: fetchedAt, marker: payload?.marker,
    }),
    geocodingUrl: (name, count = 6) =>
        `https://fake.invalid/geocode?name=${encodeURIComponent(name)}&count=${count}`,
    parseGeocoding: payload => [
        {
            name: payload?.marker === 'fake-geocode' ? 'Fakeville' : 'Wrongville',
            region: 'Test', label: 'Fakeville, Test', latitude: 1, longitude: 2,
        },
    ],
    airQualityUrl: (latitude, longitude) => `https://fake.invalid/air?lat=${latitude}&lon=${longitude}`,
    parseAirQuality: () => ({fake: 'air'}),
    cloudsUrl: (latitude, longitude) => `https://fake.invalid/clouds?lat=${latitude}&lon=${longitude}`,
    parseClouds: () => [[1, 2]],
};

function removeTree(path) {
    const root = Gio.File.new_for_path(path);
    if (!root.query_exists(null))
        return;
    const info = root.query_info('standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    if (info.get_file_type() === Gio.FileType.DIRECTORY) {
        const children = root.enumerate_children(
            'standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        let child;
        while ((child = children.next_file(null)) !== null)
            removeTree(root.get_child(child.get_name()).get_path());
        children.close(null);
    }
    root.delete(null);
}

// A deterministic stand-in for Soup.Session: no network, and the provider's
// URL is captured so the test can prove which backend was asked.
function fakeSession(payload, urls) {
    return {
        send_and_read_async(message, _priority, _cancellable, callback) {
            urls.push(message.get_uri().to_string());
            message.get_status = () => 200;
            callback(this, {});
        },
        send_and_read_finish() {
            return new GLib.Bytes(new TextEncoder().encode(JSON.stringify(payload)));
        },
        abort() {},
    };
}

const weatherWidget = () => ({
    type: 'weather', refresh: 900,
    options: {latitude: 52.52, longitude: 13.405, units: 'celsius'},
});

describe('weather providers', () => {
    it('keeps the Open-Meteo compatibility wrappers', () => {
        assertEqual(openMeteo.id, 'open-meteo');
        assertEqual(forecastUrl(52.52, 13.405, 'fahrenheit'),
            openMeteo.forecastUrl(52.52, 13.405, 'fahrenheit'));
        assertEqual(geocodingUrl('New York'), openMeteo.geocodingUrl('New York', 6));
        const payload = {current: {temperature_2m: 5, weather_code: 3, is_day: 0}};
        assertEqual(parseForecast(payload, 'celsius', 100),
            openMeteo.parseForecast(payload, 'celsius', 100));
        assertEqual(parseGeocoding({results: []}), []);
    });

    it('keeps Open-Meteo URLs byte-compatible', () => {
        assertEqual(forecastUrl(52.52, 13.405, 'celsius'), FORECAST_CELSIUS);
        assertEqual(forecastUrl(52.52, -13.405, 'fahrenheit'), FORECAST_FAHRENHEIT);
        assertEqual(geocodingUrl('New York'),
            'https://geocoding-api.open-meteo.com/v1/search?name=New+York&count=6&language=en&format=json');
        assertEqual(geocodingUrl('Zürich (CH)'),
            'https://geocoding-api.open-meteo.com/v1/search?name=Z%C3%BCrich+%28CH%29&count=6&language=en&format=json');
        assertEqual(geocodingUrl("St. John's a&b=c"),
            'https://geocoding-api.open-meteo.com/v1/search?name=St.+John%27s+a%26b%3Dc&count=6&language=en&format=json');
        assertEqual(airQualityUrl(45.52345, -122.67621), AIR_QUALITY);
        assertEqual(cloudsUrl(45.52345, -122.67621), CLOUDS);
    });

    it('suffixes cache keys only for non-default providers', () => {
        const base = '52.520_m13.405_celsius';
        assertEqual(cacheKey(52.52, -13.405, 'celsius'), base);
        assertEqual(cacheKey(52.52, -13.405, 'celsius', openMeteo), base);
        assertEqual(cacheKey(52.52, -13.405, 'celsius', null), base);
        assertEqual(cacheKey(52.52, -13.405, 'celsius', {name: 'no id'}), base);
        assertEqual(cacheKey(52.52, -13.405, 'celsius', fakeProvider), `${base}_fake`);
        assertEqual(providerCacheKey(52.52, -13.405, 'celsius', fakeProvider), `${base}_fake`);
    });

    it('searches through the injected provider', async () => {
        const urls = [];
        const search = new PlaceSearch({
            offline: () => false,
            provider: fakeProvider,
            fetch: url => {
                urls.push(url);
                return Promise.resolve(new TextEncoder().encode(
                    JSON.stringify({marker: 'fake-geocode'})));
            },
        });
        assertEqual(await search.search(' Fakeville '), [
            {name: 'Fakeville', region: 'Test', label: 'Fakeville, Test', latitude: 1, longitude: 2},
        ]);
        assertEqual(urls, [fakeProvider.geocodingUrl('Fakeville', 6)]);
        search.destroy();
    });

    it('uses the fake provider for forecasts and keeps its cache file separate', async () => {
        const root = GLib.dir_make_tmp('widgetry-weather-forecast-XXXXXX');
        try {
            await withEnv('WIDGETRY_CACHE_DIR', root, async () => {
                await withEnv('WIDGETRY_WEATHER_OFFLINE', null, async () => {
                    const directory = GLib.build_filenamev([root, 'weather']);
                    GLib.mkdir_with_parents(directory, 0o700);
                    const base = cacheKey(52.52, 13.405, 'celsius');
                    const fakeKey = cacheKey(52.52, 13.405, 'celsius', fakeProvider);
                    const fresh = GLib.get_real_time() / 1e6;
                    const defaultPath = GLib.build_filenamev([directory, `${base}.json`]);
                    GLib.file_set_contents(defaultPath, `${JSON.stringify({
                        temperature: 1, fetched_at: fresh, marker: 'open-meteo',
                    })}\n`);

                    const urls = [];
                    const service = new WeatherService(() => {}, {provider: fakeProvider});
                    service._session = fakeSession({marker: 'fake-forecast'}, urls);
                    let data = null;
                    for (let attempt = 0; attempt < 200; attempt++) {
                        data = service.get(weatherWidget());
                        if (data?.marker === 'fake-forecast')
                            break;
                        // eslint-disable-next-line no-await-in-loop
                        await sleep(10);
                    }
                    assertEqual(urls, [fakeProvider.forecastUrl(52.52, 13.405, 'celsius')]);
                    assertEqual(data?.marker, 'fake-forecast');
                    assertEqual(data?.temperature, 42);

                    const fakePath = GLib.build_filenamev([directory, `${fakeKey}.json`]);
                    for (let attempt = 0; attempt < 200 &&
                        !GLib.file_test(fakePath, GLib.FileTest.EXISTS); attempt++) {
                        // eslint-disable-next-line no-await-in-loop
                        await sleep(10);
                    }
                    service.destroy();
                    assertEqual(GLib.file_test(fakePath, GLib.FileTest.EXISTS), true);
                    const fakeOnDisk = JSON.parse(new TextDecoder().decode(
                        GLib.file_get_contents(fakePath)[1]));
                    assertEqual(fakeOnDisk.marker, 'fake-forecast');
                    // The Open-Meteo entry is untouched by the fake provider.
                    assertEqual(JSON.parse(new TextDecoder().decode(
                        GLib.file_get_contents(defaultPath)[1])).marker, 'open-meteo');

                    // A default service reads the default file, not the fake one.
                    const plain = new WeatherService(() => {});
                    let plainData = null;
                    for (let attempt = 0; attempt < 200; attempt++) {
                        plainData = plain.get(weatherWidget());
                        if (plainData)
                            break;
                        // eslint-disable-next-line no-await-in-loop
                        await sleep(10);
                    }
                    assertEqual(plainData?.marker, 'open-meteo');
                    plain.destroy();
                });
            });
        } finally {
            removeTree(root);
        }
    });

    it('current() loads the cache asynchronously and fetches stale data', async () => {
        const root = GLib.dir_make_tmp('widgetry-weather-current-XXXXXX');
        try {
            await withEnv('WIDGETRY_CACHE_DIR', root, async () => {
                await withEnv('WIDGETRY_WEATHER_OFFLINE', null, async () => {
                    const directory = GLib.build_filenamev([root, 'weather']);
                    GLib.mkdir_with_parents(directory, 0o700);
                    const key = cacheKey(52.52, 13.405, 'celsius');
                    const path = GLib.build_filenamev([directory, `${key}.json`]);
                    const now = GLib.get_real_time() / 1e6;
                    GLib.file_set_contents(path, `${JSON.stringify({
                        temperature: 7, fetched_at: now, daily: [],
                    })}\n`);

                    const urls = [];
                    const service = new WeatherService(() => {});
                    service._session = fakeSession({current: {temperature_2m: 5}}, urls);
                    const fresh = await service.current(weatherWidget());
                    assertEqual(fresh.temperature, 7);
                    assertEqual(urls, []); // fresh cache: no request
                    service.destroy();

                    GLib.file_set_contents(path, `${JSON.stringify({
                        temperature: 7, fetched_at: now - 3600, daily: [],
                    })}\n`);
                    const staleUrls = [];
                    const stale = new WeatherService(() => {});
                    stale._session = fakeSession({
                        current: {temperature_2m: 5, weather_code: 1},
                    }, staleUrls);
                    const data = await stale.current(weatherWidget());
                    assertEqual(data.temperature, 5);
                    assertEqual(staleUrls, [forecastUrl(52.52, 13.405, 'celsius')]);
                    stale.destroy();
                    const onDisk = JSON.parse(new TextDecoder().decode(
                        GLib.file_get_contents(path)[1]));
                    assertEqual(onDisk.temperature, 5);
                });
            });
        } finally {
            removeTree(root);
        }
    });

    it('current() uses the FRESH_SECONDS boundary like Python', async () => {
    const root = GLib.dir_make_tmp('widgetry-weather-boundary-XXXXXX');
    try {
        await withEnv('WIDGETRY_CACHE_DIR', root, async () => {
            await withEnv('WIDGETRY_WEATHER_OFFLINE', null, async () => {
                const directory = GLib.build_filenamev([root, 'weather']);
                GLib.mkdir_with_parents(directory, 0o700);
                const key = cacheKey(52.52, 13.405, 'celsius');
                const path = GLib.build_filenamev([directory, `${key}.json`]);
                GLib.file_set_contents(path, `${JSON.stringify({
                    temperature: 7, fetched_at: 1000, daily: [],
                })}\n`);

                const freshUrls = [];
                const fresh = new WeatherService(() => {});
                fresh._now = () => 1000 + FRESH_SECONDS - 1;
                fresh._session = fakeSession({current: {temperature_2m: 5}}, freshUrls);
                const cached = await fresh.current(weatherWidget());
                assertEqual(cached.temperature, 7);
                assertEqual(freshUrls, []); // one second inside the fresh window
                fresh.destroy();

                const staleUrls = [];
                const stale = new WeatherService(() => {});
                stale._now = () => 1000 + FRESH_SECONDS;
                stale._session = fakeSession({current: {temperature_2m: 5}}, staleUrls);
                const data = await stale.current(weatherWidget());
                assertEqual(data.temperature, 5);
                assertEqual(staleUrls, [forecastUrl(52.52, 13.405, 'celsius')]);
                stale.destroy();
            });
        });
    } finally {
        removeTree(root);
    }
});

it('current() falls back to stale data only when a saved reading exists', async () => {
    const root = GLib.dir_make_tmp('widgetry-weather-failure-XXXXXX');
    try {
        await withEnv('WIDGETRY_CACHE_DIR', root, async () => {
            await withEnv('WIDGETRY_WEATHER_OFFLINE', null, async () => {
                const directory = GLib.build_filenamev([root, 'weather']);
                GLib.mkdir_with_parents(directory, 0o700);
                const key = cacheKey(52.52, 13.405, 'celsius');
                GLib.file_set_contents(GLib.build_filenamev([directory, `${key}.json`]),
                    `${JSON.stringify({temperature: 7, fetched_at: 1, daily: []})}\n`);
                const failing = {
                    send_and_read_async(_message, _priority, _cancellable, callback) {
                        callback(this, {});
                    },
                    send_and_read_finish() {
                        throw new Error('connection refused');
                    },
                    abort() {},
                };
                const service = new WeatherService(() => {}, {quiet: true});
                service._session = failing;
                const data = await service.current(weatherWidget());
                assertEqual(data.temperature, 7);
                assertEqual(data.stale, true);
                service.destroy();

                const empty = new WeatherService(() => {}, {quiet: true});
                empty._session = failing;
                const error = await assertThrows(() => empty.current({
                    options: {latitude: 1, longitude: 2, units: 'celsius'},
                }), /could not reach the weather service/);
                assertEqual(error.message, 'could not reach the weather service');
                empty.destroy();
            });
        });
    } finally {
        removeTree(root);
    }
});

it('current() returns null without coordinates', async () => {
    const service = new WeatherService(() => {});
    try {
        assertEqual(await service.current({options: {}}), null);
        assertEqual(await service.current({options: {latitude: null, longitude: 2}}), null);
    } finally {
        service.destroy();
    }
});

it('notifies onUpdate before a slow cache write finishes', async () => {
        const root = GLib.dir_make_tmp('widgetry-weather-update-XXXXXX');
        try {
            await withEnv('WIDGETRY_CACHE_DIR', root, async () => {
                await withEnv('WIDGETRY_WEATHER_OFFLINE', null, async () => {
                    let updates = 0;
                    const service = new WeatherService(() => { updates++; });
                    service._session = fakeSession({current: {temperature_2m: 5}}, []);
                    let finishWrite;
                    service._writeCache = () => new Promise(resolve => {
                        finishWrite = resolve;
                    });
                    const pending = service._request('key', 52.52, 13.405, 'celsius');
                    for (let attempt = 0; attempt < 100 && updates === 0; attempt++)
                        await sleep(5);
                    assertEqual(updates, 1); // redraw is not held up by the cache
                    finishWrite();
                    await pending;
                    service.destroy();
                });
            });
        } finally {
            removeTree(root);
        }
    });

    it('current() returns the saved reading as stale when offline', async () => {
        const root = GLib.dir_make_tmp('widgetry-weather-offline-XXXXXX');
        try {
            await withEnv('WIDGETRY_CACHE_DIR', root, async () => {
                await withEnv('WIDGETRY_WEATHER_OFFLINE', '1', async () => {
                    const directory = GLib.build_filenamev([root, 'weather']);
                    GLib.mkdir_with_parents(directory, 0o700);
                    const key = cacheKey(52.52, 13.405, 'celsius');
                    const path = GLib.build_filenamev([directory, `${key}.json`]);
                    GLib.file_set_contents(path, `${JSON.stringify({
                        temperature: 7, fetched_at: 1, daily: [],
                    })}\n`);
                    const service = new WeatherService(() => {});
                    const data = await service.current(weatherWidget());
                    service.destroy();
                    assertEqual(data.temperature, 7);
                    assertEqual(data.stale, true);
                });
            });
        } finally {
            removeTree(root);
        }
    });

    it('treats a null provider as Open-Meteo', async () => {
        const urls = [];
        const search = new PlaceSearch({
            provider: null,
            offline: () => false,
            fetch: url => {
                urls.push(url);
                return Promise.resolve(new TextEncoder().encode('{}'));
            },
        });
        assertEqual(await search.search('Portland'), []);
        assertEqual(urls, [geocodingUrl('Portland')]);
        search.destroy();
    });

    it('treats a null service provider as Open-Meteo', async () => {
        const root = GLib.dir_make_tmp('widgetry-weather-null-XXXXXX');
        try {
            await withEnv('WIDGETRY_CACHE_DIR', root, async () => {
                await withEnv('WIDGETRY_WEATHER_OFFLINE', null, async () => {
                    const urls = [];
                    const service = new WeatherService(() => {}, {provider: null});
                    service._session = fakeSession({current: {temperature_2m: 5}}, urls);
                    service._loaded.add(cacheKey(52.52, 13.405, 'celsius'));
                    let data = null;
                    for (let attempt = 0; attempt < 50; attempt++) {
                        data = service.get(weatherWidget());
                        if (data)
                            break;
                        // eslint-disable-next-line no-await-in-loop
                        await sleep(10);
                    }
                    assertEqual(data?.temperature, 5);
                    assertEqual(urls, [forecastUrl(52.52, 13.405, 'celsius')]);
                    service.destroy();
                });
            });
        } finally {
            removeTree(root);
        }
    });

    it('uses the provider for service cache keys and forecast requests', async () => {
        const root = GLib.dir_make_tmp('widgetry-weather-provider-XXXXXX');
        try {
            await withEnv('WIDGETRY_CACHE_DIR', root, async () => {
                const service = new WeatherService(() => {}, {provider: fakeProvider});
                const keys = [];
                service._load = key => keys.push(key);
                service.get({
                    type: 'weather', refresh: 900,
                    options: {latitude: 52.52, longitude: 13.405, units: 'celsius'},
                });
                assertEqual(keys, ['52.520_13.405_celsius_fake']);
                service.destroy();

                const plain = new WeatherService(() => {});
                const plainKeys = [];
                plain._load = key => plainKeys.push(key);
                plain.get({
                    type: 'weather', refresh: 900,
                    options: {latitude: 52.52, longitude: 13.405, units: 'celsius'},
                });
                assertEqual(plainKeys, ['52.520_13.405_celsius']);
                plain.destroy();

                await withEnv('WIDGETRY_WEATHER_OFFLINE', null, async () => {
                    const throwing = new WeatherService(() => {}, {
                        provider: {
                            ...fakeProvider,
                            forecastUrl() {
                                throw new Error('fake forecast URL used');
                            },
                        },
                    });
                    await assertThrows(
                        () => throwing._fetch('key', 52.52, 13.405, 'celsius'),
                        /fake forecast URL used/);
                    throwing.destroy();
                });
            });
        } finally {
            GLib.rmdir(root);
        }
    });
});
describe('test-only weather endpoints', () => {
    const geo = 'http://127.0.0.1:9/geo';
    const forecast = 'http://127.0.0.1:9/forecast';

    async function withOverrides(testValue, body) {
        await withEnv('WIDGETRY_GEOCODING_URL', geo, async () => {
            await withEnv('WIDGETRY_FORECAST_URL', forecast, async () => {
                await withEnv('WIDGETRY_TEST', testValue, body);
            });
        });
    }

    it('ignores endpoint overrides unless WIDGETRY_TEST=1', async () => {
        for (const value of [null, '0', 'true', 'yes']) {
            await withOverrides(value, async () => {
                assert(geocodingUrl('Testville').startsWith(
                    'https://geocoding-api.open-meteo.com/v1/search?'), String(value));
                assert(forecastUrl(52.52, 13.405, 'celsius').startsWith(
                    'https://api.open-meteo.com/v1/forecast?'), String(value));
            });
        }
        await withOverrides('1', async () => {
            assert(geocodingUrl('Testville').startsWith(`${geo}?`),
                'the test geocoding override is active');
            assert(forecastUrl(52.52, 13.405, 'celsius').startsWith(`${forecast}?`),
                'the test forecast override is active');
        });
    });

    it('falls back to production URLs for empty overrides in test mode', async () => {
        await withEnv('WIDGETRY_TEST', '1', async () => {
            await withEnv('WIDGETRY_GEOCODING_URL', '', async () => {
                await withEnv('WIDGETRY_FORECAST_URL', '', async () => {
                    assert(geocodingUrl('Testville').startsWith(
                        'https://geocoding-api.open-meteo.com/'));
                    assert(forecastUrl(1, 2, 'celsius').startsWith(
                        'https://api.open-meteo.com/'));
                });
            });
        });
    });
});

describe('weather identity', () => {
    it('uses the shared version in USER_AGENT', () => {
        assertEqual(USER_AGENT, `Widgetry/${VERSION} (GNOME Shell extension)`);
        assertEqual(VERSION, '0.9.0');
    });
});
