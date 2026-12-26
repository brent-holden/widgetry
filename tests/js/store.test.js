// lib/store.js against real files (PARITY_PLAN.md 5.3). Nothing mocks GIO
// writes; outside writers use GLib.file_set_contents (rename) or write in
// place. Every case runs on a disk directory (/var/tmp) and on /tmp.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {defaultConfig} from '../../gnome-extension/lib/config.js';
import {ConfigStore, lockIsStale, ops, serialize, startTime} from '../../gnome-extension/lib/store.js';
import {assert, assertEqual, describe, it} from './harness.js';
import {marker, sleep} from './helpers.js';

async function until(predicate, timeoutMs = 2000) {
    for (let waited = 0; waited < timeoutMs && !predicate(); waited += 10)
        await sleep(10);
    return predicate();
}

const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const ROOTS = ['/var/tmp', '/tmp'];

function read(path) {
    const [, bytes] = GLib.file_get_contents(path);
    return new TextDecoder().decode(bytes);
}

function readJson(path) {
    return JSON.parse(read(path));
}

function exists(path) {
    return GLib.file_test(path, GLib.FileTest.EXISTS);
}

function mode(path) {
    return Gio.File.new_for_path(path).query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null)
        .get_attribute_uint32('unix::mode') & 0o777;
}

function makeTemp(root, prefix) {
    const dir = `${root}/${prefix}-${GLib.uuid_string_random()}`;
    GLib.mkdir_with_parents(dir, 0o700);
    return dir;
}

function remove(path) {
    const file = Gio.File.new_for_path(path);
    const type = file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    if (type === Gio.FileType.DIRECTORY) {
        const children = file.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        let info;
        while ((info = children.next_file(null)) !== null)
            remove(`${path}/${info.get_name()}`);
    }
    file.delete(null);
}

function threeWidgets() {
    const config = defaultConfig();
    config.widgets.forEach((widget, index) => {
        widget.id = ['a', 'b', 'c'][index];
    });
    return config;
}

// Runs `body(dir)` once per filesystem in a fresh directory.
function onBothFilesystems(name, body) {
    for (const root of ROOTS) {
        it(`${name} [${root}]`, async () => {
            const dir = makeTemp(root, 'widgetry-store');
            try {
                await body(dir);
            } finally {
                remove(dir);
            }
        });
    }
}

async function seeded(dir, config = threeWidgets(), options = {}) {
    const path = `${dir}/config.json`;
    GLib.file_set_contents(path, serialize(config));
    const store = new ConfigStore({path, ...options});
    await store.load();
    return {path, store};
}

function titles(path) {
    return readJson(path).widgets.map(widget => widget.title);
}

function externalTitle(path, index, title) {
    const config = readJson(path);
    config.widgets[index].title = title;
    GLib.file_set_contents(path, serialize(config));
}

async function myLock(tool = 'test', overrides = {}) {
    const pid = new Gio.Credentials().get_unix_pid();
    const boot = read('/proc/sys/kernel/random/boot_id').trim();
    return JSON.stringify({pid, boot_id: boot, start_time: startTime(read(`/proc/${pid}/stat`)), tool, ...overrides});
}

const TIME_ATTRIBUTES = 'time::modified,time::modified-usec,time::modified-nsec';

// Runs `write` and then gives the file back its previous mtime, so the GIO
// etag (the mtime only) cannot tell the difference: a same-tick write.
function inSameTick(path, write) {
    const file = Gio.File.new_for_path(path);
    const before = file.query_info(TIME_ATTRIBUTES, Gio.FileQueryInfoFlags.NONE, null);
    write();
    file.set_attributes_from_info(before, Gio.FileQueryInfoFlags.NONE, null);
}

function setAge(path, seconds) {
    const file = Gio.File.new_for_path(path);
    const info = new Gio.FileInfo();
    info.set_attribute_uint64('time::modified', Math.floor(GLib.get_real_time() / 1e6 - seconds));
    file.set_attributes_from_info(info, Gio.FileQueryInfoFlags.NONE, null);
}

