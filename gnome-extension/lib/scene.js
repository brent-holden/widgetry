// The widget scene shared by the desktop (shell/desktop.js) and the
// preferences preview (prefs/canvas.js): where cards go, what data they
// show, and when they refresh. No GNOME Shell or GTK imports.

import GLib from 'gi://GLib';

import {dailyFact} from './facts.js';
import {History, SHADOW, fontFor, measure, viewModel, zoomFor} from './render.js';
import {LIVE_TYPES, photoPath} from './livecards.js';
import {effectiveRefresh} from './power.js';
import {needsFor, roundHalfEven} from './stats.js';

export const TICK_BUDGET_US = 4000;
const SAMPLE_MS = 1000;
const ANCHORS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

// Alignment gravity: a dragged card snaps to another card's edges or centre.
// Vertical alignment (shared x) is easier to hit than horizontal (shared y).
export const GRAVITY_X = 12;
export const GRAVITY_Y = 8;

// -- Placement (mirrors widgetry/canvas.py) ---------------------------------
// area = {x, y, width, height}. Card sizes are in the same (scaled) pixels.
export function cardOrigin(widget, cardWidth, cardHeight, area) {
    const x = widget.anchor.endsWith('right')
        ? area.x + area.width - cardWidth - widget.x
        : area.x + widget.x;
    const y = widget.anchor.startsWith('bottom')
        ? area.y + area.height - cardHeight - widget.y
        : area.y + widget.y;
    return [x, y];
}

// The inverse of cardOrigin for an anchor: whole, non-negative margins.
export function marginsFor(anchor, x, y, cardWidth, cardHeight, area) {
    const marginX = anchor.endsWith('right') ? area.x + area.width - cardWidth - x : x - area.x;
    const marginY = anchor.startsWith('bottom') ? area.y + area.height - cardHeight - y : y - area.y;
    // roundHalfEven: Python's round(), which canvas.py uses.
    return [Math.max(0, roundHalfEven(marginX)), Math.max(0, roundHalfEven(marginY))];
}

// Horizontal resize from an edge or corner handle. `dxMonitor` is the pointer
// delta in monitor pixels; `scale` is the appearance scale (logical card
// pixels -> monitor pixels). The dragged edge follows the pointer, the
// opposite edge stays fixed, and the result is clamped to [min, max] and the
// work area. Width is the unzoomed logical width; font zoom only changes the
// coordinate space the handle is drawn/hit-tested in, so it cancels when the
// new width is converted back. y, anchor and monitor are untouched.
export function resizeWidget(widget, handle, dxMonitor, area, scale, {min = 140, max = 640} = {}) {
    const width = Number(widget.width);
    const fallback = {width: widget.width, x: widget.x, size: null};
    let horizontal = null;
    if (typeof handle === 'string') {
        if (handle.includes('left'))
            horizontal = 'left';
        else if (handle.includes('right'))
            horizontal = 'right';
    }
    if (!horizontal || !Number.isFinite(width) || !(scale > 0) ||
        !Number.isFinite(dxMonitor) || !area)
        return fallback;

    const zoom = zoomFor(width, widget.font_scale ?? 1);
    const cardWidth = width * scale;
    const [originX] = cardOrigin(widget, cardWidth, 0, area);
    const rightEdge = originX + cardWidth;
    // Work in the zoomed card's logical space, where the handle is drawn.
    const logicalWidth = width / zoom;
    const logicalDx = dxMonitor / (scale * zoom);
    let next = (horizontal === 'right' ? logicalWidth + logicalDx : logicalWidth - logicalDx) * zoom;
    next = Math.max(min, Math.min(max, next));

    // The fixed edge must stay put, so the dragged edge cannot leave the area.
    const available = horizontal === 'right'
        ? (area.x + area.width - originX) / scale
        : (rightEdge - area.x) / scale;
    next = Math.min(next, Math.max(min, available));
    next = Math.round(Math.max(min, Math.min(max, next)));

    const nextCardWidth = next * scale;
    const nextOriginX = horizontal === 'right' ? originX : rightEdge - nextCardWidth;
    const [x] = marginsFor(widget.anchor, nextOriginX, 0, nextCardWidth, 0, area);
    return {width: next, x, size: null};
}

