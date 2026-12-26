// Asynchronous file helpers. GNOME Shell's main loop must not wait for the
// disk (or for slow sysfs files such as ACPI thermal zones), so every read
// and write goes through these. The work runs on GIO's worker threads.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

let decoder = null;
let encoder = null;

// Created on first use: modules must not construct objects at import time.
export function decodeText(bytes) {
    decoder ??= new TextDecoder();
    return decoder.decode(bytes);
}

function encodeText(text) {
    encoder ??= new TextEncoder();
    return encoder.encode(text);
}

function isError(error, code) {
    return error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, code);
}

// The file's text, or null if it cannot be read.
export function readTextAsync(path, cancellable = null) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).load_contents_async(cancellable, (file, result) => {
            try {
                const [, contents] = file.load_contents_finish(result);
                resolve(decodeText(contents));
            } catch (_error) {
                resolve(null);
            }
        });
    });
}

// The file's bytes, or null if it cannot be read.
export function readBytesAsync(path, cancellable = null) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).load_contents_async(cancellable, (file, result) => {
            try {
                const [ok, contents] = file.load_contents_finish(result);
                resolve(ok ? contents : null);
            } catch (_error) {
                resolve(null);
            }
        });
    });
}

// Reads at most limit+1 bytes. Resolves {bytes, tooLarge} or null on error.
export function readBytesLimitedAsync(path, limit, cancellable = null) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).read_async(GLib.PRIORITY_DEFAULT, cancellable, (source, result) => {
            let stream;
            try {
                stream = source.read_finish(result);
            } catch (_error) {
                resolve(null);
                return;
            }
            const chunks = [];
            let total = 0;
            let done = false;
            const finish = value => {
                if (done)
                    return;
                done = true;
                stream.close_async(GLib.PRIORITY_DEFAULT, null, () => {});
                resolve(value);
            };
            const readNext = () => {
                const remaining = limit + 1 - total;
                if (remaining <= 0) {
                    finish({bytes: new Uint8Array(0), tooLarge: true});
                    return;
                }
                stream.read_bytes_async(Math.min(65536, remaining), GLib.PRIORITY_DEFAULT,
                    cancellable, (input, res) => {
                        let bytes;
                        try {
                            bytes = input.read_bytes_finish(res).toArray();
                        } catch (_error) {
                            finish(null);
                            return;
                        }
                        if (!bytes.length) {
                            const all = new Uint8Array(total);
                            let offset = 0;
                            for (const chunk of chunks) {
                                all.set(chunk, offset);
                                offset += chunk.length;
                            }
                            finish({bytes: all, tooLarge: false});
                            return;
                        }
                        chunks.push(bytes);
                        total += bytes.length;
                        if (total > limit) {
                            finish({bytes: new Uint8Array(0), tooLarge: true});
                            return;
                        }
                        readNext();
                    });
            };
            readNext();
        });
    });
}

// Sorted entry names, or [] if the directory cannot be listed.
export function listDirAsync(path, cancellable = null) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).enumerate_children_async('standard::name',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable, (file, result) => {
                let enumerator;
                try {
                    enumerator = file.enumerate_children_finish(result);
                } catch (_error) {
                    resolve([]);
                    return;
                }
                const names = [];
                const next = () => {
                    enumerator.next_files_async(64, GLib.PRIORITY_DEFAULT, cancellable, (source, done) => {
                        let infos = [];
                        try {
                            infos = source.next_files_finish(done);
                        } catch (_error) {
                            infos = [];
                        }
                        if (infos.length) {
                            names.push(...infos.map(info => info.get_name()));
                            next();
                            return;
                        }
                        source.close_async(GLib.PRIORITY_DEFAULT, null, (closing, closed) => {
                            try {
                                closing.close_finish(closed);
                            } catch (_error) {
                                // Closing an enumerator cannot lose data.
                            }
                        });
                        resolve(names.sort());
                    });
                };
                next();
            });
    });
}

// A Gio.FileInfo with the requested attributes, or null.
export function queryInfoAsync(path, attributes, flags = Gio.FileQueryInfoFlags.NONE, cancellable = null) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).query_info_async(attributes, flags, GLib.PRIORITY_DEFAULT,
            cancellable, (file, result) => {
                try {
                    resolve(file.query_info_finish(result));
                } catch (_error) {
                    resolve(null);
                }
            });
    });
}

// Where a symbolic link points (not resolved further), or null.
export async function readLinkAsync(path, cancellable = null) {
    const info = await queryInfoAsync(path, 'standard::symlink-target',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, cancellable);
    return info?.get_symlink_target() ?? null;
}

export async function isDirectoryAsync(path, cancellable = null) {
    const info = await queryInfoAsync(path, 'standard::type', Gio.FileQueryInfoFlags.NONE, cancellable);
    return info?.get_file_type() === Gio.FileType.DIRECTORY;
}

export async function existsAsync(path, cancellable = null) {
    return await queryInfoAsync(path, 'standard::type', Gio.FileQueryInfoFlags.NONE, cancellable) !== null;
}

