// Test-only behaviour, active only with WIDGETRY_TEST=1 (tests/prefs/).
// WIDGETRY_PREFS_TEST_PROVIDER=sleep starts a long-running child through the
// providers' process registry, so the smoke test can check that closing the
// window kills it.

import GLib from 'gi://GLib';

import {runCommand} from '../lib/providers.js';

export function testMode() {
    return GLib.getenv('WIDGETRY_TEST') === '1';
}

// Returns the child's marker argument, or null.
export function startTestChild(providers) {
    if (!testMode() || GLib.getenv('WIDGETRY_PREFS_TEST_PROVIDER') !== 'sleep')
        return null;
    const marker = `1000.${GLib.random_int_range(100000, 999999)}`;
    runCommand(['sleep', marker], 3600, providers._cancellable, providers._processes);
    return marker;
}
