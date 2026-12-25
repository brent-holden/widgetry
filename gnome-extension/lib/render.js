// Cairo card renderer for the GNOME Shell extension.
//
// This mirrors widgetry/render.py so the editor's live preview and the real
// desktop look the same. Keep geometry constants and layouts in step.

import Cairo from 'cairo';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';

import GLib from 'gi://GLib';

import {formatBytes, formatDuration, formatFixed, formatRate, roundHalfEven} from './stats.js';
import {renderTemplate} from './template.js';
import {ageText, condition} from './weather.js';
import {forecastUrl, windMapUrl} from './sources.js';
import {EXTENDED, cardHeight as extendedHeight, cardModel, drawExtended} from './cards.js';

export const FONT = 'Adwaita Sans, Cantarell, Inter, sans-serif';
export const PAD = 18;
const STALE = [0.929, 0.588, 0.0];
export const RADIUS = 22;
export const SHADOW = 14;
export const HISTORY = 60;

const ACCENTS = {
    blue: [0.208, 0.518, 0.894],
    teal: [0.129, 0.565, 0.643],
    green: [0.227, 0.580, 0.290],
    yellow: [0.784, 0.533, 0.000],
    orange: [0.929, 0.357, 0.000],
    red: [0.902, 0.176, 0.259],
    purple: [0.569, 0.255, 0.675],
};
const WARN = [0.929, 0.588, 0.000];
const CRITICAL = [0.902, 0.176, 0.259];
const SPARK_TYPES = ['cpu', 'memory'];

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
    'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday',
    'Saturday'];

export function lighten(color, amount) {
    return color.map(channel => channel + (1 - channel) * amount);
}

export function palette(theme, accent, opacity, darkSystem = false) {
    let resolved = theme;
    if (theme === 'auto')
        resolved = darkSystem ? 'dark' : 'light';
    const baseAccent = ACCENTS[accent] || ACCENTS.blue;
    if (resolved === 'light') {
        return {
            name: 'light',
            bg: [0.965, 0.965, 0.975, 0.93 * opacity],
            bgTop: [1.0, 1.0, 1.0, 0.97 * opacity],
            // No outline by default; the accent outline is for selection/edit mode.
            border: [0, 0, 0, 0],
            fg: [0.11, 0.12, 0.14, 1.0],
            dim: [0.11, 0.12, 0.14, 0.64],
            track: [0, 0, 0, 0.09],
            accent: baseAccent,
            shadow: 0.10,
            textShadow: false,
            tint: [0.97, 0.97, 0.98, 0.50 * opacity],
            tintTop: [1.0, 1.0, 1.0, 0.62 * opacity],
            cloud: [0.46, 0.51, 0.59],
            flake: [0.40, 0.60, 0.92],
        };
    }
    if (resolved === 'transparent') {
        return {
            name: 'transparent',
            bg: null,
            bgTop: null,
            border: null,
            fg: [1, 1, 1, 1],
            dim: [1, 1, 1, 0.78],
            track: [1, 1, 1, 0.22],
            accent: lighten(baseAccent, 0.30),
            shadow: 0,
            textShadow: true,
            tint: null,
            tintTop: null,
            cloud: [0.92, 0.94, 0.97],
            flake: [0.88, 0.94, 1.0],
        };
    }
    return {
        name: 'dark',
        bg: [0.086, 0.094, 0.118, 0.86 * opacity],
        bgTop: [0.15, 0.16, 0.20, 0.88 * opacity],
        // No outline by default; the accent outline is for selection/edit mode.
        border: [1, 1, 1, 0],
        fg: [1, 1, 1, 0.96],
        dim: [1, 1, 1, 0.64],
        track: [1, 1, 1, 0.12],
        accent: lighten(baseAccent, 0.25),
        shadow: 0.22,
        textShadow: false,
        tint: [0.06, 0.07, 0.09, 0.50 * opacity],
        tintTop: [0.14, 0.15, 0.19, 0.46 * opacity],
        cloud: [0.88, 0.90, 0.95],
        flake: [0.86, 0.93, 1.0],
    };
}

// Whole-card zoom, capped so the logical card never drops below the 140px
// minimum width. Scale < 1 is unaffected (width / 140 is >= 1 for any valid
// widget width).
export function zoomFor(width, scale) {
    return Math.min(scale, width / 140);
}

// Resize handles live in the card's zoomed logical coordinate space, so the
// caller scales by zoomFor(width, font_scale) and passes width / zoom and
// height / zoom here. Centres are on the card's visual edges; the circles
// scale with the card.
export const RESIZE_HANDLE_RADIUS = 5;
export const RESIZE_HANDLE_HIT_RADIUS = 10;

export function resizeHandlePoints(width, height) {
    return [
        {handle: 'left', x: 0, y: height / 2},
        {handle: 'right', x: width, y: height / 2},
        {handle: 'top-left', x: 0, y: 0},
        {handle: 'top-right', x: width, y: 0},
        {handle: 'bottom-left', x: 0, y: height},
        {handle: 'bottom-right', x: width, y: height},
    ];
}

// The handle under a point in the same zoomed logical coordinates, or null.
export function resizeHandleAt(width, height, x, y, radius = RESIZE_HANDLE_HIT_RADIUS) {
    for (const point of resizeHandlePoints(width, height)) {
        if (Math.hypot(x - point.x, y - point.y) <= radius)
            return point.handle;
    }
    return null;
}

