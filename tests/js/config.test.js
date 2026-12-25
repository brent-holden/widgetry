import GLib from 'gi://GLib';

import {
    CONFIG_SCHEMA, WIDGET_DEFAULTS, defaultConfig, isValidId, normalizeConfig, onlyPositionsChanged,
    validateConfig,
} from '../../gnome-extension/lib/config.js';
import {assert, assertEqual, describe, it} from './harness.js';

const zoneExists = name => GLib.TimeZone.new_identifier(name) !== null;

function config(widgets, extra = {}) {
    return {schema_version: 1, appearance: {}, widgets, ...extra};
}

function widget(id, type = 'clock', extra = {}) {
    return {id, type, title: type, x: 10, y: 10, ...extra};
}

describe('normalizeConfig', () => {
    it('drops widgets with an invalid or missing id', () => {
        const result = normalizeConfig(config([
            widget('ok-1'), widget('has space'), widget(''), widget('-leading'),
            widget('x'.repeat(65)), {type: 'clock'}, widget(42), widget('ok_2'),
        ]));
        assertEqual(result.widgets.map(item => item.id), ['ok-1', 'ok_2']);
    });

    it('drops path-like ids', () => {
        for (const id of ['../x', '../../../home/u/x', 'a/b', '.hidden', 'a\nb', 'a.b'])
            assertEqual(normalizeConfig(config([widget(id)])).widgets, [], id);
    });

    it('keeps the first of duplicate ids', () => {
        const result = normalizeConfig(config([
            widget('same', 'clock'), widget('same', 'cpu'), widget('other', 'memory'),
        ]));
        assertEqual(result.widgets.map(item => [item.id, item.type]),
            [['same', 'clock'], ['other', 'memory']]);
    });

    it('skips unknown widget types and keeps the rest', () => {
        const result = normalizeConfig(config([
            widget('a', 'spreadsheet'), widget('b', 'toString'), widget('c', 'cpu'),
        ]));
        assertEqual(result.widgets.map(item => item.id), ['c']);
    });

    it('returns null for other schema versions', () => {
        assertEqual(normalizeConfig(config([widget('a')], {schema_version: 2})), null);
        assertEqual(normalizeConfig(config([widget('a')], {schema_version: '1'})), null);
        assertEqual(normalizeConfig(null), null);
        assertEqual(normalizeConfig({schema_version: 1, widgets: {}}), null);
    });

    it('treats a missing widget list as an empty layout, like model.py', () => {
        assertEqual(normalizeConfig({schema_version: 1}).widgets, []);
    });

    it('round-trips the v1 starter layout', () => {
        const starter = defaultConfig();
        assertEqual(normalizeConfig(JSON.parse(JSON.stringify(starter))), starter);
        assertEqual(starter.schema_version, CONFIG_SCHEMA);
    });

    it('still clamps other values leniently', () => {
        const [result] = normalizeConfig(config([widget('a', 'processes', {
            x: -5, width: 9999, refresh: 'fast', anchor: 'middle',
            options: {count: 99, host: '-x', sort: 'cpu', bogus: 1},
        })])).widgets;
        assertEqual([result.x, result.width, result.refresh, result.anchor],
            [0, 640, WIDGET_DEFAULTS.processes.refresh, 'top-right']);
        assertEqual(result.options, {sort: 'cpu', count: 10, group: true});
    });

    it('validates ids like model.py', () => {
        assert(isValidId('a') && isValidId('A-1_b') && isValidId('9'.repeat(64)));
        assert(!isValidId('_a') && !isValidId('9'.repeat(65)) && !isValidId(null));
    });

    it('keeps valid sizes and stack rotation and drops invalid ones', () => {
        const [good] = normalizeConfig(config([
            widget('a', 'clock', {stack: 'desk', stack_rotate: 15, size: 'small'}),
        ])).widgets;
        assertEqual([good.stack_rotate, good.size], [15, 'small']);
        const [bad] = normalizeConfig(config([
            widget('b', 'clock', {stack_rotate: -4, size: 'huge'}),
        ])).widgets;
        assert(!('size' in bad));
        assert(!bad.stack_rotate);
        assert(validateConfig(config([widget('c', 'clock', {size: 'medium'})]), zoneExists).ok);
        assert(!validateConfig(config([widget('d', 'clock', {size: 'huge'})]), zoneExists).ok);
        assert(!validateConfig(config([widget('e', 'clock', {stack_rotate: 9999})]), zoneExists).ok);
    });

    it('keeps a valid stack and drops an invalid one', () => {
        const [stacked] = normalizeConfig(config([
            widget('a', 'clock', {stack: 'desk'}),
        ])).widgets;
        assertEqual(stacked.stack, 'desk');
        const [bad] = normalizeConfig(config([
            widget('b', 'clock', {stack: 'bad space'}),
        ])).widgets;
        assert(!('stack' in bad));
        assert(validateConfig(config([widget('c', 'clock', {stack: 'desk'})]), zoneExists).ok);
        assert(!validateConfig(config([widget('d', 'clock', {stack: 'bad space'})]), zoneExists).ok);
    });

    it('normalizes per-interface network selections', () => {
        const [network] = normalizeConfig(config([
            widget('n', 'network', {options: {interfaces: ['eth0', 'wg0', 'bad name', 3]}}),
        ])).widgets;
        assertEqual(network.options.interfaces, ['eth0', 'wg0']);
        assert(validateConfig(config([
            widget('n', 'network', {options: {interfaces: ['eth0', 'wg0']}}),
        ]), zoneExists).ok);
        assert(!validateConfig(config([
            widget('n', 'network', {options: {interfaces: ['a'.repeat(33)]}}),
        ]), zoneExists).ok);
        assert(!validateConfig(config([
            widget('n', 'network', {options: {interfaces: Array(9).fill('eth0')}}),
        ]), zoneExists).ok);
    });

    it('accepts boundary interface names and rejects malformed ones', () => {
        const valid = ['a', 'A-1_b.c', 'x'.repeat(32), '__proto__', 'eth0.100', 'wg-0', '-'];
        for (const name of valid) {
            assert(validateConfig(config([
                widget('n', 'network', {options: {interfaces: [name]}}),
            ]), zoneExists).ok, name);
        }
        const eight = Array.from({length: 8}, (_, index) => `eth${index}`);
        assert(validateConfig(config([
            widget('n', 'network', {options: {interfaces: eight}}),
        ]), zoneExists).ok);
        for (const name of ['', 'eth 0', 'eth/0', 'a'.repeat(33), 'ethé', 'eth0\n']) {
            assert(!validateConfig(config([
                widget('n', 'network', {options: {interfaces: [name]}}),
            ]), zoneExists).ok, JSON.stringify(name));
        }
        const [network] = normalizeConfig(config([
            widget('n', 'network', {options: {
                interfaces: [...valid, 'bad name', 'eth/0', 'a'.repeat(33)],
            }}),
        ])).widgets;
        assertEqual(network.options.interfaces, valid);
    });

    it('keeps per-widget accent and opacity, and drops invalid ones', () => {
        const [kept] = normalizeConfig(config([
            widget('a', 'clock', {accent: 'yellow', opacity: 0.5}),
        ])).widgets;
        assertEqual([kept.accent, kept.opacity], ['yellow', 0.5]);
        const [plain] = normalizeConfig(config([widget('b', 'clock')])).widgets;
        assert(!('accent' in plain) && !('opacity' in plain));
        const [bad] = normalizeConfig(config([
            widget('c', 'clock', {accent: 'chartreuse', opacity: 0.1}),
        ])).widgets;
        assert(!('accent' in bad) && bad.opacity === 0.25);
    });
});