describe('store: writes', () => {
    onBothFilesystems('interleaved ops from two stores all land', async dir => {
        const {path, store: first} = await seeded(dir);
        const second = new ConfigStore({path});
        await second.load();
        const flushes = [];
        for (let n = 0; n < 10; n++) {
            first.apply(ops.setField('a', 'title', `A${n}`));
            second.apply(ops.setField('b', 'title', `B${n}`));
            flushes.push(first.flush(), second.flush());
        }
        await Promise.all(flushes);
        await Promise.all([first.flush(), second.flush()]);
        assertEqual(titles(path), ['A9', 'B9', 'Memory']);
        assert(!exists(`${path}.lock`), 'lock left behind');
    });

    onBothFilesystems('a later-tick outside write between read and write is kept', async dir => {
        let injected = false;
        const {path, store} = await seeded(dir, threeWidgets(), {hooks: {beforeWrite: async () => {
            if (injected)
                return;
            injected = true;
            await sleep(20);
            externalTitle(path, 1, 'Outside');
        }}});
        store.apply(ops.setField('a', 'title', 'Mine'));
        await store.flush();
        assertEqual(titles(path), ['Mine', 'Outside', 'Memory']);
        assert(store.stats.stamp_retries >= 1, 'expected a retry');
    });

    onBothFilesystems('a same-tick rename write is caught by the inode check', async dir => {
        let injected = false;
        let etags;
        const {path, store} = await seeded(dir, threeWidgets(), {hooks: {beforeWrite: () => {
            if (injected)
                return;
            injected = true;
            const etag = Gio.File.new_for_path(path).query_info('etag::value', 0, null).get_etag();
            inSameTick(path, () => externalTitle(path, 1, 'Outside'));
            etags = [etag, Gio.File.new_for_path(path).query_info('etag::value', 0, null).get_etag()];
        }}});
        store.apply(ops.setField('a', 'title', 'Mine'));
        await store.flush();
        assertEqual(etags[0], etags[1], 'the outside write must keep the etag');
        assertEqual(titles(path), ['Mine', 'Outside', 'Memory']);
    });

    onBothFilesystems('an in-place write of a different size is caught', async dir => {
        let injected = false;
        const {path, store} = await seeded(dir, threeWidgets(), {hooks: {beforeWrite: () => {
            if (injected)
                return;
            injected = true;
            const config = readJson(path);
            config.widgets[2].title = 'Outside, written in place';
            inSameTick(path, () => { // same inode and etag: only the size differs
                const stream = Gio.File.new_for_path(path).open_readwrite(null);
                stream.truncate(0, null);
                stream.get_output_stream().write_all(new TextEncoder().encode(serialize(config)), null);
                stream.close(null);
            });
        }}});
        store.apply(ops.setField('a', 'title', 'Mine'));
        await store.flush();
        assertEqual(titles(path), ['Mine', 'CPU', 'Outside, written in place']);
    });

    onBothFilesystems('first run creates a private directory and file', async dir => {
        const path = `${dir}/nested/widgetry/config.json`;
        const store = new ConfigStore({path});
        await store.load();
        assertEqual(store.config, defaultConfig());
        store.apply(ops.setField('starter-clock', 'title', 'First'));
        await store.flush();
        assertEqual(mode(`${dir}/nested/widgetry`), 0o700);
        assertEqual(mode(path), 0o600);
        assertEqual(readJson(path).widgets[0].title, 'First');
    });

    onBothFilesystems('a symlinked config is written through', async dir => {
        const target = `${dir}/dotfiles-config.json`;
        GLib.file_set_contents(target, serialize(threeWidgets()));
        const path = `${dir}/config.json`;
        Gio.File.new_for_path(path).make_symbolic_link(target, null);
        const store = new ConfigStore({path});
        await store.load();
        store.apply(ops.setField('a', 'title', 'Through'));
        await store.flush();
        const link = Gio.File.new_for_path(path).query_info('standard::is-symlink',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        assert(link.get_is_symlink(), 'the link was replaced');
        assertEqual(readJson(target).widgets[0].title, 'Through');
    });

    onBothFilesystems('an invalid or newer file makes the store read-only', async dir => {
        const path = `${dir}/config.json`;
        for (const text of ['{"schema_version": 1, "widgets": [{"id": "../x", "type": "clock"}]}',
            '{"schema_version": 2, "widgets": []}', 'not json']) {
            GLib.file_set_contents(path, text);
            const statuses = [];
            const store = new ConfigStore({path, onStatus: status => statuses.push(status.kind)});
            await store.load();
            assert(store.readOnly, text);
            assertEqual(store.apply(ops.setAppearance('theme', 'dark')), false);
            await store.flush();
            assertEqual(read(path), text);
            assert(statuses.includes('readonly'), text);
        }
    });

    onBothFilesystems('ops on a widget removed elsewhere are dropped and reported', async dir => {
        const statuses = [];
        let injected = false;
        const {path, store} = await seeded(dir, threeWidgets(), {
            onStatus: status => statuses.push(status.kind),
            hooks: {beforeWrite: () => {
                if (injected)
                    return;
                injected = true;
                const config = readJson(path);
                config.widgets = config.widgets.filter(widget => widget.id !== 'b');
                GLib.file_set_contents(path, serialize(config));
            }},
        });
        store.apply(ops.setField('b', 'title', 'Gone'));
        store.apply(ops.setField('a', 'title', 'Kept'));
        await store.flush();
        assertEqual(titles(path), ['Kept', 'Memory']);
        assert(statuses.includes('dropped'));
    });
});

describe('store: lock', () => {
    onBothFilesystems('a live lock (a running child) makes the store wait', async dir => {
        const {path, store} = await seeded(dir);
        const seconds = marker();
        const child = Gio.Subprocess.new(['sleep', seconds], Gio.SubprocessFlags.NONE);
        const pid = Number(child.get_identifier());
        await sleep(50);
        GLib.file_set_contents(`${path}.lock`, await myLock('child', {pid, start_time: startTime(read(`/proc/${pid}/stat`))}));
        store.apply(ops.setField('a', 'title', 'Waited'));
        const done = store.flush();
        await sleep(300);
        assertEqual(titles(path)[0], 'Clock', 'wrote through a live lock');
        child.force_exit();
        await new Promise(resolve => child.wait_async(null, () => resolve()));
        await done;
        assertEqual(titles(path)[0], 'Waited');
        assert(store.stats.lock_waits > 0);
    });

    onBothFilesystems('dead, other-boot, reused-pid and old unreadable locks are broken', async dir => {
        const {path, store} = await seeded(dir);
        const locks = [
            await myLock('dead', {pid: 2 ** 22 + 7}),
            await myLock('boot', {boot_id: 'another-boot'}),
            await myLock('reused', {start_time: '1'}),
            '',
        ];
        for (const [index, text] of locks.entries()) {
            GLib.file_set_contents(`${path}.lock`, text);
            if (text === '')
                setAge(`${path}.lock`, 120);
            store.apply(ops.setField('a', 'title', `T${index}`));
            await store.flush();
            assertEqual(titles(path)[0], `T${index}`, text || 'empty');
            assert(!exists(`${path}.lock`));
        }
        const leftovers = [];
        const children = Gio.File.new_for_path(dir).enumerate_children('standard::name', 0, null);
        let info;
        while ((info = children.next_file(null)) !== null)
            leftovers.push(info.get_name());
        assertEqual(leftovers.sort(), ['config.json']);
    });

    onBothFilesystems('a fresh unreadable lock is waited for', async dir => {
        const {path, store} = await seeded(dir);
        GLib.file_set_contents(`${path}.lock`, '');
        store.apply(ops.setField('a', 'title', 'Later'));
        const done = store.flush();
        await sleep(300);
        assertEqual(titles(path)[0], 'Clock');
        GLib.unlink(`${path}.lock`);
        await done;
        assertEqual(titles(path)[0], 'Later');
    });

    onBothFilesystems('a lock timeout keeps the ops queued until the lock goes', async dir => {
        const statuses = [];
        const {path, store} = await seeded(dir, threeWidgets(), {
            lockPatienceMs: 200, onStatus: status => statuses.push(status.kind),
        });
        GLib.file_set_contents(`${path}.lock`, await myLock('other-window'));
        store.apply(ops.setField('a', 'title', 'Queued'));
        const done = store.flush();
        await sleep(500);
        assert(statuses.includes('waiting'), statuses.join());
        assertEqual(store.pending, 1);
        GLib.unlink(`${path}.lock`);
        await done;
        assertEqual(titles(path)[0], 'Queued');
    });

    onBothFilesystems('two breakers of one stale lock leave exactly one owner', async dir => {
        const path = `${dir}/config.json`;
        GLib.file_set_contents(path, serialize(threeWidgets()));
        GLib.file_set_contents(`${path}.lock`, await myLock('dead', {pid: 2 ** 22 + 9}));
        let firstLocked;
        const firstHasLock = new Promise(resolve => {
            firstLocked = resolve;
        });
        let releaseFirst;
        const firstMayWrite = new Promise(resolve => {
            releaseFirst = resolve;
        });
        let secondBroke = false;
        const first = new ConfigStore({path, hooks: {
            afterLock: () => firstLocked(),
            beforeWrite: () => firstMayWrite,
        }});
        const second = new ConfigStore({path, hooks: {
            // The second breaker judged the old lock stale, then is delayed
            // until the first breaker already holds a new lock.
            beforeBreak: async () => {
                if (!secondBroke) {
                    secondBroke = true;
                    await firstHasLock;
                }
            },
        }});
        await Promise.all([first.load(), second.load()]);
        first.apply(ops.setField('a', 'title', 'First'));
        second.apply(ops.setField('b', 'title', 'Second'));
        const one = first.flush();
        await firstHasLock;
        const two = second.flush();
        await sleep(150);
        // The first store's lock survived the late breaker and is still its own.
        const held = JSON.parse(read(`${path}.lock`));
        assertEqual(held.tool, 'prefs');
        assertEqual(titles(path).slice(0, 2), ['Clock', 'CPU']);
        releaseFirst();
        await Promise.all([one, two]);
        assertEqual(titles(path), ['First', 'Second', 'Memory']);
        assert(!exists(`${path}.lock`));
    });

    onBothFilesystems('withLock holds one lock across an apply and blocks a second writer', async dir => {
        const path = `${dir}/config.json`;
        GLib.file_set_contents(path, serialize(threeWidgets()));
        const first = new ConfigStore({path, tool: 'first', lockTimeoutMs: 100});
        const second = new ConfigStore({path, tool: 'second', lockTimeoutMs: 100});
        await Promise.all([first.load(), second.load()]);

        let blocked = null;
        await first.withLock(async () => {
            first.apply(ops.setField('a', 'title', 'Held'));
            await first.flush({retry: false});
            assert(exists(`${path}.lock`), 'the held lock is not on disk');
            try {
                await second.withLock(() => {});
            } catch (error) {
                blocked = error;
            }
        });
        assertEqual(blocked?.name, 'ConfigBusy');
        assertEqual(titles(path)[0], 'Held');
        assert(!exists(`${path}.lock`), 'withLock did not release its lock');

        // The second writer was only blocked, and now applies on top of the
        // first writer's result rather than overwriting it.
        await second.withLock(async () => {
            second.apply(ops.setField('b', 'title', 'After'));
            await second.flush({retry: false});
        });
        assertEqual(titles(path).slice(0, 2), ['Held', 'After']);
        assert(!exists(`${path}.lock`));
    });
});

describe('store: lock vectors (shared with the retired Python model)', () => {
    it('agrees on every vector', async () => {
        const data = JSON.parse(read(`${here}/../fixtures/lock_vectors.json`));
        const root = makeTemp('/tmp', 'widgetry-proc');
        try {
            GLib.mkdir_with_parents(`${root}/sys/kernel/random`, 0o700);
            GLib.file_set_contents(`${root}/sys/kernel/random/boot_id`, `${data.boot_id}\n`);
            for (const [pid, stat] of Object.entries(data.proc)) {
                GLib.mkdir_with_parents(`${root}/${pid}`, 0o700);
                GLib.file_set_contents(`${root}/${pid}/stat`, stat);
            }
            for (const vector of data.vectors) {
                const stale = await lockIsStale(vector.lock, vector.age, {procRoot: root});
                assertEqual(stale ? 'stale' : 'live', vector.expected, vector.name);
            }
        } finally {
            remove(root);
        }
    });
});

describe('store: drags', () => {
    onBothFilesystems('50 drag moves in 1 s write at most 10 times', async dir => {
        let now = 0;
        const timers = new Map();
        let nextId = 1;
        const timer = {
            now: () => now,
            after: (ms, fn) => {
                timers.set(nextId, {at: now + ms, fn});
                return nextId++;
            },
            cancel: id => timers.delete(id),
        };
        const advance = ms => {
            now += ms;
            for (const [id, entry] of [...timers]) {
                if (entry.at <= now) {
                    timers.delete(id);
                    entry.fn();
                }
            }
        };
        const {path, store} = await seeded(dir, threeWidgets(), {timer});
        for (let n = 1; n <= 50; n++) {
            store.drag('a', {x: n, y: 2 * n, anchor: 'top-left'});
            advance(20);
            await sleep(5);
        }
        advance(200);
        await store.flush();
        const widget = readJson(path).widgets[0];
        assertEqual([widget.x, widget.y, widget.anchor], [50, 100, 'top-left']);
        assert(store.stats.writes <= 10, `${store.stats.writes} writes`);
        assert(store.stats.writes >= 2, 'drags were not written while dragging');
    });
});

const asRoot = new Gio.Credentials().get_unix_user() === 0; // root ignores file modes

function chmod(path, mode) {
    const info = new Gio.FileInfo();
    info.set_attribute_uint32('unix::mode', mode);
    Gio.File.new_for_path(path).set_attributes_from_info(info, Gio.FileQueryInfoFlags.NONE, null);
}

function inode(path) {
    return Gio.File.new_for_path(path).query_info('unix::inode', Gio.FileQueryInfoFlags.NONE, null)
        .get_attribute_uint64('unix::inode');
}

describe('store: close', () => {
    onBothFilesystems('an edit made during the last write is saved on close', async dir => {
        let closing = null;
        const path = `${dir}/config.json`;
        GLib.file_set_contents(path, serialize(threeWidgets()));
        // The user edits while the first write is in flight, then closes.
        const store = new ConfigStore({path, hooks: {beforeWrite: () => {
            if (!closing) {
                store.apply(ops.setField('b', 'title', 'SECOND'));
                closing = store.close();
            }
        }}});
        await store.load();
        store.apply(ops.setField('a', 'title', 'FIRST'));
        await until(() => closing !== null);
        await closing;
        assertEqual(titles(path).slice(0, 2), ['FIRST', 'SECOND']);
        assertEqual(store.pending, 0);
    });

    onBothFilesystems('close waits for another writer holding the lock for 300 ms', async dir => {
        const {path, store} = await seeded(dir);
        GLib.file_set_contents(`${path}.lock`, await myLock('python-cli'));
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
            GLib.unlink(`${path}.lock`);
            return GLib.SOURCE_REMOVE;
        });
        await sleep(50);
        store.apply(ops.setField('c', 'title', 'AFTER LOCK'));
        await store.close();
        assertEqual(titles(path)[2], 'AFTER LOCK');
        assertEqual(store.pending, 0);
    });

    onBothFilesystems('edits that cannot be saved before the deadline are reported', async dir => {
        const statuses = [];
        const {path, store} = await seeded(dir, threeWidgets(),
            {closeDrainMs: 300, onStatus: status => statuses.push(status)});
        GLib.file_set_contents(`${path}.lock`, await myLock('stuck'));
        store.apply(ops.setField('a', 'title', 'Never'));
        const started = GLib.get_monotonic_time();
        // Keep the lock held: a timer that removes it can fire before close()
        // starts waiting on a loaded machine, turning this into a saved edit.
        await store.close();
        assert((GLib.get_monotonic_time() - started) / 1000 < 1500, 'close took too long');
        const lost = statuses.find(status => status.kind === 'lost');
        assert(lost && /1 change\(s\) could not be saved/.test(lost.message), JSON.stringify(statuses));
        assertEqual(titles(path)[0], 'Clock');
        GLib.unlink(`${path}.lock`);
    });
});

