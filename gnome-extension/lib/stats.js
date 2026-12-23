// Lightweight /proc, /sys and filesystem readers for the Widgetry extension.
// All reads are local and synchronous; the files involved are tiny and the
// provider caches a complete snapshot for 200 ms.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {listDirectory, readText} from './io.js';

function cpuTimes() {
    const text = readText('/proc/stat');
    if (!text)
        return null;
    const fields = text.split('\n')[0].split(/\s+/);
    if (fields[0] !== 'cpu' || fields.length < 5)
        return null;
    const values = fields.slice(1).map(value => Math.max(0, Number.parseInt(value, 10) || 0));
    return {
        total: values.reduce((sum, value) => sum + value, 0),
        idle: values[3] + (values.length > 4 ? values[4] : 0),
    };
}

function networkCounters() {
    const text = readText('/proc/net/dev');
    let received = 0;
    let transmitted = 0;
    if (!text)
        return {received, transmitted};
    for (const line of text.split('\n').slice(2)) {
        const colon = line.indexOf(':');
        if (colon < 0 || line.slice(0, colon).trim() === 'lo')
            continue;
        const fields = line.slice(colon + 1).trim().split(/\s+/);
        if (fields.length >= 9) {
            received += Number.parseInt(fields[0], 10) || 0;
            transmitted += Number.parseInt(fields[8], 10) || 0;
        }
    }
    return {received, transmitted};
}

function memoryInfo() {
    const text = readText('/proc/meminfo') || '';
    const values = {};
    for (const line of text.split('\n')) {
        const match = line.match(/^([^:]+):\s+(\d+)/);
        if (match)
            values[match[1]] = Number.parseInt(match[2], 10) * 1024;
    }
    const total = values.MemTotal || 0;
    const available = values.MemAvailable ?? values.MemFree ?? 0;
    const used = Math.max(0, total - available);
    return {
        total,
        available,
        used,
        percent: total ? Math.round(used * 1000 / total) / 10 : 0,
    };
}

function loadAverage() {
    const fields = (readText('/proc/loadavg') || '0 0 0').split(/\s+/);
    return [0, 1, 2].map(index => Number.parseFloat(fields[index]) || 0);
}

function uptime() {
    const fields = (readText('/proc/uptime') || '0').split(/\s+/);
    return Math.max(0, Number.parseFloat(fields[0]) || 0);
}

