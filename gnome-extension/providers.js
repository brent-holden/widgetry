// Asynchronous data providers for the extended widgets (mirrors widgetry/providers.py).
//
// GNOME Shell must never block, so every subprocess and D-Bus call here is
// asynchronous. Commands use an argument vector (never a shell), a timeout,
// and a bounded output size. Each provider returns the best value it has
// immediately and calls onUpdate(type) when fresh data arrives.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {readText} from './stats.js';

export const INTERNET_TARGET = '1.1.1.1';
// dnf-makecache.timer keeps this cache current; an unprivileged dnf5 otherwise
// reads its own, often stale, per-user cache in ~/.cache/libdnf5.
const DNF_SYSTEM_CACHE = '/var/cache/libdnf5';
const LATENCY_WINDOW = 60;
const UPDATE_INTERVAL = 30 * 60;
const MAX_OUTPUT = 1024 * 1024;
const NVIDIA_ARGV = [
    'nvidia-smi',
    '--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu',
    '--format=csv,noheader,nounits',
];

// -- Pure helpers (tested against the Python versions) -----------------------
export function parsePing(stdout) {
    const match = /time=([\d.]+)\s*ms/.exec(stdout || '');
    return match ? Number.parseFloat(match[1]) : null;
}

export function latencySummary(samples) {
    const replies = samples.filter(sample => sample !== null);
    const lost = samples.length - replies.length;
    let jitter = 0;
    if (replies.length > 1) {
        let total = 0;
        for (let index = 1; index < replies.length; index++)
            total += Math.abs(replies[index] - replies[index - 1]);
        jitter = total / (replies.length - 1);
    }
    const average = replies.length ? replies.reduce((sum, value) => sum + value, 0) / replies.length : null;
    const loss = samples.length ? lost / samples.length : 0;
    let quality;
    if (!samples.length)
        quality = 'Measuring';
    else if (average === null || loss >= 0.20)
        quality = replies.length ? 'Poor' : 'Offline';
    else if (loss >= 0.05 || average >= 150 || jitter >= 40)
        quality = 'Poor';
    else if (loss > 0 || average >= 60 || jitter >= 15)
        quality = 'Fair';
    else if (average >= 25 || jitter >= 5)
        quality = 'Good';
    else
        quality = 'Excellent';
    return {
        last: samples.length ? samples[samples.length - 1] : null,
        average, jitter, loss, quality, samples: samples.slice(),
    };
}

export function defaultGateway(text = readText('/proc/net/route')) {
    let best = null;
    for (const line of (text || '').split('\n').slice(1)) {
        const fields = line.trim().split(/\s+/);
        if (fields.length < 8 || fields[1] !== '00000000')
            continue;
        const raw = Number.parseInt(fields[2], 16);
        const metric = Number.parseInt(fields[6], 10);
        if (!raw || !Number.isFinite(metric))
            continue; // device routes (some VPNs) have no router to ping
        const address = [0, 8, 16, 24].map(shift => (raw >>> shift) & 0xff).join('.');
        if (!best || metric < best[0])
            best = [metric, address];
    }
    return best ? best[1] : null;
}

export function parseDnfUpdates(stdout) {
    let data;
    try {
        data = JSON.parse(stdout || '{}');
    } catch (_error) {
        return null;
    }
    const entries = Array.isArray(data) ? data : data && typeof data === 'object' ? data.upgrades || [] : null;
    if (!Array.isArray(entries))
        return null;
    return new Set(entries.filter(entry => entry && entry.name).map(entry => entry.name)).size;
}

export function parseAptUpdates(stdout) {
    return new Set((stdout || '').split('\n')
        .filter(line => line.includes('[upgradable from:'))
        .map(line => line.split('/')[0])).size;
}

export function parsePacmanUpdates(stdout) {
    return new Set((stdout || '').split('\n')
        .filter(line => line.includes('->'))
        .map(line => line.trim().split(/\s+/)[0])).size;
}

