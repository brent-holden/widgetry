// Renderer matrix: every widget type in every theme, palettes, high contrast,
// measure == draw, non-blank output, and per-widget fonts.
//
// This is the JS-side regression net for tests/test_render.py. Detailed font
// geometry stays in font.test.js; scene/preview behavior in scene.test.js;
// extended-card PNG smoke in cards_smoke.js (run by tests/test_js.py); and
// general PNG smoke in render_smoke.js.
import Cairo from 'cairo';

import {highContrast} from '../../gnome-extension/lib/a11y.js';
import {WIDGET_DEFAULTS, WIDGET_TYPES} from '../../gnome-extension/lib/config.js';
import {
    History, drawCard, drawWeatherIcon, frost, levelColor, measure, palette,
    paletteFor, viewModel,
} from '../../gnome-extension/lib/render.js';
import {condition} from '../../gnome-extension/lib/weather.js';
import {assert, assertEqual, describe, it} from './harness.js';
import {nonBlank, pixel, readPixels} from './pixels.js';

const NOW = new Date(2026, 11, 23, 9, 41);
const NOW_S = NOW.getTime() / 1000;
const CARD_WIDTH = 250;
const MAX_HEIGHT = 1400;

const SNAPSHOT = {
    cpu: {percent: 34, cores: 8, load: [1.5, 1.2, 1.0]},
    memory: {total: 64e9, available: 40e9, used: 24e9, percent: 37.5},
    network: {
        received: 1, transmitted: 1,
        received_per_second: 2.4e6, transmitted_per_second: 1.8e5,
    },
    battery: {name: 'BAT0', percent: 82, status: 'Discharging', charging: false, full: false},
    temperature: {sensor: 'x86_pkg_temp', celsius: 58},
    uptime: 376000,
    cores: [12, 45, 8, 92, 30, 5, 66, 18],
    disk_io: {read_per_second: 48e6, write_per_second: 6.2e6, busy: 0.3, disks: 1},
    system: {hostname: 'render-host', os: 'Fedora Linux 45', kernel: '7.3.9'},
};

const HISTORY = new History();
for (let index = 0; index < 60; index++) {
    HISTORY.record({
        ...SNAPSHOT,
        cpu: {...SNAPSHOT.cpu, percent: (index * 7) % 100},
        network: {
            received_per_second: (index * 7919 % 13) * 2e5,
            transmitted_per_second: (index % 5) * 4e4,
        },
        disk_io: {
            read_per_second: 40e6 * Math.sin(index / 5) ** 2,
            write_per_second: 5e6 * (index % 5),
        },
    });
}

const WEATHER = {
    temperature: -3.4, apparent: -7, humidity: 80, wind: 12, wind_direction: 315,
    wind_gusts: 20, code: 2, is_day: true, units: 'celsius', fetched_at: NOW_S - 60,
    daily: [
        {date: '2026-12-23', code: 2, max: 9.2, min: 2.1},
        {date: '2026-12-24', code: 61, max: 8.0, min: 3.4},
        {date: '2026-12-25', code: 71, max: 1.0, min: -3.2},
        {date: '2026-12-26', code: 95, max: 4.6, min: -1.0},
    ],
};

const at = (day, hour, minute = 0) =>
    new Date(2026, 11, day, hour, minute).getTime() / 1000;

