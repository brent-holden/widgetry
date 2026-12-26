// Helper for the bind-mount regression in extension.test.js (not a test
// file). Runs inside `unshare -rm`, where the target extension directory is
// a real bind mount and therefore cannot be renamed.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {extensionVersion, installBundledExtension} from '../../cli/extension.js';

const root = ARGV[0];
const source = `${root}/bundled`;
const target = `${root}/data/gnome-shell/extensions/widgetry@brent-holden.github.io`;

function write(path, text) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
    GLib.file_set_contents(path, text);
}

function inode(path) {
    const info = Gio.File.new_for_path(path).query_info(
        Gio.FILE_ATTRIBUTE_UNIX_INODE, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    return info.get_attribute_uint64(Gio.FILE_ATTRIBUTE_UNIX_INODE);
}

function read(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        return ok ? new TextDecoder().decode(bytes) : null;
    } catch (_error) {
        return null;
    }
}

write(`${source}/metadata.json`, '{"version": 5}');
write(`${source}/extension.js`, '// bundled v5\n');
write(`${source}/new.txt`, 'new\n');
write(`${target}/metadata.json`, '{"version": 4}');
write(`${target}/extension.js`, '// old\n');
write(`${target}/stale.txt`, 'stale\n');
const before = inode(target);

const mounted = GLib.spawn_command_line_sync(`mount --bind ${target} ${target}`);
if (!mounted[0])
    throw new Error('bind mount failed');

let renameError = '';
try {
    Gio.File.new_for_path(target).move(
        Gio.File.new_for_path(`${root}/renamed`), Gio.FileCopyFlags.NONE, null, null);
} catch (error) {
    renameError = error.message;
}

const result = installBundledExtension({source, target});
print(JSON.stringify({
    result,
    inodeBefore: String(before),
    inodeAfter: String(inode(target)),
    stale: read(`${target}/stale.txt`),
    version: extensionVersion(target),
    renameError,
}));