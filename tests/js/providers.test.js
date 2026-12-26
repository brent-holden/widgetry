import GLib from 'gi://GLib';

import {
    Providers, defaultGateway, latencySummary, normalizeDevice, parseDnfUpdates,
    parsePing, runCommand,
} from '../../gnome-extension/lib/providers.js';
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
        // The pipeline alone finishes in milliseconds, before the async cap
        // check can kill it; keep the child alive so the kill path is tested.
        const [status, stdout] = await runCommand(
            ['sh', '-c', 'head -c 1048676 /dev/zero | tr "\\0" x; sleep 2'], 20);
        assertEqual(status, -1);
        assertEqual(stdout.length, 1024 * 1024);
    });

    it('returns a normal exit status and stdout', async () => {
        const [status, stdout] = await runCommand(['printf', 'hello'], 5);
        assertEqual([status, stdout], [0, 'hello']);
    });

    it('accepts exactly 1 MiB of stdout', async () => {
        const [status, stdout] = await runCommand(
            ['sh', '-c', 'head -c 1048576 /dev/zero | tr "\\0" x'], 20);
        assertEqual(status, 0);
        assertEqual(stdout.length, 1024 * 1024);
    });

    it('kills a child that closes stdout and outlives the timeout', async () => {
        const started = GLib.get_monotonic_time();
        const [status, stdout] = await runCommand(['sh', '-c', 'exec 1>&-; sleep 3'], 0.2);
        const elapsed = (GLib.get_monotonic_time() - started) / 1e6;
        assertEqual(status, -1);
        assertEqual(stdout, '');
        assert(elapsed < 2, `took ${elapsed} s`);
    });
});

describe('provider helpers (frozen from Python parity)', () => {
    it('summarizes latency like stats.py', () => {
        assertEqual(latencySummary([10, 14, null, 12]), {
            last: 12, average: 12, jitter: 3, loss: 0.25, quality: 'Poor',
            samples: [10, 14, null, 12],
        });
        const cases = [[], [null, null], [8, 9, 8.5], [200, 210]];
        assertEqual(cases.map(samples => latencySummary(samples).quality),
            ['Measuring', 'Offline', 'Excellent', 'Poor']);
    });

    it('finds the default gateway like stats.py', () => {
        const route = 'Iface Destination Gateway Flags RefCnt Use Metric Mask MTU Window IRTT\n' +
            'wlan0 00000000 0100A8C0 0003 0 0 600 0 0 0 0\n' +
            'eth0 00000000 FE01A8C0 0003 0 0 100 0 0 0 0\n';
        assertEqual(defaultGateway(route), '192.168.1.254');
        assertEqual(defaultGateway(''), null);
    });

    it('parses ping and dnf output like stats.py', () => {
        assertEqual(parsePing('64 bytes from x: icmp_seq=1 ttl=64 time=1.67 ms'), 1.67);
        assertEqual(parsePing('1 packets transmitted, 0 received, 100% packet loss'), null);
        assertEqual(parseDnfUpdates(JSON.stringify({upgrades: [{name: 'a'}, {name: 'a'}, {name: 'b'}]})), 2);
        assertEqual(parseDnfUpdates('{}'), 0);
        assertEqual(parseDnfUpdates('not json'), null);
    });

    it('normalizes a UPower device like providers.py', () => {
        assertEqual(normalizeDevice({
            Type: 5, Model: 'MX Master 4', Percentage: 85, State: 2, PowerSupply: false,
        }), {name: 'MX Master 4', kind: 'Mouse', percent: 85, charging: false, full: false});
        assertEqual(normalizeDevice({Type: 1, PowerSupply: true}), null);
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
