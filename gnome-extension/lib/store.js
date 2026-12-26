// The configuration writer for prefs and the command line (PARITY_PLAN.md
// 5.3). The extension itself never writes the configuration.
//
// Every edit is an operation, (config) => void, keyed by widget id. A flush
// takes the shared lock file, reads the file afresh, replays the queued
// operations on it, checks that nothing changed the file meanwhile and
// writes it atomically. So edits from the Python editor, the command line,
// another prefs window or a text editor are kept, not overwritten.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    CONFIG_SCHEMA, MAX_CONFIG_BYTES, defaultConfig, emptyConfig, validateConfig,
} from './config.js';
import {decodeText, isDirectoryAsync, makeDirectories} from './io.js';

export const LIB_API = 1;

// Another Widgetry writer held the configuration lock past the caller's
// timeout (the CLI uses this to exit 75/EX_TEMPFAIL).
export class ConfigBusy extends Error {
    constructor(message = 'configuration is busy') {
        super(message);
        this.name = 'ConfigBusy';
    }
}

const STAMP_ATTRIBUTES = 'etag::value,unix::inode,unix::device,standard::size';
const FIRST_WAIT_MS = 25;
const MAX_WAIT_MS = 200;
const SLOW_WAIT_MS = 1000;
const LOCK_PATIENCE_MS = 2000;
const UNREADABLE_LOCK_SECONDS = 30;
const DRAG_FLUSH_MS = 120;
const READ_ATTEMPTS = 3;
// close() keeps saving for at most this long: the prefs host exits 2 s after
// its last window closes.
const CLOSE_DRAIN_MS = 1500;
const MAX_SYMLINKS = 8;

let encoder = null;

function encode(text) {
    encoder ??= new TextEncoder();
    return encoder.encode(text);
}

function isError(error, code) {
    return error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, code);
}

export function defaultConfigPath() {
    const override = GLib.getenv('WIDGETRY_CONFIG');
    if (override && GLib.getenv('WIDGETRY_TEST') === '1')
        return override;
    return GLib.build_filenamev([GLib.get_user_config_dir(), 'widgetry', 'config.json']);
}

export function zoneExists(name) {
    return GLib.TimeZone.new_identifier(name) !== null;
}

export function serialize(config) {
    return `${JSON.stringify(config, null, 2)}\n`;
}

// -- Promise wrappers ----------------------------------------------------------
function call(file, start, finish, ...args) {
    return new Promise((resolve, reject) => {
        file[start](...args, (source, result) => {
            try {
                resolve(source[finish](result));
            } catch (error) {
                reject(error);
            }
        });
    });
}

async function readFile(path) {
    try {
        const [, contents] = await call(Gio.File.new_for_path(path), 'load_contents_async',
            'load_contents_finish', null);
        return contents;
    } catch (error) {
        if (isError(error, Gio.IOErrorEnum.NOT_FOUND))
            return null;
        throw error;
    }
}

async function readText(path) {
    const bytes = await readFile(path).catch(() => null);
    return bytes === null ? null : decodeText(bytes);
}

// {etag, text} identity of the file, or 'absent'. The inode, device and size
// catch a rename-style write in the same mtime tick, which the GIO etag (the
// mtime alone) cannot see (N14).
async function stamp(path) {
    try {
        const info = await call(Gio.File.new_for_path(path), 'query_info_async', 'query_info_finish',
            STAMP_ATTRIBUTES, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null);
        const etag = info.get_etag();
        return {
            etag,
            key: [etag, info.get_attribute_uint64('unix::inode'), info.get_attribute_uint32('unix::device'),
                info.get_size()].join('|'),
            size: info.get_size(),
        };
    } catch (error) {
        if (isError(error, Gio.IOErrorEnum.NOT_FOUND))
            return {etag: null, key: 'absent', size: 0};
        throw error;
    }
}

async function mtimeAge(path) {
    try {
        const info = await call(Gio.File.new_for_path(path), 'query_info_async', 'query_info_finish',
            'time::modified', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null);
        return GLib.get_real_time() / 1e6 - info.get_attribute_uint64('time::modified');
    } catch (_error) {
        return 0;
    }
}

