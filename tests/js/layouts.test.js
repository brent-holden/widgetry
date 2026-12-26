// Layout bundles and three-way sync (a port of tests/test_layouts.py).
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {defaultConfig, newWidget} from '../../gnome-extension/lib/config.js';
import {
    FORMAT, LOCAL_OPTIONS, MAX_BUNDLE_BYTES, PLACEMENT, SYNC_FILE, SyncReport,
    basePath, dumps, exportBundle, importBundle, merge, parseBundle, parseBundleText,
    readBundle, sync,
} from '../../gnome-extension/lib/layouts.js';
import {assert, assertEqual, assertThrows, describe, it} from './harness.js';
import {withEnv} from './helpers.js';

const zoneExists = name => GLib.TimeZone.new_identifier(name) !== null;

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function layout(...widgets) {
    const base = defaultConfig();
    return {schema_version: 1, appearance: clone(base.appearance), widgets};
}

function tasks(id = 't1', path = '/home/someone/todo.txt') {
    const widget = newWidget('tasks', {id});
    widget.options.file = path;
    return widget;
}

function bundleOf(config) {
    return parseBundle(JSON.parse(dumps(exportBundle(config))), {zoneExists});
}

function scratch() {
    return GLib.dir_make_tmp('widgetry-layouts-XXXXXX');
}

function remove(path) {
    const file = Gio.File.new_for_path(path);
    if (file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.DIRECTORY) {
        const children = file.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        let info;
        while ((info = children.next_file(null)) !== null)
            remove(`${path}/${info.get_name()}`);
    }
    file.delete(null);
}

