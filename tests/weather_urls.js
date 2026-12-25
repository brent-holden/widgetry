// Prints Open-Meteo URLs, cache keys and a parsed forecast for the cases in
// CASES.json (tests/test_lib_parity.py).
//   gjs -m tests/weather_urls.js CASES.json
import GLib from 'gi://GLib';

import {airQualityUrl, cloudsUrl} from '../gnome-extension/lib/sources.js';
import {
    forecastUrl, geocodingUrl, parseForecast, providerCacheKey,
} from '../gnome-extension/lib/weatherproviders.js';

const read = path => JSON.parse(new TextDecoder().decode(GLib.file_get_contents(path)[1]));
const cases = read(ARGV[0]);
print(JSON.stringify({
    forecast: cases.forecast.map(([lat, lon, units]) => forecastUrl(lat, lon, units)),
    geocoding: cases.geocoding.map(name => geocodingUrl(name)),
    air: cases.coordinates.map(([lat, lon]) => airQualityUrl(lat, lon)),
    clouds: cases.coordinates.map(([lat, lon]) => cloudsUrl(lat, lon)),
    keys: cases.keys.map(([lat, lon, units, id]) =>
        providerCacheKey(lat, lon, units, id ? {id} : null)),
    parsedForecast: parseForecast(cases.payload, 'celsius', 1234),
}));