// Whether the current user may write `path` (false if it does not exist).
async function canWrite(path) {
    try {
        const info = await call(Gio.File.new_for_path(path), 'query_info_async', 'query_info_finish',
            'access::can-write', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null);
        return info.get_attribute_boolean('access::can-write');
    } catch (_error) {
        return false;
    }
}

// The file a (possibly symlinked) config path really is, so writes replace
// the target atomically and keep the link (dotfile managers). Every writer
// (also model.py) resolves the same way, so they share one lock file.
export async function resolveLinks(path) {
    let current = path;
    for (let hop = 0; hop < MAX_SYMLINKS; hop++) {
        let target;
        try {
            const info = await call(Gio.File.new_for_path(current), 'query_info_async', 'query_info_finish',
                'standard::is-symlink,standard::symlink-target', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT, null);
            if (!info.get_is_symlink())
                return current;
            target = info.get_symlink_target();
        } catch (_error) {
            return current; // missing: the path itself
        }
        current = GLib.path_is_absolute(target) ? target
            : GLib.build_filenamev([GLib.path_get_dirname(current), target]);
        current = Gio.File.new_for_path(current).get_path(); // normalise ../
    }
    return current;
}

function permissionDenied(error) {
    return isError(error, Gio.IOErrorEnum.PERMISSION_DENIED) || isError(error, Gio.IOErrorEnum.READ_ONLY);
}

// -- Lock file -----------------------------------------------------------------
// Field 22 of /proc/<pid>/stat (start time in clock ticks since boot), or null.
export function startTime(statText) {
    if (!statText)
        return null;
    const close = statText.lastIndexOf(')');
    const fields = statText.slice(close + 2).split(' ');
    return fields[19] ?? null;
}

// Is a lock with this text stale? `procRoot` and `bootId` are injectable for
// the shared test vectors (tests/fixtures/lock_vectors.json).
export async function lockIsStale(text, ageSeconds, {procRoot = '/proc', bootId} = {}) {
    let lock;
    try {
        lock = JSON.parse(text);
    } catch (_error) {
        lock = null;
    }
    if (!lock || !Number.isInteger(lock.pid) || typeof lock.boot_id !== 'string')
        return ageSeconds > UNREADABLE_LOCK_SECONDS; // a writer may be between create and write
    bootId ??= (await readText(`${procRoot}/sys/kernel/random/boot_id`) ?? '').trim();
    if (lock.boot_id !== bootId)
        return true;
    const current = startTime(await readText(`${procRoot}/${lock.pid}/stat`));
    return current === null || String(current) !== String(lock.start_time);
}

async function lockText(tool) {
    const pid = new Gio.Credentials().get_unix_pid();
    const [boot, stat] = await Promise.all([
        readText('/proc/sys/kernel/random/boot_id'), readText(`/proc/${pid}/stat`),
    ]);
    return JSON.stringify({pid, boot_id: (boot ?? '').trim(), start_time: startTime(stat), tool});
}

// -- Operations -----------------------------------------------------------------
// Each returns an operation for ConfigStore.apply. An operation returns false
// when its widget no longer exists (it is then dropped and reported).
function onWidget(id, edit) {
    return config => {
        const widget = config.widgets.find(item => item.id === id);
        if (!widget)
            return false;
        edit(widget, config);
        return true;
    };
}

export const ops = {
    setField: (id, key, value) => onWidget(id, widget => {
        widget[key] = value;
    }),
    setOption: (id, key, value) => onWidget(id, widget => {
        widget.options[key] = value;
    }),
    place: (id, placement) => onWidget(id, widget => Object.assign(widget, placement)),
    addWidget: widget => config => {
        config.widgets.push(JSON.parse(JSON.stringify(widget)));
        return true;
    },
    removeWidget: id => config => {
        const index = config.widgets.findIndex(item => item.id === id);
        if (index < 0)
            return false;
        config.widgets.splice(index, 1);
        return true;
    },
    move: (id, offset) => config => {
        const index = config.widgets.findIndex(item => item.id === id);
        if (index < 0)
            return false;
        const target = Math.max(0, Math.min(config.widgets.length - 1, index + offset));
        const [widget] = config.widgets.splice(index, 1);
        config.widgets.splice(target, 0, widget);
        return true;
    },
    setAppearance: (key, value) => config => {
        config.appearance[key] = value;
        return true;
    },
    // Replaces the widgets, keeping the appearance (like the Python editor).
    applyPreset: widgets => config => {
        config.widgets = JSON.parse(JSON.stringify(widgets));
        return true;
    },
};