export function drawResizeHandles(cr, width, height, colors) {
    const accent = colors?.accent ?? [1, 1, 1];
    cr.save();
    try {
        for (const {x, y} of resizeHandlePoints(width, height)) {
            cr.newPath();
            cr.arc(x, y, RESIZE_HANDLE_RADIUS, 0, 2 * Math.PI);
            cr.setSourceRGBA(accent[0], accent[1], accent[2], 1);
            cr.fillPreserve();
            cr.setSourceRGBA(0, 0, 0, 0.45);
            cr.setLineWidth(1);
            cr.stroke();
        }
    } finally {
        cr.restore();
    }
}

// The per-widget font override, or null when the widget inherits the default.
// Shape: {family, scale}; family may be null when only the scale is set.
export function fontFor(widget) {
    const family = typeof widget?.font_family === 'string' && widget.font_family !== ''
        ? widget.font_family : null;
    const rawScale = widget?.font_scale;
    const scale = typeof rawScale === 'number' && Number.isFinite(rawScale) ? rawScale : null;
    if (family === null && scale === null)
        return null;
    return {family, scale: scale ?? 1};
}

// Scoped font state for makeLayout. measure() and drawCard() wrap their whole
// body so every layout in a card (including lib/cards.js) uses the same font.
let activeFont = null;

export function withFont(font, fn) {
    const previous = activeFont;
    activeFont = font ?? null;
    try {
        return fn();
    } finally {
        activeFont = previous;
    }
}

export function paletteFor(widget, appearance, darkSystem = false) {
    return {
        ...palette(
            appearance.theme,
            widget.accent ?? appearance.accent,
            widget.opacity ?? appearance.opacity,
            darkSystem,
        ),
        font: fontFor(widget),
    };
}

export function levelColor(kind, fraction, accent) {
    if (fraction === null || fraction === undefined)
        return accent;
    if (kind === 'battery') {
        if (fraction <= 0.10)
            return CRITICAL;
        if (fraction <= 0.20)
            return WARN;
        return accent;
    }
    if (fraction >= 0.90)
        return CRITICAL;
    if (fraction >= 0.75)
        return WARN;
    return accent;
}

export class History {
    constructor(size = HISTORY) {
        this.size = size;
        this._values = new Map();
    }

    push(key, value) {
        if (!this._values.has(key))
            this._values.set(key, []);
        const values = this._values.get(key);
        values.push(Number(value) || 0);
        if (values.length > this.size)
            values.splice(0, values.length - this.size);
    }

    get(key) {
        return (this._values.get(key) || []).slice();
    }

    clearInterface(name) {
        this._values.delete(`net_down:${name}`);
        this._values.delete(`net_up:${name}`);
    }

    // Records the series for the snapshot fields in `needs` (all by default).
    record(snapshot, needs = null) {
        const want = field => !needs || needs.has(field);
        if (want('cpu'))
            this.push('cpu', snapshot.cpu.percent / 100);
        if (want('memory'))
            this.push('memory', snapshot.memory.percent / 100);
        if (want('network')) {
            this.push('net_down', snapshot.network.received_per_second);
            this.push('net_up', snapshot.network.transmitted_per_second);
        }
        if (want('disk_io') && snapshot.disk_io) {
            this.push('disk_read', snapshot.disk_io.read_per_second);
            this.push('disk_write', snapshot.disk_io.write_per_second);
        }
    }

    // Per-interface network series, keyed like net_down/net_up so a card can
    // graph exactly the interfaces it selected.
    recordInterfaces(interfaces) {
        const entries = interfaces instanceof Map
            ? [...interfaces]
            : Object.entries(interfaces ?? {});
        for (const [name, counters] of entries) {
            this.push(`net_down:${name}`, counters.received_per_second);
            this.push(`net_up:${name}`, counters.transmitted_per_second);
        }
    }
}

function pad2(value) {
    return String(value).padStart(2, '0');
}

function historySeries(value) {
    return Array.isArray(value) ? value : [];
}

// The selected-interface history a caller supplied, or the aggregate series
// when none was supplied. Accepts the same shapes as render.py:
// {down, up} (plus aliases), or a [down, up] pair. Explicit but malformed
// values mean empty history, not a fallback to the aggregate.
function selectedNetworkHistory(extra, history) {
    if (extra === undefined || extra === null || extra instanceof History)
        return {down: history.get('net_down'), up: history.get('net_up')};
    let down;
    let up;
    if (Array.isArray(extra)) {
        if (extra.length === 2)
            [down, up] = extra;
    } else if (typeof extra === 'object') {
        down = extra.down ?? extra.net_down ?? extra.received;
        up = extra.up ?? extra.net_up ?? extra.transmitted;
    }
    return {down: historySeries(down), up: historySeries(up)};
}

