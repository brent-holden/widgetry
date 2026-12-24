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

// Bumped with each release (scripts and tests check it against metadata).
export const USER_AGENT = 'Widgetry/0.8.2 (GNOME Shell extension)';

export const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
export const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';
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

export function cacheKey(latitude, longitude, units) {
    return `${latitude.toFixed(3)}_${longitude.toFixed(3)}_${units}`.replace(/-/g, 'm');
}

export function forecastUrl(latitude, longitude, units) {
    const query = {
        latitude: latitude.toFixed(4),
        longitude: longitude.toFixed(4),
        current: 'temperature_2m,apparent_temperature,relative_humidity_2m,' +
            'weather_code,is_day,wind_speed_10m,wind_direction_10m,wind_gusts_10m',
        hourly: 'wind_speed_10m,wind_direction_10m,wind_gusts_10m',
        daily: 'weather_code,temperature_2m_max,temperature_2m_min',
        timezone: 'auto',
        forecast_days: '4',
        forecast_hours: '24',
        temperature_unit: units,
        wind_speed_unit: units === 'fahrenheit' ? 'mph' : 'kmh',
    };
    const encoded = Object.entries(query)
        .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
        .join('&');
    return `${FORECAST_URL}?${encoded}`;
}

// Python's urllib.parse.urlencode: spaces become "+", and !'()* are escaped too.
function formEncode(value) {
    return encodeURIComponent(String(value))
        .replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
        .replace(/%20/g, '+');
}

export function geocodingUrl(name, count = 6) {
    const query = {name, count: String(count), language: 'en', format: 'json'};
    return `${GEOCODING_URL}?${Object.entries(query).map(([key, value]) =>
        `${formEncode(key)}=${formEncode(value)}`).join('&')}`;
}