const GLIB_TIMER = {
    now: () => GLib.get_monotonic_time() / 1000,
    after: (ms, fn) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        fn();
        return GLib.SOURCE_REMOVE;
    }),
    cancel: id => GLib.source_remove(id),
};

// -- Store ---------------------------------------------------------------------
export class ConfigStore {
    // onChange(config, {external}) runs when the file changed under us.
    // onStatus({kind, message}) reports waiting, read-only, dropped edits and
    // errors. `hooks` lets tests interleave external writers.
    constructor({path = defaultConfigPath(), tool = 'prefs', onChange = null, onStatus = null,
        timer = GLIB_TIMER, hooks = {}, lockPatienceMs = LOCK_PATIENCE_MS, closeDrainMs = CLOSE_DRAIN_MS,
        useStarter = true, lockTimeoutMs = 0} = {}) {
        this.path = path;
        this._file = path; // the resolved target (see resolveLinks)
        this.lockPath = `${path}.lock`;
        this._tool = tool;
        this._onChange = onChange;
        this._onStatus = onStatus;
        this._timer = timer;
        this._hooks = hooks;
        this._lockPatienceMs = lockPatienceMs;
        this._closeDrainMs = closeDrainMs;
        // The CLI starts from an empty layout and waits a bounded time for
        // another writer; prefs keeps the starter layout and waits forever.
        this._useStarter = useStarter;
        this._lockTimeoutMs = lockTimeoutMs;
        this._closing = false;
        this._closed = null;
        this.config = useStarter ? defaultConfig() : emptyConfig();
        this.readOnly = false;
        this.readOnlyReason = null;
        // True only when a valid configuration was read from an existing file.
        this.loadedFromDisk = false;
        // Set only when an existing file could not be loaded at all. A valid
        // config on a read-only file/folder is not a load error: reads still
        // work, only writes are refused.
        this.loadError = null;
        // The last error swallowed by flush() (ConfigBusy for a lock timeout).
        this.lastError = null;
        this._stamp = null;
        this._text = null;
        this._queue = [];
        this._drags = new Map();
        this._dragTimer = 0;
        this._lastDragFlush = -Infinity;
        this._flushing = null;
        this._again = false;
        // Set while withLock() owns the shared lock, so a flush started by
        // apply() inside the callback writes under that lock instead of
        // trying to acquire it again.
        this._heldLock = null;
        this._sleeps = new Set();
        this._destroyed = false;
        this.stats = {lock_waits: 0, conflicts: 0, stamp_retries: 0, writes: 0, lock_lost: 0};
    }

    get pending() {
        return this._queue.length + this._drags.size;
    }

    _status(kind, message) {
        this._onStatus?.({kind, message});
    }

    _sleep(ms) {
        return new Promise(resolve => {
            const entry = {resolve};
            entry.id = this._timer.after(ms, () => {
                this._sleeps.delete(entry);
                resolve();
            });
            this._sleeps.add(entry);
        });
    }

    // Reads the file and returns {config, text, stamp} or {invalid: reason}.
    async _resolve() {
        this._file = await resolveLinks(this.path);
        this.lockPath = `${this._file}.lock`;
    }

    // Why this user cannot write the configuration, or null.
    async _notWritable(exists) {
        const directory = GLib.path_get_dirname(this._file);
        if (exists && !await canWrite(this._file))
            return 'the configuration file is read-only';
        if (await isDirectoryAsync(directory) && !await canWrite(directory))
            return 'the configuration folder is read-only';
        return null;
    }

