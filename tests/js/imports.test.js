// Static import-boundary checks for gnome-extension/ (PARITY_PLAN.md 4.1).

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {assert, assertEqual, describe, it} from './harness.js';

const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const ROOT = GLib.build_filenamev([here, '..', '..', 'gnome-extension']);
const SHELL_ONLY = /gi:\/\/(St|Clutter|Meta|Shell|Gtk|Gdk|Adw)['?]|resource:\/\/\//;
const TOOLKIT = /gi:\/\/(Gtk|Gdk|Adw)['?]/;
const PLAIN_CONSTRUCTORS = new Set(['Set', 'Map', 'WeakMap', 'WeakSet', 'RegExp', 'Error']);

function read(path) {
    const [, bytes] = GLib.file_get_contents(path);
    return new TextDecoder().decode(bytes);
}

function sources(subdirectory) {
    const directory = subdirectory ? `${ROOT}/${subdirectory}` : ROOT;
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

const ALL = [...sources(''), ...sources('lib'), ...sources('shell')];

describe('module layout', () => {
    it('has the expected files', () => {
        assertEqual(sources(''), ['extension.js']);
        assert(sources('lib').includes('lib/config.js') && sources('lib').includes('lib/render.js'));
        assertEqual(sources('shell'), ['shell/calendar.js', 'shell/desktop.js']);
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
});
