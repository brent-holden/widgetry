// /proc, /sys and filesystem readers for the Widgetry extension.
//
// Nothing here blocks: files are read through lib/io.js on GIO worker
// threads, and only the files that enabled widgets need are read. The
// readers are injectable ({read, list, exists, readLink}) so tests can use
// an in-memory filesystem and count reads.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {existsAsync, listDirAsync, readLinkAsync, readTextAsync} from './io.js';

const DEFAULT_IO = {read: readTextAsync, list: listDirAsync, exists: existsAsync, readLink: readLinkAsync};
const THERMAL = '/sys/class/thermal';
const POWER_SUPPLY = '/sys/class/power_supply';
const PREFERRED_SENSOR = /cpu|x86_pkg|package/i;
const RESCAN_SECONDS = 60;
const PROCESS_BATCH = 16;
const PAGE_SIZE = 4096;

const monotonicSeconds = () => GLib.get_monotonic_time() / 1e6;

// -- Formatting -------------------------------------------------------------
// Python's f"{value:.{digits}f}": correctly rounded, ties to even. The
// Python editor draws the same cards, so both must agree (tests/test_golden.py).
export function formatFixed(value, digits = 0) {
    const number = Number(value);
    if (!Number.isFinite(number) || Math.abs(number) >= 1e21)
        return number.toFixed(digits);
    // toFixed(100) is the exact decimal expansion of the double.
    const [whole, fraction] = Math.abs(number).toFixed(100).split('.');
    let kept = whole + fraction.slice(0, digits);
    const rest = fraction.slice(digits);
    const tie = rest[0] === '5' && !/[1-9]/.test(rest.slice(1));
    if (rest[0] > '5' || (rest[0] === '5' && !tie) || (tie && Number(kept.at(-1)) % 2 === 1))
        kept = (BigInt(kept) + 1n).toString().padStart(kept.length, '0');
    const integer = kept.slice(0, kept.length - digits);
    const sign = number < 0 || Object.is(number, -0) ? '-' : '';
    return `${sign}${integer}${digits ? `.${kept.slice(kept.length - digits)}` : ''}`;
}

// Python's round(value) for floats (ties to even).
export function roundHalfEven(value) {
    return Number(formatFixed(value, 0)) || 0; // Python returns 0, not -0
}

export function formatBytes(value) {
    let size = Math.max(0, Number(value) || 0);
    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    for (let index = 0; index < units.length; index++) {
        if (size < 1000 || index === units.length - 1) {
            return index === 0
                ? `${Math.floor(size)} ${units[index]}`
                : `${formatFixed(size, 1)} ${units[index]}`;
        }
        size /= 1000;
    }
    return `${formatFixed(size, 1)} PB`;
}

export function formatRate(value) {
    return `${formatBytes(value)}/s`;
}

export function formatDuration(seconds) {
    let remaining = Math.max(0, Math.floor(Number(seconds) || 0));
    const days = Math.floor(remaining / 86400);
    remaining %= 86400;
    const hours = Math.floor(remaining / 3600);
    const minutes = Math.floor((remaining % 3600) / 60);
    if (days)
        return `${days}d ${hours}h`;
    if (hours)
        return `${hours}h ${minutes}m`;
    return `${minutes}m`;
}


// -- Snapshot fields --------------------------------------------------------
export const SNAPSHOT_FIELDS = [
    'cpu', 'memory', 'network', 'battery', 'temperature', 'uptime', 'system', 'cores', 'disk_io',
];
const TYPE_NEEDS = {
    cpu: ['cpu'], memory: ['memory'], network: ['network'], battery: ['battery'],
    temperature: ['temperature'], uptime: ['uptime'], system: ['system'], cores: ['cores'],
    disk_io: ['disk_io'], processes: ['memory'], // memory share of each process
    template: ['cpu', 'memory', 'network', 'battery', 'temperature', 'uptime', 'system'],
};

