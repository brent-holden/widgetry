// disable() and process cleanup (PARITY_PLAN.md 4.7). Hermetic: only local
// `sleep`, `head` and `cat` processes are started.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {CANCELLED, Providers, runCommand, systemUpdates} from '../../gnome-extension/lib/providers.js';
import {DiskReader, GpuReader, StatsProvider} from '../../gnome-extension/lib/stats.js';
import {History, viewModel} from '../../gnome-extension/lib/render.js';
import {assert, assertEqual, describe, it} from './harness.js';
import {FakeRunner, marker, processesMatching, settle, sleep, withEnv} from './helpers.js';

// These tests exercise the runner path itself, so host access stays on;
// the fake runner and local sleep never touch the host.
const hostAccess = body => () => withEnv('WIDGETRY_NO_HOST_ACCESS', null, body);

const updatesWidget = {type: 'updates', refresh: 1800, options: {system: true, flatpak: true}};

describe('runCommand', () => {
    it('kills a running child when cancelled', async () => {
        const seconds = marker();
        const cancellable = new Gio.Cancellable();
        const registry = new Set();
        const pending = runCommand(['sleep', seconds], 30, cancellable, registry);
        await sleep(100);
        assertEqual(processesMatching(seconds).length, 1, 'sleep should be running');
        assertEqual(registry.size, 1);
        cancellable.cancel();
        assertEqual(await pending, [CANCELLED, '']);
        await sleep(200);
        assertEqual(processesMatching(seconds), []);
        assertEqual(registry.size, 0);
    });

    it('never spawns on an already-cancelled cancellable', async () => {
        const seconds = marker();
        const cancellable = new Gio.Cancellable();
        cancellable.cancel();
        assertEqual(await runCommand(['sleep', seconds], 30, cancellable, new Set()), [CANCELLED, '']);
        for (let poll = 0; poll < 5; poll++) {
            assertEqual(processesMatching(seconds), []);
            await sleep(100);
        }
    });

    it('kills a child that outlives its timeout', async () => {
        const seconds = marker();
        const started = GLib.get_monotonic_time();
        const [status] = await runCommand(['sleep', seconds], 1, null, null);
        assertEqual(status, -1);
        assert(GLib.get_monotonic_time() - started < 3e6, 'timeout took too long');
        await sleep(100);
        assertEqual(processesMatching(seconds), []);
    });

    it('stops reading at 1 MiB and kills the child', async () => {
        const [status, output] = await runCommand(['head', '-c', '3000000', '/dev/zero'], 10);
        assertEqual(output.length, 1024 * 1024);
        assertEqual(status, -1);
    });

    it('decodes UTF-8 split across read chunks', async () => {
        const path = GLib.build_filenamev([GLib.get_tmp_dir(), `widgetry-utf8-${marker()}.txt`]);
        const text = `x${'é'.repeat(9000)}`; // 18001 bytes: chunk ends fall inside characters
        GLib.file_set_contents(path, text);
        try {
            assertEqual(await runCommand(['cat', path], 10), [0, text]);
        } finally {
            GLib.unlink(path);
        }
    });

    it('reports a missing program as -1 without spawning', async () => {
        assertEqual(await runCommand([`widgetry-missing-${marker()}`], 5), [-1, '']);
    });
});

describe('systemUpdates', () => {
    it('stops at the first cancelled run', async () => {
        const fake = new FakeRunner(() => [CANCELLED, '']);
        assertEqual(await systemUpdates(argv => fake.run(argv)), [null, null]);
        assertEqual(fake.calls.length, 1);
    });

    it('still falls through missing tools', async () => {
        const fake = new FakeRunner(argv => argv[0] === 'apt' ? [0, 'x/y 1 all [upgradable from: 0]\n'] : [-1, '']);
        assertEqual(await systemUpdates(argv => fake.run(argv)), [1, 'apt']);
        assertEqual(fake.calls.map(argv => argv[0]), ['dnf5', 'apt']);
    });
});