export function nearestAnchor(x, y, cardWidth, cardHeight, area) {
    const vertical = y + cardHeight / 2 > area.y + area.height / 2 ? 'bottom' : 'top';
    const horizontal = x + cardWidth / 2 > area.x + area.width / 2 ? 'right' : 'left';
    return `${vertical}-${horizontal}`;
}

export function isAnchor(value) {
    return ANCHORS.includes(value);
}

// Snap a dragged card into alignment with nearby cards (mirrors canvas.py).
// `others` are [x, y, width, height] rects in the same coordinate space.
// Returns [x, y, guides] where guides are ['x', position] / ['y', position].
export function gravitySnap(x, y, cardW, cardH, others, area,
    thresholdX = GRAVITY_X, thresholdY = GRAVITY_Y) {
    const maxX = area.x + area.width - cardW;
    const maxY = area.y + area.height - cardH;
    const dragX = [x, x + cardW / 2, x + cardW];
    const dragY = [y, y + cardH / 2, y + cardH];
    const otherX = others.map(([ox, , ow]) => [ox, ox + ow / 2, ox + ow]);
    const otherY = others.map(([, oy, , oh]) => [oy, oy + oh / 2, oy + oh]);

    let bestDX = null;
    let bestDY = null;
    for (const lines of otherX) {
        for (const line of lines) {
            for (const dragged of dragX) {
                const delta = line - dragged;
                if (Math.abs(delta) <= thresholdX && area.x <= x + delta && x + delta <= maxX &&
                    (bestDX === null || Math.abs(delta) < Math.abs(bestDX)))
                    bestDX = delta;
            }
        }
    }
    for (const lines of otherY) {
        for (const line of lines) {
            for (const dragged of dragY) {
                const delta = line - dragged;
                if (Math.abs(delta) <= thresholdY && area.y <= y + delta && y + delta <= maxY &&
                    (bestDY === null || Math.abs(delta) < Math.abs(bestDY)))
                    bestDY = delta;
            }
        }
    }

    const snappedX = bestDX === null ? x : x + bestDX;
    const snappedY = bestDY === null ? y : y + bestDY;
    const guides = [];
    if (bestDX !== null) {
        const positions = new Set();
        for (const lines of otherX) {
            for (const line of lines) {
                for (const dragged of dragX) {
                    if (Math.abs(dragged + bestDX - line) < 0.01)
                        positions.add(line);
                }
            }
        }
        for (const position of [...positions].sort((a, b) => a - b))
            guides.push(['x', position]);
    }
    if (bestDY !== null) {
        const positions = new Set();
        for (const lines of otherY) {
            for (const line of lines) {
                for (const dragged of dragY) {
                    if (Math.abs(dragged + bestDY - line) < 0.01)
                        positions.add(line);
                }
            }
        }
        for (const position of [...positions].sort((a, b) => a - b))
            guides.push(['y', position]);
    }
    return [snappedX, snappedY, guides];
}

// Where a card's actor goes: the card (scaled) plus its shadow margin.
// Returns {actorX, actorY, cardX, cardY, width, height} in area coordinates.
export function placeCard(widget, height, area, scale) {
    const margin = SHADOW * scale;
    const cardWidth = widget.width * scale;
    const cardHeight = height * scale;
    const [x, y] = cardOrigin(widget, cardWidth, cardHeight, area);
    const actorX = Math.round(x - margin);
    const actorY = Math.round(y - margin);
    return {
        actorX, actorY, cardX: actorX + margin, cardY: actorY + margin,
        width: Math.ceil((widget.width + SHADOW * 2) * scale),
        height: Math.ceil((height + SHADOW * 2) * scale),
    };
}

