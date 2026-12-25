// A live picture of one display with the widgets on it (the Python editor's
// widgetry/canvas.py). Cards come from the shared Scene and are drawn with
// the desktop's renderer; dragging a card re-anchors it to the nearest
// corner and saves the position through the store (coalesced, at most every
// 120 ms, flushed when the drag ends).

import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

import {drawCard, rounded} from '../lib/render.js';
import {cardOrigin, gravitySnap, marginsFor, nearestAnchor, placeCard, stackPlacements} from '../lib/scene.js';
import {workAreaFor} from '../lib/workarea.js';
import {roundHalfEven} from '../lib/stats.js';

export const PANEL_HEIGHT = 32; // GNOME's top bar (an assumption, as in the Python editor)
const FRAME_MARGIN = 12;
const SNAP = 4; // grid, as in widgetry/canvas.py
const GRID = 32; // visible alignment grid while dragging (monitor pixels)
const MOVE_THRESHOLD = 2; // widget pixels of |dx|+|dy| before a press becomes a drag
const DEFAULT_MONITOR = {x: 0, y: 0, width: 1920, height: 1080};

// The displays as {x, y, width, height} in logical pixels.
export function displayGeometries() {
    const display = Gdk.Display.get_default();
    const monitors = display?.get_monitors();
    const result = [];
    for (let index = 0; monitors && index < monitors.get_n_items(); index++) {
        const geometry = monitors.get_item(index).get_geometry();
        result.push({x: geometry.x, y: geometry.y, width: geometry.width, height: geometry.height});
    }
    return result.length ? result : [DEFAULT_MONITOR];
}

export function workArea(monitor, index = 0) {
    const fallback = {
        x: monitor.x,
        y: monitor.y + PANEL_HEIGHT,
        width: monitor.width,
        height: monitor.height - PANEL_HEIGHT,
    };
    return workAreaFor(index, fallback);
}

// Panel strips between the monitor edge and the work area (top, bottom, left,
// right), in monitor-relative coordinates.
export function panelRects(monitor, area) {
    const left = Math.max(0, area.x - monitor.x);
    const right = Math.max(0, monitor.x + monitor.width - area.x - area.width);
    const top = Math.max(0, area.y - monitor.y);
    const bottom = Math.max(0, monitor.y + monitor.height - area.y - area.height);
    const rects = [];
    if (top > 0)
        rects.push({x: 0, y: 0, width: monitor.width, height: top});
    if (bottom > 0)
        rects.push({x: 0, y: monitor.height - bottom, width: monitor.width, height: bottom});
    if (left > 0)
        rects.push({x: 0, y: top, width: left, height: area.height});
    if (right > 0)
        rects.push({x: monitor.width - right, y: top, width: right, height: area.height});
    return rects;
}

export class DesktopCanvas {
    // ctx: {scene, store, backdrops, colors(), scale(), monitors(), onSelect(id)}
    constructor(ctx, {minHeight = 180, registry}) {
        this._ctx = ctx;
        this.selectedId = null;
        this.monitorIndex = 0;
        this._drag = null;
        this._guides = [];
        this.widget = new Gtk.DrawingArea({hexpand: true, vexpand: true, content_height: minHeight});
        this.widget.set_size_request(-1, minHeight);
        this.widget.set_draw_func((_area, cr, width, height) => {
            try {
                this._draw(cr, width, height);
            } finally {
                cr.$dispose();
            }
        });
        this.gesture = new Gtk.GestureDrag();
        this._releases = [
            registry.connect(this.gesture, 'drag-begin', (_gesture, x, y) => this.dragBegin(x, y)),
            registry.connect(this.gesture, 'drag-update', (_gesture, dx, dy) => this.dragUpdate(dx, dy)),
            registry.connect(this.gesture, 'drag-end', (_gesture, dx, dy) => this.dragEnd(dx, dy)),
        ];
        this.widget.add_controller(this.gesture);
    }

    // Disconnects the gesture (a closed editor page's canvas).
    destroy() {
        for (const release of this._releases.splice(0))
            release();
    }

    queueDraw() {
        this.widget.queue_draw();
    }

    select(id) {
        this.selectedId = id;
        const entry = id ? this._ctx.scene.entry(id) : null;
        if (entry)
            this.monitorIndex = this._monitorFor(entry.widget);
        this.queueDraw();
    }

    _monitors() {
        return this._ctx.monitors();
    }

    _monitorFor(widget) {
        return Math.min(widget.monitor, this._monitors().length - 1);
    }

