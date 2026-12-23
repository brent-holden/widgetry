// Render the extended widgets with the Shell renderer.
//   gjs -m tests/cards_smoke.js [output.png]
import Cairo from 'cairo';
import GLib from 'gi://GLib';

import {History, drawCard, measure, palette, viewModel} from '../gnome-extension/lib/render.js';
import {latencySummary} from '../gnome-extension/lib/providers.js';

const output = ARGV[0] || GLib.build_filenamev([GLib.get_tmp_dir(), 'widgetry-cards-smoke.png']);
const now = new Date(2026, 11, 23, 14, 41);
const ts = now.getTime() / 1000;
const snapshot = {
    cpu: {percent: 34, cores: 16, load: [1.5, 1.2, 1.0]},
    memory: {total: 64e9, available: 40e9, used: 24e9, percent: 37.5},
    network: {received_per_second: 2.4e6, transmitted_per_second: 1.8e5},
    cores: [12, 45, 8, 92, 30, 5, 66, 18, 3, 77, 24, 9, 51, 14, 88, 7],
    disk_io: {read_per_second: 48e6, write_per_second: 6.2e6, busy: 0.3},
};
const history = new History();
for (let i = 0; i < 60; i++) {
    history.record({...snapshot, disk_io: {
        read_per_second: 40e6 * Math.sin(i / 5) ** 2, write_per_second: 5e6 * ((i * 7) % 5),
    }});
}
const latency = [];
for (let i = 0; i < 57; i++)
    latency.push(Math.round((11 + 4 * Math.sin(i / 3) + (i % 17 === 0 ? 8 : 0)) * 10) / 10);
latency.push(null, 12.3, 13.1);

const at = (month, day, hour = 0, minute = 0) => new Date(2026, month - 1, day, hour, minute).getTime() / 1000;
const data = {
    netperf: {host: '192.168.0.1', ...latencySummary(latency)},
    now_playing: {
        player: 'Spotify', status: 'Playing', title: 'Midnight City', artist: 'M83',
        length: 243, position: 101, artPath: null, fetchedAt: ts,
    },
    calendar: {hasCalendars: true, events: [
        {summary: 'Design review', start: ts + 3600, end: ts + 7200},
        {summary: 'Christmas Eve dinner', start: at(12, 24, 18, 30), end: at(12, 24, 21)},
        {summary: 'Christmas Day', start: at(12, 25), end: at(12, 26)},
        {summary: 'Flight to Lisbon', start: at(12, 28, 7, 15), end: at(12, 28, 11)},
    ]},
    processes: [
        {name: 'firefox', cpu: 18.4, memory: 3.1e9, count: 14},
        {name: 'gnome-shell', cpu: 6.2, memory: 6.1e8, count: 1},
        {name: 'code', cpu: 4.9, memory: 1.9e9, count: 9},
    ],
    gpu: {vendor: 'Intel', driver: 'i915', busy: null, freq_mhz: 1450, max_mhz: 2300},
    devices: [
        {name: 'MX Master 4', kind: 'Mouse', percent: 85, charging: false, full: false},
        {name: 'WH-1000XM5', kind: 'Headphones', percent: 14, charging: false, full: false},
    ],
    updates: {system: 23, flatpak: 12, checkedAt: ts - 600},
};
const widgets = [
    ['netperf', {target: 'gateway', host: '', show_graph: true}],
    ['now_playing', {show_art: true}],
    ['calendar', {show_month: true, days: 7, max_events: 4}],
    ['processes', {sort: 'cpu', count: 5, group: true}],
    ['gpu', {show_bar: true}],
    ['world_clock', {zones: ['America/Los_Angeles', 'Europe/Lisbon', 'Asia/Tokyo'], time_format: '12-hour'}],
    ['cores', {}],
    ['disk_io', {show_graph: true}],
    ['sky', {location: 'Boston', latitude: 42.36, longitude: -71.06, show_moon: true}],
    ['devices', {include_system: false}],
    ['updates', {system: true, flatpak: true}],
];

const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 960, 1180);
const cr = new Cairo.Context(surface);
cr.setSourceRGBA(0.20, 0.16, 0.30, 1);
cr.paint();
const colors = palette('dark', 'blue', 0.9);
let x = 30;
let y = 30;
for (const [type, options] of widgets) {
    const widget = {type, title: type, options};
    const model = viewModel(widget, snapshot, history, {now, data: data[type], clockFormat: '12h'});
    const expected = measure(model, 280);
    if (y + expected > 1160) {
        x += 310;
        y = 30;
    }
    cr.save();
    cr.translate(x, y);
    const height = drawCard(cr, model, 280, colors);
    cr.restore();
    if (Math.abs(height - expected) > 0.5)
        throw new Error(`${type}: measure ${expected} != draw ${height}`);
    y += height + 20;
}
cr.$dispose();
surface.writeToPNG(output);
print(`CARDS_SMOKE_OK ${widgets.length} widgets -> ${output}`);