// The snapshot fields that widgets of these types display.
export function needsFor(types) {
    const needs = new Set();
    for (const type of types) {
        for (const field of TYPE_NEEDS[type] ?? [])
            needs.add(field);
    }
    return needs;
}

// What cards show before the first sample. Battery and temperature are
// undefined (not yet read) rather than null (absent), so their cards show
// "–" instead of claiming there is no battery or sensor.
export function emptySnapshot() {
    return {
        cpu: {percent: 0, cores: GLib.get_num_processors(), load: [0, 0, 0]},
        memory: {total: 0, available: 0, used: 0, percent: 0},
        network: {received: 0, transmitted: 0, received_per_second: 0, transmitted_per_second: 0},
        networkInterfaces: Object.create(null),
        battery: undefined,
        temperature: undefined,
        uptime: 0,
        cores: [],
        disk_io: {read_per_second: 0, write_per_second: 0, busy: 0, disks: 0},
        system: {hostname: GLib.get_host_name(), os: 'Linux', kernel: ''},
    };
}

// -- Parsers (pure) ---------------------------------------------------------
function jiffies(fields) {
    const values = fields.map(value => Math.max(0, Number.parseInt(value, 10) || 0));
    return {
        total: values.reduce((sum, value) => sum + value, 0),
        idle: values[3] + (values.length > 4 ? values[4] : 0),
    };
}

export function parseCpuTimes(text) {
    const fields = (text || '').split('\n')[0].split(/\s+/);
    if (fields[0] !== 'cpu' || fields.length < 5)
        return null;
    return jiffies(fields.slice(1));
}

export function parseCoreTimes(text) {
    const cores = [];
    for (const line of (text || '').split('\n').slice(1)) {
        const fields = line.trim().split(/\s+/);
        if (!/^cpu\d+$/.test(fields[0] || '')) {
            if (cores.length)
                break;
            continue;
        }
        cores.push(jiffies(fields.slice(1)));
    }
    return cores;
}

function usage(before, after) {
    const total = after.total - before.total;
    const idle = after.idle - before.idle;
    if (total <= 0)
        return 0;
    return Math.round(Math.max(0, Math.min(1, (total - idle) / total)) * 1000) / 10;
}

// Loopback, VPN tunnels, and container/VM plumbing. These can double-count
// traffic that already crosses the physical interface.
const VIRTUAL_INTERFACE_PREFIXES = [
    'lo', 'tun', 'tap', 'wg', 'tailscale', 'zt', 'docker', 'podman',
    'veth', 'br-', 'virbr', 'vnet', 'cni', 'flannel', 'cali', 'kube',
    'lxc', 'lxd', 'dummy', 'ifb', 'vxlan', 'geneve', 'gre', 'gretap',
    'erspan', 'sit', 'ip6tnl',
];

export function isVirtualInterface(name) {
    const lower = String(name).trim().toLowerCase();
    return VIRTUAL_INTERFACE_PREFIXES.some(prefix => lower.startsWith(prefix));
}

// Every interface name in /proc/net/dev, in file order.
export function parseNetworkInterfaces(text) {
    const names = [];
    for (const line of (text || '').split('\n').slice(2)) {
        const colon = line.indexOf(':');
        if (colon < 0)
            continue;
        const name = line.slice(0, colon).trim();
        if (name)
            names.push(name);
    }
    return names;
}

// All counters by interface name, including virtual ones, so an explicit
// selection can measure exactly what it names.
export function parseNetworkCounters(text) {
    const counters = new Map();
    for (const line of (text || '').split('\n').slice(2)) {
        const colon = line.indexOf(':');
        if (colon < 0)
            continue;
        const name = line.slice(0, colon).trim();
        const fields = line.slice(colon + 1).trim().split(/\s+/);
        if (name && fields.length >= 9) {
            counters.set(name, {
                received: Number.parseInt(fields[0], 10) || 0,
                transmitted: Number.parseInt(fields[8], 10) || 0,
            });
        }
    }
    return counters;
}

