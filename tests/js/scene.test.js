// lib/scene.js and lib/calendar-copy.js (PARITY_PLAN.md 5.4.3).
import GLib from 'gi://GLib';

import {CalendarCopy, parseCalendarCopy} from '../../gnome-extension/lib/calendar-copy.js';
import {defaultConfig} from '../../gnome-extension/lib/config.js';
import {palette, paletteFor} from '../../gnome-extension/lib/render.js';
import {
    Scene, cardOrigin, gravitySnap, marginsFor, nearestAnchor, nextOpenPosition, placeCard,
    stackPlacements,
} from '../../gnome-extension/lib/scene.js';
import {emptySnapshot} from '../../gnome-extension/lib/stats.js';
import {assert, assertEqual, describe, it} from './harness.js';
import {settle, sleep} from './helpers.js';

const AREA = {x: 0, y: 32, width: 1920, height: 1048};

describe('placement (ported from test_render.py)', () => {
    it('round-trips margins for every corner', () => {
        for (const anchor of ['top-left', 'top-right', 'bottom-left', 'bottom-right']) {
            const widget = {anchor, x: 40, y: 60};
            const [x, y] = cardOrigin(widget, 250, 150, AREA);
            assertEqual(marginsFor(anchor, x, y, 250, 150, AREA), [40, 60], anchor);
        }
    });

    it('picks the nearest anchor from the card centre', () => {
        assertEqual(nearestAnchor(10, 40, 250, 150, AREA), 'top-left');
        assertEqual(nearestAnchor(1600, 40, 250, 150, AREA), 'top-right');
        assertEqual(nearestAnchor(10, 900, 250, 150, AREA), 'bottom-left');
        assertEqual(nearestAnchor(1600, 900, 250, 150, AREA), 'bottom-right');
    });

    it('clamps margins at zero and rounds like Python', () => {
        assertEqual(marginsFor('top-left', -5, 20, 250, 150, AREA), [0, 0]);
        assertEqual(marginsFor('top-left', 2.5, 35.5, 250, 150, AREA), [2, 4]);
    });

    it('places the actor with its shadow margin', () => {
        const place = placeCard({anchor: 'top-right', x: 36, y: 36, width: 250}, 150, AREA, 1);
        assertEqual([place.actorX, place.actorY, place.cardX, place.cardY], [1620, 54, 1634, 68]);
        assertEqual([place.width, place.height], [278, 178]);
    });

    it('stacks new cards vertically without overlap', () => {
        const first = {id: 'a', anchor: 'top-left', x: 32, y: 32, width: 250, monitor: 0, enabled: true};
        const second = {id: 'b', anchor: 'top-left', x: 32, y: 32, width: 250, monitor: 0, enabled: true};
        const entries = [{widget: first, model: {}, height: 100}];
        assertEqual(nextOpenPosition(second, 80, entries, AREA, 1), {x: 32, y: 144});
        entries.push({widget: {...second, y: 144}, model: {}, height: 80});
        const third = {id: 'c', anchor: 'top-left', x: 32, y: 32, width: 250, monitor: 0, enabled: true};
        assertEqual(nextOpenPosition(third, 60, entries, AREA, 1), {x: 32, y: 236});
    });
});

describe('alignment gravity', () => {
    it('snaps edges and centres', () => {
        let [x, y, guides] = gravitySnap(105, 400, 250, 150, [[100, 200, 250, 150]], AREA);
        assertEqual([x, y], [100, 400]);
        assert(guides.some(([axis, at]) => axis === 'x' && at === 100));
        assert(guides.every(([axis]) => axis === 'x'));

        [x, y, guides] = gravitySnap(140, 400, 100, 150, [[100, 200, 200, 150]], AREA);
        assertEqual([x, y], [150, 400]);
        assert(guides.some(([axis, at]) => axis === 'x' && at === 200));

        [x, y, guides] = gravitySnap(500, 106, 250, 100, [[100, 100, 250, 100]], AREA);
        assertEqual([x, y], [500, 100]);
        assert(guides.some(([axis, at]) => axis === 'y' && at === 100));
    });

    it('respects thresholds and screen edges', () => {
        assertEqual(gravitySnap(113, 400, 250, 150, [[100, 200, 250, 150]], AREA).slice(0, 2),
            [113, 400]);
        assertEqual(gravitySnap(500, 109, 250, 100, [[100, 100, 250, 100]], AREA)[1], 109);
        const [x, y, guides] = gravitySnap(195, 400, 300, 150, [[105, 200, 100, 150]],
            {x: 0, y: 32, width: 500, height: 1048});
        assertEqual([x, y], [195, 400]);
        assertEqual(guides, []);
        assertEqual(gravitySnap(10, 20, 250, 150, [], AREA), [10, 20, []]);
    });

    it('aligns both axes independently', () => {
        const others = [[100, 500, 250, 100], [700, 300, 250, 100]];
        const [x, y, guides] = gravitySnap(104, 304, 250, 100, others, AREA);
        assertEqual([x, y], [100, 300]);
        assert(guides.some(([axis, at]) => axis === 'x' && at === 100));
        assert(guides.some(([axis, at]) => axis === 'y' && at === 300));
    });
});

describe('per-widget appearance', () => {
    const appearance = {theme: 'dark', accent: 'blue', opacity: 0.9};

    it('inherits the global palette by default', () => {
        assertEqual(paletteFor({}, appearance, true), palette('dark', 'blue', 0.9, true));
    });

    it('uses accent and opacity overrides', () => {
        assertEqual(
            paletteFor({accent: 'yellow', opacity: 0.5}, appearance, true),
            palette('dark', 'yellow', 0.5, true),
        );
    });
});