export function viewModel(widget, snapshot, history, extras = {}) {
    const {type: kind, options} = widget;
    const model = {
        kind,
        title: widget.title,
        layout: 'big',
        value: '',
        primary: '',
        secondary: '',
        fraction: null,
        history: [],
    };
    if (EXTENDED.has(kind)) {
        Object.assign(model, cardModel(widget, snapshot, history, extras.now || new Date(),
            extras.data, extras.clockFormat));
        if (extras.artSurface !== undefined)
            model.artSurface = extras.artSurface;
        return model;
    }
    switch (kind) {
    case 'clock': {
        const now = extras.now || new Date();
        let hours = now.getHours();
        let suffix = '';
        let twelve = options.time_format === '12-hour';
        if (options.time_format === 'auto' && extras.clockFormat)
            twelve = extras.clockFormat === '12h';
        if (twelve) {
            suffix = hours >= 12 ? 'PM' : 'AM';
            hours = hours % 12 || 12;
        }
        let value = `${twelve ? hours : pad2(hours)}:${pad2(now.getMinutes())}`;
        if (options.show_seconds)
            value += `:${pad2(now.getSeconds())}`;
        Object.assign(model, {
            layout: 'clock',
            value,
            suffix,
            primary: options.show_date
                ? `${DAYS[now.getDay()]}, ${MONTHS[now.getMonth()]} ${now.getDate()}`
                : '',
        });
        break;
    }
    case 'cpu':
        Object.assign(model, {
            layout: 'gauge',
            fraction: snapshot.cpu.percent / 100,
            value: `${formatFixed(snapshot.cpu.percent)}%`,
            primary: `${snapshot.cpu.cores} cores`,
            secondary: `load ${formatFixed(snapshot.cpu.load[0], 2)}`,
            history: history.get('cpu'),
        });
        break;
    case 'memory':
        Object.assign(model, {
            layout: 'gauge',
            fraction: snapshot.memory.percent / 100,
            value: `${formatFixed(snapshot.memory.percent)}%`,
            primary: `${formatBytes(snapshot.memory.used)} used`,
            secondary: `${formatBytes(snapshot.memory.available)} free`,
            history: history.get('memory'),
        });
        break;
    case 'disk': {
        const disk = extras.disk;
        if (disk) {
            Object.assign(model, {
                layout: 'gauge',
                fraction: disk.percent / 100,
                value: `${formatFixed(disk.percent)}%`,
                primary: `${formatBytes(disk.free)} free`,
                secondary: `of ${formatBytes(disk.total)} · ${options.path}`,
            });
        } else {
            // undefined: the first background query has not answered yet.
            Object.assign(model, {
                value: disk === undefined ? 'Checking…' : 'Unavailable',
                primary: String(options.path),
            });
        }
        break;
    }
    case 'battery': {
        const battery = snapshot.battery;
        if (battery) {
            Object.assign(model, {
                layout: 'gauge',
                fraction: battery.percent / 100,
                value: `${battery.percent}%`,
                primary: battery.status,
                secondary: battery.charging || battery.full ? 'Plugged in' : 'On battery',
            });
        } else if (battery === undefined) { // the first sample has not finished
            Object.assign(model, {value: '–', primary: 'Checking the battery…'});
        } else {
            Object.assign(model, {value: 'AC power', primary: 'No battery detected'});
        }
        break;
    }
    case 'temperature': {
        const temperature = snapshot.temperature;
        if (temperature) {
            const celsius = temperature.celsius;
            let state = 'Normal';
            if (celsius >= 85)
                state = 'Hot';
            else if (celsius >= 70)
                state = 'Warm';
            Object.assign(model, {
                layout: 'gauge',
                fraction: Math.max(0, Math.min(1, celsius / 100)),
                value: `${formatFixed(celsius)}°`,
                primary: state,
                secondary: temperature.sensor,
            });
        } else if (temperature === undefined) {
            Object.assign(model, {value: '–', primary: 'Reading the sensors…'});
        } else {
            Object.assign(model, {value: 'No sensor', primary: 'Thermal zones unavailable'});
        }
        break;
    }
    case 'network': {
        const network = extras.network ?? snapshot.network;
        const {down: historyDown, up: historyUp} = selectedNetworkHistory(
            extras.networkHistory, history);
        Object.assign(model, {
            layout: 'network',
            value: formatRate(network.received_per_second),
            primary: formatRate(network.transmitted_per_second),
            history: historyDown,
            historyUp,
        });
        break;
    }
    case 'uptime':
        Object.assign(model, {
            value: formatDuration(snapshot.uptime),
            primary: 'since the system started',
        });
        break;
    case 'system':
        Object.assign(model, {
            layout: 'system',
            value: options.show_os ? snapshot.system.os : 'Linux',
            primary: options.show_host ? snapshot.system.hostname : '',
            secondary: `Kernel ${snapshot.system.kernel}`,
        });
        break;
    case 'note':
        Object.assign(model, {
            layout: 'text',
            value: options.text || 'Empty note',
            align: options.align,
        });
        break;
    case 'template':
        Object.assign(model, {
            layout: 'text',
            value: renderTemplate(options.template, snapshot, extras.now),
            align: options.align,
        });
        break;
    case 'weather':
        Object.assign(model, weatherModel(widget, extras.weather, extras.now));
        break;
    case 'wind':
        Object.assign(model, windModel(widget, extras.weather, extras.now));
        break;
    case 'command':
        Object.assign(model, commandModel(widget, extras.data));
        break;
    case 'fact':
        Object.assign(model, {
            layout: 'text',
            value: extras.fact || '',
            secondary: 'A new discovery tomorrow',
            align: 'left',
        });
        break;
    }
    return model;
}

function degrees(value) {
    if (value === null || value === undefined || !Number.isFinite(Number(value)))
        return '–';
    const rounded = roundHalfEven(Number(value));
    // A true minus sign; ASCII hyphens leave a gap with tabular figures.
    return rounded < 0 ? `−${Math.abs(rounded)}°` : `${rounded}°`;
}

