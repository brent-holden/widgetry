// Frozen from tests/test_extended.py::test_javascript_providers_and_astro_match_python
// (the Python reference is retired). The literals are the Python values;
// the parity run proved the JS agrees to these tolerances.

import {moonPhase, sunTimes} from '../../gnome-extension/lib/astro.js';
import {assert, assertEqual, describe, it} from './harness.js';

describe('astro (frozen from Python parity)', () => {
    it('computes sun times for 2026-12-23 at 52.52, 13.405', () => {
        const times = sunTimes(2026, 12, 23, 52.52, 13.405);
        assertEqual(times.polar, null);
        const expected = {
            noon: 1798023916.5811167,
            sunrise: 1798010148.5408082,
            sunset: 1798037684.621425,
        };
        for (const [key, value] of Object.entries(expected)) {
            assert(Math.abs(times[key] - value) <= 1,
                `${key}: expected ${value} ±1 s, got ${times[key]}`);
        }
    });

    it('computes the full moon of 2026-12-24', () => {
        const moon = moonPhase(Date.UTC(2026, 11, 24) / 1000);
        assertEqual(moon.name, 'Full moon');
        assert(Math.abs(moon.age - 0.4982600253638907) < 1e-9,
            `age: expected 0.4982600253638907, got ${moon.age}`);
        assert(Math.abs(moon.illumination - 0.9999701199544733) < 1e-12,
            `illumination: expected 0.9999701199544733, got ${moon.illumination}`);
    });
});