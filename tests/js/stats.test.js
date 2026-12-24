// Statistics sampling with an in-memory filesystem (PARITY_PLAN.md 4.6).
import {
    GpuReader, SNAPSHOT_FIELDS, StatsProvider, emptySnapshot, needsFor, parseNetwork, parseProcessStat,
    topProcesses,
} from '../../gnome-extension/lib/stats.js';
import {WIDGET_DEFAULTS} from '../../gnome-extension/lib/config.js';
import {History, viewModel} from '../../gnome-extension/lib/render.js';
import {assert, assertEqual, describe, it} from './harness.js';
import {settle} from './helpers.js';

const STAT = 'cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 50 0 50 400 0 0 0 0 0 0\ncpu1 50 0 50 400 0 0 0 0 0 0\nintr 1\n';

class FakeFs {
    constructor(files = {}, links = {}) {
        this.files = files;
        this.links = links;
        this.reads = [];
        this.lists = [];
        this.io = {
            read: async path => {
                this.reads.push(path);
                return Object.hasOwn(this.files, path) ? this.files[path] : null;
            },
            list: async path => {
                this.lists.push(path);
                const prefix = `${path}/`;
                const names = new Set(Object.keys(this.files).filter(key => key.startsWith(prefix))
                    .map(key => key.slice(prefix.length).split('/')[0]));
                return [...names].sort();
            },
            exists: async path => Object.keys(this.files).some(key => key === path || key.startsWith(`${path}/`)),
            readLink: async path => this.links[path] ?? null,
        };
    }

    readsUnder(prefix) {
        return this.reads.filter(path => path.startsWith(prefix));
    }
}

function system(extra = {}) {
    return {
        '/proc/stat': STAT, '/proc/loadavg': '0.50 0.40 0.30 1/100 42\n',
        '/proc/meminfo': 'MemTotal: 1000 kB\nMemFree: 100 kB\nMemAvailable: 400 kB\n',
        '/proc/net/dev': 'h1\nh2\n  lo: 5 0 0 0 0 0 0 0 5 0\n eth0: 1000 0 0 0 0 0 0 0 2000 0\n',
        '/proc/uptime': '3600.5 100\n',
        '/etc/os-release': 'PRETTY_NAME="Test OS 1"\n', '/proc/sys/kernel/osrelease': '6.0.0-test\n',
        '/sys/class/power_supply/AC/type': 'Mains\n',
        '/sys/class/power_supply/BAT0/type': 'Battery\n', '/sys/class/power_supply/BAT0/capacity': '77\n',
        '/sys/class/power_supply/BAT0/status': 'Charging\n',
        '/sys/class/thermal/thermal_zone0/type': 'acpitz\n', '/sys/class/thermal/thermal_zone0/temp': '45000\n',
        '/sys/class/thermal/thermal_zone1/type': 'x86_pkg_temp\n', '/sys/class/thermal/thermal_zone1/temp': '61500\n',
        '/sys/class/thermal/thermal_zone2/type': 'broken\n', '/sys/class/thermal/thermal_zone2/temp': 'oops\n',
        '/proc/diskstats': '   8 0 sda 1 0 10 0 1 0 20 0 0 5 0\n   8 1 sda1 1 0 10 0 1 0 20 0 0 5 0\n 7 0 loop0 1 0 1 0 1 0 1 0 0 1 0\n',
        '/sys/block/sda/device/vendor': 'ATA\n',
        ...extra,
    };
}

describe('needsFor', () => {
    it('maps widget types to snapshot fields', () => {
        assertEqual([...needsFor(['clock', 'cpu', 'memory'])].sort(), ['cpu', 'memory']);
        assertEqual([...needsFor(['processes', 'weather', 'gpu'])], ['memory']);
        assertEqual(needsFor(['clock', 'note', 'disk']).size, 0);
        assertEqual([...needsFor(Object.keys(WIDGET_DEFAULTS))].sort(), [...SNAPSHOT_FIELDS].sort());
    });
});

