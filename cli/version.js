// The CLI's version. The root VERSION file is the single source of truth.
//
// Layouts supported:
//   checkout:   <root>/cli/cli.js       -> <root>/VERSION
//   installed:  <prefix>/cli/cli.js     -> <prefix>/VERSION
//   flat/zip:   <dir>/cli.js            -> <dir>/VERSION (VERSION beside it)
// The extension's own lib/version.js is deliberately not used: the CLI must
// answer --version on a machine where the extension is not installed.

import GLib from 'gi://GLib';

function readText(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        if (!ok)
            return null;
        return new TextDecoder().decode(bytes).trim();
    } catch (_error) {
        return null;
    }
}

function versionFile() {
    let here;
    try {
        here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
    } catch (_error) {
        return null;
    }
    const candidates = [
        GLib.build_filenamev([here, 'VERSION']),
        GLib.build_filenamev([here, '..', 'VERSION']),
    ];
    for (const candidate of candidates) {
        const text = readText(candidate);
        if (text)
            return text;
    }
    return null;
}

export const VERSION = versionFile() ?? 'unknown';
export const VERSION_STRING = `Widgetry ${VERSION}`;