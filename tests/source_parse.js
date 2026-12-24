// Runs lib/sources.js functions for tests/test_sources.py.
//   gjs -m tests/source_parse.js calls.json
// calls.json: [{"fn": "parseFeed", "args": [...], "file": "feed-rss.xml"?}]
// A "file" is read from tests/fixtures/sources and passed as the last argument.

import GLib from 'gi://GLib';

import * as sources from '../gnome-extension/lib/sources.js';

const [, bytes] = GLib.file_get_contents(ARGV[0]);
const calls = JSON.parse(new TextDecoder().decode(bytes));
const here = GLib.path_get_dirname(GLib.path_get_dirname(ARGV[1] ?? 'tests/fixtures/sources/x'));
const results = calls.map(call => {
    const args = [...call.args];
    if (call.fn === 'parseSyncthingConnections') {
        const [, content] = GLib.file_get_contents('tests/fixtures/sources/syncthing-connections.json');
        args.unshift(new TextDecoder().decode(content));
    } else if (call.file) {
        const [, content] = GLib.file_get_contents(`tests/fixtures/sources/${call.file}`);
        args.push(new TextDecoder().decode(content));
    }
    const value = sources[call.fn](...args);
    return value === undefined ? null : value;
});
void here;
print(JSON.stringify(results));