describe('StatsProvider.sample', () => {
    it('reads only what the starter layout needs', async () => {
        const fs = new FakeFs(system());
        const provider = new StatsProvider(fs.io);
        const snapshot = await provider.sample(needsFor(['clock', 'cpu', 'memory']));
        assertEqual([...new Set(fs.reads)].sort(), ['/proc/loadavg', '/proc/meminfo', '/proc/stat']);
        assertEqual(fs.lists, []);
        assertEqual(snapshot.memory.percent, 60);
        assertEqual(snapshot.cpu.load, [0.5, 0.4, 0.3]);
        assertEqual(snapshot.temperature, undefined); // untouched: not read yet
    });

    it('never touches thermal zones without a Temperature widget', async () => {
        const fs = new FakeFs(system());
        const provider = new StatsProvider(fs.io);
        const needs = new Set(SNAPSHOT_FIELDS.filter(field => field !== 'temperature'));
        for (let sample = 0; sample < 5; sample++)
            await provider.sample(needs);
        assertEqual(fs.readsUnder('/sys/class/thermal'), []);
        assert(!fs.lists.includes('/sys/class/thermal'));
    });

    it('reads one temp file per sample after the first scan', async () => {
        const fs = new FakeFs(system());
        const provider = new StatsProvider(fs.io);
        const needs = needsFor(['temperature']);
        const first = await provider.sample(needs);
        assertEqual(first.temperature, {sensor: 'x86_pkg_temp', celsius: 61.5});
        for (let sample = 0; sample < 4; sample++) {
            const before = fs.reads.length;
            const snapshot = await provider.sample(needs);
            assertEqual(fs.reads.slice(before), ['/sys/class/thermal/thermal_zone1/temp']);
            assertEqual(snapshot.temperature.celsius, 61.5);
        }
        assertEqual(fs.lists.filter(path => path === '/sys/class/thermal').length, 1);
    });

    it('falls back to the first valid zone, like stats.py', async () => {
        const files = system();
        delete files['/sys/class/thermal/thermal_zone1/type'];
        delete files['/sys/class/thermal/thermal_zone1/temp'];
        const fs = new FakeFs(files);
        const snapshot = await new StatsProvider(fs.io).sample(needsFor(['temperature']));
        assertEqual(snapshot.temperature, {sensor: 'acpitz', celsius: 45});
        const none = new FakeFs({'/proc/stat': STAT});
        assertEqual((await new StatsProvider(none.io).sample(needsFor(['temperature']))).temperature, null);
    });

    it('fills every field when everything is needed', async () => {
        const fs = new FakeFs(system());
        const provider = new StatsProvider(fs.io);
        const all = new Set(SNAPSHOT_FIELDS);
        await provider.sample(all);
        fs.files['/proc/stat'] = 'cpu  150 0 150 900 0 0 0 0 0 0\ncpu0 100 0 50 400 0 0 0 0 0 0\ncpu1 50 0 100 500 0 0 0 0 0 0\n';
        const snapshot = await provider.sample(all);
        assertEqual(snapshot.cpu.percent, 50);
        assertEqual(snapshot.cores, [100, 33.3]);
        assertEqual(snapshot.battery, {name: 'BAT0', percent: 77, status: 'Charging', charging: true, full: false});
        assertEqual(snapshot.system.os, 'Test OS 1');
        assertEqual(snapshot.system.kernel, '6.0.0-test');
        assertEqual(snapshot.uptime, 3600.5);
        assertEqual(snapshot.network.received, 1000);
        assertEqual(snapshot.disk_io.disks, 1); // sda only: sda1 has no device link, loop0 is skipped
        assertEqual(fs.reads.filter(path => path === '/etc/os-release').length, 1);
    });

    it('excludes VPN and virtual interfaces from network totals', () => {
        const text = [
            'Inter-|   Receive                                                |  Transmit',
            ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed',
            '    lo: 1 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0',
            '  eth0: 1000 0 0 0 0 0 0 0 2000 0 0 0 0 0 0 0',
            '   wg0: 5000 0 0 0 0 0 0 0 5000 0 0 0 0 0 0 0',
            'docker0: 10 0 0 0 0 0 0 0 10 0 0 0 0 0 0 0',
            ' veth1: 10 0 0 0 0 0 0 0 10 0 0 0 0 0 0 0',
            ' br-abc: 10 0 0 0 0 0 0 0 10 0 0 0 0 0 0 0',
            'virbr0: 10 0 0 0 0 0 0 0 10 0 0 0 0 0 0 0',
            'tailscale0: 10 0 0 0 0 0 0 0 10 0 0 0 0 0 0 0',
        ].join('\n');
        assertEqual(parseNetwork(text), {received: 1000, transmitted: 2000});
    });

    it('shares one sample between overlapping calls', async () => {
        const fs = new FakeFs(system());
        const provider = new StatsProvider(fs.io);
        const needs = needsFor(['memory']);
        const [a, b] = await Promise.all([provider.sample(needs), provider.sample(needs)]);
        assert(a === b);
        assertEqual(fs.reads, ['/proc/meminfo']);
    });
});