    async _read() {
        await this._resolve();
        for (let attempt = 0; attempt < READ_ATTEMPTS; attempt++) {
            const before = await stamp(this._file);
            if (before.key === 'absent') {
                return {config: this._useStarter ? defaultConfig() : emptyConfig(), text: null, stamp: before,
                    loadedFromDisk: false, readOnly: await this._notWritable(false)};
            }
            if (before.size > MAX_CONFIG_BYTES)
                return {invalid: `the configuration is larger than ${MAX_CONFIG_BYTES} bytes`, stamp: before,
                    loadedFromDisk: false};
            let bytes;
            try {
                bytes = await readFile(this._file);
            } catch (error) {
                return {invalid: `cannot read the configuration: ${error.message}`, stamp: before,
                    loadedFromDisk: false};
            }
            const after = await stamp(this._file);
            if (bytes === null || after.key !== before.key)
                continue; // replaced while reading
            const text = decodeText(bytes);
            let raw;
            try {
                raw = JSON.parse(text);
            } catch (error) {
                return {invalid: `the configuration is not valid JSON: ${error.message}`, stamp: after,
                    loadedFromDisk: false};
            }
            if (Number.isInteger(raw?.schema_version) && raw.schema_version > CONFIG_SCHEMA)
                return {invalid: `the configuration is from a newer Widgetry (schema ${raw.schema_version})`,
                    stamp: after, loadedFromDisk: false};
            const result = validateConfig(raw, zoneExists);
            if (!result.ok)
                return {invalid: `the configuration is invalid: ${result.error}`, stamp: after,
                    loadedFromDisk: false};
            return {config: result.config, text, stamp: after, loadedFromDisk: true,
                readOnly: await this._notWritable(true)};
        }
        return {invalid: 'the configuration keeps changing while it is read', retry: true,
            loadedFromDisk: false};
    }

    _adopt(read, external) {
        if (read.invalid) {
            this.readOnly = true;
            this.readOnlyReason = read.invalid;
            this.loadError = read.invalid;
            this.loadedFromDisk = false;
            this._stamp = read.stamp ?? null;
            this._status('readonly', read.invalid);
        } else {
            this._stamp = read.stamp;
            this._text = read.text;
            this.loadError = null;
            this.loadedFromDisk = read.loadedFromDisk === true;
            if (read.readOnly) { // valid but not writable: show it, refuse edits
                this._queue = [];
                this._drags.clear();
                this.readOnly = true;
                this.readOnlyReason = read.readOnly;
                this.config = JSON.parse(JSON.stringify(read.config));
                this._status('readonly', read.readOnly);
            } else {
                this.readOnly = false;
                this.readOnlyReason = null;
                this.config = this._withPending(read.config);
            }
        }
        if (external)
            this._onChange?.(this.config, {external: true});
    }

    // The disk config with the queued (unsaved) edits applied, for display.
    _withPending(config) {
        const copy = JSON.parse(JSON.stringify(config));
        for (const op of this._queue)
            op(copy);
        for (const placement of this._drags.values())
            placement(copy);
        return copy;
    }

    // First read. A missing file means the starter layout (written on the first edit).
    async load() {
        this.loadError = null;
        this.loadedFromDisk = false;
        this._adopt(await this._read(), false);
        return this.config;
    }

    // Runs `body` while holding the shared configuration lock, without
    // requiring the config file itself to be writable. The CLI uses this for
    // commands that only read the config but must still serialize with
    // writers (Python wraps them in config_lock too).
    async withLock(body) {
        if (this._heldLock)
            return body();
        await this._resolve();
        const text = await this._acquire();
        this._heldLock = text;
        try {
            return await body();
        } finally {
            this._heldLock = null;
            await this._release(text);
        }
    }

    // Re-reads after an outside change. Our own last write is recognised by
    // its stamp and ignored.
    async reload() {
        if (this._destroyed)
            return false;
        // A write in flight replays the queue itself; reloading meanwhile could
        // show its non-idempotent ops (add, move) twice.
        while (this._flushing)
            await this._flushing;
        await this._resolve();
        const current = await stamp(this._file).catch(() => null);
        if (current && this._stamp && current.key === this._stamp.key && !this.readOnly)
            return false;
        const read = await this._read();
        if (this._destroyed || read.retry)
            return false;
        this._adopt(read, true);
        return true;
    }

