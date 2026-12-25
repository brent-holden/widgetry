import GLib from 'gi://GLib';

import {WIDGET_DEFAULTS, defaultConfig, validateConfig} from '../../gnome-extension/lib/config.js';
import {OPTION_SPEC, WIDGET_TYPES, rowKeys} from '../../gnome-extension/lib/optionspec.js';
import {assert, assertEqual, describe, it} from './harness.js';

const zoneExists = name => GLib.TimeZone.new_identifier(name) !== null;

function withOption(type, key, value) {
    const config = defaultConfig();
    config.widgets = [{
        id: 'w', type, title: 'W', monitor: 0, anchor: 'top-left', x: 0, y: 0, width: 250,
        refresh: 2, enabled: true, options: {...WIDGET_DEFAULTS[type].options, [key]: value},
    }];
    if (type === 'netperf' && key === 'target' && value === 'custom')
        config.widgets[0].options.host = 'example.org';
    return config;
}

describe('option spec', () => {
    it('covers exactly the option keys of every widget type', () => {
        assertEqual(Object.keys(OPTION_SPEC).sort(), Object.keys(WIDGET_DEFAULTS).sort());
        assertEqual(Object.keys(WIDGET_TYPES).sort(), Object.keys(WIDGET_DEFAULTS).sort());
        for (const [type, spec] of Object.entries(OPTION_SPEC)) {
            const keys = spec.rows.flatMap(rowKeys).sort();
            assertEqual(keys, Object.keys(WIDGET_DEFAULTS[type].options).sort(), type);
        }
    });

    it('offers only choices the validator accepts', () => {
        for (const [type, spec] of Object.entries(OPTION_SPEC)) {
            for (const row of spec.rows.filter(item => item.kind === 'choice')) {
                for (const [value, label] of row.choices) {
                    const result = validateConfig(withOption(type, row.key, value), zoneExists);
                    assert(result.ok, `${type}.${row.key}=${value}: ${result.error}`);
                    assert(label, `${type}.${row.key}=${value} has no label`);
                }
            }
            for (const row of spec.rows.filter(item => item.kind === 'int')) {
                assert(validateConfig(withOption(type, row.key, row.min), zoneExists).ok, `${type}.${row.key} min`);
                assert(validateConfig(withOption(type, row.key, row.max), zoneExists).ok, `${type}.${row.key} max`);
                assert(!validateConfig(withOption(type, row.key, row.max + 1), zoneExists).ok, `${type}.${row.key} max+1`);
            }
        }
    });

    it('exposes per-interface network selection as a list row', () => {
        const row = OPTION_SPEC.network.rows.find(item => item.key === 'interfaces');
        assertEqual(row, {
            key: 'interfaces', kind: 'list',
            label: 'Interfaces, one per line (empty = automatic)',
        });
        assert(OPTION_SPEC.network.rows.flatMap(rowKeys).includes('interfaces'));
    });

    it('names every type the way the Python editor does', () => {
        assertEqual(WIDGET_TYPES.fact[0], 'Daily Discovery');
        assertEqual(WIDGET_DEFAULTS.fact.title, 'Daily Discovery');
        for (const [type, [name]] of Object.entries(WIDGET_TYPES))
            assertEqual(name, WIDGET_DEFAULTS[type].title, type);
    });
});