// Safe, deterministic provider payloads for the rich-state pass. Types not
// listed here get null and render their loading/empty state.
const DATA = {
    netperf: {
        host: '192.168.0.1', last: 12.3, samples: [10, 12, 11, 15, 12.3],
        jitter: 1.2, loss: 0.01, quality: 'Excellent',
    },
    now_playing: {
        player: 'Player', status: 'Playing', title: 'Midnight City', artist: 'M83',
        length: 243, position: 101, artPath: null, fetchedAt: NOW_S,
    },
    calendar: {
        hasCalendars: true,
        events: [
            {summary: 'Design review', start: at(23, 11), end: at(23, 12)},
            {summary: 'Christmas Day', start: at(25, 0), end: at(26, 0)},
        ],
    },
    processes: [
        {name: 'firefox', cpu: 18.4, memory: 3.1e9, count: 14},
        {name: 'gnome-shell', cpu: 6.2, memory: 6.1e8, count: 1},
    ],
    gpu: {vendor: 'Intel', driver: 'i915', busy: 0.42, temp: 55},
    devices: [
        {name: 'Mouse', kind: 'Mouse', percent: 85, charging: false, full: false},
        {name: 'Headphones', kind: 'Headphones', percent: 14, charging: false, full: false},
    ],
    updates: {system: 2, flatpak: 1, checkedAt: NOW_S - 600},
    command: {status: 'ok', output: 'hello\nworld'},
    air_quality: {us_aqi: 42, pm2_5: 5.3, pm10: 9.1, ozone: 82, pollen: {grass: 35}},
    iss: {iss: {latitude: 1, longitude: 2, velocity: 27600}, kp: 3},
    radar: {path: null, time: NOW_S},
};

const LOCATION = {location: 'Berlin', latitude: 52.52, longitude: 13.41};
const OPTIONS = {
    weather: {...LOCATION, units: 'celsius', show_forecast: true},
    wind: {...LOCATION, units: 'celsius', show_hourly: true, hours: 6, show_peak: true},
    sky: {location: 'Boston', latitude: 42.36, longitude: -71.06, show_moon: true},
    air_quality: {...LOCATION, index: 'us', show_pollen: true},
    iss: LOCATION,
    stargazing: LOCATION,
    radar: {...LOCATION, area: 'local', basemap: 'dark'},
};

function widgetFor(type, font, rich) {
    const widget = {
        id: `render-${type}`,
        type,
        title: WIDGET_DEFAULTS[type].title,
        width: CARD_WIDTH,
        options: JSON.parse(JSON.stringify(WIDGET_DEFAULTS[type].options)),
    };
    if (rich && OPTIONS[type])
        Object.assign(widget.options, OPTIONS[type]);
    if (font) {
        widget.font_family = font.family;
        widget.font_scale = font.scale;
    }
    return widget;
}

function build(type, {theme = 'dark', font = null, contrast = false, rich = false} = {}) {
    const widget = widgetFor(type, font, rich);
    const extras = {now: NOW, clockFormat: '24h'};
    if (rich) {
        Object.assign(extras, {
            data: DATA[type] ?? null,
            weather: WEATHER,
            disk: {path: '/', total: 1e12, free: 7.5e11, used: 2.5e11, percent: 25},
            fact: 'Linux memory marked as cache or buffers can usually be reclaimed.',
        });
    }
    const model = viewModel(widget, SNAPSHOT, HISTORY, extras);
    let colors = paletteFor(widget, {theme, accent: 'blue', opacity: 0.9}, true);
    if (contrast)
        colors = highContrast(colors);
    return {widget, model, colors};
}

function checkRender(type, options, label, {minHeight = 1, maxHeight = MAX_HEIGHT} = {}) {
    const {widget, model, colors} = build(type, options);
    const expected = measure(model, widget.width, colors.font);
    assert(Number.isFinite(expected) && expected >= minHeight && expected <= maxHeight,
        `${label}: measured height ${expected} outside ${minHeight}..${maxHeight}`);
    const surface = new Cairo.ImageSurface(
        Cairo.Format.ARGB32, 360, Math.ceil(expected) + 20);
    const cr = new Cairo.Context(surface);
    const drawn = drawCard(cr, model, widget.width, colors);
    assertEqual(drawn, expected, `${label}: measure != draw`);
    assert(nonBlank(surface), `${label}: nothing was drawn`);
    cr.$dispose();
}