    // Queues an operation, applies it to the in-memory config and saves.
    apply(op) {
        if (this.readOnly || this._destroyed)
            return false;
        const preview = JSON.parse(JSON.stringify(this.config));
        if (op(preview) === false)
            return false;
        const checked = validateConfig(preview, zoneExists);
        if (!checked.ok) {
            this._status('invalid', checked.error);
            return false;
        }
        this.config = checked.config;
        this._queue.push(op);
        this.flush();
        return true;
    }

    // A drag position: coalesced per widget and written at most every 120 ms.
    drag(id, placement) {
        if (this.readOnly || this._destroyed)
            return;
        const op = ops.place(id, placement);
        op(this.config);
        this._drags.set(id, op);
        if (this._dragTimer)
            return;
        const wait = Math.max(0, DRAG_FLUSH_MS - (this._timer.now() - this._lastDragFlush));
        this._dragTimer = this._timer.after(wait, () => {
            this._dragTimer = 0;
            this._commitDrags();
        });
    }

    _commitDrags() {
        if (!this._drags.size)
            return;
        this._lastDragFlush = this._timer.now();
        this._queue.push(...this._drags.values());
        this._drags.clear();
        this.flush();
    }

    // Writes everything queued, including a pending drag. Resolves when done.
    // `retry: false` joins a flush already in flight without scheduling
    // another pass; the CLI uses it after apply(), which started the flush.
    flush({retry = true} = {}) {
        if (this._dragTimer) {
            this._timer.cancel(this._dragTimer);
            this._dragTimer = 0;
        }
        if (this._drags.size) {
            this._lastDragFlush = this._timer.now();
            this._queue.push(...this._drags.values());
            this._drags.clear();
        }
        if (this._flushing) {
            if (retry)
                this._again = true;
            return this._flushing;
        }
        this.lastError = null;
        this._flushing = (async () => {
            do {
                this._again = false;
                await this._flushOnce();
            } while (this._again && this._queue.length && !this.readOnly && !this._destroyed);
            // (closing keeps _destroyed false until close() has drained the queue)
        })().catch(error => {
            this.lastError = error;
            this._status('error', `could not save: ${error.message}`);
        }).finally(() => {
            this._flushing = null;
        });
        return this._flushing;
    }

    // Resolves when every flush started so far has finished, without starting
    // another one. Useful after apply(), which already kicks off a flush.
    async idle() {
        while (this._flushing)
            await this._flushing;
    }

    // Past the close deadline: stop waiting and report what is left.
    _drainExpired() {
        return this._closing && this._timer.now() >= this._closeDeadline;
    }

    async _acquire() {
        const file = Gio.File.new_for_path(this.lockPath);
        const text = await lockText(this._tool);
        const started = this._timer.now();
        let delay = FIRST_WAIT_MS;
        let warned = false;
        // Create a missing folder (0700); never change an existing one's mode.
        await makeDirectories(GLib.path_get_dirname(this._file));
        for (;;) {
            try {
                const stream = await call(file, 'create_async', 'create_finish',
                    Gio.FileCreateFlags.PRIVATE, GLib.PRIORITY_DEFAULT, null);
                await call(stream, 'write_bytes_async', 'write_bytes_finish', new GLib.Bytes(encode(text)),
                    GLib.PRIORITY_DEFAULT, null);
                await call(stream, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null);
                // Another breaker may have moved a lock aside at that moment
                // and lost ours putting it back: only a lock still ours counts.
                if (await readText(this.lockPath) !== text) {
                    this.stats.lock_lost++;
                    continue;
                }
                if (warned)
                    this._status('saved', 'Saved');
                await this._hooks.afterLock?.(this);
                return text;
            } catch (error) {
                if (!isError(error, Gio.IOErrorEnum.EXISTS))
                    throw error;
            }
            const held = await readText(this.lockPath);
            if (held !== null && await lockIsStale(held, await mtimeAge(this.lockPath))) {
                await this._hooks.beforeBreak?.(this);
                await this._breakLock(held);
                continue;
            }
            if (this._lockTimeoutMs > 0 && this._timer.now() - started >= this._lockTimeoutMs)
                throw new ConfigBusy();
            this.stats.lock_waits++;
            if (this._destroyed)
                throw new Error('the store was closed while waiting for the lock');
            if (this._drainExpired())
                throw new Error('another Widgetry window kept the configuration locked');
            if (!warned && this._timer.now() - started >= this._lockPatienceMs) {
                warned = true;
                this._status('waiting', 'Waiting for another Widgetry window to save…');
            }
            await this._sleep(warned && !this._closing ? SLOW_WAIT_MS : delay);
            delay = Math.min(delay * 2, MAX_WAIT_MS);
        }
    }

