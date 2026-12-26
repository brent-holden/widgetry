// Prints the extension's view models for tests/fixtures/model_inputs.json.
//   gjs -m tests/golden_models.js tests/fixtures/model_inputs.json
// The output was frozen from the retired Python reference; the fixtures are
// never regenerated.
//
// The mapping helpers are exported so tests can build exactly the same
// models. Set globalThis.__WIDGETRY_GOLDEN_LIB before importing to suppress
// the command-line output.

import GLib from 'gi://GLib';

import {WIDGET_DEFAULTS} from '../gnome-extension/lib/config.js';
import {dailyFact} from '../gnome-extension/lib/facts.js';
import {History, viewModel} from '../gnome-extension/lib/render.js';

// Python provider shapes (snake_case) -> the JS providers' field names.
export const DATA_RENAMES = {
    art_path: 'artPath', fetched_at: 'fetchedAt', has_calendars: 'hasCalendars',
    checked_at: 'checkedAt',
};

export function localDate(iso) {
    const [date, time] = iso.split('T');
    const [year, month, day] = date.split('-').map(Number);
    const [hours, minutes, seconds] = time.split(':').map(Number);
    return new Date(year, month - 1, day, hours, minutes, seconds);
}

export function jsData(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data))
        return data;
    return Object.fromEntries(Object.entries(data).map(([key, value]) =>
        [DATA_RENAMES[key] ?? key, value]));
}

export function plain(value) {
    if (value instanceof Set)
        return [...value].sort();
    if (Array.isArray(value))
        return value.map(plain);
    if (value && typeof value === 'object')
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]));
    return value === undefined ? null : value;
}

// Build the raw view model for one fixture case, with the case's environment
// applied for the duration of the build (viewModel reads env for a few
// providers). The raw model is what the renderers consume.
export function buildRawModel(item) {
    const saved = Object.keys(item.env).map(name => [name, GLib.getenv(name)]);
    for (const [name, value] of Object.entries(item.env))
        GLib.setenv(name, value, true);
    try {
        const widget = {
            id: 'golden', type: item.type, title: item.title, width: item.width,
            options: {...WIDGET_DEFAULTS[item.type].options, ...item.options},
        };
        const history = new History();
        for (const [key, values] of Object.entries(item.history))
            values.forEach(value => history.push(key, value));
        const now = localDate(item.now);
        const extras = {
            now, clockFormat: item.clock_format, data: jsData(item.data), weather: item.weather,
            disk: item.disk,
        };
        if (item.type === 'fact')
            extras.fact = dailyFact(widget.options.category, now);
        return viewModel(widget, item.snapshot, history, extras);
    } finally {
        for (const [name, value] of saved) {
            if (value === null)
                GLib.unsetenv(name);
            else
                GLib.setenv(name, value, true);
        }
    }
}

export function buildModel(item) {
    return plain(buildRawModel(item));
}

export function buildModels(cases) {
    const out = {};
    for (const item of cases)
        out[item.id] = buildModel(item);
    return out;
}

export function loadCases(path) {
    const [, bytes] = GLib.file_get_contents(path);
    return JSON.parse(new TextDecoder().decode(bytes)).cases;
}

if (!globalThis.__WIDGETRY_GOLDEN_LIB) {
    const cases = loadCases(ARGV[0]);
    print(JSON.stringify(buildModels(cases)));
}