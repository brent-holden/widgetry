// Test-only behaviour, active only with WIDGETRY_TEST=1 (tests/prefs/).
// WIDGETRY_PREFS_TEST_PROVIDER=sleep starts a long-running child through the
// providers' process registry, so the smoke test can check that closing the
// window kills it.

import Gio from 'gi://Gio';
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

// WIDGETRY_PREFS_PROBE=<file>: record where this prefs process runs (its
// HOME, runtime directory and display socket), so tests/shell/run.sh can
// check that the activated prefs host stayed inside the private test
// environment and never reached a real session (N17).
// Called once at start (where it runs) and again after the pages and the
// first load (extra = {loaded, widgets, pages}), so a broken Settings window
// cannot pass for a working one.
export function writeProbe(extra = {}) {
    const path = GLib.getenv('WIDGETRY_PREFS_PROBE');
    if (!testMode() || !path)
        return;
    const runtime = GLib.get_user_runtime_dir();
    const wayland = GLib.getenv('WAYLAND_DISPLAY');
    const probe = {
        home: GLib.get_home_dir(), runtime,
        wayland: wayland ? (wayland.startsWith('/') ? wayland : `${runtime}/${wayland}`) : null,
        display: GLib.getenv('DISPLAY'), pid: new Gio.Credentials().get_unix_pid(),
        loaded: false, ...extra,
    };
    GLib.file_set_contents(path, JSON.stringify(probe));
}