const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function weatherModel(widget, weather, now) {
    const options = widget.options;
    const location = options.location || 'Weather';
    if (options.latitude === null || options.latitude === undefined)
        return {layout: 'big', value: 'Pick a city', primary: 'Open Widgetry to choose a location'};
    const link = forecastUrl(options.latitude, options.longitude);
    if (!weather)
        return {layout: 'big', value: '–', primary: `${location} · waiting for data`, link};
    const [description, icon] = condition(weather.code);
    const days = Array.isArray(weather.daily) ? weather.daily : [];
    const today = days[0];
    let secondary = location;
    if (today)
        secondary += ` · H ${degrees(today.max)}  L ${degrees(today.min)}`;
    const moment = (now || new Date()).getTime() / 1000;
    const fetched = Number(weather.fetched_at) || moment;
    if (weather.stale || moment - fetched > 45 * 60)
        secondary = `${location} · updated ${ageText(fetched, moment)}`;
    const forecast = [];
    if (options.show_forecast) {
        for (const day of days.slice(1, 4)) {
            const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day.date));
            if (!match)
                continue;
            const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
            forecast.push({
                day: SHORT_DAYS[date.getDay()],
                icon: condition(day.code)[1],
                high: degrees(day.max),
                low: degrees(day.min),
            });
        }
    }
    return {
        layout: 'weather',
        value: degrees(weather.temperature),
        primary: description,
        secondary,
        icon,
        isDay: weather.is_day !== false,
        forecast,
        link,
    };
}

export function commandModel(widget, data) {
    const options = widget.options;
    const status = data?.status ?? 'running';
    if (status === 'unapproved') {
        return {
            layout: 'list', headline: 'Needs approval',
            headlineDetail: 'Approve the exact command in Widgetry', rows: [], empty: '',
        };
    }
    if (status === 'running') {
        return {
            layout: 'list', headline: 'Running…', headlineDetail: 'Approved command',
            rows: [], empty: '',
        };
    }
    const output = String(data?.output ?? '').replace(/^\n+|\n+$/g, '');
    if (status === 'error') {
        return {
            layout: 'list', headline: 'Unavailable',
            headlineDetail: `Command exited ${data?.code ?? -1}`, rows: [], empty: '',
        };
    }
    const lines = output.split('\n');
    const limit = Math.max(1, Math.min(12, Number(options.max_lines) || 6));
    const unit = options.unit || '';
    if (options.parse === 'number') {
        const first = (lines[0] || '').trim();
        const value = Number(first);
        return {
            layout: 'list',
            headline: first && Number.isFinite(value)
                ? `${value}${unit ? ` ${unit}` : ''}` : first.slice(0, 80) || 'No output',
            headlineDetail: 'Approved command', rows: [], empty: '',
        };
    }
    const shown = lines.slice(0, limit);
    return {
        layout: 'list',
        headline: shown[0]?.slice(0, 80) || 'No output',
        headlineDetail: 'Approved command',
        rows: shown.slice(1).map(line => ({label: line, value: '', detail: ''})),
        empty: '',
    };
}

const COMPASS = [
    'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
    'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW',
];

export function compass(degrees) {
    if (degrees === null || degrees === undefined || !Number.isFinite(Number(degrees)))
        return '–';
    return COMPASS[Math.floor((Number(degrees) % 360) / 22.5 + 0.5) % 16];
}

const hourLabel = when => `${when.getHours() % 12 || 12} ${when.getHours() < 12 ? 'AM' : 'PM'}`;
const present = value => value !== null && value !== undefined;

export function windModel(widget, weather, now) {
    const options = widget.options;
    const location = options.location || 'Wind';
    if (!present(options.latitude))
        return {layout: 'list', headline: '–', headlineDetail: 'Pick a city', rows: [], empty: ''};
    const link = windMapUrl(options.latitude, options.longitude);
    if (!weather) {
        return {
            layout: 'list', headline: '–', headlineDetail: `${location} · waiting for data`,
            rows: [], empty: '', link,
        };
    }
    const unit = weather.units === 'fahrenheit' ? 'mph' : 'km/h';
    const speed = weather.wind;
    const direction = weather.wind_direction;
    const gusts = weather.wind_gusts;
    const headline = present(speed) ? `${Math.round(speed)} ${unit}` : '–';
    const parts = [];
    if (present(direction))
        parts.push(`From ${compass(direction)} (${Math.round(direction)}°)`);
    if (present(gusts))
        parts.push(`Gusts ${Math.round(gusts)} ${unit}`);
    const detail = parts.join(' · ') || '–';
    const moment = now || new Date();
    const start = new Date(moment.getFullYear(), moment.getMonth(), moment.getDate(),
        moment.getHours()).getTime();
    const upcoming = [];
    for (const entry of Array.isArray(weather.wind_hourly) ? weather.wind_hourly : []) {
        const when = new Date(entry.time);
        if (!Number.isNaN(when.getTime()) && when.getTime() >= start)
            upcoming.push([when, entry]);
    }
    const rows = [];
    if (options.show_peak !== false && upcoming.length) {
        let [when, peak] = upcoming[0];
        let strongest = null;
        for (const [time, entry] of upcoming) {
            if (entry.speed > peak.speed)
                [when, peak] = [time, entry];
            if (present(entry.gusts) && (strongest === null || entry.gusts > strongest))
                strongest = entry.gusts;
        }
        let peakDetail = `${hourLabel(when)} · from ${compass(peak.direction)}`;
        if (strongest !== null)
            peakDetail += ` · gusts up to ${Math.round(strongest)} ${unit}`;
        rows.push({
            label: 'Peak, next 24 h', value: `${Math.round(peak.speed)} ${unit}`,
            detail: peakDetail, arrow: peak.direction ?? null,
        });
    }
    if (options.show_hourly) {
        for (const [when, entry] of upcoming.slice(0, options.hours || 6)) {
            rows.push({
                label: hourLabel(when),
                value: `${Math.round(entry.speed)} ${unit}`,
                detail: compass(entry.direction),
                arrow: entry.direction ?? null,
            });
        }
    }
    return {
        layout: 'list', headline, headlineDetail: detail, compass: direction ?? null,
        rows, empty: '', link,
    };
}