    // Moves a stale lock aside, then deletes it only if it is still the lock
    // we judged stale; another breaker may have replaced it meanwhile. That
    // put-back can race a third writer, which is why _acquire and the write
    // both check that the lock is still theirs.
    async _breakLock(examined) {
        const aside = `${this.lockPath}.stale.${GLib.uuid_string_random()}`;
        const lock = Gio.File.new_for_path(this.lockPath);
        const moved = Gio.File.new_for_path(aside);
        try {
            await call(lock, 'move_async', 'move_finish', moved, Gio.FileCopyFlags.NONE,
                GLib.PRIORITY_DEFAULT, null, null);
        } catch (_error) {
            return; // gone already
        }
        await this._hooks.afterBreakMove?.(this);
        if (await readText(aside) === examined) {
            await call(moved, 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null).catch(() => {});
            return;
        }
        // We took a live lock: put it back unless someone holds the lock again.
        try {
            await call(moved, 'move_async', 'move_finish', lock, Gio.FileCopyFlags.NONE,
                GLib.PRIORITY_DEFAULT, null, null);
        } catch (_error) {
            await call(moved, 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null).catch(() => {});
        }
    }

    async _release(text) {
        if (await readText(this.lockPath) === text) {
            await call(Gio.File.new_for_path(this.lockPath), 'delete_async', 'delete_finish',
                GLib.PRIORITY_DEFAULT, null).catch(() => {});
        }
    }

    // A permission error while saving: the file or folder is read-only.
    // Show the file as it is and refuse edits (the read-only banner).
    async _becomeReadOnly(reason) {
        const read = await this._read();
        this._queue = [];
        this._drags.clear();
        if (read.invalid) {
            this._adopt(read, true);
            return;
        }
        this._adopt({...read, readOnly: read.readOnly ?? reason}, true);
    }

