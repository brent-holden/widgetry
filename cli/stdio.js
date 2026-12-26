// Small stdin/stdout helpers for the GJS CLI.
//
// GJS's print() appends a newline, which is wrong for `export -` (the bundle
// already ends in one) and for the interactive permission prompt. These write
// bytes directly to the standard descriptors.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';

const encoder = new TextEncoder();
let stdout = null;
let stderr = null;
let stdin = null;

export function writeStdout(text) {
    stdout ??= GioUnix.OutputStream.new(1, false);
    stdout.write_all(encoder.encode(text), null);
}

export function writeStderr(text) {
    stderr ??= GioUnix.OutputStream.new(2, false);
    stderr.write_all(encoder.encode(text), null);
}

// Python's sys.stdin.isatty(). /proc is the portable GJS answer: a terminal
// is a character device under /dev/pts or /dev/tty.
export function stdinIsTty() {
    try {
        const target = GLib.file_read_link('/proc/self/fd/0');
        return /^\/dev\/(?:pts\/|tty|console)/.test(target);
    } catch (_error) {
        return false;
    }
}

export function readStdinLine() {
    if (!stdin) {
        stdin = Gio.DataInputStream.new(GioUnix.InputStream.new(0, false));
        stdin.set_close_base_stream(false);
    }
    const [line] = stdin.read_line_utf8(null);
    return line ?? '';
}