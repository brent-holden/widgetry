import GLib from 'gi://GLib';

import {actionTargets, cardModel, isStale} from '../../gnome-extension/lib/cards.js';
import {Online} from '../../gnome-extension/lib/online.js';
import {BATTERY_FACTOR, allCovered, effectiveRefresh, pace} from '../../gnome-extension/lib/power.js';
import {assert, assertEqual, describe, it} from './harness.js';
import {sleep} from './helpers.js';

describe('power policy', () => {
    it('slows down on battery and pauses when idle or covered', () => {
        assertEqual(pace({}), {paused: false, factor: 1});
        assertEqual(pace({onBattery: true}), {paused: false, factor: BATTERY_FACTOR});
        assertEqual(pace({idle: true}), {paused: true, factor: 1});
        assertEqual(pace({covered: true, onBattery: true}), {paused: true, factor: 1});
        assertEqual(pace({enabled: false, idle: true, onBattery: true}), {paused: false, factor: 1});
    });

    it('keeps time-critical cards at their pace', () => {
        assertEqual(effectiveRefresh({type: 'clock', refresh: 1}, 3), 1);
        assertEqual(effectiveRefresh({type: 'pomodoro', refresh: 1}, 3), 1);
        assertEqual(effectiveRefresh({type: 'cpu', refresh: 2}, 3), 6);
    });

    it('counts monitors as covered only when every card monitor is fullscreen', () => {
        assertEqual(allCovered(new Set(), new Set([0])), false);
        assertEqual(allCovered(new Set([0]), new Set([0])), true);
        assertEqual(allCovered(new Set([0, 1]), new Set([0])), false);
        assertEqual(allCovered(new Set([0, 1]), new Set([1, 0])), true);
    });
});

describe('stale data and title refresh', () => {
    const widget = {id: 'g1', type: 'github', refresh: 300, options: {count: 5, participating: false}};
    const now = new Date(2026, 0, 1, 12, 0, 0);
    const at = seconds => now.getTime() / 1000 - seconds;

    it('marks data older than three intervals and fifteen minutes as stale', () => {
        assertEqual(isStale(widget, {updated_at: at(899)}, now), false);
        assertEqual(isStale(widget, {updated_at: at(901)}, now), true);
        assertEqual(isStale({...widget, refresh: 600}, {updated_at: at(1700)}, now), false);
        assertEqual(isStale(widget, null, now), false);
        assertEqual(isStale(widget, {items: []}, now), false);
    });

    it('offers a refresh target on the title of online cards only', () => {
        const model = cardModel(widget, null, null, now, {items: [], updated_at: at(2000)});
        assertEqual([model.refreshable, model.stale], [true, true]);
        const first = actionTargets(model, 300, 200)[0];
        assertEqual(first.action, {kind: 'refresh'});
        assertEqual([first.x, first.y, first.width], [0, 0, 300]);
        const clock = cardModel({id: 'c', type: 'world_clock', refresh: 1, options: {zones: ['UTC']}}, null, null, now, null);
        assert(!clock.refreshable && !clock.stale, 'a clock has nothing to refresh');
        assert(!actionTargets(clock, 300, 200).some(target => target.action.kind === 'refresh'),
            'no refresh target on a clock');
    });

    it('fetches again after refresh() and stretches intervals with setPace()', async () => {
        const saved = ['WIDGETRY_WEATHER_OFFLINE', 'WIDGETRY_NO_HOST_ACCESS'].map(name => [name, GLib.getenv(name)]);
        for (const [name] of saved)
            GLib.unsetenv(name);
        try {
            let calls = 0;
            const fetch = () => {
                calls++;
                return Promise.resolve([200, '[]']);
            };
            const online = new Online(() => {}, {fetch, secret: () => 'token'});
            online.data(widget);
            await sleep(20);
            online.data(widget);
            await sleep(20);
            assertEqual(calls, 1);
            online.refresh(widget);
            online.data(widget);
            await sleep(20);
            assertEqual(calls, 2);
            online.setPace(3);
            online.setPace(0.5);
            assertEqual(online._factor, 1);
            online.destroy();
        } finally {
            for (const [name, value] of saved) {
                if (value !== null)
                    GLib.setenv(name, value, true);
            }
        }
    });
});
