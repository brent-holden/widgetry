// Prints the extension's view models for tests/fixtures/model_inputs.json.
//   gjs -m tests/golden_models.js tests/fixtures/model_inputs.json
// tests/test_golden.py compares the output with the Python reference.

import GLib from 'gi://GLib';

import {WIDGET_DEFAULTS} from '../gnome-extension/lib/config.js';
import {dailyFact} from '../gnome-extension/lib/facts.js';
import {History, viewModel} from '../gnome-extension/lib/render.js';

// Python provider shapes (snake_case) -> the JS providers' field names.
const DATA_RENAMES = {
    art_path: 'artPath', fetched_at: 'fetchedAt', has_calendars: 'hasCalendars',
    checked_at: 'checkedAt',
};

function localDate(iso) {
    const [date, time] = iso.split('T');
    const [year, month, day] = date.split('-').map(Number);
    const [hours, minutes, seconds] = time.split(':').map(Number);
    return new Date(year, month - 1, day, hours, minutes, seconds);
}

function jsData(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data))
        return data;
    return Object.fromEntries(Object.entries(data).map(([key, value]) =>
        [DATA_RENAMES[key] ?? key, value]));
}

function plain(value) {
    if (value instanceof Set)
        return [...value].sort();
    if (Array.isArray(value))
        return value.map(plain);
    if (value && typeof value === 'object')
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]));
    return value === undefined ? null : value;
}

const [, bytes] = GLib.file_get_contents(ARGV[0]);
const {cases} = JSON.parse(new TextDecoder().decode(bytes));
const out = {};
for (const item of cases) {
    const saved = Object.keys(item.env).map(name => [name, GLib.getenv(name)]);
    for (const [name, value] of Object.entries(item.env))
        GLib.setenv(name, value, true);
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
    out[item.id] = plain(viewModel(widget, item.snapshot, history, extras));
    for (const [name, value] of saved) {
        if (value === null)
            GLib.unsetenv(name);
        else
            GLib.setenv(name, value, true);
    }
}
print(JSON.stringify(out));