export function parseNetwork(text) {
    let received = 0;
    let transmitted = 0;
    for (const line of (text || '').split('\n').slice(2)) {
        const colon = line.indexOf(':');
        if (colon < 0 || isVirtualInterface(line.slice(0, colon)))
            continue;
        const fields = line.slice(colon + 1).trim().split(/\s+/);
        if (fields.length >= 9) {
            received += Number.parseInt(fields[0], 10) || 0;
            transmitted += Number.parseInt(fields[8], 10) || 0;
        }
    }
    return {received, transmitted};
}

export function parseMemory(text) {
    const values = {};
    for (const line of (text || '').split('\n')) {
        const match = line.match(/^([^:]+):\s+(\d+)/);
        if (match)
            values[match[1]] = Number.parseInt(match[2], 10) * 1024;
    }
    const total = values.MemTotal || 0;
    const available = values.MemAvailable ?? values.MemFree ?? 0;
    const used = Math.max(0, total - available);
    return {total, available, used, percent: total ? Math.round(used * 1000 / total) / 10 : 0};
}

export function parseLoad(text) {
    const fields = (text || '0 0 0').split(/\s+/);
    return [0, 1, 2].map(index => Number.parseFloat(fields[index]) || 0);
}

export function parseUptime(text) {
    return Math.max(0, Number.parseFloat((text || '0').split(/\s+/)[0]) || 0);
}

export function parseOsRelease(text) {
    const result = {};
    for (const line of (text || '').split('\n')) {
        const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
        if (match)
            result[match[1]] = match[2].replace(/^"|"$/g, '');
    }
    return result;
}

// Degrees Celsius from a thermal zone's temp file, or null if implausible.
export function parseTemperature(text) {
    const raw = Number.parseFloat((text || '').trim());
    if (!Number.isFinite(raw))
        return null;
    const celsius = Math.abs(raw) > 1000 ? raw / 1000 : raw;
    return celsius >= -50 && celsius <= 150 ? celsius : null;
}

const SKIP_DISKS = /^(loop|ram|zram|dm-|md|sr|fd)/;

export function parseDiskstats(text) {
    const rows = [];
    for (const line of (text || '').split('\n')) {
        const fields = line.trim().split(/\s+/);
        if (fields.length < 13 || SKIP_DISKS.test(fields[2]))
            continue;
        rows.push({
            name: fields[2],
            readBytes: Number(fields[5]) * 512,
            writeBytes: Number(fields[9]) * 512,
            busy: Number(fields[12]),
        });
    }
    return rows;
}

// [command, cpu jiffies, resident bytes] from /proc/<pid>/stat, or null for
// kernel threads. RSS is field 24 (in pages), so statm is not needed.
export function parseProcessStat(text) {
    if (!text)
        return null;
    const open = text.indexOf('(');
    const close = text.lastIndexOf(')');
    if (open < 0 || close < 0)
        return null;
    const fields = text.slice(close + 2).split(' ');
    const cpu = Number(fields[11]) + Number(fields[12]);
    const rss = Number(fields[21]) * PAGE_SIZE;
    if (!rss || !Number.isFinite(cpu))
        return null;
    return [text.slice(open + 1, close), cpu, rss];
}

export function topProcesses(previous, current, totalJiffies, {sort = 'cpu', count = 5, group = true} = {}) {
    const rows = new Map();
    for (const [pid, [name, jiffies, rss]] of current) {
        const before = previous.get(pid);
        const delta = before && before[0] === name ? jiffies - before[1] : 0;
        const cpu = totalJiffies > 0 ? Math.max(0, delta * 100 / totalJiffies) : 0;
        const key = group ? name : pid;
        if (!rows.has(key))
            rows.set(key, {name, cpu: 0, memory: 0, count: 0});
        const row = rows.get(key);
        row.cpu += cpu;
        row.memory += rss;
        row.count++;
    }
    return [...rows.values()]
        .sort((a, b) => (b[sort] - a[sort]) || (b.memory - a.memory))
        .slice(0, count)
        .map(row => ({...row, cpu: Math.round(Math.min(100, row.cpu) * 10) / 10}));
}