    // The monitor frame inside the widget: {ox, oy, scale, monitor, area}.
    frame(width = this.widget.get_width(), height = this.widget.get_height()) {
        const monitor = this._monitors()[Math.min(this.monitorIndex, this._monitors().length - 1)];
        const scale = Math.max(0.01, Math.min((width - 2 * FRAME_MARGIN) / monitor.width,
            (height - 2 * FRAME_MARGIN) / monitor.height));
        return {
            ox: (width - monitor.width * scale) / 2,
            oy: (height - monitor.height * scale) / 2,
            scale, monitor, area: workArea(monitor, this.monitorIndex),
        };
    }

    // Visible cards on the shown monitor: {entry, x, y, width, height} with
    // the card's top-left and size in monitor pixels.
    cards(frame = this.frame()) {
        const appScale = this._ctx.scale();
        const cards = [];
        const stacks = stackPlacements(this._ctx.scene.entries(), () => frame.area, appScale);
        for (const entry of this._ctx.scene.entries()) {
            if (!entry.model || this._monitorFor(entry.widget) !== Math.min(this.monitorIndex, this._monitors().length - 1))
                continue;
            const stacked = stacks.get(entry.widget.id);
            if (stacked) {
                cards.push({
                    entry, x: stacked.x, y: stacked.y,
                    width: stacked.width, height: stacked.height,
                });
                continue;
            }
            const width = entry.widget.width * appScale;
            const height = entry.height * appScale;
            const [x, y] = cardOrigin(entry.widget, width, height, frame.area);
            cards.push({entry, x, y, width, height});
        }
        return cards;
    }

    // The topmost card under a widget-relative point, or null.
    hitTest(px, py) {
        const frame = this.frame();
        const mx = (px - frame.ox) / frame.scale;
        const my = (py - frame.oy) / frame.scale;
        const hits = this.cards(frame).filter(card =>
            mx >= card.x && mx <= card.x + card.width && my >= card.y && my <= card.y + card.height);
        return hits.length ? hits[hits.length - 1].entry.widget.id : null;
    }

    dragBegin(x, y) {
        const id = this.hitTest(x, y);
        if (!id) {
            this._drag = null;
            return;
        }
        const card = this.cards().find(item => item.entry.widget.id === id);
        this._drag = {
            id, x: card.x, y: card.y, width: card.width, height: card.height,
            anchor: card.entry.widget.anchor, moved: false,
        };
        this.select(id);
        this._ctx.onSelect?.(id);
    }

    // Where the card lands for a drag offset (widget pixels), like canvas.py
    // move_by: snapped to the 4 px grid first, then clamped on screen.
    // Returns the card origin in monitor pixels.
    originFor(dx, dy) {
        const {area, scale} = this.frame();
        const drag = this._drag;
        let x = roundHalfEven((drag.x + dx / scale) / SNAP) * SNAP;
        let y = roundHalfEven((drag.y + dy / scale) / SNAP) * SNAP;
        x = Math.min(Math.max(x, area.x), area.x + area.width - drag.width);
        y = Math.min(Math.max(y, area.y), area.y + area.height - drag.height);
        const [snappedX, snappedY, guides] = gravitySnap(
            x, y, drag.width, drag.height, this._gravityRects(), area);
        this._guides = guides;
        return [snappedX, snappedY];
    }

    // Other cards' rendered rects, for alignment gravity. Stack members move
    // together, so they never attract the card being dragged.
    _gravityRects() {
        const drag = this._drag;
        if (!drag)
            return [];
        const cards = this.cards();
        const stack = cards.find(card => card.entry.widget.id === drag.id)?.entry.widget.stack;
        return cards
            .filter(card => card.entry.widget.id !== drag.id &&
                !(stack && card.entry.widget.stack === stack))
            .map(card => [card.x, card.y, card.width, card.height]);
    }

    // The placement for an origin: margins from `anchor` (the widget's own
    // while dragging), or from the nearest corner when `reanchor` (release).
    placementFor(dx, dy, reanchor = false) {
        const {area} = this.frame();
        const drag = this._drag;
        const [x, y] = this.originFor(dx, dy);
        const anchor = reanchor ? nearestAnchor(x, y, drag.width, drag.height, area) : drag.anchor;
        const [marginX, marginY] = marginsFor(anchor, x, y, drag.width, drag.height, area);
        return {anchor, x: marginX, y: marginY};
    }

    dragUpdate(dx, dy) {
        if (!this._drag)
            return;
        if (Math.abs(dx) + Math.abs(dy) > MOVE_THRESHOLD)
            this._drag.moved = true;
        if (!this._drag.moved)
            return; // a click, or a twitch: select only
        this._place(this.placementFor(dx, dy));
    }