describe('layout bundles', () => {
    it('exports blanked local paths and commands', () => {
        const command = newWidget('command', {id: 'c1'});
        command.options.argv = ['/usr/bin/uptime'];
        const bundle = exportBundle(layout(tasks(), command, newWidget('clock', {id: 'k1'})));
        assert(bundle.format === FORMAT && bundle.version === 1);
        const text = JSON.stringify(bundle);
        assert(!text.includes('/home/someone') && !text.includes('uptime'));
        assertEqual(bundle.widgets.map(widget => widget.id), ['t1', 'c1', 'k1']);
        assertEqual(LOCAL_OPTIONS.command, ['argv']);
        assertEqual(PLACEMENT, ['monitor', 'anchor', 'x', 'y']);
    });

    it('rejects foreign, newer and invalid files', async () => {
        await assertThrows(() => parseBundle({format: 'something-else', version: 1}),
            /not a Widgetry layout file/);
        await assertThrows(() => parseBundle({format: FORMAT, version: 2, widgets: []}),
            /layout version 2 is newer/);
        await assertThrows(() => parseBundle({
            format: FORMAT, version: 1, widgets: [{id: 'x', type: 'nope'}],
        }), /unknown widget type/);
        const clock = newWidget('clock', {id: 'same'});
        await assertThrows(() => parseBundle({
            format: FORMAT, version: 1, widgets: [clock, clock],
        }), /widget ids must be unique/);
        await assertThrows(() => parseBundle({format: FORMAT, version: 0}),
            /layout version must be a positive integer/);
        await assertThrows(() => parseBundle({format: FORMAT, version: true}),
            /layout version must be a positive integer/);
        await assertThrows(() => parseBundle({format: FORMAT, version: 1, widgets: {}}),
            /widgets must be a list/);
    });

    it('adds with fresh ids and replace keeps local settings', () => {
        const mine = layout(tasks());
        const notes = importBundle(mine, bundleOf(layout(tasks(), newWidget('clock', {id: 'k1'}))), {zoneExists});
        assertEqual(mine.widgets.length, 3);
        assertEqual(new Set(mine.widgets.map(widget => widget.id)).size, 3);
        assertEqual(mine.widgets[0].options.file, '/home/someone/todo.txt');
        assertEqual(notes.length, 1);
        assert(notes[0].includes('needs a local setting'));

        const replacing = layout(tasks());
        replacing.appearance.scale = 1.5;
        const other = layout(tasks('t1', '/elsewhere/todo.txt'), newWidget('clock', {id: 'k1'}));
        other.appearance.accent = 'yellow';
        importBundle(replacing, bundleOf(other), {replace: true, zoneExists});
        assertEqual(replacing.widgets.map(widget => widget.id), ['t1', 'k1']);
        assertEqual(replacing.widgets[0].options.file, '/home/someone/todo.txt');
        assertEqual([replacing.appearance.accent, replacing.appearance.scale], ['yellow', 1.5]);
    });

    it('respects the widget limit', async () => {
        const mine = layout(...Array.from({length: 39}, (_, index) => newWidget('clock', {id: `k${index}`})));
        await assertThrows(() => importBundle(mine, bundleOf(layout(
            newWidget('cpu', {id: 'a'}), newWidget('cpu', {id: 'b'}))), {zoneExists}),
        /would pass the limit of 40/);
    });

    it('notes a blanked Command after import', () => {
        const command = newWidget('command', {id: 'c1'});
        command.options.argv = ['/usr/bin/uptime'];
        const bundle = parseBundle(exportBundle(layout(command)), {zoneExists});
        const target = layout();
        const notes = importBundle(target, bundle, {zoneExists});
        assertEqual(notes, ['Command (c1) needs a local setting in Widgetry']);
        assertEqual(target.widgets[0].options.argv, []);
    });

    it('rejects non-integer version literals in bundle text', async () => {
        const root = scratch();
        try {
            const path = `${root}/layout.json`;
            for (const literal of ['1.0', '1e0']) {
                const text = `{"format":"widgetry-layout","version":${literal},"widgets":[]}`;
                GLib.file_set_contents(path, text);
                await assertThrows(() => readBundle(path), /positive integer/);
                await assertThrows(() => parseBundleText(text), /positive integer/);
            }
            GLib.file_set_contents(path, '{"format":"widgetry-layout","version":1,"widgets":[]}');
            assertEqual(readBundle(path).widgets, []);
        } finally {
            remove(root);
        }
    });

    it('reads a bundle and rejects oversized or malformed files', async () => {
        const root = scratch();
        try {
            const path = `${root}/layout.json`;
            GLib.file_set_contents(path, dumps(exportBundle(layout(newWidget('clock', {id: 'k1'})))));
            assertEqual(readBundle(path).widgets[0].id, 'k1');
            GLib.file_set_contents(path, '{not json');
            await assertThrows(() => readBundle(path), /not valid JSON/);
            GLib.file_set_contents(path, ' '.repeat(MAX_BUNDLE_BYTES + 1));
            await assertThrows(() => readBundle(path), /too large/);
        } finally {
            remove(root);
        }
    });
});

