// Python-style OSError text for the CLI's file operations.
//
// CPython prints `[Errno N] strerror: 'path'`. GLib/Gio errors carry a domain
// and code, so map the common filesystem failures to the same text and leave
// anything else to the caller.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export function pythonOSError(path, error) {
    const matches = (domain, code) => error?.matches?.(domain, code);
    const text = message => `[Errno ${message}: '${path}'`;
    if (matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) ||
            matches(GLib.FileError, GLib.FileError.NOENT))
        return text('2] No such file or directory');
    if (matches(Gio.IOErrorEnum, Gio.IOErrorEnum.PERMISSION_DENIED) ||
            matches(GLib.FileError, GLib.FileError.ACCES))
        return text('13] Permission denied');
    if (matches(Gio.IOErrorEnum, Gio.IOErrorEnum.IS_DIRECTORY) ||
            matches(GLib.FileError, GLib.FileError.ISDIR))
        return text('21] Is a directory');
    if (matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_DIRECTORY) ||
            matches(GLib.FileError, GLib.FileError.NOTDIR))
        return text('20] Not a directory');
    if (matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NO_SPACE) ||
            matches(GLib.FileError, GLib.FileError.NOSPC))
        return text('28] No space left on device');
    if (matches(Gio.IOErrorEnum, Gio.IOErrorEnum.READ_ONLY) ||
            matches(GLib.FileError, GLib.FileError.ROFS))
        return text('30] Read-only file system');
    if (matches(Gio.IOErrorEnum, Gio.IOErrorEnum.TOO_MANY_LINKS) ||
            matches(GLib.FileError, GLib.FileError.LOOP))
        return text('40] Too many levels of symbolic links');
    if (matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS) ||
            matches(GLib.FileError, GLib.FileError.EXIST))
        return text('17] File exists');
    if (matches(Gio.IOErrorEnum, Gio.IOErrorEnum.INVALID_FILENAME) ||
            matches(GLib.FileError, GLib.FileError.INVAL))
        return text('22] Invalid argument');
    if (matches(Gio.IOErrorEnum, Gio.IOErrorEnum.BUSY))
        return text('16] Device or resource busy');
    if (matches(GLib.FileError, GLib.FileError.PERM))
        return text('1] Operation not permitted');
    if (matches(GLib.FileError, GLib.FileError.NAMETOOLONG))
        return text('36] File name too long');
    return error?.message ?? String(error);
}

export function errnoError(path, error) {
    return new Error(pythonOSError(path, error));
}