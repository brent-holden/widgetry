// Static import-boundary checks for gnome-extension/ (PARITY_PLAN.md 4.1).

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {assert, assertEqual, describe, it} from './harness.js';

const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const ROOT = Gio.File.new_for_path(GLib.build_filenamev([here, '..', '..', 'gnome-extension'])).get_path();
const SHELL_ONLY = /gi:\/\/(St|Clutter|Meta|Shell|Gtk|Gdk|Adw)['?]|resource:\/\/\//;
const TOOLKIT = /gi:\/\/(Gtk|Gdk|Adw)['?]/;
const HOST_PREFS = 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
const ADW_16 = new RegExp('Adw\\.(Spinner|SpinnerPaintable|BottomSheet|ButtonRow|MultiLayoutView|Layout|' +
    'LayoutSlot|InlineViewSwitcher|WrapBox|WrapLayout|Toggle|ToggleGroup|ShortcutsDialog|ShortcutsItem|' +
    'ShortcutsSection|ShortcutLabel|Sidebar|SidebarItem|SidebarSection|ViewSwitcherSidebar)\\b');
const SM_NEWER = new RegExp(['\\.union\\(', '\\.intersection\\(', '\\.difference\\(', '\\.symmetricDifference\\(',
    '\\.isSubsetOf\\(', 'Promise\\.withResolvers', 'Object\\.groupBy', 'Map\\.groupBy', 'Iterator\\.from',
    '\\.values\\(\\)\\.(map|filter|take|drop)\\('].join('|'));
const PLAIN_CONSTRUCTORS = new Set(['Set', 'Map', 'WeakMap', 'WeakSet', 'RegExp', 'Error']);

function read(path) {
    const [, bytes] = GLib.file_get_contents(path);
    return new TextDecoder().decode(bytes);
}

function sources(subdirectory) {
    const directory = subdirectory ? `${ROOT}/${subdirectory}` : ROOT;
    if (!Gio.File.new_for_path(directory).query_exists(null))
        return [];
    const enumerator = Gio.File.new_for_path(directory).enumerate_children(
        'standard::name', Gio.FileQueryInfoFlags.NONE, null);
    const files = [];
    let info;
    while ((info = enumerator.next_file(null)) !== null) {
        if (info.get_name().endsWith('.js'))
            files.push(`${subdirectory ? `${subdirectory}/` : ''}${info.get_name()}`);
    }
    return files.sort();
}

function importsOf(text) {
    return [...text.matchAll(/^\s*import\s[^;]*?from\s+'([^']+)'/gms)].map(match => match[1]);
}

const ALL = [...sources(''), ...sources('lib'), ...sources('shell'), ...sources('prefs')];

describe('module layout', () => {
    it('has the expected files', () => {
        assert(sources('').includes('extension.js'));
        assert(sources('').every(file => ['extension.js', 'prefs.js'].includes(file)), sources('').join());
        assert(sources('lib').includes('lib/config.js') && sources('lib').includes('lib/render.js'));
        assertEqual(sources('shell'), ['shell/calendar.js', 'shell/desktop.js', 'shell/power.js']);
    });

    it('keeps lib/ free of GNOME Shell and toolkit imports', () => {
        for (const file of sources('lib')) {
            for (const specifier of importsOf(read(`${ROOT}/${file}`))) {
                assert(!SHELL_ONLY.test(`${specifier}'`), `${file} imports ${specifier}`);
                assert(!specifier.startsWith('../'), `${file} reaches outside lib/: ${specifier}`);
            }
        }
    });

    it('keeps GTK, GDK and libadwaita out of the Shell side', () => {
        for (const file of [...sources(''), ...sources('shell')]) {
            for (const specifier of importsOf(read(`${ROOT}/${file}`)))
                assert(!TOOLKIT.test(`${specifier}'`), `${file} imports ${specifier}`);
        }
    });

    it('resolves every relative import to a file', () => {
        for (const file of ALL) {
            const base = GLib.path_get_dirname(`${ROOT}/${file}`);
            for (const specifier of importsOf(read(`${ROOT}/${file}`))) {
                if (!specifier.startsWith('.'))
                    continue;
                const target = Gio.File.new_for_path(base).resolve_relative_path(specifier);
                assert(target.query_exists(null), `${file}: ${specifier} does not exist`);
            }
        }
    });

    it('constructs no objects at module scope', () => {
        for (const file of ALL) {
            const lines = read(`${ROOT}/${file}`).split('\n');
            lines.forEach((line, index) => {
                const match = /^(?:export\s+)?(?:const|let|var)\s+\w+\s*=\s*new\s+([\w.]+)/.exec(line);
                assert(!match || PLAIN_CONSTRUCTORS.has(match[1]),
                    `${file}:${index + 1} constructs ${match?.[1]} at import time`);
            });
        }
    });

    it('keeps prefs free of GNOME Shell imports', () => {
        const SHELL = /gi:\/\/(St|Clutter|Meta|Shell)['?]|resource:\/\/\/org\/gnome\/shell\//;
        for (const file of [...sources('prefs'), ...sources('').filter(name => name === 'prefs.js')]) {
            for (const specifier of importsOf(read(`${ROOT}/${file}`))) {
                assert(!SHELL.test(`${specifier}'`), `${file} imports ${specifier}`);
                if (specifier.startsWith('resource:///'))
                    assert(file === 'prefs.js' && specifier === HOST_PREFS, `${file} imports ${specifier}`);
                assert(!specifier.includes('shell/'), `${file} reaches into shell/: ${specifier}`);
            }
        }
    });

    it('uses nothing newer than libadwaita 1.5', () => {
        for (const file of ALL) {
            const match = ADW_16.exec(read(`${ROOT}/${file}`));
            assert(!match, `${file} uses ${match?.[0]} (libadwaita 1.6 or newer)`);
        }
    });

    it('uses nothing newer than SpiderMonkey 115 (gjs 1.80, GNOME 46)', () => {
        for (const file of ALL) {
            const match = SM_NEWER.exec(read(`${ROOT}/${file}`));
            assert(!match, `${file} uses ${match?.[0]}, which gjs 1.80 lacks`);
        }
    });

    it('never lets the extension reach the config writer (N7)', () => {
        const reachable = new Set();
        const visit = file => {
            if (reachable.has(file))
                return;
            reachable.add(file);
            const base = GLib.path_get_dirname(`${ROOT}/${file}`);
            for (const specifier of importsOf(read(`${ROOT}/${file}`))) {
                if (!specifier.startsWith('.'))
                    continue;
                const target = Gio.File.new_for_path(base).resolve_relative_path(specifier).get_path();
                visit(target.slice(ROOT.length + 1));
            }
        };
        visit('extension.js');
        assert(reachable.has('shell/desktop.js'), 'the walk found the desktop');
        for (const file of reachable) {
            assert(file !== 'lib/store.js', 'the extension imports lib/store.js');
            assert(!/config\.json[^\n]*\b(replace_contents|writePrivateAsync)|LatestWriter\([^)]*config/.test(
                read(`${ROOT}/${file}`)), `${file} may write config.json`);
        }
    });
});