describe('renderer matrix', () => {
    for (const theme of ['auto', 'light', 'dark', 'transparent']) {
        it(`draws every default widget in the ${theme} theme, non-blank`, () => {
            for (const type of WIDGET_TYPES) {
                // Same bounds as tests/test_render.py's
                // test_every_widget_draws_in_every_theme.
                checkRender(type, {theme}, `${type}/${theme}`, {minHeight: 90, maxHeight: 300});
            }
        });
    }

    it('draws provider-rich states with measure == draw and visible output', () => {
        for (const type of WIDGET_TYPES)
            checkRender(type, {theme: 'dark', rich: true}, `${type}/rich`);
    });
});

describe('palettes', () => {
    it('resolves automatic themes and keeps transparent cards background-free', () => {
        assertEqual(palette('auto', 'blue', 0.9, true).name, 'dark');
        assertEqual(palette('auto', 'blue', 0.9, false).name, 'light');
        const transparent = palette('transparent', 'blue', 0.9);
        assertEqual([transparent.bg, transparent.bgTop, transparent.border, transparent.tint],
            [null, null, null, null]);
        assert(transparent.textShadow);
        for (const theme of ['light', 'dark']) {
            const colors = palette(theme, 'blue', 0.9);
            assertEqual(colors.border[3], 0, `${theme} has no outline by default`);
        }
    });

    it('uses every accent and falls back to blue for an unknown one', () => {
        for (const accent of ['blue', 'teal', 'green', 'yellow', 'orange', 'red', 'purple']) {
            const colors = palette('dark', accent, 0.9);
            assertEqual(colors.accent.length, 3, accent);
            assert(colors.accent.every(channel => channel >= 0 && channel <= 1), accent);
        }
        assertEqual(palette('dark', 'chartreuse', 0.9).accent, palette('dark', 'blue', 0.9).accent);
    });

    it('applies opacity to the card surfaces', () => {
        const solid = palette('dark', 'blue', 1);
        const faded = palette('dark', 'blue', 0.5);
        assert(faded.bg[3] < solid.bg[3]);
        assert(faded.bgTop[3] < solid.bgTop[3]);
        assertEqual(palette('light', 'blue', 0.5).bg[3], 0.93 * 0.5);
    });
});

describe('gauge rendering', () => {
    it('starts the ring arc without a stray line from the title', () => {
        for (const theme of ['auto', 'light', 'dark', 'transparent']) {
            for (const kind of ['cpu', 'memory', 'disk', 'battery', 'temperature', 'gpu']) {
                const model = {
                    layout: 'gauge', kind, title: kind.toUpperCase(), value: '34%',
                    primary: 'primary', secondary: 'secondary', fraction: 0.34,
                    history: [],
                };
                const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 250, 170);
                const cr = new Cairo.Context(surface);
                drawCard(cr, model, 250, palette(theme, 'blue', 0.9, true));
                const image = readPixels(surface);
                // These points sit on the line the old arc() bug stroked from
                // the title to the ring; (120, y) is the same vertical
                // background gradient with no ink.
                for (const [x, y] of [[44, 33], [45, 33], [46, 33], [60, 50]]) {
                    assertEqual(pixel(image, x, y), pixel(image, 120, y),
                        `${kind}/${theme} at ${x},${y}`);
                }
                cr.$dispose();
            }
        }
    });
});

describe('weather icons', () => {
    it('draws every code by day and night, directly and in the weather card', () => {
        for (const code of [0, 2, 3, 45, 53, 63, 73, 95]) {
            const [description, icon] = condition(code);
            for (const isDay of [true, false]) {
                const label = `${code} (${description}) ${isDay ? 'day' : 'night'}`;
                const colors = palette('dark', 'blue', 0.9);
                const iconSurface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 80, 80);
                const iconCr = new Cairo.Context(iconSurface);
                drawWeatherIcon(iconCr, icon, 4, 4, 64, colors, isDay);
                assert(nonBlank(iconSurface), `${label}: icon is blank`);
                iconCr.$dispose();

                const widget = {
                    id: 'weather', type: 'weather', title: 'Weather', width: 260,
                    options: {
                        ...WIDGET_DEFAULTS.weather.options,
                        location: 'Berlin', latitude: 52.52, longitude: 13.41,
                        units: 'celsius', show_forecast: true,
                    },
                };
                const model = viewModel(widget, SNAPSHOT, HISTORY, {
                    now: NOW, clockFormat: '24h',
                    weather: {...WEATHER, code, is_day: isDay},
                });
                const measured = measure(model, 260);
                assertEqual(measured, 210, `${label}: weather card height`);
                const cardSurface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 320, 260);
                const cardCr = new Cairo.Context(cardSurface);
                assertEqual(drawCard(cardCr, model, 260, colors), measured,
                    `${label}: measure != draw`);
                assert(nonBlank(cardSurface), `${label}: weather card is blank`);
                cardCr.$dispose();
            }
        }
    });
});