// The first free margin position for a new card, stacking away from its
// anchor. `entries` are Scene entries (with measured heights); `height` is the
// new card's unscaled height. Returns {x, y} margins. Columns are only used
// when a corner's vertical lane is full.
export function nextOpenPosition(widget, height, entries, area, scale, gap = 12) {
    const cardW = widget.width * scale;
    const cardH = height * scale;
    const rects = [];
    for (const entry of entries) {
        if (!entry.model || entry.height <= 0 || entry.widget.id === widget.id)
            continue;
        if (entry.widget.monitor !== widget.monitor)
            continue;
        const width = entry.widget.width * scale;
        const entryH = entry.height * scale;
        const [x, y] = cardOrigin(entry.widget, width, entryH, area);
        rects.push({x, y, w: width, h: entryH});
    }
    const margin = 32;
    const maxX = Math.max(margin, area.width - cardW - margin);
    for (let xMargin = margin; xMargin <= maxX; xMargin += cardW + gap * 2) {
        let yMargin = margin;
        for (let attempt = 0; attempt < 100; attempt++) {
            if (yMargin + cardH > area.height - margin)
                break;
            const candidate = {...widget, x: xMargin, y: yMargin};
            const [x, y] = cardOrigin(candidate, cardW, cardH, area);
            const clash = rects.find(rect =>
                x < rect.x + rect.w + gap && x + cardW + gap > rect.x &&
                y < rect.y + rect.h + gap && y + cardH + gap > rect.y);
            if (!clash)
                return {x: Math.round(xMargin), y: Math.round(yMargin)};
            const clashMargin = widget.anchor.startsWith('bottom')
                ? area.y + area.height - (clash.y + clash.h)
                : clash.y - area.y;
            yMargin = clashMargin + clash.h + gap;
        }
    }
    return {x: margin, y: margin};
}

// Vertical flow groups. Members share the first member's corner, x and
// width, and stack away from that corner with `gap` pixels between cards.
// Returns Map(widget id -> {x, y, width, height, leaderId}) in monitor pixels.
export function stackPlacements(entries, areaFor, scale, gap = 12, leaders = null) {
    const groups = new Map();
    for (const entry of entries) {
        if (!entry.model || entry.height <= 0 || !entry.widget.stack)
            continue;
        if (!groups.has(entry.widget.stack))
            groups.set(entry.widget.stack, []);
        groups.get(entry.widget.stack).push(entry);
    }
    const placements = new Map();
    for (const members of groups.values()) {
        const leader = leaders?.get(members[0].widget.stack) ?? members[0];
        const area = areaFor(leader.widget.monitor);
        const anchor = leader.widget.anchor;
        const width = leader.widget.width * scale;
        const xMargin = leader.widget.x;
        let yMargin = leader.widget.y;
        for (const member of members) {
            const height = member.height * scale;
            const x = anchor.endsWith('right')
                ? area.x + area.width - width - xMargin : area.x + xMargin;
            const y = anchor.startsWith('bottom')
                ? area.y + area.height - height - yMargin : area.y + yMargin;
            placements.set(member.widget.id, {
                x, y, width, height, leaderId: leader.widget.id,
                monitor: leader.widget.monitor,
            });
            yMargin += height + gap;
        }
    }
    return placements;
}

// -- Scene -------------------------------------------------------------------
// Sources (all optional except stats):
//   stats      StatsProvider          disks  DiskReader     gpu  GpuReader
//   providers  Providers              weather WeatherService
//   calendar   {data(widget)} (shell/calendar.js or lib/calendar-copy.js)
//   art        (path) => surface|null, for album art
// onUpdate(entry) runs after an entry's model and height changed.
// timer(name, body) wraps work for WIDGETRY_DEBUG_TIMING.
export class Scene {
    constructor({stats, disks = null, gpu = null, providers = null, online = null, weather = null, calendar = null,
        art = null, timers = null, clipboard = null, photos = null, photoArt = null, clockFormat = () => '24h', onUpdate = () => {}, timer = (_name, body) => body(),
        budgetUs = TICK_BUDGET_US, monotonicMs = () => GLib.get_monotonic_time() / 1000,
        onError = message => console.error(message), previewCalendar = false}) {
        this._stats = stats;
        this._disks = disks;
        this._gpu = gpu;
        this._providers = providers;
        this._online = online;
        this._weather = weather;
        this._calendar = calendar;
        this._art = art;
        this._timers = timers;
        this._clipboard = clipboard;
        this._photos = photos;
        this._photoArt = photoArt;
        this._clockFormat = clockFormat;
        this._onUpdate = onUpdate;
        this._timer = timer;
        this._budgetUs = budgetUs;
        this._monotonicMs = monotonicMs;
        this._onError = onError;
        // ShellCalendar.data() has side effects (it starts the event-source
        // watch and publishes the calendar copy), so only the prefs Scene,
        // which injects the already-running CalendarCopy reader, opts in.
        this._previewCalendar = previewCalendar === true;
        this.history = new History();
        this._entries = new Map();
        this._needs = new Set();
        this._networkInterfaces = [];
        this._freshNeeds = false;
        this._sampling = false;
        this._lastSample = -Infinity;
        this._generation = 0;
        this._destroyed = false;
        this._factor = 1;
        this._outputScale = 1;
    }