describe('Providers.destroy', () => {
    it('makes no further runner calls after destroy mid-run', hostAccess(async () => {
        const fake = new FakeRunner(() => 'pending');
        let updates = 0;
        const providers = new Providers(() => updates++, {run: argv => fake.run(argv)});
        providers.updates(updatesWidget);
        await settle();
        assertEqual(fake.calls.length, 1);
        providers.destroy();
        fake.pending.shift()([0, '{"upgrades": []}']);
        await sleep(100);
        assertEqual(fake.calls.length, 1);
        assertEqual(updates, 0);
    }));

    it('drops results that arrive after destroy', hostAccess(async () => {
        const fake = new FakeRunner(() => 'pending');
        let updates = 0;
        const providers = new Providers(() => updates++, {run: argv => fake.run(argv)});
        const widget = {type: 'netperf', refresh: 2, options: {target: 'custom', host: 'example.org'}};
        providers.netperf(widget);
        await settle();
        assertEqual(fake.calls.length, 1);
        providers.destroy();
        fake.pending.shift()([0, 'time=1.0 ms']);
        await sleep(100);
        assertEqual(updates, 0);
        assertEqual(providers.netperf(widget).samples, []);
        assertEqual(fake.calls.length, 1);
    }));

    it('kills registered processes', hostAccess(async () => {
        const seconds = marker();
        const providers = new Providers(() => {});
        const pending = providers._run(['sleep', seconds], 30);
        await sleep(100);
        assertEqual(processesMatching(seconds).length, 1);
        providers.destroy();
        assertEqual((await pending)[0], CANCELLED);
        await sleep(200);
        assertEqual(processesMatching(seconds), []);
    }));
});

describe('DiskReader', () => {
    it('runs one query per path while one is pending', async () => {
        const resolvers = [];
        const queries = [];
        const reader = new DiskReader(path => {
            queries.push(path);
            return new Promise(resolve => resolvers.push(resolve));
        });
        let done = 0;
        assertEqual(reader.read('/nfs', 0, () => done++), undefined);
        assertEqual(reader.read('/nfs', 0, () => done++), undefined);
        reader.read('/', 0);
        assertEqual(queries, ['/nfs', '/']);
        resolvers[0]({path: '/nfs', percent: 1});
        await settle();
        assertEqual(done, 1);
        assertEqual(reader.read('/nfs', 3600).percent, 1);
        assertEqual(queries, ['/nfs', '/']); // fresh enough: no new query
        reader.read('/nfs', 0);
        assertEqual(queries, ['/nfs', '/', '/nfs']);
        reader.destroy();
        resolvers[2]({path: '/nfs', percent: 2});
        await settle();
        assertEqual(done, 1);
    });
});

describe('failed reads release their single-flight slot', () => {
    it('shows a non-string disk path as Unavailable, not Checking forever', async () => {
        const reader = new DiskReader();
        for (const path of [null, 5, '']) {
            reader.read(path, 0);
            await sleep(50);
            assertEqual(reader.read(path, 3600), null, String(path));
            assertEqual(reader._pending.size, 0);
            const widget = {id: 'd', type: 'disk', title: 'Disk', width: 250, options: {path}};
            assertEqual(viewModel(widget, {}, new History(), {disk: reader.read(path, 3600)}).value,
                'Unavailable');
        }
        reader.destroy();
    });

    it('recovers when a disk query rejects', async () => {
        let calls = 0;
        const reader = new DiskReader(() => {
            calls++;
            return Promise.reject(new Error('boom'));
        });
        reader.read('/x', 0);
        await settle();
        assertEqual(reader.read('/x', 0), null);
        await settle();
        assertEqual(calls, 2); // the slot was released, so the second read queried again
        reader.destroy();
    });

    it('recovers when a GPU or process scan rejects', async () => {
        const failing = {list: () => Promise.reject(new Error('boom')), read: () => Promise.resolve(null)};
        const gpu = new GpuReader(failing);
        gpu.read(0);
        await settle();
        assertEqual(gpu._pending, false);
        const stats = new StatsProvider(failing);
        stats.processes({});
        await settle();
        assertEqual(stats._processRun, null);
    });
});