describe('frosted cards', () => {
    it('uses the backdrop behind the card', () => {
        const red = new Cairo.ImageSurface(Cairo.Format.ARGB32, 8, 8);
        const redCr = new Cairo.Context(red);
        redCr.setSourceRGB(1, 0, 0);
        redCr.paint();
        redCr.$dispose();

        const widget = {
            id: 'uptime', type: 'uptime', title: 'Uptime', width: 260,
            options: {...WIDGET_DEFAULTS.uptime.options},
        };
        const model = viewModel(widget, SNAPSHOT, HISTORY, {now: NOW, clockFormat: '24h'});
        const colors = palette('dark', 'blue', 0.9);
        const plain = new Cairo.ImageSurface(Cairo.Format.ARGB32, 300, 160);
        const frosted = new Cairo.ImageSurface(Cairo.Format.ARGB32, 300, 160);
        const plainCr = new Cairo.Context(plain);
        const frostedCr = new Cairo.Context(frosted);
        drawCard(plainCr, model, 260, colors);
        drawCard(frostedCr, model, 260, colors,
            {surface: frost(red), x: -10, y: -10, scale: 40});
        // Inside the card, below the text: the frosted card shows red through.
        const plainPixel = pixel(readPixels(plain), 240, 98);
        const frostedPixel = pixel(readPixels(frosted), 240, 98);
        assert(frostedPixel[0] > plainPixel[0] + 40,
            `frosted red ${frostedPixel} should exceed plain ${plainPixel}`);
        assert(frostedPixel[0] > frostedPixel[1],
            `frosted pixel should be red-dominant: ${frostedPixel}`);
        plainCr.$dispose();
        frostedCr.$dispose();
    });
});

describe('level colors', () => {
    it('warns at high use and inverts the scale for battery', () => {
        const accent = palette('dark', 'blue', 0.9).accent;
        const warn = [0.929, 0.588, 0.0];
        const critical = [0.902, 0.176, 0.259];
        assertEqual(levelColor('cpu', 0.50, accent), accent);
        assertEqual(levelColor('cpu', 0.80, accent), warn);
        assertEqual(levelColor('cpu', 0.95, accent), critical);
        assertEqual(levelColor('battery', 0.95, accent), accent);
        assertEqual(levelColor('battery', 0.15, accent), warn);
        assertEqual(levelColor('battery', 0.05, accent), critical);
    });
});

describe('high contrast rendering', () => {
    for (const theme of ['dark', 'light']) {
        it(`draws every widget type with the ${theme} high-contrast palette`, () => {
            const colors = highContrast(palette(theme, 'blue', 0.4));
            assertEqual(colors.highContrast, true);
            assertEqual(colors.tint, null);
            for (const type of WIDGET_TYPES) {
                checkRender(type, {theme, contrast: true}, `${type}/${theme}/high-contrast`,
                    {minHeight: 90, maxHeight: 300});
            }
        });
    }
});

describe('per-widget font rendering', () => {
    for (const theme of ['dark', 'light']) {
        it(`draws every widget type with a family and scale override (${theme})`, () => {
            const font = {family: 'Cantarell', scale: 1.5};
            for (const type of WIDGET_TYPES)
                checkRender(type, {theme, font}, `${type}/${theme}/font`);
        });
    }
});