    // Slows refreshes and sampling by `factor` (lib/power.js); time-critical
    // cards keep their pace.
    setPace(factor) {
        this._factor = Math.max(1, factor);
    }

    get needs() {
        return this._needs;
    }

    entries() {
        return [...this._entries.values()];
    }

    entry(id) {
        return this._entries.get(id) ?? null;
    }

    // New entries for the enabled widgets ({widget, model, height,
    // lastUpdate}; owners may attach their own fields). Cards are updated
    // within the tick budget; the rest are due at the next tick.
    setConfig(config) {
        this._generation++;
        this._outputScale = config.appearance?.scale ?? 1;
        const enabled = config.widgets.filter(widget => widget.enabled);
        const needs = needsFor(enabled.map(widget => widget.type));
        if ([...needs].some(field => !this._needs.has(field)))
            this._freshNeeds = true;
        this._needs = needs;
        // One sample serves every network card, so ask for the union of the
        // interfaces the enabled network widgets selected. Each card later
        // sums its own selection from snapshot.networkInterfaces.
        const interfaces = new Set();
        for (const widget of enabled) {
            if (widget.type !== 'network')
                continue;
            for (const name of widget.options.interfaces ?? [])
                interfaces.add(name);
        }
        // A removed interface must not keep its old graph if it is selected
        // again later. Unchanged selections keep their history.
        for (const name of this._networkInterfaces) {
            if (!interfaces.has(name))
                this.history.clearInterface(name);
        }
        this._networkInterfaces = [...interfaces].sort();
        this._entries = new Map(enabled.map(widget =>
            [widget.id, {widget, model: null, height: 0, lastUpdate: -Infinity}]));
        return this.entries();
    }

    // Replaces the widget objects (an edit that only moved widgets).
    moveWidgets(config) {
        for (const widget of config.widgets) {
            const entry = this._entries.get(widget.id);
            if (entry)
                entry.widget = widget;
        }
    }

    // Updates due entries (or all, with force) until the budget runs out.
    updateDue(nowMs = this._monotonicMs(), force = false) {
        const deadline = GLib.get_monotonic_time() + this._budgetUs;
        const due = this.entries()
            .filter(entry => force ||
                nowMs - entry.lastUpdate >= effectiveRefresh(entry.widget, this._factor) * 1000)
            .sort((a, b) => a.lastUpdate - b.lastUpdate);
        for (const entry of due) {
            this.update(entry);
            entry.lastUpdate = nowMs;
            if (GLib.get_monotonic_time() >= deadline)
                break;
        }
    }

    // Samples statistics once a second (only what enabled widgets need) and
    // updates due cards within the budget.
    tick(nowMs = this._monotonicMs()) {
        if (this._needs.size && !this._sampling && nowMs - this._lastSample >= SAMPLE_MS * this._factor) {
            this._sampling = true;
            this._lastSample = nowMs;
            const needs = this._needs;
            const generation = this._generation;
            this._stats.sample(needs, {interfaces: this._networkInterfaces}).then(snapshot => {
                if (this._destroyed)
                    return;
                // A config change while the read was in flight may have
                // cleared history or selected different interfaces. Do not
                // let the stale sample repopulate it; the next tick records
                // against the current configuration.
                if (generation === this._generation) {
                    this.history.record(snapshot, needs);
                    if (needs.has('network'))
                        this.history.recordInterfaces(snapshot.networkInterfaces);
                    if (this._freshNeeds) { // show the first real values at once
                        this._freshNeeds = false;
                        for (const entry of this._entries.values())
                            this.update(entry);
                    }
                }
            }).catch(error => {
                this._onError(`Widgetry: could not sample statistics: ${error}`);
            }).finally(() => {
                this._sampling = false;
            });
        }
        this.updateDue(nowMs);
    }

