// View models and drawing for the extended widget set (mirrors widgetry/cards.py).

import Cairo from 'cairo';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';

import {moonPhase, sunTimes} from './astro.js';
import {LIVE_TYPES, liveModel} from './livecards.js';
import {formatBytes, formatFixed, formatRate, roundHalfEven} from './stats.js';
import {
    HISTORY, PAD, SUN, levelColor, lighten, logicalExtent, makeLayout,
    rounded, show, sparkline, sun, zoomFor,
} from './render.js';

export const EXTENDED = new Set([
    'netperf', 'now_playing', 'calendar', 'processes', 'gpu', 'world_clock',
    'cores', 'disk_io', 'sky', 'devices', 'updates', ...LIVE_TYPES,
]);
const GOOD = [0.20, 0.70, 0.40];
const QUALITY_COLORS = {
    Excellent: GOOD, Good: GOOD, Fair: [0.929, 0.588, 0.0],
    Poor: [0.902, 0.176, 0.259], Offline: [0.902, 0.176, 0.259],
};
// Row value colours for list rows with a `tone` (livecards.js).
const TONES = {good: [...GOOD, 1], bad: [0.902, 0.176, 0.259, 1]};
const SUNDAY_REGIONS = ['US', 'CA', 'MX', 'BR', 'JP', 'IL', 'PH', 'KR', 'TW', 'HK', 'IN', 'ZA'];
const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MINUS = '−';

const pad2 = value => String(value).padStart(2, '0');

function hm(hours, minutes, twelve) {
    if (twelve)
        return `${hours % 12 || 12}:${pad2(minutes)} ${hours < 12 ? 'AM' : 'PM'}`;
    return `${pad2(hours)}:${pad2(minutes)}`;
}

const hmDate = (date, twelve) => hm(date.getHours(), date.getMinutes(), twelve);
const isTwelve = (option, clockFormat) =>
    option === '12-hour' || (option === 'auto' && clockFormat === '12h');

export function weekStartsSunday() {
    for (const variable of ['LC_ALL', 'LC_TIME', 'LANG']) {
        const value = GLib.getenv(variable);
        if (value) {
            const region = value.split('.')[0].split('@')[0];
            return region.includes('_') && SUNDAY_REGIONS.includes(region.split('_').pop().toUpperCase());
        }
    }
    return false;
}

function duration(seconds) {
    const minutes = roundHalfEven(seconds / 60);
    return `${Math.floor(minutes / 60)}h ${pad2(minutes % 60)}m`;
}

function clock(seconds) {
    seconds = Math.max(0, Math.floor(seconds));
    if (seconds >= 3600)
        return `${Math.floor(seconds / 3600)}:${pad2(Math.floor(seconds % 3600 / 60))}:${pad2(seconds % 60)}`;
    return `${Math.floor(seconds / 60)}:${pad2(seconds % 60)}`;
}

