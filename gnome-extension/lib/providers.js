// Asynchronous data providers for the extended widgets (mirrors widgetry/providers.py).
//
// GNOME Shell must never block, so every subprocess and D-Bus call here is
// asynchronous. Commands use an argument vector (never a shell), a timeout,
// and a bounded output size, and are killed when the extension is disabled.
// Each provider returns the best value it has immediately and calls
// onUpdate(type) when fresh data arrives.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {isApproved} from './approvals.js';
import {decodeText, isDirectoryAsync, readTextAsync} from './io.js';

export const INTERNET_TARGET = '1.1.1.1';
// dnf-makecache.timer keeps this cache current; an unprivileged dnf5 otherwise
// reads its own, often stale, per-user cache in ~/.cache/libdnf5.
const DNF_SYSTEM_CACHE = '/var/cache/libdnf5';
const LATENCY_WINDOW = 60;
const UPDATE_INTERVAL = 30 * 60;
const MAX_OUTPUT = 1024 * 1024;
const READ_CHUNK = 8192;
const PROGRAM_CACHE_US = 60 * 1e6;
const GATEWAY_SECONDS = 10;
export const CANCELLED = -2;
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

export function defaultGateway(text) {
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
// check reads only local caches; a missing tool (status -1) moves on, and a
// cancelled run (status -2, the extension is being disabled) stops.
// `systemCache` says whether DNF_SYSTEM_CACHE exists.
export async function systemUpdates(run, systemCache = false) {
    const argv = ['dnf5', '--cacheonly'];
    if (systemCache)
        argv.push(`--setopt=cachedir=${DNF_SYSTEM_CACHE}`);
    let [status, stdout] = await run([...argv, 'check-update', '--json']);
    if (status === CANCELLED)
        return [null, null];
    if (status !== -1)
        return [status === 0 || status === 100 ? parseDnfUpdates(stdout) : null, 'dnf'];
    [status, stdout] = await run(['apt', 'list', '--upgradable']);
    if (status === CANCELLED)
        return [null, null];
    if (status !== -1)
        return [status === 0 ? parseAptUpdates(stdout) : null, 'apt'];
    [status, stdout] = await run(['pacman', '-Qu']);
    if (status === CANCELLED)
        return [null, null];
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
        busName: name,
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
const programs = new Map();

// PATH lookups stat() every PATH entry; remember the answer for a minute.
function findProgram(name) {
    const now = GLib.get_monotonic_time();
    const cached = programs.get(name);
    if (cached && now - cached.time < PROGRAM_CACHE_US)
        return cached.path;
    const path = GLib.find_program_in_path(name);
    programs.set(name, {path, time: now});
    return path;
}

function concat(chunks, size) {
    const all = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        all.set(chunk, offset);
        offset += chunk.length;
    }
    return all;
}

// Runs argv (no shell) and resolves [status, stdout]. Status is -1 when the
// program is missing, fails to start or is killed (timeout, output over
// 1 MiB), and -2 (CANCELLED) when `cancellable` is cancelled: nothing is
// spawned after that, and a running child is killed at once. Live processes
// are kept in `registry` (a Set) until they have exited.
export function runCommand(argv, timeoutSeconds, cancellable = null, registry = null) {
    if (cancellable?.is_cancelled())
        return Promise.resolve([CANCELLED, '']);
    if (!findProgram(argv[0]))
        return Promise.resolve([-1, '']);
    let process;
    try {
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
        });
        launcher.setenv('LC_ALL', 'C', true);
        process = launcher.spawnv(argv);
    } catch (_error) {
        return Promise.resolve([-1, '']);
    }
    registry?.add(process);
    return new Promise(resolve => {
        const reading = new Gio.Cancellable();
        const stop = () => {
            process.force_exit();
            reading.cancel();
        };
        let timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, timeoutSeconds, () => {
            timer = 0;
            stop();
            return GLib.SOURCE_REMOVE;
        });
        const cancelId = cancellable ? cancellable.connect(stop) : 0;
        const stdout = process.get_stdout_pipe();
        const chunks = [];
        let size = 0;

        const finish = () => {
            process.wait_async(null, (proc, result) => {
                try {
                    proc.wait_finish(result);
                } catch (_error) {
                    // The exit status below still tells what happened.
                }
                if (timer)
                    GLib.source_remove(timer);
                if (cancelId)
                    cancellable.disconnect(cancelId);
                registry?.delete(process);
                stdout.close_async(GLib.PRIORITY_DEFAULT, null, (stream, closed) => {
                    try {
                        stream.close_finish(closed);
                    } catch (_error) {
                        // Nothing more to read either way.
                    }
                });
                if (cancellable?.is_cancelled()) {
                    resolve([CANCELLED, '']);
                    return;
                }
                const status = proc.get_if_exited() ? proc.get_exit_status() : -1;
                // Decode once: a chunk boundary can split a UTF-8 sequence.
                resolve([status, decodeText(concat(chunks, size))]);
            });
        };

        const readNext = () => {
            stdout.read_bytes_async(READ_CHUNK, GLib.PRIORITY_DEFAULT, reading, (stream, result) => {
                let data;
                try {
                    data = stream.read_bytes_finish(result).toArray();
                } catch (_error) {
                    finish();
                    return;
                }
                if (data.length === 0) {
                    finish();
                    return;
                }
                const room = MAX_OUTPUT - size;
                chunks.push(data.length > room ? data.subarray(0, room) : data);
                size += Math.min(room, data.length);
                if (data.length > room) {
                    stop();
                    finish();
                    return;
                }
                readNext();
            });
        };
        readNext();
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

// Runs an async producer at most every `interval` seconds per key. After
// destroy() nothing new starts and late results are dropped.
export class Throttle {
    constructor() {
        this._values = new Map();
        this._started = new Map();
        this._running = new Set();
        this._destroyed = false;
    }

    destroy() {
        this._destroyed = true;
        this._values.clear();
        this._started.clear();
    }

    // The next get() for `key` fetches again (a manual refresh).
    expire(key) {
        this._started.delete(key);
    }

    get(key, interval, producer, onDone) {
        if (this._destroyed)
            return undefined;
        const now = GLib.get_monotonic_time() / 1e6;
        if (!this._running.has(key) && now - (this._started.get(key) ?? -1e9) >= interval) {
            this._started.set(key, now);
            this._running.add(key);
            producer().then(value => {
                if (!this._destroyed)
                    this._values.set(key, value);
            }).catch(() => {
                if (!this._destroyed)
                    this._values.set(key, null);
            }).finally(() => {
                this._running.delete(key);
                if (!this._destroyed)
                    onDone();
            });
        }
        return this._values.get(key);
    }
}

// `run` and `call` are injectable for tests (runCommand and dbusCall).
export class Providers {
    constructor(onUpdate, {run = runCommand, call = dbusCall} = {}) {
        this._onUpdate = onUpdate;
        this._runner = run;
        this._call = call;
        this._cancellable = new Gio.Cancellable();
        this._processes = new Set();
        this._throttle = new Throttle();
        this._windows = new Map();
        this._commandResults = new Map();
        this._gateway = undefined; // undefined until /proc/net/route was read
    }

    destroy() {
        this._cancellable.cancel();
        for (const process of this._processes)
            process.force_exit();
        this._processes.clear();
        this._throttle.destroy();
        this._windows.clear();
        this._commandResults.clear();
        this._onUpdate = null;
    }

    _done(type) {
        return () => this._onUpdate?.(type);
    }

    // Tests set WIDGETRY_NO_HOST_ACCESS: no ping, package tools, nvidia-smi or
    // system bus (the same switch as widgetry/providers.py).
    _hostAccess() {
        return !GLib.getenv('WIDGETRY_NO_HOST_ACCESS');
    }

    _run(argv, timeout) {
        if (this._cancellable.is_cancelled())
            return Promise.resolve([CANCELLED, '']);
        if (!this._hostAccess())
            return Promise.resolve([-1, '']);
        return this._runner(argv, timeout, this._cancellable, this._processes);
    }

    // Public bounded runner for API-2 plugin command sources.
    run(argv, timeout) {
        return this._run(argv, timeout);
    }

    // The default route, re-read at most every 10 s.
    _defaultGateway() {
        this._throttle.get('gateway', GATEWAY_SECONDS, async () => {
            const gateway = defaultGateway(await readTextAsync('/proc/net/route', this._cancellable));
            const changed = gateway !== this._gateway;
            this._gateway = gateway;
            return changed;
        }, this._done('netperf'));
        return this._gateway;
    }

    netperf(widget) {
        const {target, host: custom} = widget.options;
        let host;
        if (target === 'internet')
            host = INTERNET_TARGET;
        else if (target === 'custom')
            host = custom || null;
        else
            host = this._defaultGateway();
        if (host === undefined) // the route table has not been read yet
            return {host: '', ...latencySummary([])};
        if (!host)
            return {host: null, ...latencySummary([])};
        if (!this._windows.has(host))
            this._windows.set(host, []);
        const window = this._windows.get(host);
        this._throttle.get(`ping:${host}`, Math.max(1, widget.refresh), async () => {
            // The config validates hosts; "--" also stops ping reading them as options.
            const [status, stdout] = await this._run(['ping', '-c', '1', '-n', '-W', '2', '--', host], 4);
            if (status === CANCELLED)
                return false;
            window.push(status === 0 ? parsePing(stdout) : null);
            if (window.length > LATENCY_WINDOW)
                window.splice(0, window.length - LATENCY_WINDOW);
            return true;
        }, this._done('netperf'));
        return {host, ...latencySummary(window)};
    }

    command(widget) {
        const {argv, timeout = 10} = widget.options;
        if (!Array.isArray(argv) || !argv.length || !isApproved(widget.id, argv))
            return {status: 'unapproved', output: ''};
        const key = `command:${widget.id}:${JSON.stringify(argv)}`;
        this._throttle.get(key, Math.max(1, widget.refresh), async () => {
            const [status, stdout] = await this._run(argv, timeout);
            if (status === CANCELLED)
                return false;
            this._commandResults.set(widget.id, {
                status: status === 0 ? 'ok' : 'error', output: stdout, code: status,
            });
            return true;
        }, this._done('command'));
        return this._commandResults.get(widget.id) ?? {status: 'running', output: ''};
    }

    updates(widget) {
        const {system, flatpak} = widget.options;
        return this._throttle.get(`updates:${system}:${flatpak}`,
            Math.max(UPDATE_INTERVAL, widget.refresh), async () => {
                const result = {system: null, flatpak: null, checkedAt: GLib.get_real_time() / 1e6};
                if (system) {
                    const systemCache = await isDirectoryAsync(DNF_SYSTEM_CACHE, this._cancellable);
                    [result.system, result.systemTool] = await systemUpdates(
                        argv => this._run(argv, 20), systemCache);
                }
                if (flatpak)
                    result.flatpak = await this._flatpakUpdates();
                return result;
            }, this._done('updates'));
    }

    async _flatpakUpdates() {
        let total = 0;
        let anyOk = false;
        for (const installation of ['system', 'user']) {
            const [status, stdout] = await this._run(
                ['flatpak', `--${installation}`, 'remotes', '--columns=name'], 20);
            if (status === CANCELLED)
                return null;
            if (status !== 0)
                continue;
            for (const remote of stdout.split('\n').map(line => line.trim()).filter(Boolean)) {
                // One remote without a cached summary must not hide the others.
                const [code, listing] = await this._run(
                    ['flatpak', `--${installation}`, 'remote-ls', '--updates', '--cached',
                        '--app', '--columns=application', '--', remote], 20);
                if (code === CANCELLED)
                    return null;
                if (code === 0) {
                    anyOk = true;
                    total += parseFlatpakUpdates(listing);
                }
            }
        }
        return anyOk ? total : null;
    }

    mpris(busName, method) {
        if (!busName)
            return;
        this._call(
            Gio.DBus.session, busName, '/org/mpris/MediaPlayer2',
            'org.mpris.MediaPlayer2.Player', method, null, null, this._cancellable,
        ).catch(() => {});
    }

    nowPlaying(widget) {
        return this._throttle.get('mpris', Math.max(1, widget.refresh), async () => {
            const bus = Gio.DBus.session;
            const [names] = await this._call(bus, 'org.freedesktop.DBus', '/org/freedesktop/DBus',
                'org.freedesktop.DBus', 'ListNames', null, '(as)', this._cancellable);
            const players = [];
            for (const name of names.filter(item => item.startsWith('org.mpris.MediaPlayer2.'))) {
                try {
                    const [props] = await this._call(bus, name, '/org/mpris/MediaPlayer2',
                        'org.freedesktop.DBus.Properties', 'GetAll',
                        new GLib.Variant('(s)', ['org.mpris.MediaPlayer2.Player']), '(a{sv})',
                        this._cancellable);
                    try {
                        const [identity] = await this._call(bus, name, '/org/mpris/MediaPlayer2',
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
            if (!this._hostAccess())
                return null;
            const bus = Gio.DBus.system;
            const [paths] = await this._call(bus, 'org.freedesktop.UPower', '/org/freedesktop/UPower',
                'org.freedesktop.UPower', 'EnumerateDevices', null, '(ao)', this._cancellable);
            const devices = [];
            for (const path of paths) {
                try {
                    const [props] = await this._call(bus, 'org.freedesktop.UPower', path,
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
        if (!this._hostAccess() || !findProgram('nvidia-smi'))
            return null;
        return this._throttle.get('nvidia', 5, async () => {
            const [status, stdout] = await this._run(NVIDIA_ARGV, 5);
            return status === 0 ? parseNvidiaSmi(stdout) : null;
        }, this._done('gpu'));
    }
}