// -- Weather icons ------------------------------------------------------
export const SUN = [1.0, 0.76, 0.18];
const MOON = [0.96, 0.92, 0.74];
const RAIN = [0.36, 0.62, 0.96];
const BOLT = [1.0, 0.80, 0.16];

function cloudShape(cr, x, y, w, color, alpha = 1) {
    const h = w * 0.6;
    cr.newPath();
    cr.arc(x + w * 0.30, y + h * 0.62, w * 0.20, 0, 2 * Math.PI);
    cr.newSubPath();
    cr.arc(x + w * 0.52, y + h * 0.42, w * 0.26, 0, 2 * Math.PI);
    cr.newSubPath();
    cr.arc(x + w * 0.74, y + h * 0.64, w * 0.18, 0, 2 * Math.PI);
    cr.newSubPath();
    rounded(cr, x + w * 0.10, y + h * 0.55, w * 0.80, h * 0.42, h * 0.21);
    cr.setSourceRGBA(...color, alpha);
    cr.setFillRule(Cairo.FillRule.WINDING);
    cr.fill();
}

export function sun(cr, cx, cy, r) {
    cr.setSourceRGBA(...SUN, 1);
    cr.newPath();
    cr.arc(cx, cy, r, 0, 2 * Math.PI);
    cr.fill();
    cr.setLineWidth(Math.max(1.2, r * 0.28));
    cr.setLineCap(Cairo.LineCap.ROUND);
    for (let index = 0; index < 8; index++) {
        const angle = index * Math.PI / 4;
        cr.moveTo(cx + Math.cos(angle) * r * 1.45, cy + Math.sin(angle) * r * 1.45);
        cr.lineTo(cx + Math.cos(angle) * r * 1.95, cy + Math.sin(angle) * r * 1.95);
    }
    cr.stroke();
}

function moon(cr, cx, cy, r) {
    cr.save();
    cr.newPath();
    cr.arc(cx, cy, r, 0, 2 * Math.PI);
    cr.clip();
    cr.newPath();
    cr.arc(cx, cy, r, 0, 2 * Math.PI);
    cr.newSubPath();
    cr.arc(cx + r * 0.55, cy - r * 0.35, r * 0.85, 0, 2 * Math.PI);
    cr.setFillRule(Cairo.FillRule.EVEN_ODD);
    cr.setSourceRGBA(...MOON, 1);
    cr.fill();
    cr.setFillRule(Cairo.FillRule.WINDING);
    cr.restore();
}

export function drawWeatherIcon(cr, kind, x, y, size, colors, isDay = true) {
    const cloud = colors.cloud;
    const s = size;
    if (kind === 'clear') {
        if (isDay)
            sun(cr, x + s / 2, y + s / 2, s * 0.21);
        else
            moon(cr, x + s / 2, y + s / 2, s * 0.32);
        return;
    }
    if (kind === 'partly') {
        if (isDay)
            sun(cr, x + s * 0.36, y + s * 0.34, s * 0.15);
        else
            moon(cr, x + s * 0.36, y + s * 0.32, s * 0.22);
        cloudShape(cr, x + s * 0.22, y + s * 0.40, s * 0.74, cloud);
        return;
    }
    if (kind === 'fog') {
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineWidth(s * 0.07);
        cr.setSourceRGBA(...colors.dim.slice(0, 3), 0.85);
        [[0.18, 0.82], [0.10, 0.70], [0.26, 0.90], [0.16, 0.66]].forEach(([left, right], index) => {
            const yy = y + s * (0.30 + index * 0.15);
            cr.moveTo(x + s * left, yy);
            cr.lineTo(x + s * right, yy);
            cr.stroke();
        });
        return;
    }
    const darker = cloud.map(channel => channel * 0.78);
    if (kind === 'cloudy') {
        cloudShape(cr, x + s * 0.30, y + s * 0.14, s * 0.62, darker, 0.9);
        cloudShape(cr, x + s * 0.08, y + s * 0.32, s * 0.78, cloud);
        return;
    }
    cloudShape(cr, x + s * 0.12, y + s * 0.10, s * 0.76,
        kind === 'rain' || kind === 'thunder' ? darker : cloud);
    const base = y + s * 0.60;
    if (kind === 'rain' || kind === 'drizzle') {
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineWidth(s * (kind === 'rain' ? 0.06 : 0.05));
        cr.setSourceRGBA(...RAIN, 1);
        const length = kind === 'rain' ? 0.18 : 0.09;
        for (const offset of [0.32, 0.50, 0.68]) {
            cr.moveTo(x + s * offset, base + s * 0.06);
            cr.lineTo(x + s * (offset - 0.06), base + s * (0.06 + length));
            cr.stroke();
        }
    } else if (kind === 'snow') {
        cr.setSourceRGBA(...colors.flake, 1);
        for (const [offset, drop] of [[0.32, 0.12], [0.50, 0.22], [0.68, 0.12]]) {
            cr.newPath();
            cr.arc(x + s * offset, base + s * drop, s * 0.045, 0, 2 * Math.PI);
            cr.fill();
        }
    } else if (kind === 'thunder') {
        const points = [[0.54, 0.02], [0.38, 0.22], [0.50, 0.22], [0.42, 0.40],
            [0.64, 0.14], [0.52, 0.14], [0.60, 0.02]];
        cr.newPath();
        cr.moveTo(x + s * points[0][0], base + s * points[0][1]);
        for (const [px, py] of points.slice(1))
            cr.lineTo(x + s * px, base + s * py);
        cr.closePath();
        cr.setSourceRGBA(...BOLT, 1);
        cr.fill();
    }
}

