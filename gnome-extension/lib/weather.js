// Weather from Open-Meteo for the Widgetry extension (mirrors widgetry/weather.py).
//
// Only the coordinates of the city the user picked are sent. Results are
// cached in $XDG_CACHE_HOME/widgetry/weather (a private directory), shared
// with the editor, so the service is asked at most once per location every
// 15 minutes. The cache is read and written asynchronously; a directory
// monitor picks up forecasts the editor fetched.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {LatestWriter, decodeText, ensurePrivateDir, listDirAsync, readTextAsync} from './io.js';
import {VERSION} from './version.js';
import {
    FORECAST_URL,
    GEOCODING_URL,
    openMeteo,
    providerCacheKey,
} from './weatherproviders.js';

// Bumped with each release (scripts and tests check it against metadata).
export const USER_AGENT = `Widgetry/${VERSION} (GNOME Shell extension)`;

// Open-Meteo names stay here as compatibility wrappers; the implementation
// lives in weatherproviders.js so other backends can be plugged in.
export {FORECAST_URL, GEOCODING_URL, openMeteo};
export const FRESH_SECONDS = 15 * 60;
export const RETRY_SECONDS = 5 * 60;
const MAX_RESPONSE_BYTES = 512 * 1024;
const FAHRENHEIT_REGIONS = ['US', 'LR', 'MM', 'BS', 'BZ', 'KY', 'PW', 'FM', 'MH'];

const CONDITIONS = {
    0: ['Clear', 'clear'],
    1: ['Mainly clear', 'partly'],
    2: ['Partly cloudy', 'partly'],
    3: ['Overcast', 'cloudy'],
    45: ['Fog', 'fog'],
    48: ['Freezing fog', 'fog'],
    51: ['Light drizzle', 'drizzle'],
    53: ['Drizzle', 'drizzle'],
    55: ['Heavy drizzle', 'drizzle'],
    56: ['Freezing drizzle', 'drizzle'],
    57: ['Freezing drizzle', 'drizzle'],
    61: ['Light rain', 'rain'],
    63: ['Rain', 'rain'],
    65: ['Heavy rain', 'rain'],
    66: ['Freezing rain', 'rain'],
    67: ['Freezing rain', 'rain'],
    71: ['Light snow', 'snow'],
    73: ['Snow', 'snow'],
    75: ['Heavy snow', 'snow'],
    77: ['Snow grains', 'snow'],
    80: ['Rain showers', 'rain'],
    81: ['Rain showers', 'rain'],
    82: ['Violent showers', 'rain'],
    85: ['Snow showers', 'snow'],
    86: ['Snow showers', 'snow'],
    95: ['Thunderstorm', 'thunder'],
    96: ['Thunderstorm, hail', 'thunder'],
    99: ['Thunderstorm, hail', 'thunder'],
};

export function condition(code) {
    return CONDITIONS[Number.parseInt(code, 10)] || ['Unknown', 'cloudy'];
}

export function resolveUnits(units) {
    if (units === 'celsius' || units === 'fahrenheit')
        return units;
    for (const variable of ['LC_ALL', 'LC_MEASUREMENT', 'LANG']) {
        const value = GLib.getenv(variable);
        if (value) {
            const region = value.split('.')[0].split('@')[0];
            const country = region.includes('_') ? region.split('_').pop().toUpperCase() : '';
            return FAHRENHEIT_REGIONS.includes(country) ? 'fahrenheit' : 'celsius';
        }
    }
    return 'celsius';
}

export function ageText(fetchedAt, now) {
    const seconds = Math.max(0, Math.floor(now - fetchedAt));
    if (seconds < 90)
        return 'just now';
    if (seconds < 3600)
        return `${Math.floor(seconds / 60)} min ago`;
    if (seconds < 86400)
        return `${Math.floor(seconds / 3600)} h ago`;
    return `${Math.floor(seconds / 86400)} d ago`;
}