describe('store: read-only files and folders', () => {
    onBothFilesystems('a 0500 folder makes the store read-only and keeps its mode', async dir => {
        if (asRoot)
            return;
        const folder = `${dir}/widgetry`;
        GLib.mkdir_with_parents(folder, 0o700);
        const path = `${folder}/config.json`;
        GLib.file_set_contents(path, serialize(threeWidgets()));
        const before = read(path);
        chmod(folder, 0o500);
        try {
            const statuses = [];
            const store = new ConfigStore({path, onStatus: status => statuses.push(status.kind)});
            await store.load();
            assert(store.readOnly, 'not read-only');
            assertEqual(store.readOnlyReason, 'the configuration folder is read-only');
            assertEqual(store.apply(ops.setField('a', 'title', 'X')), false);
            await store.close();
            assertEqual(mode(folder), 0o500);
            assertEqual(read(path), before);
            assert(statuses.includes('readonly'));
        } finally {
            chmod(folder, 0o700);
        }
    });

    onBothFilesystems('a missing config in a 0500 folder is read-only too', async dir => {
        if (asRoot)
            return;
        const folder = `${dir}/widgetry`;
        GLib.mkdir_with_parents(folder, 0o500);
        chmod(folder, 0o500);
        try {
            const store = new ConfigStore({path: `${folder}/config.json`});
            await store.load();
            assert(store.readOnly && store.readOnlyReason === 'the configuration folder is read-only');
            assertEqual(mode(folder), 0o500);
        } finally {
            chmod(folder, 0o700);
        }
    });

    onBothFilesystems('a 0400 file makes the store read-only', async dir => {
        if (asRoot)
            return;
        const path = `${dir}/config.json`;
        GLib.file_set_contents(path, serialize(threeWidgets()));
        chmod(path, 0o400);
        const store = new ConfigStore({path});
        await store.load();
        assert(store.readOnly, 'not read-only');
        assertEqual(store.readOnlyReason, 'the configuration file is read-only');
        assertEqual(store.apply(ops.setField('a', 'title', 'X')), false);
        chmod(path, 0o600);
    });

    onBothFilesystems('a file made read-only after loading turns the store read-only on save', async dir => {
        if (asRoot)
            return;
        const statuses = [];
        let changed = 0;
        const {path, store} = await seeded(dir, threeWidgets(), {
            onStatus: status => statuses.push(status.kind), onChange: () => changed++,
        });
        chmod(path, 0o400);
        const before = read(path);
        store.apply(ops.setField('a', 'title', 'Refused'));
        await store.flush();
        assert(store.readOnly && store.readOnlyReason === 'the configuration file is read-only', store.readOnlyReason);
        assertEqual(store.pending, 0);
        assertEqual(store.config.widgets[0].title, 'Clock'); // the display shows the file again
        assertEqual(read(path), before);
        assert(statuses.includes('readonly') && changed > 0);
        chmod(path, 0o600);
    });
});