// Pending system updates from whichever package manager is installed. Each
// check reads only local caches; a missing tool (status -1) moves on.
export async function systemUpdates(run) {
    const argv = ['dnf5', '--cacheonly'];
    if (GLib.file_test(DNF_SYSTEM_CACHE, GLib.FileTest.IS_DIR))
        argv.push(`--setopt=cachedir=${DNF_SYSTEM_CACHE}`);
    let [status, stdout] = await run([...argv, 'check-update', '--json']);
    if (status !== -1)
        return [status === 0 || status === 100 ? parseDnfUpdates(stdout) : null, 'dnf'];
    [status, stdout] = await run(['apt', 'list', '--upgradable']);
    if (status !== -1)
        return [status === 0 ? parseAptUpdates(stdout) : null, 'apt'];
    [status, stdout] = await run(['pacman', '-Qu']);
    if (status !== -1) {
        // pacman exits 1 with no output when nothing is out of date.
        const ok = status === 0 || (status === 1 && !stdout.trim());
        return [ok ? parsePacmanUpdates(stdout) : null, 'pacman'];
    }
    return [null, null];
}

export function parseFlatpakUpdates(stdout) {
    return new Set((stdout || '').split('\n').map(line => line.trim()).filter(Boolean)).size;
}

export function parseNvidiaSmi(stdout) {
    const line = (stdout || '').trim().split('\n')[0] || '';
    const parts = line.split(',').map(part => part.trim());
    if (parts.length < 5)
        return null;
    const numbers = parts.slice(1, 5).map(Number);
    if (numbers.some(value => !Number.isFinite(value)))
        return null;
    return {
        vendor: 'NVIDIA', driver: 'nvidia', name: parts[0],
        busy: Math.max(0, Math.min(100, numbers[0])) / 100,
        vram_used: numbers[1] * 1024 * 1024, vram_total: numbers[2] * 1024 * 1024,
        temp: numbers[3], freq_mhz: null, max_mhz: null,
    };
}

const STATUS_RANK = {Playing: 0, Paused: 1, Stopped: 2};

export function normalizePlayer(name, props) {
    const metadata = props.Metadata || {};
    let artists = metadata['xesam:artist'] || [];
    if (typeof artists === 'string')
        artists = [artists];
    const art = metadata['mpris:artUrl'] || '';
    let artPath = null;
    if (typeof art === 'string' && art.startsWith('file://')) {
        try {
            artPath = GLib.filename_from_uri(art)[0]; // remote art is never downloaded
        } catch (_error) {
            artPath = null;
        }
    }
    const fallback = name.slice('org.mpris.MediaPlayer2.'.length).split('.')[0];
    return {
        player: props.Identity || fallback.charAt(0).toUpperCase() + fallback.slice(1),
        status: props.PlaybackStatus || 'Stopped',
        title: metadata['xesam:title'] || '',
        artist: artists.join(', '),
        album: metadata['xesam:album'] || '',
        length: Math.max(0, Number(metadata['mpris:length'] || 0)) / 1e6,
        position: Math.max(0, Number(props.Position || 0)) / 1e6,
        artPath,
    };
}

export function pickPlayer(players) {
    const candidates = players.filter(player => player.title);
    if (!candidates.length)
        return null;
    return candidates.reduce((best, player) =>
        (STATUS_RANK[player.status] ?? 3) < (STATUS_RANK[best.status] ?? 3) ? player : best);
}

const UPOWER_KINDS = {
    2: 'Battery', 3: 'UPS', 5: 'Mouse', 6: 'Keyboard', 7: 'PDA', 8: 'Phone',
    9: 'Media player', 10: 'Tablet', 11: 'Computer', 12: 'Controller', 13: 'Pen',
    14: 'Touchpad', 15: 'Modem', 16: 'Network', 17: 'Headset', 18: 'Speakers',
    19: 'Headphones', 20: 'Video', 21: 'Audio device', 22: 'Remote', 23: 'Printer',
    24: 'Scanner', 25: 'Camera', 26: 'Wearable', 27: 'Toy', 28: 'Bluetooth device',
};

