// VERSION, lib/version.js and the extension manifest must agree: the CLI,
// About dialog, weather identity and layout generator all read one source.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {defaultConfig} from '../../gnome-extension/lib/config.js';
import {
    FORMAT, VERSION as BUNDLE_VERSION, exportBundle,
} from '../../gnome-extension/lib/layouts.js';
import {VERSION} from '../../gnome-extension/lib/version.js';
import {USER_AGENT} from '../../gnome-extension/lib/weather.js';
import {assert, assertEqual, describe, it} from './harness.js';

const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const ROOT = Gio.File.new_for_path(GLib.build_filenamev([here, '..', '..'])).get_path();

function read(path) {
    const [ok, bytes] = GLib.file_get_contents(path);
    assert(ok, `could not read ${path}`);
    return new TextDecoder().decode(bytes);
}

describe('version sources', () => {
    it('shares one version across the extension', () => {
        const version = read(`${ROOT}/VERSION`).trim();
        assert(/^\d+\.\d+\.\d+$/.test(version), `VERSION is ${version}`);
        assertEqual(VERSION, version);
        assertEqual(USER_AGENT, `Widgetry/${version} (GNOME Shell extension)`);
        const bundle = exportBundle(defaultConfig());
        assertEqual(bundle.generator, `Widgetry ${version}`);
        assertEqual(bundle.format, FORMAT);
        assertEqual(bundle.version, BUNDLE_VERSION);
        assertEqual(BUNDLE_VERSION, 1);
    });

    it('ships every shared library in the extension manifest', () => {
        const files = read(`${ROOT}/packaging/extension-files.txt`).split('\n')
            .filter(line => line && !line.startsWith('#'));
        for (const name of ['lib/version.js', 'lib/layouts.js', 'lib/conky.js', 'lib/python.js'])
            assert(files.includes(name), `${name} is missing from extension-files.txt`);
    });
});