function batteryInfo() {
    const base = '/sys/class/power_supply';
    for (const name of listDirectory(base)) {
        const path = `${base}/${name}`;
        if ((readText(`${path}/type`) || '').trim() !== 'Battery')
            continue;
        const capacity = Number.parseInt((readText(`${path}/capacity`) || '').trim(), 10);
        if (!Number.isFinite(capacity))
            continue;
        const status = (readText(`${path}/status`) || 'Unknown').trim() || 'Unknown';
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

function temperatureInfo() {
    const base = '/sys/class/thermal';
    const readings = [];
    for (const name of listDirectory(base)) {
        if (!name.startsWith('thermal_zone'))
            continue;
        const path = `${base}/${name}`;
        const sensor = (readText(`${path}/type`) || name).trim() || name;
        const raw = Number.parseFloat((readText(`${path}/temp`) || '').trim());
        if (!Number.isFinite(raw))
            continue;
        const celsius = Math.abs(raw) > 1000 ? raw / 1000 : raw;
        if (celsius >= -50 && celsius <= 150)
            readings.push({sensor, celsius});
    }
    if (readings.length === 0)
        return null;
    const preferred = readings.find(reading =>
        /cpu|x86_pkg|package/i.test(reading.sensor)) || readings[0];
    return {
        sensor: preferred.sensor,
        celsius: Math.round(preferred.celsius * 10) / 10,
    };
}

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
export function queryDisk(path, cancellable = null) {
    return new Promise(resolve => {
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
            this._query(path, this._cancellable).then(value => {
                this._pending.delete(path);
                if (this._cancellable.is_cancelled())
                    return;
                this._values.set(path, value);
                onDone?.();
            });
        }
        return this._values.get(path);
    }
}

function osRelease() {
    const result = {};
    for (const line of (readText('/etc/os-release') || '').split('\n')) {
        const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
        if (match)
            result[match[1]] = match[2].replace(/^"|"$/g, '');
    }
    return result;
}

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


// -- Per-core CPU ---------------------------------------------------------
export function coreTimes() {
    const text = readText('/proc/stat') || '';
    const cores = [];
    for (const line of text.split('\n').slice(1)) {
        const fields = line.trim().split(/\s+/);
        if (!/^cpu\d+$/.test(fields[0] || '')) {
            if (cores.length)
                break;
            continue;
        }
        const values = fields.slice(1).map(value => Math.max(0, Number.parseInt(value, 10) || 0));
        cores.push({
            total: values.reduce((sum, value) => sum + value, 0),
            idle: values[3] + (values.length > 4 ? values[4] : 0),
        });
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

// -- Disk activity --------------------------------------------------------
const SKIP_DISKS = /^(loop|ram|zram|dm-|md|sr|fd)/;

export function diskCounters() {
    let readBytes = 0;
    let writeBytes = 0;
    let busy = 0;
    let disks = 0;
    for (const line of (readText('/proc/diskstats') || '').split('\n')) {
        const fields = line.trim().split(/\s+/);
        if (fields.length < 13 || SKIP_DISKS.test(fields[2]))
            continue;
        if (!GLib.file_test(`/sys/block/${fields[2]}/device`, GLib.FileTest.EXISTS))
            continue; // partitions and virtual devices have no device link
        readBytes += Number(fields[5]) * 512;
        writeBytes += Number(fields[9]) * 512;
        busy = Math.max(busy, Number(fields[12]));
        disks++;
    }
    return {readBytes, writeBytes, busy, disks};
}

// -- Top processes ---------------------------------------------------------
const PAGE_SIZE = 4096;

export function readProcesses() {
    const result = new Map();
    for (const name of listDirectory('/proc')) {
        if (!/^\d+$/.test(name))
            continue;
        const stat = readText(`/proc/${name}/stat`);
        const statm = readText(`/proc/${name}/statm`);
        if (!stat || !statm)
            continue;
        const open = stat.indexOf('(');
        const close = stat.lastIndexOf(')');
        if (open < 0 || close < 0)
            continue;
        let command = stat.slice(open + 1, close);
        const fields = stat.slice(close + 2).split(' ');
        const jiffies = Number(fields[11]) + Number(fields[12]);
        const rss = Number(statm.split(' ')[1]) * PAGE_SIZE;
        if (!rss || !Number.isFinite(jiffies))
            continue; // kernel threads
        if (command.length === 15) { // the kernel truncates names
            const cmdline = readText(`/proc/${name}/cmdline`);
            const full = cmdline ? GLib.path_get_basename(cmdline.split('\0')[0]) : '';
            if (full.startsWith(command))
                command = full;
        }
        result.set(Number(name), [command, jiffies, rss]);
    }
    return result;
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

// -- GPU ---------------------------------------------------------------------
const GPU_VENDORS = {'0x8086': 'Intel', '0x1002': 'AMD', '0x10de': 'NVIDIA'};

function readInt(path) {
    const text = readText(path);
    if (text === null)
        return null;
    const value = Number.parseInt(text.trim(), 10);
    return Number.isFinite(value) ? value : null;
}

export function readGpu() {
    for (const card of listDirectory('/sys/class/drm')) {
        if (!/^card\d+$/.test(card))
            continue;
        const base = `/sys/class/drm/${card}`;
        const device = `${base}/device`;
        const vendorId = (readText(`${device}/vendor`) || '').trim();
        if (!vendorId)
            continue;
        let driver = '';
        try {
            driver = GLib.path_get_basename(GLib.file_read_link(`${device}/driver`));
        } catch (_error) {
            driver = '';
        }
        const gpu = {
            vendor: GPU_VENDORS[vendorId] || 'GPU', driver, busy: null,
            freq_mhz: null, max_mhz: null, vram_used: null, vram_total: null, temp: null,
        };
        const busy = readInt(`${device}/gpu_busy_percent`);
        if (busy !== null)
            gpu.busy = Math.max(0, Math.min(100, busy)) / 100;
        gpu.vram_used = readInt(`${device}/mem_info_vram_used`);
        gpu.vram_total = readInt(`${device}/mem_info_vram_total`);
        // An idle Intel GPU reports an "actual" frequency of 0; use "current" then.
        let current = readInt(`${base}/gt_act_freq_mhz`) || readInt(`${base}/gt_cur_freq_mhz`);
        let maximum = readInt(`${base}/gt_max_freq_mhz`) || readInt(`${base}/gt_RP0_freq_mhz`);
        if (current === null) { // Intel xe driver
            current = readInt(`${device}/tile0/gt0/freq0/act_freq`) ??
                readInt(`${device}/tile0/gt0/freq0/cur_freq`);
            maximum = readInt(`${device}/tile0/gt0/freq0/max_freq`);
        }
        gpu.freq_mhz = current;
        gpu.max_mhz = maximum;
        for (const hwmon of listDirectory(`${device}/hwmon`)) {
            const temp = readInt(`${device}/hwmon/${hwmon}/temp1_input`);
            if (temp !== null) {
                gpu.temp = temp / 1000;
                break;
            }
        }
        if (gpu.busy !== null || gpu.freq_mhz !== null)
            return gpu;
    }
    return null;
}

export class StatsProvider {
    constructor() {
        this._lastCpu = null;
        this._lastNetwork = null;
        this._lastSample = null;
        this._cache = null;
        this._cacheTime = 0;
        this._cores = [];
        this._disks = null;
        this._processes = new Map();
        this._processTotal = null;
    }

    // Top processes since the previous call (the first call has no CPU data).
    // Samples are shared for a second so several widgets see one measurement.
    processes(options) {
        const now = GLib.get_monotonic_time() / 1000;
        if (now - (this._processSampled ?? -1e9) >= 900) {
            const total = cpuTimes()?.total ?? 0;
            const current = readProcesses();
            this._processElapsed = this._processTotal !== null ? total - this._processTotal : 0;
            this._processPrevious = this._processes;
            this._processes = current;
            this._processTotal = total;
            this._processSampled = now;
        }
        return topProcesses(this._processPrevious || new Map(), this._processes,
            this._processElapsed || 0, options);
    }

    snapshot() {
        const now = GLib.get_monotonic_time() / 1000;
        if (this._cache && now - this._cacheTime < 200)
            return this._cache;

        const cpu = cpuTimes();
        const network = networkCounters();
        let cpuPercent = 0;
        if (cpu && this._lastCpu) {
            const totalDelta = cpu.total - this._lastCpu.total;
            const idleDelta = cpu.idle - this._lastCpu.idle;
            if (totalDelta > 0) {
                cpuPercent = Math.max(0, Math.min(1,
                    (totalDelta - idleDelta) / totalDelta)) * 100;
            }
        }
        let receivedRate = 0;
        let transmittedRate = 0;
        if (this._lastNetwork && this._lastSample !== null) {
            const elapsed = (now - this._lastSample) / 1000;
            if (elapsed > 0) {
                receivedRate = Math.max(0,
                    network.received - this._lastNetwork.received) / elapsed;
                transmittedRate = Math.max(0,
                    network.transmitted - this._lastNetwork.transmitted) / elapsed;
            }
        }
        this._lastCpu = cpu;
        const previousSample = this._lastSample;
        this._lastNetwork = network;
        this._lastSample = now;

        const cores = coreTimes();
        const coreUsage = this._cores.length === cores.length
            ? cores.map((core, index) => usage(this._cores[index], core))
            : cores.map(() => 0);
        this._cores = cores;
        const disks = diskCounters();
        let diskIo = {read_per_second: 0, write_per_second: 0, busy: 0};
        if (this._disks && previousSample !== null) {
            const elapsed = (now - previousSample) / 1000;
            if (elapsed > 0) {
                diskIo = {
                    read_per_second: Math.max(0, disks.readBytes - this._disks.readBytes) / elapsed,
                    write_per_second: Math.max(0, disks.writeBytes - this._disks.writeBytes) / elapsed,
                    busy: Math.max(0, Math.min(1, (disks.busy - this._disks.busy) / (elapsed * 1000))),
                };
            }
        }
        this._disks = disks;

        const release = osRelease();
        this._cache = {
            cpu: {
                percent: Math.round(cpuPercent * 10) / 10,
                cores: GLib.get_num_processors(),
                load: loadAverage(),
            },
            memory: memoryInfo(),
            network: {
                received: network.received,
                transmitted: network.transmitted,
                received_per_second: receivedRate,
                transmitted_per_second: transmittedRate,
            },
            battery: batteryInfo(),
            temperature: temperatureInfo(),
            uptime: uptime(),
            cores: coreUsage,
            disk_io: {...diskIo, disks: disks.disks},
            system: {
                hostname: GLib.get_host_name(),
                os: release.PRETTY_NAME || 'Linux',
                kernel: (readText('/proc/sys/kernel/osrelease') || '').trim(),
            },
        };
        this._cacheTime = now;
        return this._cache;
    }
}