// -- Filesystems ------------------------------------------------------------
function diskUsage(path, info) {
    const total = info.get_attribute_uint64('filesystem::size');
    const free = info.get_attribute_uint64('filesystem::free');
    const used = Math.max(0, total - free);
    return {
        path,
        total,
        free,
        used,
        percent: total ? Math.round(used * 1000 / total) / 10 : 0,
    };
}

// Filesystem usage without blocking the caller (resolves null on failure).
// A path that is not a string (a hand-edited config) is unavailable too.
export function queryDisk(path, cancellable = null) {
    return new Promise(resolve => {
        if (typeof path !== 'string' || !path) {
            resolve(null);
            return;
        }
        Gio.File.new_for_path(path).query_filesystem_info_async(
            'filesystem::size,filesystem::free', GLib.PRIORITY_LOW, cancellable, (file, result) => {
                try {
                    resolve(diskUsage(path, file.query_filesystem_info_finish(result)));
                } catch (_error) {
                    resolve(null);
                }
            });
    });
}

// Disk usage per path, refreshed in the background. A query on a hung
// network mount ties up a GLib worker thread until the mount answers, so
// there is never more than one query per path in flight.
export class DiskReader {
    constructor(query = queryDisk) {
        this._query = query;
        this._values = new Map();
        this._started = new Map();
        this._pending = new Set();
        this._cancellable = new Gio.Cancellable();
    }

    destroy() {
        this._cancellable.cancel();
        this._values.clear();
    }

    // The last usage (null: unavailable, undefined: not known yet). Starts a
    // refresh when the value is older than maxAge seconds and no query is
    // pending; onDone runs when it completes.
    read(path, maxAge, onDone) {
        const now = GLib.get_monotonic_time() / 1e6;
        if (!this._pending.has(path) && !this._cancellable.is_cancelled() &&
                now - (this._started.get(path) ?? -Infinity) >= maxAge) {
            this._pending.add(path);
            this._started.set(path, now);
            this._query(path, this._cancellable).catch(() => null).then(value => {
                if (this._cancellable.is_cancelled())
                    return;
                this._values.set(path, value);
                onDone?.();
            }).finally(() => this._pending.delete(path));
        }
        return this._values.get(path);
    }
}

// -- GPU --------------------------------------------------------------------
const GPU_VENDORS = {'0x8086': 'Intel', '0x1002': 'AMD', '0x10de': 'NVIDIA'};
const GPU_CARDS_SECONDS = 60;

function parseInteger(text) {
    if (text === null || text === undefined)
        return null;
    const value = Number.parseInt(text.trim(), 10);
    return Number.isFinite(value) ? value : null;
}

// The first GPU with usable sysfs counters (Intel i915/xe, AMD amdgpu), like
// widgetry/stats.py read_gpu. A runtime-suspended amdgpu card is not read
// (reading would wake it); it is reported as asleep if no other card has data.
export class GpuReader {
    constructor(io = {}) {
        this._io = {...DEFAULT_IO, ...io};
        this._cards = null;
        this._cardsAt = -Infinity;
        this._value = undefined;
        this._started = -Infinity;
        this._pending = false;
        this._destroyed = false;
    }

    destroy() {
        this._destroyed = true;
    }

    read(maxAge, onDone) {
        const now = monotonicSeconds();
        if (!this._pending && !this._destroyed && now - this._started >= maxAge) {
            this._pending = true;
            this._started = now;
            this.query().catch(error => {
                console.warn(`Widgetry: could not read the GPU: ${error}`);
                return null;
            }).then(value => {
                if (this._destroyed)
                    return;
                this._value = value;
                onDone?.();
            }).finally(() => {
                this._pending = false;
            });
        }
        return this._value ?? null;
    }

