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
            widget('a', 'command'), widget('b', 'toString'), widget('c', 'cpu'),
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
});

describe('validateConfig', () => {
    it('accepts the starter layout and rejects what the editor rejects', () => {
        assert(validateConfig(defaultConfig(), zoneExists).ok);
        assertEqual(validateConfig(config([widget('a'), widget('a')]), zoneExists).ok, false);
        assertEqual(validateConfig(config([widget('a', 'command')]), zoneExists).ok, false);
        assertEqual(validateConfig(config([widget('a', 'clock', {x: 1.5})]), zoneExists).ok, false);
        assertEqual(validateConfig(config([widget('w', 'world_clock',
            {options: {zones: ['Mars/Olympus']}})]), zoneExists).ok, false);
        assertEqual(validateConfig(config([widget('w', 'world_clock',
            {options: {zones: ['Asia/Tokyo']}})]), zoneExists).ok, true);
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
