// Weather provider interface and the shipped Open-Meteo implementation.
//
// A provider is a plain object:
//   { id, name,
//     forecastUrl(lat, lon, units), parseForecast(payload, units, fetchedAt),
//     geocodingUrl(name, count), parseGeocoding(payload),
//     airQualityUrl(lat, lon), parseAirQuality(payload),
//     cloudsUrl(lat, lon), parseClouds(payload) }
//
// The air-quality and cloud parsers/builders are pure functions that already
// live in sources.js; importing them here (and never the other way around)
// keeps the module graph acyclic. weather.js re-exports the Open-Meteo names
// as compatibility wrappers for existing callers and tests.

import GLib from 'gi://GLib';

import {
    airQualityUrl,
    cloudsUrl,
    parseAirQuality,
    parseClouds,
} from './sources.js';

export const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
export const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';

// Test-only endpoint overrides. They are honoured only when WIDGETRY_TEST=1
// so a normal session can never be redirected by a stray environment
// variable; the production defaults above are always used otherwise.
function testEndpoint(name) {
    if (GLib.getenv('WIDGETRY_TEST') !== '1')
        return null;
    return GLib.getenv(name) || null;
}

export function forecastUrl(latitude, longitude, units) {
    const base = testEndpoint('WIDGETRY_FORECAST_URL') ?? FORECAST_URL;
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
    return `${base}?${encoded}`;
}

// Python's urllib.parse.urlencode: spaces become "+", and !'()* are escaped too.
function formEncode(value) {
    return encodeURIComponent(String(value))
        .replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
        .replace(/%20/g, '+');
}

export function geocodingUrl(name, count = 6) {
    const base = testEndpoint('WIDGETRY_GEOCODING_URL') ?? GEOCODING_URL;
    const query = {name, count: String(count), language: 'en', format: 'json'};
    return `${base}?${Object.entries(query).map(([key, value]) =>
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

export const openMeteo = {
    id: 'open-meteo',
    name: 'Open-Meteo',
    forecastUrl,
    parseForecast,
    geocodingUrl,
    parseGeocoding,
    airQualityUrl,
    parseAirQuality,
    cloudsUrl,
    parseClouds,
};

// Cache keys keep their historical form for Open-Meteo; another provider gets
// an id suffix so two backends never share a cache entry.
export function providerCacheKey(latitude, longitude, units, provider = openMeteo) {
    provider ??= openMeteo;
    const base = `${latitude.toFixed(3)}_${longitude.toFixed(3)}_${units}`.replace(/-/g, 'm');
    const id = provider.id;
    return !id || id === openMeteo.id ? base : `${base}_${id}`;
}