describe('layout merge', () => {
    it('takes changes from either side and keeps placement local', () => {
        const baseConfig = layout(tasks(), newWidget('clock', {id: 'k1'}), newWidget('cpu', {id: 'u1'}));
        const base = bundleOf(baseConfig);
        const mine = clone(baseConfig);
        const theirs = clone(baseConfig);
        theirs.widgets[1].title = 'Time';
        theirs.widgets[1].x = 999; // placement: ignored
        mine.widgets[2].refresh = 10.0;
        theirs.widgets[0].options.count = 9;
        theirs.widgets.push(newWidget('memory', {id: 'm1'}));
        const [merged, report] = merge(mine, bundleOf(theirs), base, {zoneExists});
        const byId = Object.fromEntries(merged.widgets.map(widget => [widget.id, widget]));
        assertEqual([byId.k1.title, byId.k1.x], ['Time', mine.widgets[1].x]);
        assertEqual(byId.u1.refresh, 10.0);
        assertEqual(byId.t1.options.count, 9);
        assertEqual(byId.t1.options.file, '/home/someone/todo.txt');
        assert('m1' in byId);
        assertEqual(report.added, ['Memory (m1)']);
        assert(!report.conflicts.length);
    });

    it('handles removals and conflicts', () => {
        const baseConfig = layout(newWidget('clock', {id: 'k1'}), newWidget('cpu', {id: 'u1'}));
        const base = bundleOf(baseConfig);
        const mine = clone(baseConfig);
        const theirs = clone(baseConfig);
        theirs.widgets = theirs.widgets.filter(widget => widget.id !== 'u1'); // removed there
        mine.widgets[0].title = 'Mine';
        theirs.widgets[0].title = 'Theirs';
        let [merged, report] = merge(mine, bundleOf(theirs), base, {zoneExists});
        assertEqual(merged.widgets.map(widget => widget.id), ['k1']);
        assertEqual(merged.widgets[0].title, 'Mine');
        assertEqual(report.removed, ['CPU (u1)']);
        assertEqual(report.conflicts, ['Mine (k1)']);
        [merged] = merge(mine, bundleOf(theirs), base, 'remote', {zoneExists});
        assertEqual(merged.widgets[0].title, 'Theirs');
        // Removed here and unchanged there: it stays removed.
        mine.widgets = mine.widgets.filter(widget => widget.id !== 'k1');
        [merged, report] = merge(mine, bundleOf(baseConfig), base, {zoneExists});
        assertEqual(merged.widgets.map(widget => widget.id), ['u1']);
        assert(!report.added.length);
    });

    it('merges appearance changes and keeps scale local', () => {
        const baseConfig = layout(newWidget('clock', {id: 'k1'}));
        baseConfig.appearance.accent = 'blue';
        baseConfig.appearance.scale = 1.0;
        const base = bundleOf(baseConfig);
        const mine = clone(baseConfig);
        const theirs = clone(baseConfig);
        mine.appearance.scale = 1.75;
        theirs.appearance.accent = 'red';
        const [merged, report] = merge(mine, bundleOf(theirs), base, {zoneExists});
        assertEqual(merged.appearance.accent, 'red');
        assertEqual(merged.appearance.scale, 1.75);
        assert(report.updated.includes('Appearance'));
    });
});