// -- Frosted backdrop ---------------------------------------------------
export function frost(surface, passes = 3) {
    const width = surface.getWidth();
    const height = surface.getHeight();
    let current = surface;
    for (let pass = 0; pass < passes; pass++) {
        const out = new Cairo.ImageSurface(Cairo.Format.ARGB32, width, height);
        const cr = new Cairo.Context(out);
        cr.setOperator(Cairo.Operator.ADD);
        for (const dx of [-1, 0, 1]) {
            for (const dy of [-1, 0, 1]) {
                cr.setSourceSurface(current, dx, dy);
                cr.getSource().setExtend(Cairo.Extend.PAD);
                cr.paintWithAlpha(1 / 9);
            }
        }
        cr.$dispose();
        current = out;
    }
    return current;
}

function paintBackdrop(cr, backdrop, width, height) {
    const {surface, x, y, scale, scaleY = scale} = backdrop;
    cr.save();
    rounded(cr, 0, 0, width, height, RADIUS);
    cr.clip();
    cr.translate(x, y);
    cr.scale(scale, scaleY);
    cr.setSourceSurface(surface, 0, 0);
    const source = cr.getSource();
    source.setFilter(Cairo.Filter.BILINEAR);
    source.setExtend(Cairo.Extend.PAD);
    cr.paint();
    cr.restore();
}

// -- Pango helpers ------------------------------------------------------
export function makeLayout(cr, text, size, weight = 400, opts = {}) {
    const layout = PangoCairo.create_layout(cr);
    const description = Pango.FontDescription.from_string(FONT);
    if (activeFont?.family)
        description.set_family(activeFont.family);
    description.set_absolute_size(size * (activeFont?.scale ?? 1) * Pango.SCALE);
    description.set_weight(weight);
    layout.set_font_description(description);
    if (opts.width !== undefined) {
        layout.set_width(Math.round(opts.width * Pango.SCALE));
        layout.set_wrap(Pango.WrapMode.WORD_CHAR);
    }
    const alignments = {center: Pango.Alignment.CENTER, right: Pango.Alignment.RIGHT};
    layout.set_alignment(alignments[opts.align] ?? Pango.Alignment.LEFT);
    const attributes = new Pango.AttrList();
    if (opts.tabular)
        attributes.insert(Pango.attr_font_features_new('tnum'));
    if (opts.spacing)
        attributes.insert(Pango.attr_letter_spacing_new(Math.round(opts.spacing * Pango.SCALE)));
    layout.set_attributes(attributes);
    if (opts.ellipsize)
        layout.set_ellipsize(Pango.EllipsizeMode.END);
    if (opts.markup)
        layout.set_markup(String(text), -1);
    else
        layout.set_text(String(text), -1);
    return layout;
}

export function logicalExtent(layout) {
    return layout.get_pixel_extents()[1];
}

export function show(cr, layout, x, y, color, shadow = false) {
    if (shadow) {
        cr.setSourceRGBA(0, 0, 0, 0.55);
        cr.moveTo(x, y + 1.2);
        PangoCairo.show_layout(cr, layout);
    }
    cr.setSourceRGBA(...color);
    cr.moveTo(x, y);
    PangoCairo.show_layout(cr, layout);
}

export function rounded(cr, x, y, width, height, radius) {
    const r = Math.min(radius, width / 2, height / 2);
    cr.newSubPath();
    cr.arc(x + width - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + width - r, y + height - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + height - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 3 * Math.PI / 2);
    cr.closePath();
}

export function sparkline(cr, values, x, y, width, height, color, opts = {}) {
    // A faint baseline keeps the chart area legible while history fills in.
    cr.newPath();
    cr.setSourceRGBA(...color.slice(0, 3), 0.18);
    cr.setLineWidth(1);
    cr.moveTo(x, y + height - 0.5);
    cr.lineTo(x + width, y + height - 0.5);
    cr.stroke();
    if (!values || values.length < 2)
        return;
    const top = opts.peak ?? Math.max(...values, 1e-9);
    const step = width / (HISTORY - 1);
    const start = x + width - step * (values.length - 1);
    const coords = values.map((value, index) => [
        start + index * step,
        y + height - Math.max(0, Math.min(1, value / top)) * height,
    ]);
    const trace = () => {
        cr.moveTo(...coords[0]);
        for (let index = 1; index < coords.length; index++) {
            const [px, py] = coords[index - 1];
            const [cx, cy] = coords[index];
            const middle = (px + cx) / 2;
            cr.curveTo(middle, py, middle, cy, cx, cy);
        }
    };
    if (opts.fill !== false) {
        cr.newPath();
        trace();
        cr.lineTo(coords[coords.length - 1][0], y + height);
        cr.lineTo(coords[0][0], y + height);
        cr.closePath();
        const gradient = new Cairo.LinearGradient(0, y, 0, y + height);
        gradient.addColorStopRGBA(0, ...color.slice(0, 3), 0.38);
        gradient.addColorStopRGBA(1, ...color.slice(0, 3), 0);
        cr.setSource(gradient);
        cr.fill();
    }
    cr.newPath();
    trace();
    cr.setSourceRGBA(...color.slice(0, 3), 1);
    cr.setLineWidth(opts.line ?? 1.6);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.stroke();
}