export function cacheKey(latitude, longitude, units, provider = openMeteo) {
    return providerCacheKey(latitude, longitude, units, provider);
}

export function forecastUrl(latitude, longitude, units) {
    return openMeteo.forecastUrl(latitude, longitude, units);
}

export function geocodingUrl(name, count = 6) {
    return openMeteo.geocodingUrl(name, count);
}

export function parseForecast(payload, units, fetchedAt) {
    return openMeteo.parseForecast(payload, units, fetchedAt);
}

// Places from an Open-Meteo geocoding response (mirrors parse_geocoding).
export function parseGeocoding(payload) {
    return openMeteo.parseGeocoding(payload);
}

// City search for the preferences (mirrors weather.search). `fetch(url,
// cancellable)` resolves the response bytes; tests pass a fake. Offline mode
// (WIDGETRY_WEATHER_OFFLINE) refuses before any request.
export class PlaceSearch {
    constructor({fetch = null, offline = () => Boolean(GLib.getenv('WIDGETRY_WEATHER_OFFLINE')),
        provider = openMeteo} = {}) {
        this._fetch = fetch;
        this._offline = offline;
        this._provider = provider ?? openMeteo;
        this._session = null;
        this._cancellable = new Gio.Cancellable();
    }

    _soupFetch(url, cancellable) {
        this._session ??= new Soup.Session({user_agent: USER_AGENT, timeout: 15});
        const message = Soup.Message.new('GET', url);
        return new Promise((resolve, reject) => {
            this._session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable, (session, result) => {
                let bytes;
                try {
                    bytes = session.send_and_read_finish(result);
                } catch (error) {
                    if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        reject(error);
                    else
                        reject(new Error('could not reach the weather service'));
                    return;
                }
                if (message.get_status() !== Soup.Status.OK) {
                    reject(new Error(
                        `the weather service answered HTTP ${message.get_status()}`));
                    return;
                }
                resolve(bytes.get_data() ?? new Uint8Array());
            });
        });
    }

    async search(name) {
        const query = String(name ?? '').trim();
        if (!query)
            throw new Error('enter a city name');
        if ([...query].length > 120)
            throw new Error('the city name is too long');
        if (this._offline())
            throw new Error('weather lookups are disabled (offline mode)');
        const url = this._provider.geocodingUrl(query, 6);
        const bytes = await (this._fetch ? this._fetch(url, this._cancellable) : this._soupFetch(url, this._cancellable));
        if (this._cancellable.is_cancelled())
            throw new Error('the search was cancelled');
        if (bytes.length > MAX_RESPONSE_BYTES)
            throw new Error('the weather service response was too large');
        let payload;
        try {
            payload = JSON.parse(decodeText(bytes));
        } catch (_error) {
            throw new Error('unexpected response from the weather service');
        }
        return this._provider.parseGeocoding(payload);
    }

    get cancelled() {
        return this._cancellable.is_cancelled();
    }

    destroy() {
        this._cancellable.cancel();
        this._session?.abort();
        this._session = null;
    }
}

function cacheDirectory() {
    const override = GLib.getenv('WIDGETRY_CACHE_DIR');
    const base = override || GLib.build_filenamev([GLib.get_user_cache_dir(), 'widgetry']);
    return GLib.build_filenamev([base, 'weather']);
}

function parseCache(text) {
    if (text === null || text.length > MAX_RESPONSE_BYTES)
        return null;
    try {
        const data = JSON.parse(text);
        return data && typeof data.temperature === 'number' ? data : null;
    } catch (_error) {
        return null;
    }
}