function makeDirectory(file, cancellable) {
    return new Promise((resolve, reject) => {
        file.make_directory_async(GLib.PRIORITY_DEFAULT, cancellable, (source, result) => {
            try {
                source.make_directory_finish(result);
                resolve();
            } catch (error) {
                if (isError(error, Gio.IOErrorEnum.EXISTS))
                    resolve();
                else
                    reject(error);
            }
        });
    });
}

async function makeDirectoryWithParents(file, cancellable) {
    try {
        await makeDirectory(file, cancellable);
    } catch (error) {
        if (!isError(error, Gio.IOErrorEnum.NOT_FOUND) || !file.get_parent())
            throw error;
        await makeDirectoryWithParents(file.get_parent(), cancellable);
        await makeDirectory(file, cancellable);
    }
}

async function setMode(file, mode, cancellable) {
    const info = new Gio.FileInfo();
    info.set_attribute_uint32('unix::mode', mode);
    await new Promise((resolve, reject) => {
        file.set_attributes_async(info, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT,
            cancellable, (source, result) => {
                try {
                    source.set_attributes_finish(result);
                    resolve();
                } catch (error) {
                    reject(error);
                }
            });
    });
}

// Creates `path` and any missing parents, each new one private (0700). An
// existing directory is left exactly as it is, also its mode: a user who
// made ~/.config/widgetry read-only keeps it read-only. Rejects on failure.
export async function makeDirectories(path, cancellable = null) {
    const missing = [];
    for (let file = Gio.File.new_for_path(path); file && !await existsAsync(file.get_path(), cancellable);
        file = file.get_parent())
        missing.unshift(file);
    for (const file of missing) {
        await makeDirectory(file, cancellable);
        await setMode(file, 0o700, cancellable);
    }
}

// Creates `path` (and missing parents) and makes it private (0700), also
// when it already existed with a wider mode. Rejects on failure.
export async function ensurePrivateDir(path, cancellable = null) {
    const file = Gio.File.new_for_path(path);
    await makeDirectoryWithParents(file, cancellable);
    const info = new Gio.FileInfo();
    info.set_attribute_uint32('unix::mode', 0o700);
    await new Promise((resolve, reject) => {
        file.set_attributes_async(info, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT,
            cancellable, (source, result) => {
                try {
                    source.set_attributes_finish(result);
                    resolve();
                } catch (error) {
                    reject(error);
                }
            });
    });
}

// Atomically replaces `path` with `text`, readable only by the user (0600).
export function writePrivateAsync(path, text, cancellable = null) {
    return new Promise((resolve, reject) => {
        Gio.File.new_for_path(path).replace_contents_bytes_async(new GLib.Bytes(encodeText(text)),
            null, false, Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
            cancellable, (file, result) => {
                try {
                    file.replace_contents_finish(result);
                    resolve();
                } catch (error) {
                    reject(error);
                }
            });
    });
}

// Atomically replaces `path` with `text` and gives it `mode` (0644 by
// default, for shared layout exports). Unlike writePrivateAsync this leaves
// the file readable by others; use it only for files the user chose to share.
export function writeTextAsync(path, text, mode = 0o644, cancellable = null) {
    const file = Gio.File.new_for_path(path);
    return new Promise((resolve, reject) => {
        file.replace_contents_bytes_async(new GLib.Bytes(encodeText(text)),
            null, false, Gio.FileCreateFlags.REPLACE_DESTINATION,
            cancellable, (source, result) => {
                try {
                    source.replace_contents_finish(result);
                    resolve();
                } catch (error) {
                    reject(error);
                }
            });
    }).then(() => setMode(file, mode, cancellable));
}

// Deletes `path` if it exists; resolves true when something was removed.
export function deleteAsync(path, cancellable = null) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).delete_async(GLib.PRIORITY_LOW, cancellable, (file, result) => {
            try {
                resolve(file.delete_finish(result));
            } catch (_error) {
                resolve(false);
            }
        });
    });
}

// Serialises writes per path. GIO writes started one after another can finish
// out of order, which could leave older text in the file; here a write waits
// for the one in flight, and of several queued only the newest is written.
export class LatestWriter {
    constructor(write = writePrivateAsync) {
        this._write = write;
        this._paths = new Map();
    }

    // Resolves when `path` holds this text or a newer one; rejects if a write fails.
    write(path, text, cancellable = null) {
        let entry = this._paths.get(path);
        if (entry) {
            entry.pending = text;
            return entry.done;
        }
        entry = {pending: text};
        this._paths.set(path, entry);
        entry.done = this._drain(path, entry, cancellable);
        return entry.done;
    }

    async _drain(path, entry, cancellable) {
        try {
            while (entry.pending !== null) {
                const text = entry.pending;
                entry.pending = null;
                await this._write(path, text, cancellable);
            }
        } finally {
            this._paths.delete(path);
        }
    }
}
