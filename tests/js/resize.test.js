// Item 8: horizontal resize geometry, handle hit-testing and drawing.
import Cairo from 'cairo';
import GLib from 'gi://GLib';

import {
    drawResizeHandles, RESIZE_HANDLE_HIT_RADIUS, resizeHandleAt, resizeHandlePoints, zoomFor,
} from '../../gnome-extension/lib/render.js';
import {cardOrigin, marginsFor, resizeWidget} from '../../gnome-extension/lib/scene.js';
import {assert, assertEqual, describe, it} from './harness.js';

const AREA = {x: 0, y: 32, width: 1920, height: 1048};
const ANCHORS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const HANDLES = ['left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];
const BIG_AREA = {x: 0, y: 0, width: 5000, height: 2000};

function widget(extra = {}) {
    return {
        id: 'w', anchor: 'top-left', x: 100, y: 50, width: 250,
        monitor: 0, size: 'medium', ...extra,
    };
}

function edges(w, area = AREA, scale = 1) {
    const [left] = cardOrigin(w, w.width * scale, 0, area);
    return {left, right: left + w.width * scale};
}

function rightEdge(w, area = AREA) {
    const [x] = cardOrigin(w, w.width, 0, area);
    return x + w.width;
}

function horizontal(handle) {
    return handle.includes('left') ? 'left' : handle.includes('right') ? 'right' : null;
}

describe('resizeWidget', () => {
    it('moves the right edge and keeps the left edge fixed', () => {
        const result = resizeWidget(widget(), 'right', 50, AREA, 1);
        assertEqual(result, {width: 300, x: 100, size: null});
    });

    it('moves the left edge and keeps the right edge fixed', () => {
        const before = widget();
        const result = resizeWidget(before, 'left', -50, AREA, 1);
        assertEqual(result, {width: 300, x: 50, size: null});
        assertEqual(rightEdge({...before, ...result}), rightEdge(before));
    });

    it('uses only the horizontal part of corner handles', () => {
        assertEqual(resizeWidget(widget(), 'top-left', -50, AREA, 1),
            {width: 300, x: 50, size: null});
        assertEqual(resizeWidget(widget(), 'bottom-right', 50, AREA, 1),
            {width: 300, x: 100, size: null});
        assertEqual(resizeWidget(widget(), 'top', 50, AREA, 1),
            {width: 250, x: 100, size: null});
        assertEqual(resizeWidget(widget(), 'bottom', -50, AREA, 1),
            {width: 250, x: 100, size: null});
    });

    it('works from right anchors, changing the x margin', () => {
        const before = widget({anchor: 'top-right', x: 100});
        const leftEdge = item => cardOrigin(item, item.width, 0, AREA)[0];
        const result = resizeWidget(before, 'right', 50, AREA, 1);
        assertEqual(result, {width: 300, x: 50, size: null});
        // The right handle keeps the opposite (left) edge fixed.
        assertEqual(leftEdge({...before, ...result}), leftEdge(before));
        // The left handle keeps the right edge (and its margin) fixed.
        const left = resizeWidget(before, 'left', -50, AREA, 1);
        assertEqual(left, {width: 300, x: 100, size: null});
        assertEqual(rightEdge({...before, ...left}), rightEdge(before));
    });

    it('leaves y, anchor and monitor untouched', () => {
        const before = widget({anchor: 'bottom-left', x: 40, y: 60, monitor: 1});
        const result = resizeWidget(before, 'bottom-left', -30, AREA, 1);
        assertEqual(result, {width: 280, x: 10, size: null});
        const after = {...before, ...result};
        assertEqual([after.anchor, after.y, after.monitor], ['bottom-left', 60, 1]);
    });

    it('clamps to the 140-640 width range', () => {
        assertEqual(resizeWidget(widget(), 'right', -1000, AREA, 1).width, 140);
        assertEqual(resizeWidget(widget(), 'right', 1000, AREA, 1).width, 640);
        const left = resizeWidget(widget(), 'left', 1000, AREA, 1);
        assertEqual(left.width, 140);
        assertEqual(rightEdge({...widget(), ...left}), rightEdge(widget()));
    });

    it('keeps the dragged edge inside the work area', () => {
        const right = resizeWidget(widget({x: 1600}), 'right', 500, AREA, 1);
        assertEqual(right.width, 320);
        assertEqual(rightEdge({...widget({x: 1600}), ...right}), AREA.x + AREA.width);
        const left = resizeWidget(widget(), 'left', -1000, AREA, 1);
        assertEqual(left, {width: 350, x: 0, size: null});
    });

    it('converts monitor pixels through the appearance scale', () => {
        const before = widget();
        const physicalRight = before.x + before.width * 2;
        assertEqual(resizeWidget(before, 'right', 100, AREA, 2),
            {width: 300, x: 100, size: null});
        const left = resizeWidget(before, 'left', -100, AREA, 2);
        assertEqual(left, {width: 300, x: 0, size: null});
        assertEqual(left.x + left.width * 2, physicalRight);
    });

    it('is independent of font zoom, which only changes handle space', () => {
        const before = widget({font_scale: 2});
        const zoom = zoomFor(before.width, 2);
        assert(zoom > 1, 'test needs a zoomed card');
        const result = resizeWidget(before, 'right', 100, AREA, 1);
        assertEqual(result, {width: 350, x: 100, size: null});
        // Handles drawn in zoomed logical space land on the physical edges.
        const points = resizeHandlePoints(before.width / zoom, 150 / zoom);
        const right = points.find(point => point.handle === 'right');
        const corner = points.find(point => point.handle === 'bottom-right');
        assertEqual([right.x * zoom, right.y * zoom], [250, 75]);
        assertEqual([corner.x * zoom, corner.y * zoom], [250, 150]);
    });

    it('rounds to the integer width the form spin uses', () => {
        assertEqual(resizeWidget(widget(), 'right', 10.4, AREA, 1).width, 260);
        assertEqual(resizeWidget(widget(), 'right', 10.6, AREA, 1).width, 261);
    });

    it('keeps the opposite edge fixed for every anchor and handle', () => {
        const area = {x: 40, y: 60, width: 1200, height: 800};
        for (const anchor of ANCHORS) {
            for (const handle of HANDLES) {
                const before = widget({anchor, x: 100, y: 50, monitor: 2});
                const side = horizontal(handle);
                const dx = side === 'left' ? -60 : 60;
                const result = resizeWidget(before, handle, dx, area, 1);
                const after = {...before, ...result};
                const was = edges(before, area);
                const now = edges(after, area);
                const label = `${anchor} ${handle}`;
                assertEqual(result.size, null, label);
                assertEqual([after.anchor, after.y, after.monitor], [anchor, 50, 2], label);
                if (side === 'left') {
                    assertEqual(result.width, 310, label);
                    assert(Math.abs(now.right - was.right) < 1e-9,
                        `${label}: right edge moved from ${was.right} to ${now.right}`);
                } else if (side === 'right') {
                    assertEqual(result.width, 310, label);
                    assert(Math.abs(now.left - was.left) < 1e-9,
                        `${label}: left edge moved from ${was.left} to ${now.left}`);
                } else {
                    // Top/bottom-only handles are a vertical-resize non-goal.
                    assertEqual(result, {width: 250, x: 100, size: null}, label);
                    assert(Math.abs(now.left - was.left) < 1e-9 &&
                        Math.abs(now.right - was.right) < 1e-9,
                    `${label}: a vertical handle moved a horizontal edge`);
                }
            }
        }
    });

    it('clamps every anchor to the 140-640 range without moving the fixed edge', () => {
        for (const anchor of ANCHORS) {
            for (const handle of HANDLES) {
                const side = horizontal(handle);
                if (!side)
                    continue;
                const before = widget({anchor, x: 1000, y: 50, width: 250});
                const minDx = side === 'left' ? 10000 : -10000;
                const maxDx = side === 'left' ? -10000 : 10000;
                const min = resizeWidget(before, handle, minDx, BIG_AREA, 1);
                const max = resizeWidget(before, handle, maxDx, BIG_AREA, 1);
                const label = `${anchor} ${handle}`;
                assertEqual([min.width, min.size], [140, null], `${label} min`);
                assertEqual([max.width, max.size], [640, null], `${label} max`);
                const was = edges(before, BIG_AREA);
                const minEdges = edges({...before, ...min}, BIG_AREA);
                const maxEdges = edges({...before, ...max}, BIG_AREA);
                if (side === 'left') {
                    assert(Math.abs(minEdges.right - was.right) < 1e-9, `${label}: min moved right edge`);
                    assert(Math.abs(maxEdges.right - was.right) < 1e-9, `${label}: max moved right edge`);
                } else {
                    assert(Math.abs(minEdges.left - was.left) < 1e-9, `${label}: min moved left edge`);
                    assert(Math.abs(maxEdges.left - was.left) < 1e-9, `${label}: max moved left edge`);
                }
            }
        }
    });

    it('stops the dragged edge at a non-zero-origin work area for every anchor', () => {
        const area = {x: 100, y: 50, width: 1200, height: 700};
        const scale = 2;
        for (const anchor of ANCHORS) {
            const before = widget({anchor, x: 100, y: 50, width: 250});
            const was = edges(before, area, scale);
            const right = resizeWidget(before, 'right', 10000, area, scale);
            const rightEdges = edges({...before, ...right}, area, scale);
            assert(Math.abs(rightEdges.right - (area.x + area.width)) < 1e-9,
                `${anchor}: right handle left the work area (${rightEdges.right})`);
            assert(Math.abs(rightEdges.left - was.left) < 1e-9,
                `${anchor}: right work-area clamp moved the left edge`);
            assertEqual(right.width, anchor.endsWith('right') ? 300 : 550, `${anchor} right`);

            const left = resizeWidget(before, 'left', -10000, area, scale);
            const leftEdges = edges({...before, ...left}, area, scale);
            assert(Math.abs(leftEdges.left - area.x) < 1e-9,
                `${anchor}: left handle left the work area (${leftEdges.left})`);
            assert(Math.abs(leftEdges.right - was.right) < 1e-9,
                `${anchor}: left work-area clamp moved the right edge`);
            assertEqual(left.width, anchor.endsWith('right') ? 550 : 300, `${anchor} left`);
        }
    });

    it('honours custom min/max options', () => {
        const before = widget({x: 1000});
        assertEqual(resizeWidget(before, 'right', 1000, BIG_AREA, 1, {min: 200, max: 300}),
            {width: 300, x: 1000, size: null});
        assertEqual(resizeWidget(before, 'right', -1000, BIG_AREA, 1, {min: 200, max: 300}),
            {width: 200, x: 1000, size: null});
        assertEqual(resizeWidget(before, 'left', 1000, BIG_AREA, 1, {min: 200, max: 300}),
            {width: 200, x: 1050, size: null});
        assertEqual(resizeWidget(before, 'left', -1000, BIG_AREA, 1, {min: 200, max: 300}),
            {width: 300, x: 950, size: null});
    });
});

describe('zoom-aware resize handle hit-testing', () => {
    it('hits every handle at the zoomed physical edge and misses outside the radius', () => {
        for (const width of [140, 250, 640]) {
            for (const fontScale of [0.5, 1, 1.25, 2]) {
                const zoom = zoomFor(width, fontScale);
                const height = 150;
                const logicalW = width / zoom;
                const logicalH = height / zoom;
                for (const point of resizeHandlePoints(logicalW, logicalH)) {
                    const label = `${width}px scale ${fontScale} ${point.handle}`;
                    // The canvas maps a physical point into zoomed logical
                    // space; the handle centre must round-trip exactly.
                    assertEqual(
                        resizeHandleAt(logicalW, logicalH, point.x, point.y),
                        point.handle, label);
                    const dx = Math.sign(point.x - logicalW / 2);
                    const dy = Math.sign(point.y - logicalH / 2);
                    const outside = RESIZE_HANDLE_HIT_RADIUS + 2;
                    assertEqual(resizeHandleAt(
                        logicalW, logicalH,
                        point.x + dx * outside, point.y + dy * outside), null,
                    `${label} outside`);
                    const inside = 2;
                    assertEqual(resizeHandleAt(
                        logicalW, logicalH,
                        point.x - dx * inside, point.y - dy * inside),
                    point.handle, `${label} inside`);
                }
            }
        }
    });

    it('uses the documented hit radius in logical coordinates', () => {
        assertEqual(RESIZE_HANDLE_HIT_RADIUS, 10);
        assertEqual(resizeHandleAt(250, 150, 250 + 10, 75), 'right');
        assertEqual(resizeHandleAt(250, 150, 250 + 10.5, 75), null);
    });
});

describe('resize handles', () => {
    it('hit-tests edges and corners in zoomed logical coordinates', () => {
        assertEqual(resizeHandleAt(250, 150, 0, 75), 'left');
        assertEqual(resizeHandleAt(250, 150, 250, 75), 'right');
        assertEqual(resizeHandleAt(250, 150, 0, 0), 'top-left');
        assertEqual(resizeHandleAt(250, 150, 250, 0), 'top-right');
        assertEqual(resizeHandleAt(250, 150, 0, 150), 'bottom-left');
        assertEqual(resizeHandleAt(250, 150, 250, 150), 'bottom-right');
        assertEqual(resizeHandleAt(250, 150, 125, 75), null);
    });

    it('draws accent circles without throwing', () => {
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 300, 200);
        const cr = new Cairo.Context(surface);
        drawResizeHandles(cr, 250, 150, {accent: [0.2, 0.5, 0.9]});
        cr.$dispose();
        surface.flush();
        assert(surface.getStride() > 0, 'the handle surface has no pixels');
        const path = `${GLib.get_tmp_dir()}/widgetry-handles-${GLib.random_int()}.png`;
        try {
            surface.writeToPNG(path);
            const [ok, bytes] = GLib.file_get_contents(path);
            assert(ok && bytes.length > 0, 'the handle surface wrote no pixels');
        } finally {
            GLib.unlink(path);
        }
    });
});