export function normalizeDevice(props, includeSystem = false) {
    const kind = Number(props.Type || 0);
    if (kind === 0 || kind === 1 || props.IsPresent === false)
        return null;
    if (props.PowerSupply && !includeSystem)
        return null; // the laptop's own battery belongs to the Battery widget
    const state = Number(props.State || 0);
    const model = String(props.Model || '').trim();
    return {
        name: model || UPOWER_KINDS[kind] || 'Device',
        kind: UPOWER_KINDS[kind] || 'Device',
        percent: Math.max(0, Math.min(100, Number(props.Percentage || 0))),
        charging: state === 1 || state === 5,
        full: state === 4,
    };
}

// -- Async plumbing ------------------------------------------------------------
export function runCommand(argv, timeoutSeconds, cancellable) {
    return new Promise(resolve => {
        if (!GLib.find_program_in_path(argv[0])) {
            resolve([-1, '']);
            return;
        }
        let process;
        try {
            const launcher = new Gio.SubprocessLauncher({
                flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
            });
            launcher.setenv('LC_ALL', 'C', true);
            process = launcher.spawnv(argv);
        } catch (_error) {
            resolve([-1, '']);
            return;
        }
        const timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, timeoutSeconds, () => {
            process.force_exit();
            return GLib.SOURCE_REMOVE;
        });
        process.communicate_utf8_async(null, cancellable, (proc, result) => {
            GLib.source_remove(timer);
            try {
                const [, stdout] = proc.communicate_utf8_finish(result);
                const status = proc.get_if_exited() ? proc.get_exit_status() : -1;
                resolve([status, (stdout || '').slice(0, MAX_OUTPUT)]);
            } catch (_error) {
                resolve([-1, '']);
            }
        });
    });
}

function dbusCall(bus, name, path, iface, method, params, replyType, cancellable) {
    return new Promise((resolve, reject) => {
        bus.call(name, path, iface, method, params,
            replyType ? new GLib.VariantType(replyType) : null,
            Gio.DBusCallFlags.NO_AUTO_START, 1500, cancellable, (connection, result) => {
                try {
                    resolve(connection.call_finish(result).recursiveUnpack());
                } catch (error) {
                    reject(error);
                }
            });
    });
}

// Runs an async producer at most every `interval` seconds per key.
class Throttle {
    constructor() {
        this._values = new Map();
        this._started = new Map();
        this._running = new Set();
    }

    get(key, interval, producer, onDone) {
        const now = GLib.get_monotonic_time() / 1e6;
        if (!this._running.has(key) && now - (this._started.get(key) ?? -1e9) >= interval) {
            this._started.set(key, now);
            this._running.add(key);
            producer().then(value => {
                this._values.set(key, value);
            }).catch(() => {
                this._values.set(key, null);
            }).finally(() => {
                this._running.delete(key);
                onDone();
            });
        }
        return this._values.get(key);
    }
}

export class Providers {
    constructor(onUpdate) {
        this._onUpdate = onUpdate;
        this._cancellable = new Gio.Cancellable();
        this._throttle = new Throttle();
        this._windows = new Map();
        this._players = new Map();
    }

    destroy() {
        this._cancellable.cancel();
        this._onUpdate = null;
    }

    _done(type) {
        return () => this._onUpdate?.(type);
    }

    netperf(widget) {
        const {target, host: custom} = widget.options;
        let host = defaultGateway();
        if (target === 'internet')
            host = INTERNET_TARGET;
        else if (target === 'custom')
            host = custom || null;
        if (!host)
            return {host: null, ...latencySummary([])};
        if (!this._windows.has(host))
            this._windows.set(host, []);
        const window = this._windows.get(host);
        this._throttle.get(`ping:${host}`, Math.max(1, widget.refresh), async () => {
            // The config validates hosts; "--" also stops ping reading them as options.
            const [status, stdout] = await runCommand(
                ['ping', '-c', '1', '-n', '-W', '2', '--', host], 4, this._cancellable);
            window.push(status === 0 ? parsePing(stdout) : null);
            if (window.length > LATENCY_WINDOW)
                window.splice(0, window.length - LATENCY_WINDOW);
            return true;
        }, this._done('netperf'));
        return {host, ...latencySummary(window)};
    }