    async _listCards() {
        const now = monotonicSeconds();
        if (this._cards && now - this._cardsAt < GPU_CARDS_SECONDS)
            return this._cards;
        const {read, list, readLink} = this._io;
        const names = (await list('/sys/class/drm')).filter(name => /^card\d+$/.test(name));
        const cards = await Promise.all(names.map(async card => {
            const base = `/sys/class/drm/${card}`;
            const device = `${base}/device`;
            const [vendor, link] = await Promise.all([read(`${device}/vendor`), readLink(`${device}/driver`)]);
            return {base, device, vendorId: (vendor || '').trim(), driver: link ? GLib.path_get_basename(link) : ''};
        }));
        this._cards = cards.filter(card => card.vendorId);
        this._cardsAt = now;
        return this._cards;
    }

    async query() {
        const {read, list} = this._io;
        const integer = async path => parseInteger(await read(path));
        let asleep = null;
        for (const {base, device, vendorId, driver} of await this._listCards()) {
            const gpu = {
                vendor: GPU_VENDORS[vendorId] || 'GPU', driver, busy: null,
                freq_mhz: null, max_mhz: null, vram_used: null, vram_total: null, temp: null,
            };
            if (driver === 'amdgpu' && (await read(`${device}/power/runtime_status`))?.trim() === 'suspended') {
                asleep ??= {...gpu, asleep: true};
                continue;
            }
            const [busy, vramUsed, vramTotal, act, cur, max, rp0] = await Promise.all([
                integer(`${device}/gpu_busy_percent`), integer(`${device}/mem_info_vram_used`),
                integer(`${device}/mem_info_vram_total`), integer(`${base}/gt_act_freq_mhz`),
                integer(`${base}/gt_cur_freq_mhz`), integer(`${base}/gt_max_freq_mhz`),
                integer(`${base}/gt_RP0_freq_mhz`),
            ]);
            if (busy !== null)
                gpu.busy = Math.max(0, Math.min(100, busy)) / 100;
            gpu.vram_used = vramUsed;
            gpu.vram_total = vramTotal;
            // An idle Intel GPU reports an "actual" frequency of 0; use "current" then.
            let current = act || cur;
            let maximum = max || rp0;
            if (current === null) { // Intel xe driver
                const freq = `${device}/tile0/gt0/freq0`;
                current = await integer(`${freq}/act_freq`) ?? await integer(`${freq}/cur_freq`);
                maximum = await integer(`${freq}/max_freq`);
            }
            gpu.freq_mhz = current;
            gpu.max_mhz = maximum;
            for (const hwmon of await list(`${device}/hwmon`)) {
                const temp = await integer(`${device}/hwmon/${hwmon}/temp1_input`);
                if (temp !== null) {
                    gpu.temp = temp / 1000;
                    break;
                }
            }
            if (gpu.busy !== null || gpu.freq_mhz !== null)
                return gpu;
        }
        return asleep;
    }
}

// -- Statistics -------------------------------------------------------------
// Samples the fields enabled widgets need. `timer(name, fn)` wraps the
// synchronous parsing steps so WIDGETRY_DEBUG_TIMING can report them.
export class StatsProvider {
    // `temperatureDetails` adds the per-zone `all` map that the Python
    // snapshot reports. The extension's cards only need sensor/celsius, so
    // the default stays unchanged.
    constructor({timer = (_name, body) => body(), temperatureDetails = false, ...io} = {}) {
        this._io = {...DEFAULT_IO, ...io};
        this._timer = timer;
        this._temperatureDetails = Boolean(temperatureDetails);
        this._zoneAll = {};
        this._snapshot = emptySnapshot();
        this._sampling = null;
        this._last = {};
        this._physicalDisks = new Map();
        this._batteries = null;
        this._batteriesAt = -Infinity;
        this._zone = undefined; // undefined: not scanned; null: no usable zone
        this._zoneAt = -Infinity;
        this._system = null;
        this._processes = new Map();
        this._processPrevious = new Map();
        this._processTotal = null;
        this._processElapsed = 0;
        this._processSampled = -Infinity;
        this._processRun = null;
        this._destroyed = false;
    }

    destroy() {
        this._destroyed = true;
    }

    get snapshot() {
        return this._snapshot;
    }

