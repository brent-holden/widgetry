// Extension identity and shipping checks (replaces version.test.js and the
// useful parts of test_metadata.py, test_packaging.py and test_ego_listing.py).
//
// It reads the source tree, so it works before and after the extension-only
// cleanup: the manifest is packaging/extension-files.txt until Phase 3 moves
// it to scripts/extension-files.txt, and version-name is compared with
// lib/version.js rather than a hard-coded release.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {VERSION} from '../../gnome-extension/lib/version.js';
import {USER_AGENT} from '../../gnome-extension/lib/weather.js';
import {assert, assertEqual, describe, it} from './harness.js';

const UUID = 'widgetry@brent-holden.github.io';
const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const ROOT = Gio.File.new_for_path(GLib.build_filenamev([here, '..', '..'])).get_path();
const EXTENSION = `${ROOT}/gnome-extension`;
const MANIFEST = GLib.file_test(`${ROOT}/packaging/extension-files.txt`, GLib.FileTest.EXISTS)
    ? `${ROOT}/packaging/extension-files.txt`
    : `${ROOT}/scripts/extension-files.txt`;

// The CLI/Python/layout helpers go away with the rest of the non-extension
// code. While they are still part of the extension they must be listed like
// any other file; once removed, the manifest must not resurrect them.
const RETIRED_LIBS = ['lib/conky.js', 'lib/layouts.js', 'lib/python.js'];

const DISCLOSURES = [
    // Weather/location, connectivity probe, package caches, approved commands.
    'Open-Meteo', 'coordinates', '4 decimals', '15 minutes',
    'ping', '1.1.1.1', 'package caches', 'Approved commands',
    'HMAC', '1 MiB', 'no shell', 'Clipboard', '0600',
    'credentials.json', '$XDG_RUNTIME_DIR', 'IMAP',
    // Fixed third parties named by the code review (not just "user configured").
    'Yahoo Finance', 'ESPN', 'wheretheiss.at', 'NOAA', 'MBTA', 'TfL',
    'Transitous', 'Ship24', 'Fedora Magazine', 'RainViewer', 'NASA GIBS',
];

function read(path) {
    const [ok, bytes] = GLib.file_get_contents(path);
    assert(ok, `could not read ${path}`);
    return new TextDecoder().decode(bytes);
}

function listFiles(directory, prefix = '') {
    const files = [];
    const enumerator = Gio.File.new_for_path(directory).enumerate_children(
        'standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
    let info;
    while ((info = enumerator.next_file(null)) !== null) {
        const name = info.get_name();
        const relative = prefix ? `${prefix}/${name}` : name;
        const type = info.get_file_type();
        if (type === Gio.FileType.DIRECTORY)
            files.push(...listFiles(`${directory}/${name}`, relative));
        else if (type === Gio.FileType.REGULAR)
            files.push(relative);
    }
    enumerator.close(null);
    return files;
}

function manifestEntries() {
    return read(MANIFEST).split('\n')
        .filter(line => line && !line.startsWith('#'));
}

function flat(text) {
    return text.replace(/\s+/g, ' ');
}

const metadata = JSON.parse(read(`${EXTENSION}/metadata.json`));

describe('extension metadata', () => {
    it('declares the extension identity and supported shells', () => {
        assertEqual(metadata.uuid, UUID);
        assertEqual(metadata['shell-version'], ['46', '47', '48', '49', '50', '51']);
        assert(metadata['shell-version'].every(version => typeof version === 'string'),
            'shell-version entries must be strings');
        assert(Number.isInteger(metadata.version), `version is ${metadata.version}`);
    });

    it('has one version source and an extension-only description', () => {
        assert(/^\d+\.\d+\.\d+$/.test(metadata['version-name']),
            `version-name is ${metadata['version-name']}`);
        assertEqual(metadata['version-name'], VERSION);
        assert(metadata.description.includes("Configure it in the extension's Settings"),
            'the description must point at the Settings window');
        assert(!/\b(app|application)\b/i.test(metadata.description),
            'the description must not mention a separate app');
        assert(!('session-modes' in metadata), 'no session-modes');
        assert(!('settings-schema' in metadata), 'no settings-schema');
    });

    it('uses the shared version in the weather User-Agent', () => {
        assertEqual(USER_AGENT, `Widgetry/${VERSION} (GNOME Shell extension)`);
    });

    it('does not hard-code the UUID in extension JavaScript', () => {
        for (const file of listFiles(EXTENSION)) {
            if (!file.endsWith('.js'))
                continue;
            assert(!read(`${EXTENSION}/${file}`).includes(UUID),
                `${file} contains the literal UUID; the Shell supplies it`);
        }
    });
});

describe('extension manifest', () => {
    it('lists exactly the regular files under gnome-extension/', () => {
        const listed = manifestEntries();
        const onDisk = listFiles(EXTENSION);
        assertEqual(listed.slice().sort(), onDisk.slice().sort(), MANIFEST);
        for (const name of RETIRED_LIBS) {
            assert(onDisk.includes(name) || !listed.includes(name),
                `${name} is listed but no longer exists`);
        }
    });
});

describe('EGO listing', () => {
    const listing = flat(read(`${ROOT}/docs/ego-listing.md`));

    it('quotes the current version and exact metadata description', () => {
        assert(listing.includes(`\`version-name\` "${metadata['version-name']}"`),
            `ego-listing.md must say version-name "${metadata['version-name']}"`);
        assert(listing.includes(`\`version\` ${metadata.version}`),
            `ego-listing.md must say version ${metadata.version}`);
        assert(listing.includes(flat(metadata.description)),
            'ego-listing.md must quote the metadata description exactly');
    });

    it('discloses network commands, storage and third parties', () => {
        for (const phrase of DISCLOSURES) {
            assert(listing.toLowerCase().includes(phrase.toLowerCase()),
                `ego-listing.md is missing "${phrase}"`);
        }
    });
});