// The 0.3.x reader, kept here as the reference: it read stat and statm.
function referenceProcesses(files) {
    const result = new Map();
    const pids = [...new Set(Object.keys(files).filter(key => /^\/proc\/\d+\//.test(key))
        .map(key => key.split('/')[2]))].sort();
    for (const name of pids) {
        const stat = files[`/proc/${name}/stat`];
        const statm = files[`/proc/${name}/statm`];
        if (!stat || !statm)
            continue;
        const open = stat.indexOf('(');
        const close = stat.lastIndexOf(')');
        let command = stat.slice(open + 1, close);
        const fields = stat.slice(close + 2).split(' ');
        const jiffies = Number(fields[11]) + Number(fields[12]);
        const rss = Number(statm.split(' ')[1]) * 4096;
        if (!rss || !Number.isFinite(jiffies))
            continue;
        if (command.length === 15) {
            const cmdline = files[`/proc/${name}/cmdline`];
            const full = cmdline ? cmdline.split('\0')[0].split('/').pop() : '';
            if (full.startsWith(command))
                command = full;
        }
        result.set(Number(name), [command, jiffies, rss]);
    }
    return result;
}

function processFiles(count, tick = 0) {
    const files = {'/proc/stat': `cpu  ${1000 + tick * 100} 0 0 0 0 0 0 0 0 0\n`};
    for (let pid = 1; pid <= count; pid++) {
        const name = pid % 7 === 0 ? 'gnome-software-' : `proc ${pid % 5}`; // spaces and truncation
        const rss = pid % 11 === 0 ? 0 : pid * 3; // rss 0: a kernel thread
        const utime = pid * 2 + tick * (pid % 3);
        files[`/proc/${pid}/stat`] =
            `${pid} (${name}) S 1 1 1 0 -1 0 0 0 0 0 ${utime} ${pid} 0 0 20 0 1 0 100 ${rss * 4096} ${rss} 0 0`;
        files[`/proc/${pid}/statm`] = `${rss * 2} ${rss} 0 0 0 0 0`;
        if (name.length === 15)
            files[`/proc/${pid}/cmdline`] = '/usr/bin/gnome-software-service\0--gapplication-service\0';
    }
    return files;
}

describe('StatsProvider.processes', () => {
    it('matches the 0.3.x stat+statm reader without reading statm', async () => {
        const files = processFiles(40);
        const fs = new FakeFs(files);
        const provider = new StatsProvider(fs.io);
        let done = 0;
        provider.processes({}, () => done++);
        await settle();
        assertEqual(done, 1);
        assertEqual(provider._processes, referenceProcesses(files));
        assertEqual(fs.reads.filter(path => path.endsWith('/statm')), []);
        const options = {sort: 'memory', count: 10, group: true};
        assertEqual(provider.processes(options),
            topProcesses(new Map(), referenceProcesses(files), 0, options));
    });

    it('reports CPU share between scans and scans in batches', async () => {
        const fs = new FakeFs(processFiles(40, 0));
        const provider = new StatsProvider(fs.io);
        provider.processes({});
        await settle();
        Object.assign(fs.files, processFiles(40, 1));
        provider._processSampled = -Infinity;
        provider.processes({});
        await settle();
        const rows = provider.processes({sort: 'cpu', count: 3, group: false});
        assert(rows[0].cpu > 0, 'expected CPU use on the second scan');
        assertEqual(parseProcessStat('1 (kworker/0:1) I 2 0 0 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 1 0 0'), null);
    });
});

describe('first frame', () => {
    it('shows placeholders, not undefined or NaN, for every widget type', () => {
        const now = new Date(2026, 11, 23, 14, 37, 5);
        for (const [type, defaults] of Object.entries(WIDGET_DEFAULTS)) {
            const widget = {id: 'x', type, title: defaults.title, width: 250, options: {...defaults.options}};
            const model = viewModel(widget, emptySnapshot(), new History(), {now, clockFormat: '24h'});
            const text = JSON.stringify(model, (_key, value) => value instanceof Set ? [...value] : value);
            assert(!/undefined|NaN|\[object/.test(text), `${type}: ${text}`);
            assert(model.title && model.layout, type);
            if (type === 'battery' || type === 'temperature')
                assertEqual(model.value, '–', `${type} must not claim the hardware is missing`);
        }
    });
});

describe('GpuReader', () => {
    const amd = {
        '/sys/class/drm/card1/device/vendor': '0x1002\n',
        '/sys/class/drm/card1/device/gpu_busy_percent': '30\n',
        '/sys/class/drm/card1/device/mem_info_vram_used': '100\n',
        '/sys/class/drm/card1/device/mem_info_vram_total': '1000\n',
    };
    const links = {'/sys/class/drm/card1/device/driver': '../../../bus/pci/drivers/amdgpu'};

    it('reads an awake amdgpu card', async () => {
        const fs = new FakeFs({...amd, '/sys/class/drm/card1/device/power/runtime_status': 'active\n'}, links);
        const gpu = await new GpuReader(fs.io).query();
        assertEqual([gpu.vendor, gpu.driver, gpu.busy, gpu.vram_total], ['AMD', 'amdgpu', 0.3, 1000]);
    });

    it('does not wake a suspended amdgpu card', async () => {
        const fs = new FakeFs({...amd, '/sys/class/drm/card1/device/power/runtime_status': 'suspended\n'}, links);
        const gpu = await new GpuReader(fs.io).query();
        assertEqual(gpu.asleep, true);
        assertEqual(fs.reads.filter(path => /gpu_busy|mem_info|hwmon/.test(path)), []);
    });
});