    // Resolves the updated snapshot. Fields not in `needs` keep their last
    // value. `interfaces` names the network interfaces whose counters and
    // rates this sample should include. Overlapping calls share one sample.
    sample(needs, {interfaces = []} = {}) {
        this._sampling ??= this._sample(needs, interfaces).finally(() => {
            this._sampling = null;
        });
        return this._sampling;
    }

    async _sample(needs, interfaces = []) {
        const {read} = this._io;
        const want = field => needs.has(field);
        const none = Promise.resolve(null);
        const [stat, loadavg, meminfo, netdev, uptime, disks, battery, temperature, system] =
            await Promise.all([
                want('cpu') || want('cores') ? read('/proc/stat') : none,
                want('cpu') ? read('/proc/loadavg') : none,
                want('memory') ? read('/proc/meminfo') : none,
                want('network') ? read('/proc/net/dev') : none,
                want('uptime') ? read('/proc/uptime') : none,
                want('disk_io') ? this._diskCounters() : none,
                want('battery') ? this._battery() : none,
                want('temperature') ? this._temperature() : none,
                want('system') ? this._systemInfo() : none,
            ]);
        if (this._destroyed)
            return this._snapshot;
        return this._timer('sample', () => {
            const now = monotonicSeconds();
            const snapshot = {...this._snapshot};
            if (!want('network'))
                snapshot.networkInterfaces = Object.create(null);
            if (want('cpu')) {
                const cpu = parseCpuTimes(stat);
                const last = this._last.cpu;
                let percent = 0;
                if (cpu && last && cpu.total - last.total > 0) {
                    const total = cpu.total - last.total;
                    percent = Math.max(0, Math.min(1, (total - (cpu.idle - last.idle)) / total)) * 100;
                }
                this._last.cpu = cpu;
                snapshot.cpu = {
                    percent: Math.round(percent * 10) / 10,
                    cores: GLib.get_num_processors(),
                    load: parseLoad(loadavg),
                };
            }
            if (want('cores')) {
                const cores = parseCoreTimes(stat);
                const last = this._last.cores ?? [];
                snapshot.cores = last.length === cores.length
                    ? cores.map((core, index) => usage(last[index], core))
                    : cores.map(() => 0);
                this._last.cores = cores;
            }
            if (want('memory'))
                snapshot.memory = parseMemory(meminfo);
            if (want('network')) {
                const counters = parseNetwork(netdev);
                const last = this._last.network;
                const elapsed = last ? now - last.time : 0;
                snapshot.network = {
                    ...counters,
                    received_per_second: elapsed > 0 ? Math.max(0, counters.received - last.received) / elapsed : 0,
                    transmitted_per_second: elapsed > 0
                        ? Math.max(0, counters.transmitted - last.transmitted) / elapsed : 0,
                };
                this._last.network = {...counters, time: now};

                // Per-interface counters use the same single read. The
                // physical aggregate above stays unchanged; a widget that
                // named interfaces gets exactly those, virtual or not.
                const byName = parseNetworkCounters(netdev);
                const lastInterfaces = this._last.interfaceCounters;
                const interfaceElapsed = lastInterfaces ? now - lastInterfaces.time : 0;
                const networkInterfaces = Object.create(null);
                for (const name of interfaces) {
                    // A selected name that is absent still gets a zero sample
                    // every tick, so its history keeps the same length and
                    // chronology as the interfaces that are present.
                    const current = byName.get(name) ?? {received: 0, transmitted: 0};
                    const previous = lastInterfaces?.counters.get(name);
                    networkInterfaces[name] = {
                        ...current,
                        received_per_second: previous && interfaceElapsed > 0
                            ? Math.max(0, current.received - previous.received) / interfaceElapsed : 0,
                        transmitted_per_second: previous && interfaceElapsed > 0
                            ? Math.max(0, current.transmitted - previous.transmitted) / interfaceElapsed : 0,
                    };
                }
                snapshot.networkInterfaces = networkInterfaces;
                this._last.interfaceCounters = {time: now, counters: byName};
            }
            if (want('disk_io')) {
                const last = this._last.disks;
                const elapsed = last ? now - last.time : 0;
                snapshot.disk_io = elapsed > 0 ? {
                    read_per_second: Math.max(0, disks.readBytes - last.readBytes) / elapsed,
                    write_per_second: Math.max(0, disks.writeBytes - last.writeBytes) / elapsed,
                    busy: Math.max(0, Math.min(1, (disks.busy - last.busy) / (elapsed * 1000))),
                    disks: disks.disks,
                } : {read_per_second: 0, write_per_second: 0, busy: 0, disks: disks.disks};
                this._last.disks = {...disks, time: now};
            }
            if (want('battery'))
                snapshot.battery = battery;
            if (want('temperature'))
                snapshot.temperature = temperature;
            if (want('uptime'))
                snapshot.uptime = parseUptime(uptime);
            if (want('system'))
                snapshot.system = system;
            this._snapshot = snapshot;
            return snapshot;
        });
    }