function number(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function parseForecast(payload, units, fetchedAt) {
    if (!payload || typeof payload !== 'object' || typeof payload.current !== 'object')
        throw new Error('unexpected response from the weather service');
    const current = payload.current;
    const temperature = number(current.temperature_2m);
    if (temperature === null)
        throw new Error('the weather service returned no temperature');
    const daily = payload.daily && typeof payload.daily === 'object' ? payload.daily : {};
    const days = [];
    const dates = Array.isArray(daily.time) ? daily.time : [];
    for (let index = 0; index < Math.min(4, dates.length); index++) {
        const code = daily.weather_code?.[index];
        const high = number(daily.temperature_2m_max?.[index]);
        const low = number(daily.temperature_2m_min?.[index]);
        if (code === undefined || high === null || low === null)
            break;
        days.push({date: String(dates[index]), code: Number(code), max: high, min: low});
    }
    const hourly = payload.hourly && typeof payload.hourly === 'object' ? payload.hourly : {};
    const windHourly = [];
    const times = Array.isArray(hourly.time) ? hourly.time : [];
    for (let index = 0; index < Math.min(24, times.length); index++) {
        const speed = number(hourly.wind_speed_10m?.[index]);
        const direction = number(hourly.wind_direction_10m?.[index]);
        if (speed === null || direction === null)
            break;
        const gusts = number(hourly.wind_gusts_10m?.[index]);
        windHourly.push({time: String(times[index]), speed, direction, gusts});
    }
    return {
        temperature,
        apparent: number(current.apparent_temperature),
        humidity: number(current.relative_humidity_2m),
        wind: number(current.wind_speed_10m),
        wind_direction: number(current.wind_direction_10m),
        wind_gusts: number(current.wind_gusts_10m),
        wind_hourly: windHourly,
        code: Number(current.weather_code) || 0,
        is_day: current.is_day !== 0,
        units,
        daily: days,
        fetched_at: fetchedAt,
    };
}

// Places from an Open-Meteo geocoding response (mirrors parse_geocoding).
export function parseGeocoding(payload) {
    const results = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload.results : null;
    const places = [];
    for (const item of Array.isArray(results) ? results : []) {
        if (!item || typeof item !== 'object')
            continue;
        const latitude = number(item.latitude);
        const longitude = number(item.longitude);
        if (latitude === null || longitude === null || typeof item.name !== 'string')
            continue;
        const region = [item.admin1, item.country].filter(part => typeof part === 'string' && part).join(', ');
        places.push({
            name: item.name, region, label: region ? `${item.name}, ${region}` : item.name, latitude, longitude,
        });
    }
    return places;
}

// City search for the preferences (mirrors weather.search). `fetch(url,
// cancellable)` resolves the response bytes; tests pass a fake. Offline mode
// (WIDGETRY_WEATHER_OFFLINE) refuses before any request.
export class PlaceSearch {
    constructor({fetch = null, offline = () => Boolean(GLib.getenv('WIDGETRY_WEATHER_OFFLINE'))} = {}) {
        this._fetch = fetch;
        this._offline = offline;
        this._session = null;
        this._cancellable = new Gio.Cancellable();
    }

    _soupFetch(url, cancellable) {
        this._session ??= new Soup.Session({user_agent: USER_AGENT, timeout: 15});
        const message = Soup.Message.new('GET', url);
        return new Promise((resolve, reject) => {
            this._session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable, (session, result) => {
                try {
                    const bytes = session.send_and_read_finish(result);
                    if (message.get_status() !== Soup.Status.OK)
                        throw new Error(`the weather service answered HTTP ${message.get_status()}`);
                    resolve(bytes.get_data() ?? new Uint8Array());
                } catch (error) {
                    reject(error);
                }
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
        const url = geocodingUrl(query);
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
        return parseGeocoding(payload);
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
    constructor(onUpdate, {read = readTextAsync} = {}) {
        this._onUpdate = onUpdate;
        this._read = read;
        this._writer = new LatestWriter();
        this._data = new Map();
        this._loaded = new Set();
        this._loading = new Set();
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

    _load(key) {
        if (this._cancellable.is_cancelled())
            return;
        if (this._loading.has(key)) {
            this._stale.add(key);
            return;
        }
        this._loading.add(key);
        this._read(this._path(key), this._cancellable).then(text => {
            this._loading.delete(key);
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
        });
    }

    _writeCache(key, data) {
        this._privateDirectory ??= ensurePrivateDir(this._directory, this._cancellable);
        this._privateDirectory
            .then(() => this._writer.write(this._path(key), `${JSON.stringify(data)}\n`, this._cancellable))
            .catch(error => {
                this._privateDirectory = null;
                if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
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
        const key = cacheKey(latitude, longitude, units);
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
        if (GLib.getenv('WIDGETRY_WEATHER_OFFLINE'))
            return;
        if (!this._session) {
            this._session = new Soup.Session({
                user_agent: USER_AGENT,
                timeout: 15,
            });
        }
        this._inflight.add(key);
        const message = Soup.Message.new('GET', forecastUrl(latitude, longitude, units));
        this._session.send_and_read_async(
            message, GLib.PRIORITY_LOW, this._cancellable, (session, result) => {
                this._inflight.delete(key);
                try {
                    const bytes = session.send_and_read_finish(result);
                    if (message.get_status() !== Soup.Status.OK)
                        throw new Error(`HTTP ${message.get_status()}`);
                    if (bytes.get_size() > MAX_RESPONSE_BYTES)
                        throw new Error('response too large');
                    const payload = JSON.parse(decodeText(bytes.get_data()));
                    const data = parseForecast(payload, units, this._now());
                    this._data.set(key, data);
                    this._writeCache(key, data);
                } catch (error) {
                    if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                    this._retryAt.set(key, this._now() + RETRY_SECONDS);
                    const stale = this._data.get(key);
                    if (stale)
                        stale.stale = true;
                    console.warn(`Widgetry: weather lookup failed: ${error.message}`);
                }
                this._onUpdate?.();
            });
    }
}