    async _flushOnce() {
        if (!this._queue.length || this.readOnly)
            return;
        await this._resolve();
        const held = this._heldLock;
        let lock;
        if (held) {
            // withLock() owns the lock for the whole callback; apply() inside
            // it must write under that lock, not acquire it a second time.
            lock = held;
        } else {
            try {
                lock = await this._acquire();
            } catch (error) {
                this.lastError = error;
                if (permissionDenied(error))
                    await this._becomeReadOnly('the configuration folder is read-only');
                else if (!this._destroyed && !this._closing)
                    this._status('error', `could not lock the configuration: ${error.message}`);
                else if (this._closing)
                    this._closeError = error.message;
                return;
            }
        }
        let deniedReason = null;
        try {
            for (let attempt = 0; attempt < READ_ATTEMPTS; attempt++) {
                const read = await this._read();
                if (read.retry) {
                    this.stats.stamp_retries++;
                    continue;
                }
                // Someone else wrote since our last read or write.
                const external = Boolean(this._stamp) && read.stamp.key !== this._stamp.key;
                if (external)
                    this.stats.conflicts++;
                if (read.invalid || read.readOnly) {
                    this.lastError = new Error(read.invalid ?? read.readOnly);
                    this._adopt(read, true); // clears the queue for a read-only file
                    this._queue = [];
                    return;
                }
                const ops = this._queue.slice();
                const result = JSON.parse(JSON.stringify(read.config));
                let dropped = 0;
                for (const op of ops) {
                    if (op(result) === false)
                        dropped++;
                }
                if (dropped)
                    this._status('dropped', `${dropped} change(s) to removed widgets were not saved`);
                const checked = validateConfig(result, zoneExists);
                if (!checked.ok) {
                    this._queue.splice(0, ops.length);
                    this.lastError = new Error(checked.error);
                    this._status('invalid', `changes were not saved: ${checked.error}`);
                    this._adopt(read, true);
                    return;
                }
                await this._hooks.beforeWrite?.(this);
                const now = await stamp(this._file);
                if (now.key !== read.stamp.key) {
                    this.stats.stamp_retries++;
                    continue; // changed by something that ignores the lock: replay on top of it
                }
                if (await readText(this.lockPath) !== lock) {
                    this.stats.lock_lost++;
                    if (held) {
                        // The lock we hold was broken/replaced: never write
                        // without it. withLock() will release what is left.
                        this.lastError = new Error('the configuration lock was lost');
                        this._again = false;
                        return;
                    }
                    this._again = true; // lost the lock to a racing breaker: lock again first
                    return;
                }
                const text = serialize(checked.config);
                let written;
                try {
                    [, written] = await call(Gio.File.new_for_path(this._file), 'replace_contents_bytes_async',
                        'replace_contents_finish', new GLib.Bytes(encode(text)), read.stamp.etag, false,
                        Gio.FileCreateFlags.PRIVATE, null);
                } catch (error) {
                    if (isError(error, Gio.IOErrorEnum.WRONG_ETAG)) {
                        this.stats.stamp_retries++;
                        continue;
                    }
                    if (permissionDenied(error)) {
                        this.lastError = error;
                        deniedReason = 'the configuration file is read-only';
                        return;
                    }
                    throw error;
                }
                this.stats.writes++;
                this.loadedFromDisk = true;
                this._queue.splice(0, ops.length);
                this._text = text;
                // The etag GIO returned is our file's. If the file already has
                // another one, an outside write landed since: keep a stamp that
                // differs, so the next reload picks that write up.
                const after = await stamp(this._file);
                this._stamp = after.etag === written ? after : {etag: written, key: `ours:${written}`, size: 0};
                this.config = this._withPending(checked.config);
                if (external)
                    this._onChange?.(this.config, {external: true});
                return;
            }
            this._status('changing', 'The configuration keeps changing; will retry');
            this._again = false;
            if (!this._closing) {
                this._sleep(SLOW_WAIT_MS).then(() => {
                    if (!this._destroyed && !this._closing)
                        this.flush();
                });
            }
        } finally {
            if (!held)
                await this._release(lock);
            if (deniedReason)
                await this._becomeReadOnly(deniedReason);
        }
    }

    // For a closing window: keeps saving until everything queued (including
    // an edit made during a write in flight, and a pending drag) is on disk,
    // waiting for another writer's lock if needed, for at most 1.5 s. Edits
    // that could not be saved are reported (status 'lost'), never dropped
    // silently. Resolves when done.
    close() {
        if (this._closed)
            return this._closed;
        this._closing = true;
        this._closeDeadline = this._timer.now() + this._closeDrainMs;
        const application = Gio.Application.get_default();
        application?.hold();
        this._closed = (async () => {
            for (;;) {
                await this.flush();
                if (!this.pending || this.readOnly)
                    break;
                if (this._drainExpired()) {
                    const message = `${this.pending} change(s) could not be saved before the window closed` +
                        `${this._closeError ? `: ${this._closeError}` : ''}`;
                    this._status('lost', message);
                    console.warn(`Widgetry: ${message}`);
                    break;
                }
                await this._sleep(FIRST_WAIT_MS); // e.g. after "keeps changing"
            }
        })().finally(() => {
            this._destroyed = true;
            for (const entry of this._sleeps) {
                this._timer.cancel(entry.id);
                entry.resolve();
            }
            this._sleeps.clear();
            this._onChange = null;
            application?.release();
        });
        return this._closed;
    }
}