    async _diskCounters() {
        const {read, exists} = this._io;
        const rows = parseDiskstats(await read('/proc/diskstats'));
        // Partitions and virtual devices have no device link; ask once per name.
        await Promise.all(rows.filter(row => !this._physicalDisks.has(row.name)).map(async row => {
            this._physicalDisks.set(row.name, await exists(`/sys/block/${row.name}/device`));
        }));
        const totals = {readBytes: 0, writeBytes: 0, busy: 0, disks: 0};
        for (const row of rows) {
            if (!this._physicalDisks.get(row.name))
                continue;
            totals.readBytes += row.readBytes;
            totals.writeBytes += row.writeBytes;
            totals.busy = Math.max(totals.busy, row.busy);
            totals.disks++;
        }
        return totals;
    }

    // The first battery with a readable capacity. The list of batteries is
    // refreshed once a minute.
    async _battery() {
        const {read, list} = this._io;
        const now = monotonicSeconds();
        if (!this._batteries || now - this._batteriesAt >= RESCAN_SECONDS) {
            this._batteriesAt = now;
            const names = await list(POWER_SUPPLY);
            const types = await Promise.all(names.map(name => read(`${POWER_SUPPLY}/${name}/type`)));
            this._batteries = names.filter((_name, index) => (types[index] || '').trim() === 'Battery');
        }
        for (const name of this._batteries) {
            const path = `${POWER_SUPPLY}/${name}`;
            const [capacityText, statusText] = await Promise.all([
                read(`${path}/capacity`), read(`${path}/status`),
            ]);
            const capacity = Number.parseInt((capacityText || '').trim(), 10);
            if (!Number.isFinite(capacity))
                continue;
            const status = (statusText || 'Unknown').trim() || 'Unknown';
            return {
                name,
                percent: Math.max(0, Math.min(100, capacity)),
                status,
                charging: status.toLowerCase() === 'charging',
                full: status.toLowerCase() === 'full',
            };
        }
        return null;
    }

    // Thermal zones can be slow to read (ACPI evaluates them in firmware), so
    // one zone is chosen once, with stats.py's preference: the first zone
    // named like a CPU package, else the first with a valid reading. Only
    // that zone is read afterwards; a failed read rescans, at most once a
    // minute.
    async _temperature() {
        const now = monotonicSeconds();
        // The Python snapshot reads every zone on every sample, so its
        // `celsius` and `all` map always agree. Do the same for the opt-in
        // detailed mode; the extension's cards keep the cheap one-zone path.
        if (this._temperatureDetails)
            return this._scanZones(now);
        if (this._zone === undefined || (this._zone === null && now - this._zoneAt >= RESCAN_SECONDS))
            return this._scanZones(now);
        if (this._zone === null)
            return null;
        const celsius = parseTemperature(await this._io.read(`${this._zone.path}/temp`));
        if (celsius !== null)
            return this._temperatureValue(this._zone.sensor, Math.round(celsius * 10) / 10);
        if (now - this._zoneAt >= RESCAN_SECONDS)
            return this._scanZones(now);
        return null;
    }

