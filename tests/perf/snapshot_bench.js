// Cost of one statistics sample on this machine. Prints, never asserts.
//   gjs -m tests/perf/snapshot_bench.js
//
// "blocked" is the main-loop time a sample takes: for the synchronous 0.3.x
// snapshot() that is its wall time; for the asynchronous sample() it is the
// main thread's CPU time (from /proc/thread-self/schedstat), because the
// reads run on GIO worker threads. "stall" is the longest gap a 1 ms
// high-priority timer saw while sampling. "wall" is the time until a sample
// is complete. Best of 5 rounds of 20 samples.

import GLib from 'gi://GLib';
import System from 'system';

import * as stats from '../../gnome-extension/lib/stats.js';

const ROUNDS = 5;
const SAMPLES = 20;
const LAYOUTS = {
    'starter (clock, cpu, memory)': ['cpu', 'memory'],
    'all except temperature': ['cpu', 'memory', 'network', 'battery', 'uptime', 'system', 'cores', 'disk_io'],
    'all': ['cpu', 'memory', 'network', 'battery', 'temperature', 'uptime', 'system', 'cores', 'disk_io'],
};

function threadCpuNs() {
    const [, bytes] = GLib.file_get_contents('/proc/thread-self/schedstat');
    return Number(new TextDecoder().decode(bytes).split(' ')[0]);
}

async function sampleOnce(provider, needs) {
    if (typeof provider.sample === 'function')
        return provider.sample(new Set(needs));
    provider._cache = null; // 0.3.x snapshot() caches for 200 ms and reads everything
    return provider.snapshot();
}

function stallProbe() {
    let last = GLib.get_monotonic_time();
    let worst = 0;
    const id = GLib.timeout_add(GLib.PRIORITY_HIGH, 1, () => {
        const now = GLib.get_monotonic_time();
        worst = Math.max(worst, now - last);
        last = now;
        return GLib.SOURCE_CONTINUE;
    });
    return () => {
        GLib.source_remove(id);
        return worst / 1e3;
    };
}

async function measure(needs, synchronous) {
    const provider = new stats.StatsProvider();
    for (let warm = 0; warm < 3; warm++)
        await sampleOnce(provider, needs);
    let best = null;
    for (let round = 0; round < ROUNDS; round++) {
        const stop = stallProbe();
        const cpu0 = threadCpuNs();
        const wall0 = GLib.get_monotonic_time();
        for (let index = 0; index < SAMPLES; index++) {
            await sampleOnce(provider, needs);
            await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_LOW, () => resolve()));
        }
        const cpu = (threadCpuNs() - cpu0) / 1e6 / SAMPLES;
        const wall = (GLib.get_monotonic_time() - wall0) / 1e3 / SAMPLES;
        const stall = stop();
        const blocked = synchronous ? wall : cpu;
        if (!best || blocked < best.blocked)
            best = {blocked, stall, wall};
    }
    provider.destroy?.();
    return best;
}

const loop = new GLib.MainLoop(null, false);
(async () => {
    const synchronous = typeof stats.StatsProvider.prototype.sample !== 'function';
    print(`StatsProvider.${synchronous ? 'snapshot()' : 'sample(needs)'}, best of ${ROUNDS} x ${SAMPLES} samples`);
    for (const [name, needs] of Object.entries(LAYOUTS)) {
        const {blocked, stall, wall} = await measure(needs, synchronous);
        print(`${name.padEnd(30)} blocked ${blocked.toFixed(2)} ms  stall ${stall.toFixed(2)} ms  ` +
            `wall ${wall.toFixed(2)} ms`);
    }
})().catch(error => {
    print(`bench failed: ${error}\n${error.stack}`);
}).finally(() => loop.quit());
loop.run();
System.exit(0);