// `read` is injectable for tests (readTextAsync).
export class WeatherService {
    constructor(onUpdate, {read = readTextAsync, provider = openMeteo, quiet = false} = {}) {
        this._onUpdate = onUpdate;
        this._read = read;
        this._provider = provider ?? openMeteo;
        // The CLI must stay as silent as Python; the Shell keeps its logs.
        this._quiet = Boolean(quiet);
        this._writer = new LatestWriter();
        this._data = new Map();
        this._loaded = new Set();
        this._loading = new Set();
        this._loadWaiters = new Map(); // key -> in-flight read, for awaiters
        this._stale = new Set(); // changed while being read: read again
        this._inflight = new Set();
        this._retryAt = new Map();
        this._cancellable = new Gio.Cancellable();
        this._session = null;
        this._directory = cacheDirectory();
        this._privateDirectory = null;
        this._monitor = null;
        this._monitorId = 0;
        this._watch();
    }

    destroy() {
        this._cancellable.cancel();
        if (this._monitor) {
            this._monitor.disconnect(this._monitorId);
            this._monitor.cancel();
        }
        this._monitor = null;
        if (this._session)
            this._session.abort();
        this._session = null;
        this._onUpdate = null;
        this._data.clear();
    }

    _now() {
        return GLib.get_real_time() / 1e6;
    }

    _path(key) {
        return GLib.build_filenamev([this._directory, `${key}.json`]);
    }

    // The editor writes forecasts here too; reload a file whenever it changes.
    _watch() {
        try {
            this._monitor = Gio.File.new_for_path(this._directory).monitor_directory(
                Gio.FileMonitorFlags.WATCH_MOVES, this._cancellable);
        } catch (_error) {
            return; // without a monitor the cache is still read once per key
        }
        this._monitorId = this._monitor.connect('changed', (_monitor, file, other, event) => {
            const changed = event === Gio.FileMonitorEvent.MOVED_IN || event === Gio.FileMonitorEvent.RENAMED
                ? other ?? file : file;
            const name = changed?.get_basename() ?? '';
            if (name.endsWith('.json') && event !== Gio.FileMonitorEvent.DELETED)
                this._load(name.slice(0, -'.json'.length));
        });
        listDirAsync(this._directory, this._cancellable).then(names => {
            for (const name of names.filter(item => item.endsWith('.json')))
                this._load(name.slice(0, -'.json'.length));
        });
    }

    // Resolves when this read has been applied. The directory monitor and the
    // CLI's current() both await it; repeat callers share the same read.
    _load(key) {
        if (this._cancellable.is_cancelled())
            return Promise.resolve();
        if (this._loading.has(key)) {
            this._stale.add(key);
            return this._loadWaiters.get(key) ?? Promise.resolve();
        }
        this._loading.add(key);
        const promise = this._read(this._path(key), this._cancellable).then(text => {
            this._loading.delete(key);
            this._loadWaiters.delete(key);
            if (this._cancellable.is_cancelled())
                return;
            if (this._stale.delete(key))
                this._load(key);
            this._loaded.add(key);
            const cached = parseCache(text);
            const data = this._data.get(key);
            // The editor may have fetched more recently; prefer the newer copy.
            if (cached && (!data || cached.fetched_at > data.fetched_at))
                this._data.set(key, cached);
            this._onUpdate?.();
        }, () => {
            this._loading.delete(key);
            this._loadWaiters.delete(key);
        });
        this._loadWaiters.set(key, promise);
        return promise;
    }