    // Re-anchors to the nearest corner on release and saves. A click (no
    // movement past the threshold) changes nothing.
    dragEnd(dx, dy) {
        const drag = this._drag;
        if (!drag)
            return;
        if (Math.abs(dx) + Math.abs(dy) > MOVE_THRESHOLD)
            drag.moved = true;
        if (drag.moved)
            this._place(this.placementFor(dx, dy, true));
        this._drag = null;
        this._guides = [];
        if (drag.moved)
            this._ctx.store.flush();
        this.queueDraw();
    }

    _place(placement) {
        this._ctx.store.drag(this._drag.id, placement);
        this._ctx.scene.moveWidgets(this._ctx.store.config);
        this._ctx.onMoved?.(this._drag.id);
        this.queueDraw();
    }

    _drawGrid(cr, {ox, oy, scale, monitor}) {
        const step = GRID * scale;
        if (step < 6)
            return;
        const w = monitor.width * scale;
        const h = monitor.height * scale;
        cr.save();
        cr.setSourceRGBA(1, 1, 1, 0.14);
        cr.setLineWidth(1);
        for (let x = ox; x <= ox + w + 0.5; x += step) {
            cr.moveTo(x, oy);
            cr.lineTo(x, oy + h);
        }
        for (let y = oy; y <= oy + h + 0.5; y += step) {
            cr.moveTo(ox, y);
            cr.lineTo(ox + w, y);
        }
        cr.stroke();
        cr.restore();
    }

    _drawGuides(cr, {ox, oy, scale, monitor}, accent) {
        cr.save();
        cr.setSourceRGBA(accent[0], accent[1], accent[2], 0.9);
        cr.setLineWidth(1);
        for (const [axis, at] of this._guides) {
            if (axis === 'x') {
                const px = ox + at * scale;
                cr.moveTo(px, oy);
                cr.lineTo(px, oy + monitor.height * scale);
            } else {
                const py = oy + at * scale;
                cr.moveTo(ox, py);
                cr.lineTo(ox + monitor.width * scale, py);
            }
        }
        cr.stroke();
        cr.restore();
    }

    _draw(cr, width, height) {
        const frame = this.frame(width, height);
        const {ox, oy, scale, monitor} = frame;
        const colors = this._ctx.colors();
        const appScale = this._ctx.scale();
        // The display, with the (frosted) wallpaper and the top bar.
        cr.setSourceRGBA(0.12, 0.12, 0.14, 1);
        rounded(cr, ox, oy, monitor.width * scale, monitor.height * scale, 8);
        cr.fill();
        const backdrop = this._ctx.backdrops?.forMonitor(monitor.width, monitor.height) ?? null;
        if (backdrop) {
            cr.save();
            rounded(cr, ox, oy, monitor.width * scale, monitor.height * scale, 8);
            cr.clip();
            cr.translate(ox + backdrop.x * scale, oy + backdrop.y * scale);
            cr.scale(backdrop.scale * scale, backdrop.scale * scale);
            cr.setSourceSurface(backdrop.surface, 0, 0);
            cr.paint();
            cr.restore();
        }
        cr.setSourceRGBA(0, 0, 0, 0.85);
        for (const rect of panelRects(monitor, frame.area)) {
            cr.rectangle(ox + rect.x * scale, oy + rect.y * scale,
                rect.width * scale, rect.height * scale);
            cr.fill();
        }
        if (this._drag)
            this._drawGrid(cr, frame);
        for (const card of this.cards(frame)) {
            const {entry} = card;
            const cardColors = this._ctx.colors(entry.widget);
            const place = placeCard(entry.widget, entry.height, frame.area, appScale);
            const cardBackdrop = backdrop && colors.tint ? {
                surface: backdrop.surface,
                x: (backdrop.x - place.cardX) / appScale,
                y: (backdrop.y - place.cardY) / appScale,
                scale: backdrop.scale / appScale,
                scaleY: (backdrop.scaleY ?? backdrop.scale) / appScale,
            } : null;
            cr.save();
            cr.translate(ox + card.x * scale, oy + card.y * scale);
            cr.scale(scale * appScale, scale * appScale);
            try {
                drawCard(cr, entry.model, entry.widget.width, cardColors, cardBackdrop);
            } catch (error) {
                console.error(`Widgetry: could not draw ${entry.widget.type}: ${error}`);
            }
            cr.restore();
            if (entry.widget.id === this.selectedId) {
                cr.setSourceRGBA(...cardColors.accent, 1);
                cr.setLineWidth(2);
                rounded(cr, ox + card.x * scale - 3, oy + card.y * scale - 3,
                    card.width * scale + 6, card.height * scale + 6, (22 + 3) * scale * appScale);
                cr.stroke();
            }
        }
        if (this._drag && this._guides.length)
            this._drawGuides(cr, frame, colors.accent);
    }
}