    updates(widget) {
        const {system, flatpak} = widget.options;
        return this._throttle.get(`updates:${system}:${flatpak}`,
            Math.max(UPDATE_INTERVAL, widget.refresh), async () => {
                const result = {system: null, flatpak: null, checkedAt: GLib.get_real_time() / 1e6};
                if (system) {
                    [result.system, result.systemTool] = await systemUpdates(
                        argv => runCommand(argv, 20, this._cancellable));
                }
                if (flatpak) {
                    let total = 0;
                    let anyOk = false;
                    for (const installation of ['system', 'user']) {
                        const [status, stdout] = await runCommand(
                            ['flatpak', `--${installation}`, 'remotes', '--columns=name'], 20, this._cancellable);
                        if (status !== 0)
                            continue;
                        for (const remote of stdout.split('\n').map(line => line.trim()).filter(Boolean)) {
                            // One remote without a cached summary must not hide the others.
                            const [code, listing] = await runCommand(
                                ['flatpak', `--${installation}`, 'remote-ls', '--updates', '--cached',
                                    '--app', '--columns=application', '--', remote], 20, this._cancellable);
                            if (code === 0) {
                                anyOk = true;
                                total += parseFlatpakUpdates(listing);
                            }
                        }
                    }
                    result.flatpak = anyOk ? total : null;
                }
                return result;
            }, this._done('updates'));
    }

    nowPlaying(widget) {
        return this._throttle.get('mpris', Math.max(1, widget.refresh), async () => {
            const bus = Gio.DBus.session;
            const [names] = await dbusCall(bus, 'org.freedesktop.DBus', '/org/freedesktop/DBus',
                'org.freedesktop.DBus', 'ListNames', null, '(as)', this._cancellable);
            const players = [];
            for (const name of names.filter(item => item.startsWith('org.mpris.MediaPlayer2.'))) {
                try {
                    const [props] = await dbusCall(bus, name, '/org/mpris/MediaPlayer2',
                        'org.freedesktop.DBus.Properties', 'GetAll',
                        new GLib.Variant('(s)', ['org.mpris.MediaPlayer2.Player']), '(a{sv})',
                        this._cancellable);
                    try {
                        const [identity] = await dbusCall(bus, name, '/org/mpris/MediaPlayer2',
                            'org.freedesktop.DBus.Properties', 'Get',
                            new GLib.Variant('(ss)', ['org.mpris.MediaPlayer2', 'Identity']), '(v)',
                            this._cancellable);
                        props.Identity = identity;
                    } catch (_error) {
                        // Identity is optional.
                    }
                    players.push(normalizePlayer(name, props));
                } catch (_error) {
                    // A player can disappear between ListNames and GetAll.
                }
            }
            const player = pickPlayer(players);
            if (player)
                player.fetchedAt = GLib.get_real_time() / 1e6;
            return player;
        }, this._done('now_playing'));
    }

    devices(widget) {
        const include = widget.options.include_system;
        return this._throttle.get(`devices:${include}`, Math.max(10, widget.refresh), async () => {
            const bus = Gio.DBus.system;
            const [paths] = await dbusCall(bus, 'org.freedesktop.UPower', '/org/freedesktop/UPower',
                'org.freedesktop.UPower', 'EnumerateDevices', null, '(ao)', this._cancellable);
            const devices = [];
            for (const path of paths) {
                try {
                    const [props] = await dbusCall(bus, 'org.freedesktop.UPower', path,
                        'org.freedesktop.DBus.Properties', 'GetAll',
                        new GLib.Variant('(s)', ['org.freedesktop.UPower.Device']), '(a{sv})',
                        this._cancellable);
                    const device = normalizeDevice(props, include);
                    if (device)
                        devices.push(device);
                } catch (_error) {
                    // Devices can vanish while being enumerated.
                }
            }
            return devices.sort((a, b) => a.percent - b.percent);
        }, this._done('devices'));
    }

    nvidia() {
        if (!GLib.find_program_in_path('nvidia-smi'))
            return null;
        return this._throttle.get('nvidia', 5, async () => {
            const [status, stdout] = await runCommand(NVIDIA_ARGV, 5, this._cancellable);
            return status === 0 ? parseNvidiaSmi(stdout) : null;
        }, this._done('gpu'));
    }
}