    _writeCache(key, data) {
        this._privateDirectory ??= ensurePrivateDir(this._directory, this._cancellable);
        return this._privateDirectory
            .then(() => this._writer.write(this._path(key), `${JSON.stringify(data)}\n`, this._cancellable))
            .catch(error => {
                this._privateDirectory = null;
                if (!this._quiet && !error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    console.warn(`Widgetry: could not cache the forecast: ${error.message}`);
            });
    }

    // The best data available now (from memory only). Refreshes it in the
    // background; the first call for a location waits for the cache file.
    get(widget) {
        const {latitude, longitude} = widget.options;
        if (typeof latitude !== 'number' || typeof longitude !== 'number')
            return null;
        const units = resolveUnits(widget.options.units);
        const key = cacheKey(latitude, longitude, units, this._provider);
        if (!this._loaded.has(key)) {
            this._load(key);
            return null;
        }
        const data = this._data.get(key);
        const interval = Math.max(FRESH_SECONDS, widget.refresh);
        const now = this._now();
        if ((!data || now - data.fetched_at >= interval) &&
                !this._inflight.has(key) && now >= (this._retryAt.get(key) || 0))
            this._fetch(key, latitude, longitude, units);
        return data || null;
    }

    _fetch(key, latitude, longitude, units) {
        // Background refresh: _request records failures itself. Keep the
        // historical synchronous throw for a provider that cannot build a URL
        // (tests and misconfiguration), but never leave an unhandled rejection.
        const request = this._request(key, latitude, longitude, units);
        request.catch(() => {});
    }

    _failed(key, error) {
        this._retryAt.set(key, this._now() + RETRY_SECONDS);
        const stale = this._data.get(key);
        if (stale)
            stale.stale = true;
        if (!this._quiet)
            console.warn(`Widgetry: weather lookup failed: ${error.message}`);
        this._onUpdate?.();
    }

    // Promise-returning request used by both the background refresh and the
    // CLI's current(). Resolves with the parsed forecast after the cache has
    // been written; rejects with a user-safe message.
    _request(key, latitude, longitude, units) {
        if (GLib.getenv('WIDGETRY_WEATHER_OFFLINE'))
            return Promise.reject(new Error('weather lookups are disabled (offline mode)'));
        this._session ??= new Soup.Session({
            user_agent: USER_AGENT,
            timeout: 15,
        });
        const message = Soup.Message.new('GET', this._provider.forecastUrl(latitude, longitude, units));
        this._inflight.add(key);
        return new Promise((resolve, reject) => {
            this._session.send_and_read_async(
                message, GLib.PRIORITY_LOW, this._cancellable, (session, result) => {
                    this._inflight.delete(key);
                    let bytes;
                    try {
                        bytes = session.send_and_read_finish(result);
                    } catch (error) {
                        if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                            reject(error);
                            return;
                        }
                        const failure = new Error('could not reach the weather service');
                        this._failed(key, failure);
                        reject(failure);
                        return;
                    }
                    let data;
                    try {
                        if (message.get_status() !== Soup.Status.OK)
                            throw new Error(`the weather service answered HTTP ${message.get_status()}`);
                        if (bytes.get_size() > MAX_RESPONSE_BYTES)
                            throw new Error('the weather service response was too large');
                        let payload;
                        try {
                            payload = JSON.parse(decodeText(bytes.get_data()));
                        } catch (_error) {
                            throw new Error('unexpected response from the weather service');
                        }
                        data = this._provider.parseForecast(payload, units, this._now());
                    } catch (error) {
                        if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                            reject(error);
                            return;
                        }
                        this._failed(key, error);
                        reject(error);
                        return;
                    }
                    this._data.set(key, data);
                    // Redraw as soon as memory has the new data; the CLI's
                    // awaited cache write only controls when current()
                    // resolves.
                    this._onUpdate?.();
                    this._writeCache(key, data).then(() => resolve(data));
                });
        });
    }

    // Fresh cached weather for a widget, or a new lookup. Mirrors
    // widgetry/weather.py current(): a failed refresh falls back to the last
    // saved reading and marks it stale; without one it rejects.
    async current(widget) {
        const {latitude, longitude} = widget.options;
        if (typeof latitude !== 'number' || typeof longitude !== 'number')
            return null;
        const units = resolveUnits(widget.options.units);
        const key = cacheKey(latitude, longitude, units, this._provider);
        if (!this._loaded.has(key))
            await this._load(key);
        const cached = this._data.get(key) ?? null;
        if (cached && this._now() - cached.fetched_at < FRESH_SECONDS)
            return cached;
        try {
            return await this._request(key, latitude, longitude, units);
        } catch (error) {
            const stale = this._data.get(key);
            if (stale) {
                stale.stale = true;
                return stale;
            }
            throw error;
        }
    }
}
