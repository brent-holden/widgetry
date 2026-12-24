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

import {CONFIG_SCHEMA, MAX_CONFIG_BYTES, defaultConfig, validateConfig} from './config.js';
import {decodeText, ensurePrivateDir} from './io.js';

export const LIB_API = 1;

const STAMP_ATTRIBUTES = 'etag::value,unix::inode,unix::device,standard::size';
const FIRST_WAIT_MS = 25;
const MAX_WAIT_MS = 200;
const SLOW_WAIT_MS = 1000;
const LOCK_PATIENCE_MS = 2000;
const UNREADABLE_LOCK_SECONDS = 30;
const DRAG_FLUSH_MS = 120;
const READ_ATTEMPTS = 3;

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
        timer = GLIB_TIMER, hooks = {}, lockPatienceMs = LOCK_PATIENCE_MS} = {}) {
        this.path = path;
        this.lockPath = `${path}.lock`;
        this._tool = tool;
        this._onChange = onChange;
        this._onStatus = onStatus;
        this._timer = timer;
        this._hooks = hooks;
        this._lockPatienceMs = lockPatienceMs;
        this.config = defaultConfig();
        this.readOnly = false;
        this.readOnlyReason = null;
        this._stamp = null;
        this._text = null;
        this._queue = [];
        this._drags = new Map();
        this._dragTimer = 0;
        this._lastDragFlush = -Infinity;
        this._flushing = null;
        this._again = false;
        this._sleeps = new Set();
        this._destroyed = false;
        this.stats = {lock_waits: 0, conflicts: 0, stamp_retries: 0, writes: 0};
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
    async _read() {
        for (let attempt = 0; attempt < READ_ATTEMPTS; attempt++) {
            const before = await stamp(this.path);
            if (before.key === 'absent')
                return {config: defaultConfig(), text: null, stamp: before};
            if (before.size > MAX_CONFIG_BYTES)
                return {invalid: `the configuration is larger than ${MAX_CONFIG_BYTES} bytes`, stamp: before};
            let bytes;
            try {
                bytes = await readFile(this.path);
            } catch (error) {
                return {invalid: `cannot read the configuration: ${error.message}`, stamp: before};
            }
            const after = await stamp(this.path);
            if (bytes === null || after.key !== before.key)
                continue; // replaced while reading
            const text = decodeText(bytes);
            let raw;
            try {
                raw = JSON.parse(text);
            } catch (error) {
                return {invalid: `the configuration is not valid JSON: ${error.message}`, stamp: after};
            }
            if (Number.isInteger(raw?.schema_version) && raw.schema_version > CONFIG_SCHEMA)
                return {invalid: `the configuration is from a newer Widgetry (schema ${raw.schema_version})`, stamp: after};
            const result = validateConfig(raw, zoneExists);
            if (!result.ok)
                return {invalid: `the configuration is invalid: ${result.error}`, stamp: after};
            return {config: result.config, text, stamp: after};
        }
        return {invalid: 'the configuration keeps changing while it is read', retry: true};
    }

    _adopt(read, external) {
        if (read.invalid) {
            this.readOnly = true;
            this.readOnlyReason = read.invalid;
            this._stamp = read.stamp ?? null;
            this._status('readonly', read.invalid);
        } else {
            this.readOnly = false;
            this.readOnlyReason = null;
            this._stamp = read.stamp;
            this._text = read.text;
            this.config = this._withPending(read.config);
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
        this._adopt(await this._read(), false);
        return this.config;
    }

    // Re-reads after an outside change. Our own last write is recognised by
    // its stamp and ignored.
    async reload() {
        if (this._destroyed)
            return false;
        const current = await stamp(this.path).catch(() => null);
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
    flush() {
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
            this._again = true;
            return this._flushing;
        }
        this._flushing = (async () => {
            do {
                this._again = false;
                await this._flushOnce();
            } while (this._again && this._queue.length && !this.readOnly && !this._destroyed);
        })().catch(error => {
            this._status('error', `could not save: ${error.message}`);
        }).finally(() => {
            this._flushing = null;
        });
        return this._flushing;
    }

    async _acquire() {
        const file = Gio.File.new_for_path(this.lockPath);
        const text = await lockText(this._tool);
        const started = this._timer.now();
        let delay = FIRST_WAIT_MS;
        let warned = false;
        await ensurePrivateDir(GLib.path_get_dirname(this.path));
        for (;;) {
            try {
                const stream = await call(file, 'create_async', 'create_finish',
                    Gio.FileCreateFlags.PRIVATE, GLib.PRIORITY_DEFAULT, null);
                await call(stream, 'write_bytes_async', 'write_bytes_finish', new GLib.Bytes(encode(text)),
                    GLib.PRIORITY_DEFAULT, null);
                await call(stream, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null);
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
            this.stats.lock_waits++;
            if (this._destroyed)
                throw new Error('the store was closed while waiting for the lock');
            if (!warned && this._timer.now() - started >= this._lockPatienceMs) {
                warned = true;
                this._status('waiting', 'Waiting for another Widgetry window to save…');
            }
            await this._sleep(warned ? SLOW_WAIT_MS : delay);
            delay = Math.min(delay * 2, MAX_WAIT_MS);
        }
    }

    // Moves a stale lock aside, then deletes it only if it is still the lock
    // we judged stale; another breaker may have replaced it meanwhile.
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

    async _flushOnce() {
        if (!this._queue.length || this.readOnly)
            return;
        let lock;
        try {
            lock = await this._acquire();
        } catch (error) {
            if (!this._destroyed)
                this._status('error', `could not lock the configuration: ${error.message}`);
            return;
        }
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
                if (read.invalid) {
                    this._queue = [];
                    this._adopt(read, true);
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
                    this._status('invalid', `changes were not saved: ${checked.error}`);
                    this._adopt(read, true);
                    return;
                }
                await this._hooks.beforeWrite?.(this);
                const now = await stamp(this.path);
                if (now.key !== read.stamp.key) {
                    this.stats.stamp_retries++;
                    continue; // changed by something that ignores the lock: replay on top of it
                }
                const text = serialize(checked.config);
                let written;
                try {
                    [, written] = await call(Gio.File.new_for_path(this.path), 'replace_contents_bytes_async',
                        'replace_contents_finish', new GLib.Bytes(encode(text)), read.stamp.etag, false,
                        Gio.FileCreateFlags.PRIVATE, null);
                } catch (error) {
                    if (isError(error, Gio.IOErrorEnum.WRONG_ETAG)) {
                        this.stats.stamp_retries++;
                        continue;
                    }
                    throw error;
                }
                this.stats.writes++;
                this._queue.splice(0, ops.length);
                this._text = text;
                // The etag GIO returned is our file's. If the file already has
                // another one, an outside write landed since: keep a stamp that
                // differs, so the next reload picks that write up.
                const after = await stamp(this.path);
                this._stamp = after.etag === written ? after : {etag: written, key: `ours:${written}`, size: 0};
                this.config = this._withPending(checked.config);
                if (external)
                    this._onChange?.(this.config, {external: true});
                return;
            }
            this._status('changing', 'The configuration keeps changing; will retry');
            this._again = false;
            this._sleep(SLOW_WAIT_MS).then(() => {
                if (!this._destroyed)
                    this.flush();
            });
        } finally {
            await this._release(lock);
        }
    }

    // Starts writing anything pending (for a closing window) and stops timers.
    // Resolves when the last write has finished.
    close() {
        const done = this.flush();
        this._destroyed = true;
        for (const entry of this._sleeps) {
            this._timer.cancel(entry.id);
            entry.resolve();
        }
        this._sleeps.clear();
        this._onChange = null;
        return done;
    }
}