describe('validateConfig', () => {
    it('accepts the starter layout and rejects what the editor rejects', () => {
        assert(validateConfig(defaultConfig(), zoneExists).ok);
        assertEqual(validateConfig(config([widget('a'), widget('a')]), zoneExists).ok, false);
        assertEqual(validateConfig(config([widget('a', 'spreadsheet')]), zoneExists).ok, false);
        assertEqual(validateConfig(config([widget('a', 'clock', {x: 1.5})]), zoneExists).ok, false);
        assertEqual(validateConfig(config([widget('w', 'world_clock',
            {options: {zones: ['Mars/Olympus']}})]), zoneExists).ok, false);
        assertEqual(validateConfig(config([widget('w', 'world_clock',
            {options: {zones: ['Asia/Tokyo']}})]), zoneExists).ok, true);
        const custom = validateConfig(config([
            widget('a', 'clock', {accent: 'yellow', opacity: 0.5}),
        ]), zoneExists);
        assert(custom.ok);
        assertEqual([custom.config.widgets[0].accent, custom.config.widgets[0].opacity], ['yellow', 0.5]);
        assertEqual(validateConfig(config([
            widget('a', 'clock', {accent: 'chartreuse'}),
        ]), zoneExists).ok, false);
        assertEqual(validateConfig(config([
            widget('a', 'clock', {opacity: 0.1}),
        ]), zoneExists).ok, false);
    });
});

describe('onlyPositionsChanged', () => {
    const base = () => normalizeConfig(config([widget('a', 'clock'), widget('b', 'cpu')]));

    it('is true when only x, y, anchor or monitor change', () => {
        const after = base();
        after.widgets[0].x = 300;
        after.widgets[1].anchor = 'bottom-left';
        after.widgets[1].monitor = 1;
        assert(onlyPositionsChanged(base(), after));
    });

    it('is false for any other change', () => {
        const edits = [
            c => (c.widgets[0].title = 'Other'),
            c => (c.widgets[0].width = 300),
            c => (c.widgets[1].options.show_bar = false),
            c => (c.widgets[0].enabled = false),
            c => (c.widgets[0].accent = 'yellow'),
            c => (c.widgets[0].opacity = 0.5),
            c => (c.appearance.theme = 'dark'),
            c => c.widgets.reverse(),
            c => c.widgets.pop(),
        ];
        for (const edit of edits) {
            const after = base();
            edit(after);
            assert(!onlyPositionsChanged(base(), after), String(edit));
        }
        assert(!onlyPositionsChanged(null, base()));
    });
});