describe('store: lock break race', () => {
    onBothFilesystems('a breaker that loses a live lock to a third writer leaves one writer', async dir => {
        const path = `${dir}/config.json`;
        GLib.file_set_contents(path, serialize(threeWidgets()));
        GLib.file_set_contents(`${path}.lock`, await myLock('dead', {pid: 2 ** 22 + 11}));
        const third = await myLock('third-writer');
        let firstLocked;
        const firstHasLock = new Promise(resolve => {
            firstLocked = resolve;
        });
        let interleaved = false;
        // B judged the dead lock stale, then is delayed until A holds a new
        // lock; B moves A's lock aside, and C creates a lock in that gap.
        const second = new ConfigStore({path, hooks: {
            beforeBreak: async () => {
                if (!interleaved)
                    await firstHasLock;
            },
            afterBreakMove: () => {
                if (!interleaved) {
                    interleaved = true;
                    GLib.file_set_contents(`${path}.lock`, third);
                }
            },
        }});
        const first = new ConfigStore({path, hooks: {afterLock: () => firstLocked()}});
        await Promise.all([first.load(), second.load()]);
        second.apply(ops.setField('b', 'title', 'Second'));
        const two = second.flush();
        await sleep(30);
        first.apply(ops.setField('a', 'title', 'First'));
        const one = first.flush();
        await until(() => interleaved, 3000);
        await sleep(300);
        // C holds the lock: neither A (whose lock vanished) nor B may write.
        assertEqual(titles(path).slice(0, 2), ['Clock', 'CPU']);
        assertEqual(read(`${path}.lock`), third);
        assert(first.stats.lock_lost >= 1, 'A did not notice it lost the lock');
        GLib.unlink(`${path}.lock`); // C finishes
        await Promise.all([one, two]);
        await Promise.all([first.flush(), second.flush()]);
        assertEqual(titles(path).slice(0, 2), ['First', 'Second']);
    });
});

describe('store: symlinks', () => {
    onBothFilesystems('a symlinked config is replaced atomically and keeps the link', async dir => {
        GLib.mkdir_with_parents(`${dir}/dot`, 0o700);
        const target = `${dir}/dot/config.json`;
        GLib.file_set_contents(target, serialize(threeWidgets()));
        const path = `${dir}/config.json`;
        Gio.File.new_for_path(path).make_symbolic_link('dot/config.json', null);
        const before = inode(target);
        const store = new ConfigStore({path});
        await store.load();
        store.apply(ops.setField('a', 'title', 'Atomic'));
        await store.flush();
        assert(inode(target) !== before, 'the target was rewritten in place, not replaced');
        assert(Gio.File.new_for_path(path).query_info('standard::is-symlink',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null).get_is_symlink(), 'the link was replaced');
        assertEqual(readJson(target).widgets[0].title, 'Atomic');
        assertEqual(store.lockPath, `${target}.lock`);
    });
});