    refreshType(type) {
        if (this._destroyed)
            return;
        for (const entry of this._entries.values()) {
            if (entry.widget.type === type)
                this.update(entry);
        }
    }

    // Preview data is deliberately narrower than _dataFor: a gallery preview
    // must never spawn a command, touch the network/D-Bus, start a reader or
    // schedule a refresh. Only the already-running calendar copy is safe (and
    // only for the calendar card itself); every other type gets an empty
    // model. In particular next_meeting is a LIVE_TYPES member and must not
    // reach the calendar reader here. GPU stays empty too: GpuReader.read()
    // starts a sysfs query and Providers.nvidia() would spawn nvidia-smi.
    _previewData(widget) {
        if (widget.type === 'calendar' && this._previewCalendar)
            return this._calendar?.data(widget) ?? null;
        return null;
    }

    _dataFor(widget) {
        const refresh = () => this.refreshType(widget.type);
        if (widget.type === 'next_meeting')
            return this._calendar?.data(widget) ?? null;
        if (widget.type === 'pomodoro')
            return this._timers?.state(widget.id) ?? null;
        if (widget.type === 'clipboard')
            return this._clipboard?.data() ?? null;
        if (widget.type === 'photo')
            return this._photos?.data(widget) ?? null;
        if (LIVE_TYPES.has(widget.type))
            return this._online?.data(widget) ?? null;
        switch (widget.type) {
        case 'netperf':
            return this._providers?.netperf(widget);
        case 'now_playing':
            return this._providers?.nowPlaying(widget);
        case 'calendar':
            return this._calendar?.data(widget) ?? null;
        case 'processes':
            return this._stats.processes(widget.options, refresh);
        case 'gpu':
            return this._providers?.nvidia() ?? this._gpu?.read(widget.refresh, refresh) ?? null;
        case 'devices':
            return this._providers?.devices(widget);
        case 'updates':
            return this._providers?.updates(widget);
        case 'command':
            return this._providers?.command(widget) ?? null;
        default:
            return undefined;
        }
    }

    // A stable string for the model, ignoring the Cairo art surface (compared
    // separately). Returns null when the model cannot be serialized.
    _signature(model) {
        try {
            return JSON.stringify(model, (key, value) =>
                key === 'artSurface' ? undefined : value);
        } catch (_error) {
            return null;
        }
    }

    // Sums same-named per-interface series. Series can have different lengths
    // when an interface was selected later; missing samples count as zero.
    _sumInterfaceHistory(prefix, names, history = this.history) {
        const series = names.map(name => history.get(`${prefix}:${name}`));
        const length = Math.max(0, ...series.map(values => values.length));
        // Align the newest samples: an interface selected later has fewer
        // points, and its missing history belongs at the oldest end.
        const offsets = series.map(values => length - values.length);
        const sums = [];
        for (let index = 0; index < length; index++) {
            let sum = 0;
            series.forEach((values, seriesIndex) => {
                sum += values[index - offsets[seriesIndex]] ?? 0;
            });
            sums.push(sum);
        }
        return sums;
    }