// -- Geometry -----------------------------------------------------------
export function cardHeight(cr, model, width) {
    const inner = width - PAD * 2;
    switch (model.layout) {
    case 'clock':
        return model.primary ? 128 : 104;
    case 'gauge':
        return SPARK_TYPES.includes(model.kind) ? 154 : 118;
    case 'network':
        return model.showGraph === false ? 100 : 146;
    case 'system':
        return 116;
    case 'weather':
        return model.forecast && model.forecast.length ? 210 : 146;
    case 'text': {
        const body = makeLayout(cr, model.value, 15, 500, {width: inner});
        let height = PAD + 22 + logicalExtent(body).height;
        if (model.secondary)
            height += 24;
        return Math.max(96, height + PAD);
    }
    default: {
        const extended = extendedHeight(model, width);
        return extended ?? 108;
    }
    }
}

let measureSurface = null;
let measureContext = null;

export function measure(model, width, font = null) {
    // One shared 1x1 surface: measuring allocates Pango layouts, not pixels.
    measureSurface ??= new Cairo.ImageSurface(Cairo.Format.ARGB32, 1, 1);
    measureContext ??= new Cairo.Context(measureSurface);
    const scale = font?.scale ?? 1;
    const zoom = zoomFor(width, scale);
    // `outputScale` is the global Appearance scale the caller will apply on
    // top of the card. Pango hints at device-pixel resolution, so measure
    // under the same combined CTM as the real draw; otherwise wrapped text
    // can pick different line breaks and the measured height is wrong.
    const outputScale = font?.outputScale ?? 1;
    const ctmScale = zoom * outputScale;
    if (zoom === 1 && scale === 1 && outputScale === 1)
        return withFont(font, () => cardHeight(measureContext, model, width));
    // Whole-card zoom: measure the logical card, then scale its height. The
    // physical width stays `width`, so placement does not move. zoomFor caps
    // the logical width at 140px, so narrow cards cannot overflow sideways.
    return withFont({...font, scale: 1}, () => {
        measureContext.save();
        try {
            measureContext.scale(ctmScale, ctmScale);
            return zoom * cardHeight(measureContext, model, width / zoom);
        } finally {
            measureContext.restore();
        }
    });
}

// The wallpaper tuple in logical card coordinates for a zoomed draw: the
// outer cr is scaled by `s`, so the surface origin and pixel size shrink by
// the same factor to stay registered with the desktop.
function zoomedBackdrop(backdrop, s) {
    if (backdrop === null)
        return null;
    return {
        ...backdrop,
        x: backdrop.x / s,
        y: backdrop.y / s,
        scale: backdrop.scale / s,
        scaleY: (backdrop.scaleY ?? backdrop.scale) / s,
    };
}

// -- Drawing ------------------------------------------------------------
export function drawCard(cr, model, width, colors, backdrop = null) {
    const scale = colors.font?.scale ?? 1;
    const zoom = zoomFor(width, scale);
    if (zoom === 1 && scale === 1)
        return withFont(colors.font ?? null, () => drawCardBody(cr, model, width, colors, backdrop));
    // Whole-card zoom: draw the logical card at width/zoom, then scale the
    // result. Fixed-layout cards keep their proportions instead of letting
    // larger text overflow fixed heights and positions. zoomFor caps the
    // logical width at 140px, so narrow cards cannot overflow sideways.
    const zoomed = {...colors, font: {...colors.font, scale: 1}};
    cr.save();
    let logicalHeight;
    try {
        cr.scale(zoom, zoom);
        logicalHeight = withFont(zoomed.font,
            () => drawCardBody(cr, model, width / zoom, zoomed, zoomedBackdrop(backdrop, zoom)));
    } finally {
        cr.restore();
    }
    return logicalHeight * zoom;
}