describe('layout sync', () => {
    it('round-trips between two computers', async () => {
        const root = scratch();
        try {
            await withEnv('XDG_STATE_HOME', `${root}/state`, () => {
                const shared = `${root}/shared`;
                GLib.mkdir_with_parents(shared, 0o700);
                const first = `${root}/a.json`;
                const second = `${root}/b.json`;
                let a = layout(tasks(), newWidget('clock', {id: 'k1'}));
                let report;
                [a, report] = sync(a, shared, {configFile: first, zoneExists});
                assert(report.sent);
                assert(GLib.file_test(`${shared}/${SYNC_FILE}`, GLib.FileTest.EXISTS));
                const [ok, bytes] = GLib.file_get_contents(`${shared}/${SYNC_FILE}`);
                assert(ok);
                assert(!new TextDecoder().decode(bytes).includes('/home/someone'));
                let b;
                [b, report] = sync(layout(), shared, {configFile: second, zoneExists});
                assertEqual(b.widgets.map(widget => widget.id), ['t1', 'k1']);
                assertEqual(b.widgets[0].options.file, '');
                assert(basePath(shared, first) !== basePath(shared, second));
                b.widgets[1].title = 'Renamed';
                [b] = sync(b, shared, {configFile: second, zoneExists});
                let updated;
                [a, updated] = sync(a, shared, {configFile: first, zoneExists});
                assertEqual(a.widgets[1].title, 'Renamed');
                assertEqual(a.widgets[0].options.file, '/home/someone/todo.txt');
                assertEqual(updated.updated, ['Renamed (k1)']);
                assert(!updated.sent);
                let again;
                [, again] = sync(a, shared, {configFile: first, zoneExists});
                assertEqual(again.lines(), []);
            });
        } finally {
            remove(root);
        }
    });

    it('resolves a symlinked folder like Path.resolve', () => {
        const root = scratch();
        try {
            GLib.mkdir_with_parents(`${root}/real/sub`, 0o700);
            GLib.file_set_contents(`${root}/real/sub/file`, 'x');
            Gio.File.new_for_path(`${root}/link`).make_symbolic_link('real', null);
            assertEqual(basePath(`${root}/link/sub`, `${root}/link/sub/file`),
                basePath(`${root}/real/sub`, `${root}/real/sub/file`));
            // link -> real/sub, so link/../x is real/x, not x.
            Gio.File.new_for_path(`${root}/nested`).make_symbolic_link('real/sub', null);
            assertEqual(basePath(`${root}/nested/../x`), basePath(`${root}/real/x`));
            // ~user comes from the account database, not $HOME.
            assertEqual(basePath('~root'), basePath('/root'));
        } finally {
            remove(root);
        }
    });

    it('reports missing folders and dry runs', async () => {
        const root = scratch();
        try {
            await withEnv('XDG_STATE_HOME', `${root}/state`, async () => {
                const config = layout(newWidget('clock', {id: 'k1'}));
                await assertThrows(() => sync(config, `${root}/missing`, {zoneExists}), /not a folder/);
                const shared = `${root}/shared`;
                GLib.mkdir_with_parents(shared, 0o700);
                const [, report] = sync(config, shared, {dryRun: true, zoneExists});
                assert(report.sent);
                assert(!GLib.file_test(`${shared}/${SYNC_FILE}`, GLib.FileTest.EXISTS));
            });
        } finally {
            remove(root);
        }
    });
});

describe('layout files', () => {
    it('exports, imports and syncs the way the CLI does', async () => {
        const root = scratch();
        try {
            await withEnv('XDG_STATE_HOME', `${root}/state`, async () => {
                const source = defaultConfig();
                const out = `${root}/layout.json`;
                GLib.file_set_contents(out, dumps(exportBundle(source)));
                const target = layout();
                importBundle(target, readBundle(out), {zoneExists});
                assertEqual(target.widgets.length, 3);
                assertEqual(target.widgets.map(widget => widget.type),
                    ['clock', 'cpu', 'memory']);

                const shared = `${root}/shared`;
                GLib.mkdir_with_parents(shared, 0o700);
                const [, dry] = sync(source, shared, {dryRun: true, zoneExists});
                assert(dry.sent);
                assert(!GLib.file_test(`${shared}/${SYNC_FILE}`, GLib.FileTest.EXISTS));
                const [, real] = sync(source, shared, {zoneExists});
                assert(real.sent);
                assert(GLib.file_test(`${shared}/${SYNC_FILE}`, GLib.FileTest.EXISTS));
                await assertThrows(() => sync(source, `${root}/missing`, {zoneExists}), /not a folder/);
            });
        } finally {
            remove(root);
        }
    });
});