const isoDay = date => `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
const startOfDay = date => new Date(date.getFullYear(), date.getMonth(), date.getDate());

// -- View models --------------------------------------------------------
// Online cards whose data a click on the title fetches again.
export const REFRESHABLE = new Set([...LIVE_TYPES].filter(type =>
    !['pomodoro', 'clipboard', 'photo', 'next_meeting'].includes(type)));

// Data older than this many refresh intervals (and at least 15 minutes) is
// shown as out of date.
export function isStale(widget, data, now) {
    const updated = data && typeof data === 'object' ? data.updated_at : null;
    return typeof updated === 'number' &&
        now.getTime() / 1000 - updated > Math.max(3 * widget.refresh, 900);
}

export function cardModel(widget, snapshot, history, now, data, clockFormat) {
    let model;
    if (LIVE_TYPES.has(widget.type))
        model = liveModel(widget.type, widget.options, now, data, clockFormat);
    else
        model = BUILDERS[widget.type](widget.options, snapshot, history, now, data, clockFormat);
    if (REFRESHABLE.has(widget.type))
        model.refreshable = true;
    if (isStale(widget, data, now))
        model.stale = true;
    return model;
}

const BUILDERS = {
    netperf(options, snapshot, history, now, data) {
        if (!data || data.host === null)
            return {layout: 'big', value: 'No router', primary: 'Choose Internet or a host in Widgetry'};
        const label = {gateway: 'router', internet: 'internet'}[options.target] || data.host;
        const last = data.last;
        let value = '–';
        if (last !== null && last !== undefined)
            value = last >= 10 ? `${formatFixed(last)} ms` : `${formatFixed(last, 1)} ms`;
        const detail = data.samples.length
            ? `jitter ${formatFixed(data.jitter, 1)} ms · loss ${formatFixed(data.loss * 100)}% · ${label}`
            : `measuring ${label}…`;
        return {
            layout: 'latency', value, primary: data.quality, secondary: detail,
            history: data.samples.slice(), showGraph: options.show_graph,
        };
    },

    now_playing(options, snapshot, history, now, data) {
        if (!data)
            return {layout: 'big', value: 'Nothing playing', primary: 'Play something in any media app'};
        let position = data.position || 0;
        if (data.status === 'Playing' && data.fetchedAt)
            position += Math.max(0, now.getTime() / 1000 - data.fetchedAt);
        const length = data.length || 0;
        if (length)
            position = Math.min(position, length);
        return {
            layout: 'media',
            value: data.title || 'Unknown title',
            primary: data.artist || data.album || data.player || '',
            secondary: data.player || '',
            status: data.status || 'Stopped',
            fraction: length ? position / length : null,
            elapsed: length ? clock(position) : '',
            remaining: length ? `${MINUS}${clock(length - position)}` : '',
            artPath: options.show_art ? data.artPath : null,
            showArt: options.show_art,
            busName: data.busName || null,
            actions: ['previous', 'playpause', 'next'],
        };
    },

    calendar(options, snapshot, history, now, data, clockFormat) {
        const today = startOfDay(now);
        const events = data?.events || [];
        const twelve = isTwelve('auto', clockFormat);
        const nowSeconds = now.getTime() / 1000;
        const horizon = new Date(today.getFullYear(), today.getMonth(), today.getDate() + options.days).getTime() / 1000;
        const todayStart = today.getTime() / 1000;
        const upcoming = events
            .filter(event => event.end > nowSeconds && event.start < horizon)
            .sort((a, b) => a.start - b.start);
        const rows = upcoming.slice(0, options.max_events).map(event => {
            const start = new Date(Math.max(event.start, todayStart) * 1000);
            const real = new Date(event.start * 1000);
            const allDay = (event.end - event.start) % 86400 === 0 &&
                real.getHours() === 0 && real.getMinutes() === 0;
            const delta = Math.round((startOfDay(start) - today) / 86400000);
            let day = `${SHORT_DAYS[start.getDay()]} ${start.getDate()}`;
            if (delta === 0)
                day = 'Today';
            else if (delta === 1)
                day = 'Tomorrow';
            return {
                label: event.summary || 'Untitled event',
                detail: `${day} · ${allDay ? 'All day' : hmDate(start, twelve)}`,
            };
        });
        const eventDays = new Set();
        for (const event of events) {
            let day = startOfDay(new Date(event.start * 1000));
            const last = startOfDay(new Date(Math.max(event.start, event.end - 1) * 1000));
            while (day <= last && eventDays.size < 400) {
                eventDays.add(isoDay(day));
                day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
            }
        }
        let empty = 'No upcoming events';
        if (!data)
            empty = 'Events appear once the desktop extension is running';
        else if (data.hasCalendars === false)
            empty = 'Add a calendar in Settings → Online Accounts';
        const sundayFirst = weekStartsSunday();
        const first = new Date(today.getFullYear(), today.getMonth(), 1);
        const offset = sundayFirst ? first.getDay() : (first.getDay() + 6) % 7;
        const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
        return {
            layout: 'calendar', link: 'app:org.gnome.Calendar', today: isoDay(today), eventDays, rows, empty,
            weeks: Math.ceil((offset + daysInMonth) / 7),
            showMonth: options.show_month, sundayFirst,
        };
    },

    processes(options, snapshot, history, now, data) {
        const total = snapshot.memory?.total || 1;
        const rows = (data || []).map(row => {
            const memory = options.sort === 'memory';
            return {
                label: row.name,
                value: memory ? formatBytes(row.memory) : `${formatFixed(row.cpu, 1)}%`,
                detail: options.group && row.count > 1 ? `${row.count} processes` : '',
                fraction: memory ? row.memory / total : row.cpu / 100,
                level: memory ? 'memory' : 'cpu',
            };
        });
        return {layout: 'list', rows, empty: 'Measuring…'};
    },

    gpu(options, snapshot, history, now, data) {
        if (!data)
            return {layout: 'big', value: 'No GPU data', primary: 'No supported graphics card found'};
        const name = data.name || `${data.vendor} graphics`;
        if (data.asleep) // a runtime-suspended card is not woken to read it
            return {layout: 'big', value: 'Asleep', primary: name};
        let fraction;
        let secondary;
        if (data.busy !== null && data.busy !== undefined) {
            fraction = data.busy;
            const detail = [];
            if (data.vram_total)
                detail.push(`${formatBytes(data.vram_used || 0)} of ${formatBytes(data.vram_total)}`);
            if (data.temp !== null && data.temp !== undefined)
                detail.push(`${formatFixed(data.temp)}°C`);
            secondary = detail.join(' · ') || data.driver || '';
        } else if (data.freq_mhz !== null && data.freq_mhz !== undefined && data.max_mhz) {
            fraction = data.freq_mhz / data.max_mhz;
            secondary = `${formatFixed(data.freq_mhz / 1000, 1)} of ${formatFixed(data.max_mhz / 1000, 1)} GHz`;
        } else {
            return {layout: 'big', value: 'No GPU data', primary: name};
        }
        fraction = Math.max(0, Math.min(1, fraction));
        return {
            layout: 'gauge', fraction, value: `${formatFixed(fraction * 100)}%`,
            primary: name, secondary, history: [],
        };
    },

    world_clock(options, snapshot, history, now, data, clockFormat) {
        const twelve = isTwelve(options.time_format, clockFormat);
        // Local time comes from the injected now (cards.py does the same).
        const local = GLib.DateTime.new_from_unix_local(Math.floor(now.getTime() / 1000));
        const [ly, lm, ld] = local.get_ymd();
        const rows = [];
        for (const zone of options.zones) {
            let tz;
            try {
                tz = GLib.TimeZone.new_identifier(zone);
            } catch (_error) {
                tz = null;
            }
            if (!tz)
                continue;
            const there = local.to_timezone(tz);
            const [ty, tm, td] = there.get_ymd();
            const deltaDays = Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(ly, lm - 1, ld)) / 86400000);
            const day = {0: 'Today', 1: 'Tomorrow', '-1': 'Yesterday'}[deltaDays] ??
                SHORT_DAYS[there.get_day_of_week() % 7];
            const offset = (there.get_utc_offset() - local.get_utc_offset()) / 3600e6;
            const offsetText = offset === 0 ? 'same time'
                : `${offset > 0 ? '+' : MINUS}${Math.abs(offset)}h`;
            const hour = there.get_hour();
            rows.push({
                label: zone.split('/').pop().replace(/_/g, ' '),
                value: hm(hour, there.get_minute(), twelve),
                detail: `${day} · ${offsetText}`,
                dot: hour >= 6 && hour < 18 ? 'day' : 'night',
            });
        }
        return {layout: 'list', rows, empty: 'Add a city in Widgetry'};
    },

    cores(options, snapshot) {
        const cores = snapshot.cores || [];
        const average = cores.length ? cores.reduce((sum, value) => sum + value, 0) / cores.length : 0;
        return {
            layout: 'cores',
            cores: cores.map(value => value / 100),
            value: `${formatFixed(average)}%`,
            primary: `${cores.length} cores · busiest ${formatFixed(Math.max(0, ...cores))}%`,
            fraction: average / 100,
        };
    },

    disk_io(options, snapshot, history) {
        const disk = snapshot.disk_io || {read_per_second: 0, write_per_second: 0};
        return {
            layout: 'network',
            symbols: ['Read', 'Write'],
            value: formatRate(disk.read_per_second),
            primary: formatRate(disk.write_per_second),
            history: options.show_graph ? history.get('disk_read') : [],
            historyUp: options.show_graph ? history.get('disk_write') : [],
            showGraph: options.show_graph,
        };
    },

    sky(options, snapshot, history, now, data, clockFormat) {
        if (options.latitude === null || options.latitude === undefined)
            return {layout: 'big', value: 'Pick a city', primary: 'Open Widgetry to choose a location'};
        const twelve = isTwelve('auto', clockFormat);
        const moment = now.getTime() / 1000;
        const times = sunTimes(now.getFullYear(), now.getMonth() + 1, now.getDate(),
            options.latitude, options.longitude);
        let fraction = null;
        let summary;
        let riseText = '—';
        let setText = '—';
        if (times.polar) {
            fraction = times.polar === 'day' ? 0.5 : null;
            summary = times.polar === 'day' ? 'Midnight sun' : 'Polar night';
        } else {
            if (times.sunrise <= moment && moment <= times.sunset)
                fraction = (moment - times.sunrise) / (times.sunset - times.sunrise);
            summary = `Daylight ${duration(times.sunset - times.sunrise)}`;
            riseText = hmDate(new Date(times.sunrise * 1000), twelve);
            setText = hmDate(new Date(times.sunset * 1000), twelve);
        }
        const moon = moonPhase(moment);
        return {
            layout: 'sky', value: options.location || 'Sun & Moon',
            sunrise: riseText, sunset: setText, primary: summary, sun: fraction,
            moonAge: moon.age, moon: `${moon.name} · ${formatFixed(moon.illumination * 100)}% lit`,
            showMoon: options.show_moon,
        };
    },

    devices(options, snapshot, history, now, data) {
        const rows = (data || []).map(device => {
            let state = '';
            if (device.charging)
                state = 'Charging';
            else if (device.full)
                state = 'Charged';
            return {
                label: device.name,
                value: `${formatFixed(device.percent)}%`,
                detail: [device.kind, state].filter(Boolean).join(' · '),
                fraction: device.percent / 100,
                level: 'battery',
            };
        });
        return {
            layout: 'list', rows,
            empty: data ? 'No wireless devices with batteries' : 'Looking for devices…',
        };
    },

    updates(options, snapshot, history, now, data) {
        if (!data)
            return {layout: 'list', rows: [], headline: '–', headlineDetail: 'checking…', empty: ''};
        const rows = [];
        const known = [];
        for (const [key, label] of [['system', 'System packages'], ['flatpak', 'Flatpak apps']]) {
            if (!options[key])
                continue;
            const count = data[key];
            const missing = count === null || count === undefined;
            rows.push({label, value: missing ? '–' : String(count), detail: missing ? 'Not available' : ''});
            if (!missing)
                known.push(count);
        }
        const total = known.reduce((sum, value) => sum + value, 0);
        const age = Math.max(0, now.getTime() / 1000 - (data.checkedAt || now.getTime() / 1000));
        let checked = `${Math.floor(age / 3600)} h ago`;
        if (age < 90)
            checked = 'just now';
        else if (age < 3600)
            checked = `${Math.floor(age / 60)} min ago`;
        let summary = 'Up to date';
        if (total === 1)
            summary = 'update available';
        else if (total)
            summary = 'updates available';
        return {
            layout: 'list', rows, empty: '',
            headline: known.length ? String(total) : '–',
            headlineDetail: `${summary} · checked ${checked}`,
            headlineGood: known.length > 0 && total === 0,
            link: 'app:org.gnome.Software',
        };
    },
};

// -- Geometry -----------------------------------------------------------
export const MEDIA_ACTION_SIZE = 22;
export const MEDIA_ACTION_GAP = 6;
export const MEDIA_ACTION_Y = 134;

// Hit boxes for the Now Playing controls, in card-local pixels.
export function mediaActionRects(width) {
    const total = 3 * MEDIA_ACTION_SIZE + 2 * MEDIA_ACTION_GAP;
    let x = width - PAD - total;
    return ['previous', 'playpause', 'next'].map(id => {
        const rect = {id, x, y: MEDIA_ACTION_Y, width: MEDIA_ACTION_SIZE, height: MEDIA_ACTION_SIZE};
        x += MEDIA_ACTION_SIZE + MEDIA_ACTION_GAP;
        return rect;
    });
}

function rowHeight(row) {
    let height = row.detail ? 36 : 22;
    if (row.fraction !== null && row.fraction !== undefined)
        height += 9;
    return height;
}

export const BUTTON_HEIGHT = 26;
const BUTTON_GAP = 8;
const TIMER_BUTTONS_Y = 82; // below the timer layout's top
const PHOTO_ASPECT = 2 / 3;
const LINK_SCHEMES = /^(https?:\/\/|file:\/\/\/|app:[A-Za-z0-9_.-]+$)/;

// Where a list card's rows and buttons go, in card-local pixels.
export function listGeometry(model) {
    let y = PAD + 22;
    if (model.headline !== undefined && model.headline !== null)
        y += 62;
    const rows = (model.rows || []).map(row => {
        const height = rowHeight(row);
        const placed = {y, height};
        y += height + 8;
        return placed;
    });
    let bottom = y;
    if (rows.length)
        bottom = y - 8;
    else if (model.empty)
        bottom = y + 22;
    let buttonsY = null;
    if (model.buttons?.length) {
        buttonsY = bottom + 12;
        bottom = buttonsY + BUTTON_HEIGHT;
    }
    return {rows, buttonsY, height: Math.max(96, bottom + PAD)};
}

// Equal-width buttons across the card at `y`.
export function buttonRects(width, y, buttons) {
    const inner = width - PAD * 2;
    const each = (inner - BUTTON_GAP * (buttons.length - 1)) / buttons.length;
    return buttons.map((button, index) => ({
        ...button, x: PAD + index * (each + BUTTON_GAP), y, width: each, height: BUTTON_HEIGHT,
    }));
}

const COMPASS_RADIUS = 25;

// An arrow centred on (cx, cy) pointing the way a wind *from* `degrees` blows.
function drawArrow(cr, cx, cy, length, degrees, color) {
    cr.save();
    cr.translate(cx, cy);
    cr.rotate((degrees + 180) * Math.PI / 180);
    const half = length / 2;
    cr.newPath();
    cr.setSourceRGBA(...color);
    cr.setLineWidth(Math.max(1.5, length / 9));
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.moveTo(0, half);
    cr.lineTo(0, -half + length * 0.3);
    cr.stroke();
    cr.moveTo(0, -half);
    cr.lineTo(length * 0.3, -half + length * 0.4);
    cr.lineTo(-length * 0.3, -half + length * 0.4);
    cr.closePath();
    cr.fill();
    cr.restore();
}

// A compass dial with N/E/S/W ticks and the wind arrow.
function drawCompass(cr, cx, cy, degrees, colors) {
    const [red, green, blue] = colors.fg;
    cr.newPath();
    cr.setSourceRGBA(red, green, blue, 0.08);
    cr.arc(cx, cy, COMPASS_RADIUS, 0, 2 * Math.PI);
    cr.fill();
    cr.setSourceRGBA(red, green, blue, 0.35);
    cr.setLineWidth(1.2);
    cr.arc(cx, cy, COMPASS_RADIUS - 0.6, 0, 2 * Math.PI);
    cr.stroke();
    for (let index = 0; index < 4; index++) {
        const angle = index * Math.PI / 2;
        const innerR = COMPASS_RADIUS - (index === 0 ? 6 : 4);
        cr.moveTo(cx + Math.sin(angle) * innerR, cy - Math.cos(angle) * innerR);
        cr.lineTo(cx + Math.sin(angle) * (COMPASS_RADIUS - 1), cy - Math.cos(angle) * (COMPASS_RADIUS - 1));
        cr.stroke();
    }
    const north = makeLayout(cr, 'N', 8.5, 700);
    show(cr, north, cx - logicalExtent(north).width / 2, cy - COMPASS_RADIUS + 6, colors.dim, false);
    drawArrow(cr, cx, cy + 2, COMPASS_RADIUS * 1.15, degrees, [...colors.accent, 1]);
}

// The place marker and image credit drawn over a radar picture.
function photoOverlay(cr, model, top, inner, height, colors) {
    if (model.marker) {
        const x = PAD + inner / 2, y = top + height / 2;
        cr.newPath();
        cr.arc(x, y, 6, 0, 2 * Math.PI);
        cr.setSourceRGBA(1, 1, 1, 0.95);
        cr.fill();
        cr.arc(x, y, 4, 0, 2 * Math.PI);
        cr.setSourceRGBA(...colors.accent, 1);
        cr.fill();
    }
    if (model.credit) {
        const credit = makeLayout(cr, model.credit, 9, 500, {width: inner - 12, align: 'right'});
        show(cr, credit, PAD + 6, top + height - logicalExtent(credit).height - 5, [1, 1, 1, 0.9], true);
    }
}

function photoHeight(width) {
    return Math.round((width - PAD * 2) * PHOTO_ASPECT);
}

// Everything clickable on a card, most specific first. Each target has a
// rectangle in card-local pixels and an action: {kind: 'media', id},
// {kind: 'link', uri} or {kind: 'button', id}.
export function actionTargets(model, width, height) {
    const targets = [];
    const inner = width - PAD * 2;
    if (model.refreshable)
        targets.push({x: 0, y: 0, width, height: PAD + 20, action: {kind: 'refresh'}});
    if (model.layout === 'media' && model.actions) {
        for (const rect of mediaActionRects(width))
            targets.push({...rect, action: {kind: 'media', id: rect.id}});
    }
    let buttonsY = null;
    if (model.layout === 'list') {
        const geometry = listGeometry(model);
        buttonsY = geometry.buttonsY;
        (model.rows || []).forEach((row, index) => {
            const place = geometry.rows[index];
            let action = null;
            if (row.action)
                action = {kind: 'button', id: row.action};
            else if (typeof row.link === 'string' && LINK_SCHEMES.test(row.link))
                action = {kind: 'link', uri: row.link};
            if (action)
                targets.push({x: PAD - 6, y: place.y - 4, width: inner + 12, height: place.height + 8, action});
        });
    } else if (model.layout === 'timer') {
        buttonsY = PAD + 22 + TIMER_BUTTONS_Y;
    } else if (model.layout === 'photo' && model.next) {
        targets.push({x: PAD, y: PAD + 22, width: inner, height: photoHeight(width),
            action: {kind: 'button', id: 'next'}});
    }
    if (buttonsY !== null && model.buttons?.length) {
        for (const rect of buttonRects(width, buttonsY, model.buttons))
            targets.push({...rect, action: {kind: 'button', id: rect.id}});
    }
    if (typeof model.link === 'string' && LINK_SCHEMES.test(model.link))
        targets.push({x: 0, y: 0, width, height, action: {kind: 'link', uri: model.link}});
    return targets;
}

// The action under a card-local point, or null.
export function actionAt(model, width, height, x, y) {
    const target = actionTargets(model, width, height).find(rect =>
        x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height);
    return target?.action ?? null;
}

// Action geometry for a card drawn with whole-card zoom `s` (font_scale).
// The card keeps its physical width, so targets are computed in logical
// coordinates (width/s, height/s) and scaled back into card-local pixels.
export function actionTargetsFor(model, width, height, s) {
    const zoom = zoomFor(width, s);
    if (zoom === 1)
        return actionTargets(model, width, height);
    return actionTargets(model, width / zoom, height / zoom).map(target => ({
        ...target,
        x: target.x * zoom,
        y: target.y * zoom,
        width: target.width * zoom,
        height: target.height * zoom,
    }));
}

export function actionAtFor(model, width, height, s, x, y) {
    const zoom = zoomFor(width, s);
    if (zoom === 1)
        return actionAt(model, width, height, x, y);
    return actionAt(model, width / zoom, height / zoom, x / zoom, y / zoom);
}

export function cardHeight(model, width = 250) {
    const top = PAD + 22;
    switch (model.layout) {
    case 'list':
        return listGeometry(model).height;
    case 'timer':
        return top + TIMER_BUTTONS_Y + BUTTON_HEIGHT + PAD;
    case 'photo':
        return top + photoHeight(width) + (model.caption ? 26 : 0) + PAD;
    case 'latency':
        return model.showGraph ? 160 : 112;
    case 'media':
        return 160;
    case 'calendar': {
        let height = top;
        if (model.showMonth)
            height += 22 + (model.weeks || 6) * 22 + 8;
        const rows = model.rows || [];
        height += rows.length ? rows.length * 36 + 6 * (rows.length - 1) : 22;
        return height + PAD;
    }
    case 'sky':
        return top + 62 + 50 + (model.showMoon ? 36 : 0) + PAD;
    case 'cores': {
        const rows = Math.max(1, Math.ceil((model.cores || []).length / 16));
        return top + 54 + rows * 46 + (rows - 1) * 8 + PAD;
    }
    default:
        return null;
    }
}

// -- Drawing ------------------------------------------------------------
function pill(cr, x, y, width, height, radius) {
    cr.newSubPath();
    cr.arc(x + width - radius, y + radius, radius, -Math.PI / 2, Math.PI / 2);
    cr.arc(x + radius, y + radius, radius, Math.PI / 2, 3 * Math.PI / 2);
    cr.closePath();
}

function bar(cr, x, y, width, fraction, color, colors, height = 4) {
    const radius = height / 2;
    cr.newPath();
    cr.setSourceRGBA(...colors.track);
    pill(cr, x, y, width, height, radius);
    cr.fill();
    const filled = Math.max(0, Math.min(1, fraction)) * width;
    if (filled >= 1) {
        cr.setSourceRGBA(...color, 1);
        pill(cr, x, y, Math.max(height, filled), height, radius);
        cr.fill();
    }
}

function drawButtons(cr, rects, colors) {
    for (const rect of rects) {
        cr.newPath();
        cr.setSourceRGBA(...colors.accent, rect.primary ? 0.42 : 0.2);
        pill(cr, rect.x, rect.y, rect.width, rect.height, rect.height / 2);
        cr.fill();
        const label = makeLayout(cr, rect.label, 12.5, 600, {width: rect.width, align: 'center', ellipsize: true});
        show(cr, label, rect.x, rect.y + (rect.height - logicalExtent(label).height) / 2,
            colors.fg, colors.textShadow);
    }
}

function ellipsized(cr, text, size, weight, width, extra = {}) {
    return makeLayout(cr, text, size, weight, {width, ellipsize: true, ...extra});
}

export function drawExtended(cr, model, width, colors, top) {
    const drawer = DRAWERS[model.layout];
    if (!drawer)
        return false;
    drawer(cr, model, width, colors, top);
    return true;
}

const DRAWERS = {
    list(cr, model, width, colors, top) {
        const {fg, dim, textShadow: shadow} = colors;
        const inner = width - PAD * 2;
        let y = top;
        if (model.headline !== undefined && model.headline !== null) {
            show(cr, makeLayout(cr, model.headline, 40, 300, {tabular: true}), PAD - 1, y - 8,
                model.headlineGood ? [...GOOD, 1] : fg, shadow);
            const hasCompass = model.compass !== null && model.compass !== undefined;
            if (hasCompass)
                drawCompass(cr, PAD + inner - COMPASS_RADIUS, y + 20, model.compass, colors);
            show(cr, ellipsized(cr, model.headlineDetail || '', 12.5, 500,
                inner - (hasCompass ? COMPASS_RADIUS * 2 + 10 : 0)), PAD, y + 36, dim, shadow);
            y += 62;
        }
        const rows = model.rows || [];
        if (!rows.length && model.empty)
            show(cr, makeLayout(cr, model.empty, 13, 500, {width: inner}), PAD, y, dim, shadow);
        if (model.buttons?.length)
            drawButtons(cr, buttonRects(width, listGeometry(model).buttonsY, model.buttons), colors);
        for (const row of rows) {
            let x = PAD;
            if (row.dot) {
                cr.newPath();
                cr.setSourceRGBA(...(row.dot === 'day' ? SUN : [0.55, 0.62, 0.95]), 1);
                cr.arc(x + 4, y + 9.5, 4, 0, 2 * Math.PI);
                cr.fill();
                x += 16;
            }
            if (row.arrow !== null && row.arrow !== undefined) {
                drawArrow(cr, x + 6, y + 10, 12, row.arrow, [...colors.accent, 1]);
                x += 18;
            }
            const value = makeLayout(cr, row.value || '', 14.5, 600, {tabular: true});
            const valueWidth = logicalExtent(value).width;
            show(cr, value, PAD + inner - valueWidth, y, TONES[row.tone] ?? fg, shadow);
            show(cr, ellipsized(cr, row.label, 14.5, 600, Math.max(20, inner - valueWidth - 10 - (x - PAD))),
                x, y, fg, shadow);
            let height = 22;
            if (row.detail) {
                show(cr, ellipsized(cr, row.detail, 12, 500, inner - (x - PAD)), x, y + 19, dim, shadow);
                height = 36;
            }
            if (row.fraction !== null && row.fraction !== undefined) {
                bar(cr, PAD, y + height + 1, inner, row.fraction,
                    levelColor(row.level || 'cpu', row.fraction, colors.accent), colors);
                height += 9;
            }
            y += height + 8;
        }
    },

    // A countdown (Pomodoro): time, phase chip, detail, progress, buttons.
    timer(cr, model, width, colors, top) {
        const {fg, dim, textShadow: shadow} = colors;
        const inner = width - PAD * 2;
        show(cr, makeLayout(cr, model.value, 40, 300, {tabular: true}), PAD - 1, top - 8, fg, shadow);
        if (model.primary) {
            const chip = makeLayout(cr, model.primary, 12, 700);
            const chipWidth = logicalExtent(chip).width + 18;
            const chipX = width - PAD - chipWidth;
            const color = model.phase === 'work' ? colors.accent : GOOD;
            cr.newPath();
            cr.setSourceRGBA(...color, 0.24);
            pill(cr, chipX, top + 2, chipWidth, 22, 11);
            cr.fill();
            show(cr, chip, chipX + 9, top + 5, fg, shadow);
        }
        show(cr, ellipsized(cr, model.secondary || '', 12.5, 500, inner), PAD, top + 42, dim, shadow);
        bar(cr, PAD, top + 66, inner, model.fraction ?? 0,
            model.phase === 'work' ? colors.accent : GOOD, colors);
        drawButtons(cr, buttonRects(width, top + TIMER_BUTTONS_Y, model.buttons || []), colors);
    },

    // A picture filling the card (cover fit), with an optional caption.
    photo(cr, model, width, colors, top) {
        const {fg, dim, textShadow: shadow} = colors;
        const inner = width - PAD * 2;
        const height = photoHeight(width);
        cr.save();
        rounded(cr, PAD, top, inner, height, 14);
        cr.clip();
        const surface = model.artSurface;
        if (surface) {
            const scale = Math.max(inner / surface.getWidth(), height / surface.getHeight());
            cr.translate(PAD + (inner - surface.getWidth() * scale) / 2,
                top + (height - surface.getHeight() * scale) / 2);
            cr.scale(scale, scale);
            cr.setSourceSurface(surface, 0, 0);
            cr.paint();
            cr.restore();
            cr.save();
            photoOverlay(cr, model, top, inner, height, colors);
        } else {
            cr.setSourceRGBA(...colors.accent, 0.18);
            cr.paint();
            const label = makeLayout(cr, model.value || '', 13, 500, {width: inner - 24, align: 'center'});
            show(cr, label, PAD + 12, top + height / 2 - logicalExtent(label).height / 2, dim, shadow);
        }
        cr.restore();
        if (model.caption)
            show(cr, ellipsized(cr, model.caption, 12, 500, inner), PAD, top + height + 8, fg, shadow);
    },

    latency(cr, model, width, colors, top) {
        const {fg, dim, textShadow: shadow} = colors;
        const inner = width - PAD * 2;
        show(cr, makeLayout(cr, model.value, 40, 300, {tabular: true}), PAD - 1, top - 8, fg, shadow);
        const color = QUALITY_COLORS[model.primary] || dim.slice(0, 3);
        const chip = makeLayout(cr, model.primary, 12, 700);
        const chipWidth = logicalExtent(chip).width + 18;
        const chipX = width - PAD - chipWidth;
        cr.newPath();
        cr.setSourceRGBA(...color, 0.22);
        pill(cr, chipX, top + 2, chipWidth, 22, 11);
        cr.fill();
        const textColor = colors.name !== 'light' ? lighten(color, 0.35) : color.map(c => c * 0.70);
        show(cr, chip, chipX + 9, top + 5, [...textColor, 1], shadow);
        show(cr, ellipsized(cr, model.secondary, 12.5, 500, inner), PAD, top + 42, dim, shadow);
        if (!model.showGraph)
            return;
        const samples = model.history || [];
        const y = top + 66;
        const height = 40;
        const replies = samples.filter(sample => sample !== null);
        const peak = Math.max(20, ...replies) * 1.15;
        sparkline(cr, samples.map(sample => sample ?? 0), PAD, y, inner, height, colors.accent, {peak});
        const step = inner / (HISTORY - 1);
        const start = PAD + inner - step * (samples.length - 1);
        samples.forEach((sample, index) => {
            if (sample === null) {
                cr.setSourceRGBA(...QUALITY_COLORS.Poor, 1);
                cr.rectangle(start + index * step - 1, y + height - 10, 2, 10);
                cr.fill();
            }
        });
    },

    media(cr, model, width, colors, top) {
        const {fg, dim, textShadow: shadow} = colors;
        const size = 64;
        let x = PAD;
        if (model.showArt) {
            cr.save();
            rounded(cr, PAD, top, size, size, 12);
            cr.clip();
            if (model.artSurface) {
                const scale = size / Math.max(model.artSurface.getWidth(), model.artSurface.getHeight());
                cr.translate(PAD, top);
                cr.scale(scale, scale);
                cr.setSourceSurface(model.artSurface, 0, 0);
                cr.paint();
            } else {
                cr.setSourceRGBA(...colors.accent, 0.85);
                cr.paint();
                cr.setSourceRGBA(1, 1, 1, 0.92);
                cr.newPath();
                cr.arc(PAD + 26, top + 42, 7, 0, 2 * Math.PI);
                cr.fill();
                cr.rectangle(PAD + 31, top + 16, 3.5, 27);
                cr.fill();
                cr.moveTo(PAD + 31, top + 16);
                cr.curveTo(PAD + 40, top + 18, PAD + 44, top + 24, PAD + 42, top + 31);
                cr.setLineWidth(3.5);
                cr.stroke();
            }
            cr.restore();
            x = PAD + size + 14;
        }
        const textWidth = width - x - PAD;
        show(cr, ellipsized(cr, model.value, 15.5, 600, textWidth), x, top + 4, fg, shadow);
        show(cr, ellipsized(cr, model.primary, 13, 500, textWidth), x, top + 26, dim, shadow);
        const label = (model.secondary || '') + (model.status === 'Playing' ? '' : ` · ${model.status}`);
        show(cr, ellipsized(cr, label, 11.5, 600, textWidth), x, top + 46, dim, shadow);
        const y = top + size + 14;
        const inner = width - PAD * 2;
        if (model.fraction !== null && model.fraction !== undefined) {
            bar(cr, PAD, y, inner, model.fraction, colors.accent, colors);
            show(cr, makeLayout(cr, model.elapsed, 11.5, 600, {tabular: true}), PAD, y + 9, dim, shadow);
            const remaining = makeLayout(cr, model.remaining, 11.5, 600, {tabular: true});
            show(cr, remaining, PAD + inner - logicalExtent(remaining).width, y + 9, dim, shadow);
        }
        for (const action of mediaActionRects(width)) {
            const label = action.id === 'playpause'
                ? (model.status === 'Playing' ? '❚❚' : '▶')
                : {previous: '◀', next: '▶'}[action.id];
            cr.setSourceRGBA(...colors.accent, 0.22);
            // A rounded square covering the whole hit box (cards.py does the
            // same); pill() assumes radius = height / 2 and drew 16px of 22.
            cr.newPath();
            rounded(cr, action.x, action.y, action.width, action.height, 8);
            cr.fill();
            show(cr, makeLayout(cr, label, 11, 700), action.x + 5, action.y + 2, fg, shadow);
        }
    },

    calendar(cr, model, width, colors, top) {
        const {fg, dim, textShadow: shadow} = colors;
        const inner = width - PAD * 2;
        let y = top;
        if (model.showMonth) {
            const [year, month, day] = model.today.split('-').map(Number);
            const names = model.sundayFirst
                ? ['S', 'M', 'T', 'W', 'T', 'F', 'S'] : ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
            const cell = inner / 7;
            names.forEach((name, column) => {
                show(cr, makeLayout(cr, name, 11, 700, {width: cell, align: 'center'}),
                    PAD + column * cell, y, dim, shadow);
            });
            y += 22;
            const first = new Date(year, month - 1, 1);
            const offset = model.sundayFirst ? first.getDay() : (first.getDay() + 6) % 7;
            const days = new Date(year, month, 0).getDate();
            for (let date = 1; date <= days; date++) {
                const index = offset + date - 1;
                const row = Math.floor(index / 7);
                const column = index % 7;
                const cx = PAD + column * cell + cell / 2;
                const cy = y + row * 22 + 9;
                const isToday = date === day;
                if (isToday) {
                    cr.newPath();
                    cr.setSourceRGBA(...colors.accent, 1);
                    cr.arc(cx, cy, 10, 0, 2 * Math.PI);
                    cr.fill();
                }
                show(cr, makeLayout(cr, String(date), 12, isToday ? 700 : 500,
                    {width: cell, align: 'center', tabular: true}),
                cx - cell / 2, cy - 8, isToday ? [1, 1, 1, 1] : fg, shadow && !isToday);
                const iso = `${year}-${pad2(month)}-${pad2(date)}`;
                if (model.eventDays.has(iso) && !isToday) {
                    cr.newPath();
                    cr.setSourceRGBA(...colors.accent, 1);
                    cr.arc(cx, cy + 9, 1.8, 0, 2 * Math.PI);
                    cr.fill();
                }
            }
            y += (model.weeks || 6) * 22 + 8;
        }
        const rows = model.rows || [];
        if (!rows.length) {
            show(cr, makeLayout(cr, model.empty || '', 13, 500, {width: inner}), PAD, y, dim, shadow);
            return;
        }
        for (const row of rows) {
            cr.newPath();
            cr.setSourceRGBA(...colors.accent, 1);
            rounded(cr, PAD, y + 2, 3, 30, 1.5);
            cr.fill();
            show(cr, ellipsized(cr, row.label, 14, 600, inner - 12), PAD + 12, y, fg, shadow);
            show(cr, makeLayout(cr, row.detail, 12, 500, {width: inner - 12}), PAD + 12, y + 18, dim, shadow);
            y += 42;
        }
    },

    sky(cr, model, width, colors, top) {
        const {fg, dim, textShadow: shadow} = colors;
        const inner = width - PAD * 2;
        const horizon = top + 62;
        const radius = Math.min(inner / 2 - 6, 56);
        const cx = PAD + inner / 2;
        cr.setSourceRGBA(...colors.track);
        cr.rectangle(PAD, horizon, inner, 1);
        cr.fill();
        cr.newPath();
        cr.setDash([3, 4], 0);
        cr.setLineWidth(1.5);
        cr.arc(cx, horizon, radius, Math.PI, 2 * Math.PI);
        cr.setSourceRGBA(...dim.slice(0, 3), 0.55);
        cr.stroke();
        cr.setDash([], 0);
        if (model.sun !== null && model.sun !== undefined) {
            const angle = Math.PI + Math.PI * Math.max(0, Math.min(1, model.sun));
            cr.newPath();
            cr.setLineWidth(2.5);
            cr.setSourceRGBA(...SUN, 1);
            cr.arc(cx, horizon, radius, Math.PI, angle);
            cr.stroke();
            sun(cr, cx + Math.cos(angle) * radius, horizon + Math.sin(angle) * radius, 6);
        } else {
            show(cr, makeLayout(cr, 'Night', 11.5, 700, {width: inner, align: 'center'}),
                PAD, horizon - 22, dim, shadow);
        }
        show(cr, makeLayout(cr, `↑ ${model.sunrise}`, 13.5, 600, {tabular: true}), PAD, horizon + 8, fg, shadow);
        const setLayout = makeLayout(cr, `↓ ${model.sunset}`, 13.5, 600, {tabular: true});
        show(cr, setLayout, PAD + inner - logicalExtent(setLayout).width, horizon + 8, fg, shadow);
        show(cr, makeLayout(cr, model.primary, 12, 500, {width: inner, align: 'center'}),
            PAD, horizon + 30, dim, shadow);
        if (model.showMoon) {
            const y = horizon + 58;
            cr.setSourceRGBA(...colors.track);
            cr.rectangle(PAD, y - 6, inner, 1);
            cr.fill();
            moonIcon(cr, PAD + 14, y + 16, 13, model.moonAge, colors);
            show(cr, ellipsized(cr, model.moon, 13, 600, inner - 40), PAD + 38, y + 7, fg, shadow);
        }
    },

    cores(cr, model, width, colors, top) {
        const {fg, dim, textShadow: shadow} = colors;
        const inner = width - PAD * 2;
        show(cr, makeLayout(cr, model.value, 30, 600, {tabular: true}), PAD - 1, top - 4, fg, shadow);
        show(cr, makeLayout(cr, model.primary, 12.5, 500, {width: inner}), PAD, top + 34, dim, shadow);
        const cores = model.cores || [];
        const perRow = Math.min(16, Math.max(1, cores.length));
        const gap = perRow > 8 ? 3 : 5;
        const barWidth = (inner - gap * (perRow - 1)) / perRow;
        const y = top + 56;
        cores.forEach((load, index) => {
            const row = Math.floor(index / perRow);
            const column = index % perRow;
            const x = PAD + column * (barWidth + gap);
            const y0 = y + row * 54;
            const height = 46;
            const corner = Math.min(3, barWidth / 2);
            cr.newPath();
            cr.setSourceRGBA(...colors.track);
            rounded(cr, x, y0, barWidth, height, corner);
            cr.fill();
            const filled = Math.max(2, height * Math.max(0, Math.min(1, load)));
            cr.newPath();
            cr.setSourceRGBA(...levelColor('cpu', load, colors.accent), 1);
            rounded(cr, x, y0 + height - filled, barWidth, filled, corner);
            cr.fill();
        });
    },
};

function moonIcon(cr, cx, cy, radius, age, colors) {
    cr.newPath();
    cr.setSourceRGBA(...colors.track);
    cr.arc(cx, cy, radius, 0, 2 * Math.PI);
    cr.fill();
    const phase = Math.cos(2 * Math.PI * age);
    if (phase > 0.995)
        return;
    cr.save();
    cr.translate(cx, cy);
    if (age > 0.5)
        cr.scale(-1, 1);
    cr.newPath();
    cr.arc(0, 0, radius, -Math.PI / 2, Math.PI / 2);
    if (Math.abs(phase) < 0.01) {
        cr.closePath();
    } else {
        cr.save();
        cr.scale(phase, 1);
        cr.arcNegative(0, 0, radius, Math.PI / 2, -Math.PI / 2);
        cr.restore();
    }
    cr.setSourceRGBA(0.96, 0.92, 0.74, 1);
    cr.fill();
    cr.restore();
}

// Silence "unused" lint for Pango: kept for parity with the Python module.
void Pango;