    // Rebuilds one entry's model and height. Returns true when something the
    // renderer draws changed, so callers can skip a repaint.
    //
    // `preview` is the side-effect-free path used by the Settings gallery:
    // only stats snapshot/history, the daily fact and the calendar copy are
    // read. No provider/reader is called and no refresh callback is created.
    _build(entry, {preview = false, snapshot = null, outputScale = null, history = null} = {}) {
        const {widget} = entry;
        const options = widget.options;
        const stats = preview ? (snapshot ?? this._stats.snapshot) : this._stats.snapshot;
        const historyForBuild = preview ? (history ?? this.history) : this.history;
        const extras = {clockFormat: this._clockFormat()};
        if (preview) {
            if (widget.type === 'fact')
                extras.fact = dailyFact(options.category);
            extras.data = this._previewData(widget);
            extras.disk = null;
            extras.weather = null;
            extras.artSurface = null;
        } else {
            if (widget.type === 'disk')
                extras.disk = this._disks?.read(options.path, widget.refresh, () => this.refreshType('disk'));
            if (widget.type === 'fact')
                extras.fact = dailyFact(options.category);
            if (widget.type === 'weather' || widget.type === 'wind')
                extras.weather = this._weather?.get(widget) ?? null;
            extras.data = this._timer(`data:${widget.type}`, () => this._dataFor(widget));
            if (widget.type === 'now_playing' && this._art)
                extras.artSurface = this._art(extras.data?.artPath);
            if (widget.type === 'photo' && this._photoArt) {
                const path = photoPath(options, extras.data, GLib.get_real_time() / 1e6);
                extras.artSurface = path ? this._photoArt(path) : null;
            }
            if (widget.type === 'radar' && this._photoArt)
                extras.artSurface = extras.data?.path ? this._photoArt(extras.data.path) : null;
        }
        if (widget.type === 'network' && options.interfaces?.length) {
            const selected = [...new Set(options.interfaces)];
            const network = {received: 0, transmitted: 0,
                received_per_second: 0, transmitted_per_second: 0};
            for (const name of selected) {
                const counters = stats.networkInterfaces?.[name];
                if (!counters)
                    continue;
                for (const key of Object.keys(network))
                    network[key] += counters[key] ?? 0;
            }
            extras.network = network;
            extras.networkHistory = {
                down: this._sumInterfaceHistory('net_down', selected, historyForBuild),
                up: this._sumInterfaceHistory('net_up', selected, historyForBuild),
            };
        }
        try {
            const model = viewModel(widget, stats, historyForBuild, extras);
            if (widget.type === 'calendar' && extras.data === null && this._calendar?.missingHint)
                model.empty = this._calendar.missingHint;
            const font = fontFor(widget);
            const targetScale = preview ? (outputScale ?? 1) : this._outputScale;
            const measureFont = targetScale === 1
                ? font : {...font, outputScale: targetScale};
            const height = measure(model, widget.width, measureFont);
            const signature = this._signature(model);
            const art = model.artSurface;
            const changed = entry.signature === undefined || entry.signature !== signature ||
                entry.height !== height || entry.artSurface !== art;
            entry.model = model;
            entry.height = height;
            entry.signature = signature;
            entry.artSurface = art;
            return changed;
        } catch (error) {
            this._onError(`Widgetry: could not update ${widget.type}: ${error}`);
            return true;
        }
    }

    // A gallery preview: the model and height a widget would have, without
    // storing an entry or touching any live data source. Safe to call for
    // every type; see the _build preview allowlist. `snapshot` and `history`
    // come from the caller's isolated preview sampler (the dialog passes its
    // own StatsProvider/History); `outputScale` must match the scale the
    // caller will draw at (the dialog draws at 1).
    preview(widget, snapshot = null, outputScale = 1, history = null) {
        const entry = {widget, model: null, height: 0, lastUpdate: -Infinity};
        this._build(entry, {preview: true, snapshot, outputScale, history});
        return {model: entry.model, height: entry.height};
    }

    // The height a widget would have, without adding it to the scene.
    measure(widget) {
        const entry = {widget, model: null, height: 0, lastUpdate: -Infinity};
        this._build(entry);
        return entry.height;
    }

    // Rebuilds one entry's model and height, then calls onUpdate if it changed.
    update(entry) {
        if (this._destroyed)
            return;
        this._timer(`update:${entry.widget.type}`, () => {
            if (this._build(entry))
                this._onUpdate(entry);
        });
    }

    destroy() {
        this._destroyed = true;
        this._entries.clear();
        this._onUpdate = () => {};
    }
}