describe('layout local options', () => {
    it('blanks every local-only option on export', () => {
        const command = newWidget('command', {id: 'c1'});
        command.options.argv = ['/usr/bin/uptime', '--secret'];
        const backup = newWidget('backup', {id: 'b1'});
        backup.options.file = '/home/someone/backup.tar';
        const photo = newWidget('photo', {id: 'p1'});
        photo.options.directory = '/home/someone/Pictures';
        const bundle = exportBundle(layout(
            command, tasks('t1', '/home/someone/todo.txt'), backup, photo));
        const byId = Object.fromEntries(bundle.widgets.map(widget => [widget.id, widget]));
        assertEqual(byId.c1.options.argv, []);
        assertEqual(byId.t1.options.file, '');
        assertEqual(byId.b1.options.file, '');
        assertEqual(byId.p1.options.directory, '');
        const text = JSON.stringify(bundle);
        assert(!text.includes('/home/someone') && !text.includes('uptime'));
    });

    it('notes every imported widget that needs a local setting', () => {
        const command = newWidget('command', {id: 'c1'});
        command.options.argv = ['/bin/true'];
        const backup = newWidget('backup', {id: 'b1'});
        backup.options.file = '/elsewhere/backup.tar';
        const photo = newWidget('photo', {id: 'p1'});
        photo.options.directory = '/elsewhere/Pictures';
        const bundle = bundleOf(layout(tasks('t1'), command, backup, photo));
        const target = layout();
        const notes = importBundle(target, bundle, {zoneExists});
        assertEqual(notes.length, 4);
        for (const note of notes)
            assert(note.includes('needs a local setting in Widgetry'), note);
        assert(notes.some(note => note.startsWith('Tasks (t1)')));
        assert(notes.some(note => note.startsWith('Command (c1)')));
        assert(notes.some(note => note.startsWith('Backup Status (b1)')));
        assert(notes.some(note => note.startsWith('Photo Frame (p1)')));
    });

    it('keeps target local settings when adding a colliding widget', () => {
        const mine = layout(tasks('t1', '/mine/todo.txt'));
        const source = layout(tasks('t1', '/theirs/todo.txt'));
        const notes = importBundle(mine, bundleOf(source), {zoneExists});
        assertEqual(mine.widgets.length, 2);
        assertEqual(mine.widgets[0].options.file, '/mine/todo.txt');
        const added = mine.widgets[1];
        assert(added.id !== 't1', 'the colliding id was not replaced');
        assertEqual(added.options.file, '');
        assertEqual(notes, [`Tasks (${added.id}) needs a local setting in Widgetry`]);
    });

    it('does not carry local options across a type change on replace', () => {
        const mine = layout(tasks('x', '/mine/todo.txt'));
        const command = newWidget('command', {id: 'x'});
        command.options.argv = ['/bin/true'];
        const notes = importBundle(mine, bundleOf(layout(command)), {replace: true, zoneExists});
        assertEqual(mine.widgets.map(widget => widget.type), ['command']);
        assertEqual(mine.widgets[0].options.argv, []);
        assertEqual(notes, ['Command (x) needs a local setting in Widgetry']);
    });
});

describe('layout version and encoding boundaries', () => {
    it('rejects non-integer and out-of-range version literals', async () => {
        const cases = [
            ['1.0', /positive integer/], ['1e0', /positive integer/],
            ['1.00', /positive integer/], ['1E0', /positive integer/],
            ['-1', /positive integer/], ['0', /positive integer/],
            ['"1"', /positive integer/], ['true', /positive integer/],
            ['null', /positive integer/], ['2', /newer/],
        ];
        for (const [literal, pattern] of cases) {
            const text = `{"format":"widgetry-layout","version":${literal},"widgets":[]}`;
            await assertThrows(() => parseBundleText(text), pattern);
        }
        assertEqual(parseBundleText(
            '{"format":"widgetry-layout","version":1,"widgets":[]}').widgets, []);
        // The raw literal is found wherever the key appears, and the last
        // duplicate wins just as it does in Python's json.loads.
        await assertThrows(() => parseBundleText(
            '{"format":"widgetry-layout","widgets":[],"version":1.0}'), /positive integer/);
        await assertThrows(() => parseBundleText(
            '{"format":"widgetry-layout","version":1,"version":1.0,"widgets":[]}'),
        /positive integer/);
        assertEqual(parseBundleText(
            '{"format":"widgetry-layout","version":1.0,"version":1,"widgets":[]}').widgets, []);
    });

    it('rejects invalid UTF-8 and accepts the exact size limit', async () => {
        const root = scratch();
        try {
            const path = `${root}/layout.json`;
            GLib.file_set_contents(path, Uint8Array.from([0xFF, 0xFE, 0x7B, 0x7D]));
            await assertThrows(() => readBundle(path), /not valid JSON/);
            const valid = '{"format":"widgetry-layout","version":1,"widgets":[]}';
            const padding = MAX_BUNDLE_BYTES - valid.length;
            GLib.file_set_contents(path, valid + ' '.repeat(padding));
            assertEqual(readBundle(path).widgets, []);
            GLib.file_set_contents(path, valid + ' '.repeat(padding + 1));
            await assertThrows(() => readBundle(path), /too large/);
        } finally {
            remove(root);
        }
    });
});

