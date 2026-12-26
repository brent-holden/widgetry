import GLib from 'gi://GLib';

import {Providers, runCommand} from '../../gnome-extension/lib/providers.js';
import {assert, assertEqual, describe, it} from './harness.js';
import {FakeRunner, sleep} from './helpers.js';

function withHostAccessDisabled(body) {
    const saved = GLib.getenv('WIDGETRY_NO_HOST_ACCESS');
    GLib.setenv('WIDGETRY_NO_HOST_ACCESS', '1', true);
    return Promise.resolve().then(body).finally(() => {
        if (saved === null)
            GLib.unsetenv('WIDGETRY_NO_HOST_ACCESS');
        else
            GLib.setenv('WIDGETRY_NO_HOST_ACCESS', saved, true);
    });
}

describe('runCommand', () => {
    it('kills a command that exceeds the 1 MiB output cap', async () => {
        const code = "import sys; sys.stdout.write('x' * (1024 * 1024 + 100))";
        const [status, stdout] = await runCommand(['python3', '-c', code], 20);
        assertEqual(status, -1);
        assertEqual(stdout.length, 1024 * 1024);
    });

    it('returns a normal exit status and stdout', async () => {
        const [status, stdout] = await runCommand(['printf', 'hello'], 5);
        assertEqual([status, stdout], [0, 'hello']);
    });

    it('accepts exactly 1 MiB of stdout', async () => {
        const code = "import sys; sys.stdout.write('x' * (1024 * 1024))";
        const [status, stdout] = await runCommand(['python3', '-c', code], 20);
        assertEqual(status, 0);
        assertEqual(stdout.length, 1024 * 1024);
    });

    it('kills a child that closes stdout and outlives the timeout', async () => {
        const code = 'import os, time; os.close(1); time.sleep(3)';
        const started = GLib.get_monotonic_time();
        const [status, stdout] = await runCommand(['python3', '-c', code], 0.2);
        const elapsed = (GLib.get_monotonic_time() - started) / 1e6;
        assertEqual(status, -1);
        assertEqual(stdout, '');
        assert(elapsed < 2, `took ${elapsed} s`);
    });
});

describe('WIDGETRY_NO_HOST_ACCESS', () => {
    it('spawns nothing and calls no D-Bus for host widgets', () => withHostAccessDisabled(async () => {
        const fake = new FakeRunner();
        const calls = [];
        const providers = new Providers(() => {}, {
            run: argv => fake.run(argv),
            call: (...args) => {
                calls.push(args[4]);
                return Promise.reject(new Error('no bus in tests'));
            },
        });
        const netperf = {type: 'netperf', refresh: 1, options: {target: 'internet', host: ''}};
        providers.netperf(netperf);
        providers.updates({type: 'updates', refresh: 1800, options: {system: true, flatpak: true}});
        providers.devices({type: 'devices', refresh: 60, options: {include_system: false}});
        providers.nvidia();
        await sleep(100);
        assertEqual(fake.calls, []);
        assertEqual(calls, []);
        assertEqual(providers.devices({type: 'devices', refresh: 60, options: {include_system: false}}), null);
        assertEqual(providers.updates({type: 'updates', refresh: 1800,
            options: {system: true, flatpak: true}}).system, null);
        assertEqual(providers.netperf(netperf).quality, 'Offline'); // like providers.py: every ping fails
        assertEqual(providers.nvidia(), null);
        providers.destroy();
    }));
});