function drawCardBody(cr, model, width, colors, backdrop) {
    const height = cardHeight(cr, model, width);
    if (colors.bg) {
        for (let layer = 6; layer > 0; layer--) {
            const spread = layer * 2.2;
            rounded(cr, -spread / 2, -spread / 2 + 3, width + spread, height + spread,
                RADIUS + spread / 2);
            cr.setSourceRGBA(0, 0, 0, colors.shadow / 9);
            cr.fill();
        }
        const frosted = backdrop !== null && colors.tint !== null;
        if (frosted)
            paintBackdrop(cr, backdrop, width, height);
        rounded(cr, 0, 0, width, height, RADIUS);
        const gradient = new Cairo.LinearGradient(0, 0, 0, height);
        gradient.addColorStopRGBA(0, ...(frosted ? colors.tintTop : colors.bgTop));
        gradient.addColorStopRGBA(1, ...(frosted ? colors.tint : colors.bg));
        cr.setSource(gradient);
        cr.fillPreserve();
        cr.setSourceRGBA(...colors.border);
        cr.setLineWidth(colors.highContrast ? 2 : 1);
        cr.stroke();
    }

    const shadow = colors.textShadow;
    const {fg, dim, accent} = colors;
    const inner = width - PAD * 2;
    const color = levelColor(model.kind, model.fraction, accent);

    // Out-of-date data: an amber dot and a note after the title.
    cr.setSourceRGBA(...(model.stale ? STALE : color), 1);
    cr.arc(PAD + 3.5, PAD + 6.5, 3.5, 0, 2 * Math.PI);
    cr.fill();
    const title = model.title.toUpperCase() + (model.stale ? ' · OUT OF DATE' : '');
    show(cr, makeLayout(cr, title, 10.5, 700, {spacing: 1.1, width: inner - 13, ellipsize: true}),
        PAD + 13, PAD - 0.5, dim, shadow);
    const top = PAD + 22;

    if (drawExtended(cr, model, width, colors, top))
        return height;
    switch (model.layout) {
    case 'clock': {
        const time = makeLayout(cr, model.value, 46, 300, {tabular: true});
        show(cr, time, PAD - 2, top - 8, fg, shadow);
        if (model.suffix) {
            const extent = logicalExtent(time);
            show(cr, makeLayout(cr, model.suffix, 16, 600),
                PAD + extent.width + 6, top + 22, dim, shadow);
        }
        if (model.primary)
            show(cr, makeLayout(cr, model.primary, 13.5, 500), PAD, top + 50, dim, shadow);
        break;
    }
    case 'gauge': {
        const radius = 32;
        const cx = PAD + radius;
        const cy = top + radius + 2;
        cr.setLineWidth(7);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setSourceRGBA(...colors.track);
        cr.newPath();
        cr.arc(cx, cy, radius, 0, 2 * Math.PI);
        cr.stroke();
        const fraction = Math.max(0, Math.min(1, model.fraction || 0));
        if (fraction > 0.004) {
            cr.setSourceRGBA(...color, 1);
            cr.newPath();
            cr.arc(cx, cy, radius, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * fraction);
            cr.stroke();
        }
        const value = makeLayout(cr, model.value, 17, 700,
            {width: radius * 2, align: 'center', tabular: true});
        const extent = logicalExtent(value);
        show(cr, value, cx - radius, cy - extent.height / 2 - extent.y, fg, shadow);
        const textX = PAD + radius * 2 + 16;
        const textWidth = width - textX - PAD;
        show(cr, makeLayout(cr, model.primary, 15.5, 600, {width: textWidth, ellipsize: true}),
            textX, cy - 20, fg, shadow);
        show(cr, makeLayout(cr, model.secondary, 12.5, 500, {width: textWidth, ellipsize: true}),
            textX, cy + 2, dim, shadow);
        if (SPARK_TYPES.includes(model.kind))
            sparkline(cr, model.history, PAD, top + 80, inner, 30, color, {peak: 1});
        break;
    }
    case 'network': {
        const [first, second] = model.symbols || ['↓', '↑'];
        show(cr, makeLayout(cr, `${first}  ${model.value}`, 22, 600, {tabular: true}),
            PAD, top - 2, fg, shadow);
        show(cr, makeLayout(cr, `${second}  ${model.primary}`, 13.5, 500, {tabular: true}),
            PAD + 1, top + 28, dim, shadow);
        if (model.showGraph === false)
            break;
        const peak = Math.max(1024, ...model.history, ...(model.historyUp || []));
        sparkline(cr, model.historyUp, PAD, top + 54, inner, 44, dim,
            {peak, fill: false, line: 1.2});
        sparkline(cr, model.history, PAD, top + 54, inner, 44, accent, {peak});
        break;
    }
    case 'system':
        show(cr, makeLayout(cr, model.value, 17, 600, {width: inner, ellipsize: true}),
            PAD, top, fg, shadow);
        if (model.primary) {
            show(cr, makeLayout(cr, model.primary, 13.5, 500, {width: inner, ellipsize: true}),
                PAD, top + 28, dim, shadow);
        }
        show(cr, makeLayout(cr, model.secondary, 12, 500, {width: inner, ellipsize: true}),
            PAD, top + 50, dim, shadow);
        break;
    case 'weather': {
        show(cr, makeLayout(cr, model.value, 44, 300, {tabular: true}), PAD - 2, top - 8, fg, shadow);
        drawWeatherIcon(cr, model.icon, width - PAD - 58, top - 14, 58, colors, model.isDay);
        show(cr, makeLayout(cr, model.primary, 14.5, 600, {width: inner, ellipsize: true}),
            PAD, top + 48, fg, shadow);
        show(cr, makeLayout(cr, model.secondary, 12.5, 500, {width: inner, ellipsize: true}),
            PAD, top + 69, dim, shadow);
        const forecast = model.forecast || [];
        if (forecast.length) {
            const divider = 146 - 6;
            cr.setSourceRGBA(...colors.track);
            cr.rectangle(PAD, divider, inner, 1);
            cr.fill();
            const column = inner / forecast.length;
            forecast.forEach((day, index) => {
                const left = PAD + column * index;
                show(cr, makeLayout(cr, day.day, 11.5, 700, {width: column, align: 'center'}),
                    left, divider + 8, dim, shadow);
                drawWeatherIcon(cr, day.icon, left + column / 2 - 13, divider + 24, 26, colors);
                const temps = `${GLib.markup_escape_text(day.high, -1)}  ` +
                    `<span alpha="60%">${GLib.markup_escape_text(day.low, -1)}</span>`;
                show(cr, makeLayout(cr, temps, 12.5, 600,
                    {width: column, align: 'center', tabular: true, markup: true}),
                left, divider + 50, fg, shadow);
            });
        }
        break;
    }
    case 'text': {
        const body = makeLayout(cr, model.value, 15, 500, {width: inner, align: model.align});
        show(cr, body, PAD, top, fg, shadow);
        if (model.secondary) {
            show(cr, makeLayout(cr, model.secondary, 12, 500, {width: inner}),
                PAD, top + logicalExtent(body).height + 8, dim, shadow);
        }
        break;
    }
    default:
        show(cr, makeLayout(cr, model.value, 30, 700, {width: inner, tabular: true, ellipsize: true}),
            PAD, top - 4, fg, shadow);
        if (model.primary) {
            show(cr, makeLayout(cr, model.primary, 13, 500, {width: inner}),
                PAD, top + 38, dim, shadow);
        }
    }
    return height;
}