describe('layout merge edge cases', () => {
    it('unions non-conflicting field changes without a conflict', () => {
        const baseConfig = layout(newWidget('clock', {id: 'k1'}));
        const base = bundleOf(baseConfig);
        const mine = clone(baseConfig);
        const theirs = clone(baseConfig);
        mine.widgets[0].title = 'Mine';
        theirs.widgets[0].refresh = 10;
        const [merged, report] = merge(mine, bundleOf(theirs), base, {zoneExists});
        assertEqual(merged.widgets[0].title, 'Mine');
        assertEqual(merged.widgets[0].refresh, 10);
        assertEqual(report.conflicts, []);
        assertEqual(report.updated, ['Mine (k1)']);
    });

    it('treats identical changes on both sides as no change', () => {
        const baseConfig = layout(newWidget('clock', {id: 'k1'}));
        const base = bundleOf(baseConfig);
        const mine = clone(baseConfig);
        const theirs = clone(baseConfig);
        mine.widgets[0].title = 'Same';
        theirs.widgets[0].title = 'Same';
        const [merged, report] = merge(mine, bundleOf(theirs), base, {zoneExists});
        assertEqual(merged.widgets[0].title, 'Same');
        assertEqual(report.updated, []);
        assertEqual(report.conflicts, []);
    });

    it('keeps a local edit when the remote removed the widget', () => {
        const baseConfig = layout(newWidget('clock', {id: 'k1'}), newWidget('cpu', {id: 'u1'}));
        const base = bundleOf(baseConfig);
        const mine = clone(baseConfig);
        const theirs = clone(baseConfig);
        theirs.widgets = theirs.widgets.filter(widget => widget.id !== 'u1');
        mine.widgets[1].refresh = 10;
        const [merged, report] = merge(mine, bundleOf(theirs), base, {zoneExists});
        assertEqual(merged.widgets.map(widget => widget.id), ['k1', 'u1']);
        assertEqual(merged.widgets[1].refresh, 10);
        assertEqual(report.removed, []);
        assertEqual(report.conflicts, []);
    });

    it('re-adds a widget removed here but changed there', () => {
        const baseConfig = layout(newWidget('clock', {id: 'k1'}), newWidget('cpu', {id: 'u1'}));
        const base = bundleOf(baseConfig);
        const mine = clone(baseConfig);
        const theirs = clone(baseConfig);
        mine.widgets = mine.widgets.filter(widget => widget.id !== 'u1');
        theirs.widgets[1].refresh = 10;
        const [merged, report] = merge(mine, bundleOf(theirs), base, {zoneExists});
        assertEqual(merged.widgets.map(widget => widget.id), ['k1', 'u1']);
        assertEqual(merged.widgets[1].refresh, 10);
        assertEqual(report.added, ['CPU (u1)']);
    });

    it('reports a conflict when both sides add the same id differently', () => {
        const mine = layout(newWidget('clock', {id: 'x', title: 'Mine'}));
        const theirs = layout(newWidget('clock', {id: 'x', title: 'Theirs'}));
        let [merged, report] = merge(mine, bundleOf(theirs), null, {zoneExists});
        assertEqual(merged.widgets[0].title, 'Mine');
        assertEqual(report.conflicts, ['Mine (x)']);
        assertEqual(report.updated, []);
        [merged, report] = merge(mine, bundleOf(theirs), null, 'remote', {zoneExists});
        assertEqual(merged.widgets[0].title, 'Theirs');
        assertEqual(report.conflicts, ['Theirs (x)']);
        assertEqual(report.updated, ['Theirs (x)']);
    });

    it('keeps the local widget when an id is reused for another type', () => {
        const baseConfig = layout(newWidget('clock', {id: 'x'}));
        const base = bundleOf(baseConfig);
        const mine = clone(baseConfig);
        mine.widgets[0].title = 'Mine';
        const command = newWidget('command', {id: 'x'});
        command.options.argv = ['/bin/true'];
        const [merged, report] = merge(mine, bundleOf(layout(command)), base, {zoneExists});
        assertEqual(merged.widgets.length, 1);
        assertEqual(merged.widgets[0].type, 'clock');
        assertEqual(merged.widgets[0].title, 'Mine');
        assertEqual(report.conflicts, []);
    });

    it('skips remote additions over the widget limit', () => {
        const mine = layout(...Array.from({length: 40}, (_, index) =>
            newWidget('clock', {id: `k${index}`})));
        const theirs = layout(newWidget('memory', {id: 'm1'}));
        const [merged, report] = merge(mine, bundleOf(theirs), null, {zoneExists});
        assertEqual(merged.widgets.length, 40);
        assert(!merged.widgets.some(widget => widget.id === 'm1'));
        assertEqual(report.skipped, ['Memory (m1)']);
        assertEqual(report.added, []);
    });
});

