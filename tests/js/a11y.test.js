import {cardDescription, highContrast, readingOrder, stackTarget, stepFocus, targetLabel} from '../../gnome-extension/lib/a11y.js';
import {palette} from '../../gnome-extension/lib/render.js';
import {assert, assertEqual, describe, it} from './harness.js';

describe('screen reader text', () => {
    const model = {
        title: 'GITHUB', layout: 'list', headline: '3', headlineDetail: 'unread notifications',
        rows: [{label: 'Fix build', value: 'PR', detail: 'org/repo', link: 'https://example.org/1'},
            {label: 'Copied', value: '', detail: '', action: 'copy:1'}],
        buttons: [{id: 'clear', label: 'Clear history'}], stale: true,
    };

    it('describes the card content and staleness', () => {
        assertEqual(cardDescription(model),
            'GITHUB. 3. unread notifications. Fix build, PR, org/repo. Copied. out of date');
        assertEqual(cardDescription({title: 'NEWS', rows: [], empty: 'Loading…'}), 'NEWS. Loading…');
        assertEqual(cardDescription(null), '');
        const many = {title: 'T', rows: Array.from({length: 8}, (_, i) => ({label: `r${i}`}))};
        assert(cardDescription(many).endsWith('r4. and 3 more'), 'long lists are cut short');
    });

    it('names every kind of target', () => {
        assertEqual(targetLabel(model, {action: {kind: 'refresh'}}), 'Refresh GITHUB');
        assertEqual(targetLabel(model, {action: {kind: 'link', uri: 'https://example.org/1'}}),
            'Open Fix build, PR, org/repo');
        assertEqual(targetLabel(model, {action: {kind: 'link', uri: 'app:org.gnome.Calendar'}}), 'Open GITHUB');
        assertEqual(targetLabel(model, {action: {kind: 'button', id: 'clear'}}), 'Clear history');
        assertEqual(targetLabel(model, {action: {kind: 'button', id: 'copy:1'}}), 'Copy Copied');
        assertEqual(targetLabel(model, {action: {kind: 'media', id: 'playpause'}}), 'Play or pause');
        assertEqual(targetLabel(model, stackTarget(250, 120)), 'Show next widget in stack');
    });

    it('gives the synthetic stack target a real whole-card rect', () => {
        const target = stackTarget(250, 120);
        assertEqual(target, {x: 0, y: 0, width: 250, height: 120, action: {kind: 'stack'}});
        for (const key of ['x', 'y', 'width', 'height'])
            assert(Number.isFinite(target[key]), `${key} is not finite`);
    });

    it('keeps the stack label independent of the card title', () => {
        assertEqual(targetLabel(null, stackTarget(100, 80)), 'Show next widget in stack');
        assertEqual(targetLabel({}, stackTarget(100, 80)), 'Show next widget in stack');
        assertEqual(targetLabel({title: '   '}, stackTarget(100, 80)), 'Show next widget in stack');
    });

    it('preserves fractional geometry and never shares target state', () => {
        const first = stackTarget(250.5, 120.25);
        assertEqual(first, {x: 0, y: 0, width: 250.5, height: 120.25, action: {kind: 'stack'}});
        assertEqual(Object.keys(first).sort(), ['action', 'height', 'width', 'x', 'y']);
        const second = stackTarget(250.5, 120.25);
        assert(first !== second, 'stackTarget returned the same object twice');
        assert(first.action !== second.action, 'stack targets share their action object');
    });
});

describe('keyboard focus', () => {
    const cards = [{id: 'a', count: 2}, {id: 'b', count: 0}, {id: 'c', count: 1}];

    it('walks through every target and wraps around', () => {
        assertEqual(stepFocus(cards, null, 1), {id: 'a', index: 0});
        assertEqual(stepFocus(cards, null, -1), {id: 'c', index: 0});
        assertEqual(stepFocus(cards, {id: 'a', index: 0}, 1), {id: 'a', index: 1});
        assertEqual(stepFocus(cards, {id: 'a', index: 1}, 1), {id: 'c', index: 0});
        assertEqual(stepFocus(cards, {id: 'c', index: 0}, 1), {id: 'a', index: 0});
        assertEqual(stepFocus(cards, {id: 'a', index: 0}, -1), {id: 'c', index: 0});
        assertEqual(stepFocus(cards, {id: 'gone', index: 3}, 1), {id: 'a', index: 0});
        assertEqual(stepFocus([], null, 1), null);
    });

    it('orders cards by monitor, then rows, then columns', () => {
        const order = [{monitor: 1, x: 0, y: 0}, {monitor: 0, x: 50, y: 10}, {monitor: 0, x: 0, y: 10},
            {monitor: 0, x: 900, y: 0}].sort(readingOrder);
        assertEqual(order.map(card => [card.monitor, card.x, card.y]), [[0, 900, 0], [0, 0, 10], [0, 50, 10], [1, 0, 0]]);
    });
});

describe('high contrast', () => {
    it('makes cards opaque with full-strength text and no frosting', () => {
        const dark = highContrast(palette('dark', 'blue', 0.4));
        assertEqual([dark.bg, dark.fg, dark.tint, dark.highContrast], [[0, 0, 0, 1], [1, 1, 1, 1], null, true]);
        const light = highContrast(palette('light', 'yellow', 0.4));
        assertEqual([light.bg, light.fg], [[1, 1, 1, 1], [0, 0, 0, 1]]);
        assertEqual(light.accent, palette('light', 'yellow', 0.4).accent);
        const clear = highContrast(palette('transparent', 'blue', 1));
        assertEqual(clear.bg, [0, 0, 0, 1]);
    });
});