function fakeStats() {
    const snapshot = emptySnapshot();
    return {
        samples: 0,
        snapshot,
        sample(needs) {
            this.samples++;
            this.lastNeeds = needs;
            return Promise.resolve(snapshot);
        },
        processes: () => [],
    };
}

describe('stacks', () => {
    it('flows members below the leader from its corner', () => {
        const leader = {
            id: 'a', stack: 's', anchor: 'top-left', x: 32, y: 32,
            width: 250, monitor: 0,
        };
        const second = {...leader, id: 'b'};
        const entries = [
            {widget: leader, model: {}, height: 100},
            {widget: second, model: {}, height: 80},
        ];
        const placements = stackPlacements(entries, () => AREA, 1);
        assertEqual(placements.get('a'), {
            x: 32, y: 64, width: 250, height: 100, leaderId: 'a', monitor: 0,
        });
        assertEqual(placements.get('b'), {
            x: 32, y: 176, width: 250, height: 80, leaderId: 'a', monitor: 0,
        });
    });
});

describe('rotating stacks', () => {
    it('places the visible member in the leader slot', () => {
        const leader = {
            id: 'a', stack: 's', anchor: 'top-left', x: 32, y: 32,
            width: 250, monitor: 0,
        };
        const second = {...leader, id: 'b', x: 400, y: 400};
        const leaderEntry = {widget: leader, model: {}, height: 100};
        const placements = stackPlacements(
            [{widget: second, model: {}, height: 80}], () => AREA, 1, 12,
            new Map([['s', leaderEntry]]));
        assertEqual(placements.get('b'), {
            x: 32, y: 64, width: 250, height: 80, leaderId: 'a', monitor: 0,
        });
    });
});

describe('Scene', () => {
    it('builds entries, samples only what is needed and updates within the budget', async () => {
        const stats = fakeStats();
        const updated = [];
        const scene = new Scene({stats, onUpdate: entry => updated.push(entry.widget.type)});
        const config = defaultConfig();
        config.widgets.push({...config.widgets[0], id: 'off', enabled: false});
        const entries = scene.setConfig(config);
        assertEqual(entries.map(entry => entry.widget.id), ['starter-clock', 'starter-cpu', 'starter-memory']);
        scene.updateDue(0, true);
        assertEqual(updated, ['clock', 'cpu', 'memory']);
        assert(entries.every(entry => entry.model && entry.height > 0));
        scene.tick(1000);
        await settle();
        assertEqual([...stats.lastNeeds].sort(), ['cpu', 'memory']);
        assertEqual(scene.history.get('cpu').length, 1);
        scene.destroy();
    });

    it('skips repaints when a due card\'s model has not changed', () => {
        const updated = [];
        const scene = new Scene({stats: fakeStats(), onUpdate: entry => updated.push(entry.widget.id)});
        scene.setConfig(defaultConfig());
        scene.updateDue(0, true);
        updated.length = 0;
        // The clock is due at 1 s, but its model is unchanged within the same
        // second and the stats snapshot is the same: no redraw is needed.
        scene.updateDue(1500);
        assertEqual(updated, []);
        scene.destroy();
    });

    it('wires data sources and the calendar hint', () => {
        const calendar = {data: () => null, missingHint: 'Events appear after the desktop shows this calendar'};
        const scene = new Scene({stats: fakeStats(), calendar});
        const config = defaultConfig();
        config.widgets = [{
            id: 'cal', type: 'calendar', title: 'Calendar', monitor: 0, anchor: 'top-left', x: 0, y: 0,
            width: 250, refresh: 60, enabled: true, options: {show_month: false, days: 7, max_events: 4},
        }];
        const [entry] = scene.setConfig(config);
        scene.update(entry);
        assertEqual(entry.model.empty, calendar.missingHint);
        scene.destroy();
    });

    it('moves widgets without new entries', () => {
        const scene = new Scene({stats: fakeStats()});
        const config = defaultConfig();
        const [first] = scene.setConfig(config);
        const moved = JSON.parse(JSON.stringify(config));
        moved.widgets[0].x = 400;
        scene.moveWidgets(moved);
        assert(scene.entry('starter-clock') === first);
        assertEqual(first.widget.x, 400);
        scene.destroy();
    });
});

describe('calendar copy', () => {
    it('parses and sanitizes the published copy', () => {
        assertEqual(parseCalendarCopy('{"has_calendars": false, "events": [{"summary": "A", "start": 1, "end": 2}, "x", {"summary": "b"}]}'),
            {hasCalendars: false, events: [{summary: 'A', start: 1, end: 2}]});
        assertEqual(parseCalendarCopy('nope'), null);
        assertEqual(parseCalendarCopy(null), null);
    });

    it('reads the copy asynchronously and follows changes', async () => {
        const dir = `${GLib.get_tmp_dir()}/widgetry-calendar-${GLib.uuid_string_random()}`;
        GLib.mkdir_with_parents(dir, 0o700);
        const path = `${dir}/calendar.json`;
        let changes = 0;
        const copy = new CalendarCopy(() => changes++, path);
        await settle();
        assertEqual(copy.data(), null);
        GLib.file_set_contents(path, '{"has_calendars": true, "events": [{"summary": "Standup", "start": 10, "end": 20}]}');
        for (let wait = 0; wait < 30 && !copy.data(); wait++)
            await sleep(100);
        assertEqual(copy.data().events[0].summary, 'Standup');
        assert(changes >= 2);
        copy.destroy();
        GLib.unlink(path);
        GLib.rmdir(dir);
    });
});
