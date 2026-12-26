// Temporary Python/JS parity harness for tests/test_layouts_parity.py.
// Reads one JSON request and writes one JSON response.
import GLib from 'gi://GLib';

import {defaultConfig} from '../gnome-extension/lib/config.js';
import {
    SyncReport, basePath, exportBundle, importBundle, merge, parseBundle, readBundle, sync,
} from '../gnome-extension/lib/layouts.js';

const zoneExists = name => GLib.TimeZone.new_identifier(name) !== null;
const [ok, bytes] = GLib.file_get_contents(ARGV[0]);
if (!ok)
    throw new Error(`could not read ${ARGV[0]}`);
const input = JSON.parse(new TextDecoder().decode(bytes));

function report(value) {
    if (!(value instanceof SyncReport))
        return value;
    return {
        added: value.added,
        removed: value.removed,
        updated: value.updated,
        conflicts: value.conflicts,
        skipped: value.skipped,
        sent: value.sent,
        changed: value.changed,
        lines: value.lines(),
    };
}

function failure(error) {
    return {ok: false, error: error.constructor.name, message: error.message};
}

let result;
try {
    switch (input.op) {
    case 'export':
        result = {ok: true, value: exportBundle(input.config)};
        break;
    case 'parse': {
        const bundle = parseBundle(input.raw, {zoneExists});
        result = {ok: true, value: {appearance: bundle.appearance, widgets: bundle.widgets}};
        break;
    }
    case 'read': {
        const bundle = readBundle(input.path, {zoneExists});
        result = {ok: true, value: {appearance: bundle.appearance, widgets: bundle.widgets}};
        break;
    }
    case 'import': {
        const config = JSON.parse(JSON.stringify(input.config));
        const notes = importBundle(config, input.bundle, {replace: input.replace, zoneExists});
        result = {ok: true, value: {config, notes}};
        break;
    }
    case 'merge': {
        const [config, merged] = merge(input.config, input.remote, input.base,
            input.prefer ?? 'local', {zoneExists});
        result = {ok: true, value: {config, report: report(merged)}};
        break;
    }
    case 'sync': {
        const [config, synced] = sync(input.config, input.directory, {
            prefer: input.prefer ?? 'local',
            dryRun: input.dryRun ?? false,
            configFile: input.configFile ?? null,
            zoneExists,
        });
        let shared = null;
        const path = GLib.build_filenamev([input.directory, 'widgetry-layout.json']);
        if (GLib.file_test(path, GLib.FileTest.EXISTS)) {
            const [sharedOk, sharedBytes] = GLib.file_get_contents(path);
            if (sharedOk)
                shared = JSON.parse(new TextDecoder().decode(sharedBytes));
        }
        result = {ok: true, value: {config, report: report(synced), shared}};
        break;
    }
    case 'basePath':
        result = {ok: true, value: basePath(input.directory, input.configFile ?? null)};
        break;
    case 'empty':
        result = {ok: true, value: defaultConfig()};
        break;
    default:
        result = {ok: false, error: 'Error', message: `unknown op ${input.op}`};
    }
} catch (error) {
    result = failure(error);
}
print(JSON.stringify(result));