    _temperatureValue(sensor, celsius) {
        if (!this._temperatureDetails)
            return {sensor, celsius};
        return {sensor, celsius, all: {...this._zoneAll}};
    }

    async _scanZones(now) {
        const {read, list} = this._io;
        this._zoneAt = now;
        const names = (await list(THERMAL)).filter(name => name.startsWith('thermal_zone'));
        const zones = await Promise.all(names.map(async name => {
            const path = `${THERMAL}/${name}`;
            const [type, temp] = await Promise.all([read(`${path}/type`), read(`${path}/temp`)]);
            return {path, sensor: (type || name).trim() || name, celsius: parseTemperature(temp)};
        }));
        const readings = zones.filter(zone => zone.celsius !== null);
        this._zoneAll = Object.fromEntries(readings.map(zone =>
            [zone.sensor, Math.round(zone.celsius * 10) / 10]));
        this._zone = readings.find(zone => PREFERRED_SENSOR.test(zone.sensor)) ?? readings[0] ?? null;
        return this._zone
            ? this._temperatureValue(this._zone.sensor, Math.round(this._zone.celsius * 10) / 10)
            : null;
    }

    // The OS name and kernel do not change while the Shell runs.
    async _systemInfo() {
        const {read} = this._io;
        if (!this._system) {
            const [release, kernel] = await Promise.all([
                read('/etc/os-release'), read('/proc/sys/kernel/osrelease'),
            ]);
            this._system = {os: parseOsRelease(release).PRETTY_NAME || 'Linux', kernel: (kernel || '').trim()};
        }
        return {hostname: GLib.get_host_name(), ...this._system};
    }

    // Top processes from the last completed scan (the first has no CPU
    // data). A new scan starts when the last is older than 0.9 s; onDone runs
    // when it completes. Several widgets share one scan.
    processes(options, onDone) {
        if (!this._processRun && !this._destroyed && monotonicSeconds() - this._processSampled >= 0.9) {
            this._processRun = this._scanProcesses().then(() => {
                if (!this._destroyed)
                    onDone?.();
            }, error => {
                console.warn(`Widgetry: could not list processes: ${error}`);
            }).finally(() => {
                this._processRun = null;
            });
        }
        return topProcesses(this._processPrevious, this._processes, this._processElapsed, options);
    }

    async _scanProcesses() {
        const {read, list} = this._io;
        const [stat, names] = await Promise.all([read('/proc/stat'), list('/proc')]);
        const pids = names.filter(name => /^\d+$/.test(name));
        const current = new Map();
        // Small batches keep each main-loop callback short.
        for (let start = 0; start < pids.length && !this._destroyed; start += PROCESS_BATCH) {
            const batch = pids.slice(start, start + PROCESS_BATCH);
            const texts = await Promise.all(batch.map(pid => read(`/proc/${pid}/stat`)));
            const truncated = [];
            this._timer('processes', () => {
                batch.forEach((pid, index) => {
                    const parsed = parseProcessStat(texts[index]);
                    if (!parsed)
                        return;
                    current.set(Number(pid), parsed);
                    if (parsed[0].length === 15) // the kernel truncates names
                        truncated.push(pid);
                });
            });
            const cmdlines = await Promise.all(truncated.map(pid => read(`/proc/${pid}/cmdline`)));
            truncated.forEach((pid, index) => {
                const full = cmdlines[index] ? GLib.path_get_basename(cmdlines[index].split('\0')[0]) : '';
                const entry = current.get(Number(pid));
                if (full.startsWith(entry[0]))
                    entry[0] = full;
            });
        }
        const total = parseCpuTimes(stat)?.total ?? 0;
        this._processElapsed = this._processTotal !== null ? total - this._processTotal : 0;
        this._processPrevious = this._processes;
        this._processes = current;
        this._processTotal = total;
        this._processSampled = monotonicSeconds();
    }
}