describe('layout sync paths', () => {
    it('treats an empty sync folder as the current directory', async () => {
        const root = scratch();
        const previous = GLib.get_current_dir();
        try {
            await withEnv('XDG_STATE_HOME', `${root}/state`, async () => {
                GLib.chdir(root);
                try {
                    const [merged, report] = sync(
                        layout(newWidget('clock', {id: 'k1'})), '',
                        {configFile: `${root}/config.json`, zoneExists});
                    assert(report.sent);
                    assert(GLib.file_test(`${root}/${SYNC_FILE}`, GLib.FileTest.EXISTS));
                    assertEqual(merged.widgets.map(widget => widget.id), ['k1']);
                } finally {
                    GLib.chdir(previous);
                }
            });
        } finally {
            remove(root);
        }
    });

    it('resolves relative and empty base paths like Path.resolve', () => {
        const root = scratch();
        const previous = GLib.get_current_dir();
        try {
            GLib.mkdir_with_parents(`${root}/a/b`, 0o700);
            GLib.chdir(root);
            try {
                assertEqual(basePath('a/../b'), basePath(`${root}/b`));
                assertEqual(basePath(''), basePath('.'));
                assertEqual(basePath('.', 'cfg.json'),
                    basePath(root, `${root}/cfg.json`));
                assertEqual(basePath('missing/child'),
                    basePath(`${root}/missing/child`));
            } finally {
                GLib.chdir(previous);
            }
        } finally {
            remove(root);
        }
    });
});

describe('SyncReport', () => {
    it('formats lines', () => {
        const report = new SyncReport();
        assertEqual(report.changed, false);
        report.added.push('Clock (k1)');
        report.sent = true;
        assertEqual(report.lines(), ['Added: Clock (k1)', "Shared this computer's changes"]);
        assertEqual(report.changed, true);
    });

    it('formats every category in order', () => {
        const report = new SyncReport();
        report.added.push('Memory (m1)');
        report.removed.push('CPU (u1)');
        report.updated.push('Clock (k1)');
        report.conflicts.push('Notes (n1)');
        report.skipped.push('Photo (p1)');
        report.sent = true;
        assertEqual(report.lines(), [
            'Added: Memory (m1)',
            'Removed: CPU (u1)',
            'Updated: Clock (k1)',
            'Changed on both sides: Notes (n1)',
            'Skipped (widget limit): Photo (p1)',
            "Shared this computer's changes",
        ]);
    });
});