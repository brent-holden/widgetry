// Render every widget type with the Shell renderer to a PNG.
//   gjs -m tests/render_smoke.js [output.png]
import Cairo from 'cairo';
import GLib from 'gi://GLib';

import {History, drawCard, frost, measure, palette, viewModel} from '../gnome-extension/lib/render.js';

const output = ARGV[0] || GLib.build_filenamev([GLib.get_tmp_dir(), 'widgetry-render-smoke.png']);
const snapshot = {
    cpu: {percent: 34, cores: 16, load: [1.69, 1.5, 1.2]},
    memory: {total: 68e9, available: 39.7e9, used: 27.1e9, percent: 40},
    network: {received_per_second: 2.4e6, transmitted_per_second: 1.8e5},
    battery: {name: 'BAT0', percent: 82, status: 'Discharging', charging: false, full: false},
    temperature: {sensor: 'x86_pkg_temp', celsius: 81},
    uptime: 376000,
    system: {hostname: 'fedora-laptop', os: 'Fedora Linux 45 (Workstation Edition)', kernel: '7.3.9-300.fc45.x86_64'},
};
const history = new History();
for (let i = 0; i < 60; i++) {
    history.record({
        ...snapshot,
        cpu: {...snapshot.cpu, percent: 20 + (i * 37 % 40)},
        network: {received_per_second: (i * 7919 % 13) * 2e5, transmitted_per_second: (i % 5) * 4e4},
    });
}

const defaults = {
    clock: {show_date: true, show_seconds: false, time_format: '24-hour'},
    cpu: {show_bar: true}, memory: {show_bar: true},
    disk: {path: '/', show_bar: true}, network: {show_bar: false},
    battery: {show_bar: true}, temperature: {show_bar: false}, uptime: {},
    system: {show_os: true, show_host: true},
    note: {text: 'Dentist at 3:30. Call Mom back about the holiday plans.', align: 'left'},
    fact: {category: 'mixed'},
    weather: {location: 'Berlin', latitude: 52.52, longitude: 13.41, units: 'celsius', show_forecast: true},
};
const kinds = Object.keys(defaults);
const extras = {
    now: new Date(2026, 11, 23, 9, 41),
    disk: {path: '/', total: 1e12, free: 7.6e11, used: 2.4e11, percent: 25},
    fact: 'Linux memory marked as cache or buffers can usually be reclaimed for applications.',
    weather: {
        temperature: -3.4, apparent: -7, code: 2, is_day: true, units: 'celsius',
        fetched_at: new Date(2026, 11, 23, 9, 40).getTime() / 1000,
        daily: [
            {date: '2026-12-23', code: 2, max: 9.2, min: 2.1},
            {date: '2026-12-24', code: 61, max: 8.0, min: 3.4},
            {date: '2026-12-25', code: 71, max: 1.0, min: -3.2},
            {date: '2026-12-26', code: 95, max: 4.6, min: -1.0},
        ],
    },
};

// A small red "wallpaper" exercises the frosted-glass path.
const wall = new Cairo.ImageSurface(Cairo.Format.ARGB32, 16, 16);
const wallCr = new Cairo.Context(wall);
wallCr.setSourceRGB(0.8, 0.2, 0.3);
wallCr.paint();
wallCr.$dispose();
const backdrop = {surface: frost(wall), x: -20, y: -20, scale: 40};

const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 620, 1300);
const cr = new Cairo.Context(surface);
const gradient = new Cairo.LinearGradient(0, 0, 620, 1300);
gradient.addColorStopRGBA(0, 0.15, 0.22, 0.42, 1);
gradient.addColorStopRGBA(1, 0.45, 0.25, 0.45, 1);
cr.setSource(gradient);
cr.paint();

const colors = palette('dark', 'blue', 0.9);
let x = 30;
let y = 30;
for (const kind of kinds) {
    const widget = {type: kind, title: kind[0].toUpperCase() + kind.slice(1), options: defaults[kind]};
    const model = viewModel(widget, snapshot, history, extras);
    const expected = measure(model, 260);
    if (y + expected > 1270) {
        x += 290;
        y = 30;
    }
    cr.save();
    cr.translate(x, y);
    const height = drawCard(cr, model, 260, colors, backdrop);
    cr.restore();
    if (Math.abs(height - expected) > 0.5)
        throw new Error(`${kind}: measure ${expected} != draw ${height}`);
    y += height + 20;
}
cr.$dispose();
surface.writeToPNG(output);
print(`RENDER_SMOKE_OK ${kinds.length} widgets -> ${output}`);