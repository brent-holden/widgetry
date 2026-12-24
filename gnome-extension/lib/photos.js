// Picture folders for the Photo Frame widget: the file names in one folder
// (not subfolders), listed asynchronously and refreshed every few minutes,
// plus how far the user has clicked ahead. Which picture shows is decided by
// livecards.js photoPath; the image itself is decoded by an ArtLoader.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {isPhoto} from './sources.js';

const RELIST_SECONDS = 300;
const MAX_NAMES = 1000;

export function picturesDir() {
    return GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) ??
        GLib.build_filenamev([GLib.get_home_dir(), 'Pictures']);
}

// Regular picture files in `directory`, sorted; null when it can't be read.
export function listPhotos(directory, cancellable = null) {
    return new Promise(resolve => {
        Gio.File.new_for_path(directory).enumerate_children_async('standard::name,standard::type',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, cancellable, (file, result) => {
                let enumerator;
                try {
                    enumerator = file.enumerate_children_finish(result);
                } catch (_error) {
                    resolve(null);
                    return;
                }
                const names = [];
                const next = () => {
                    enumerator.next_files_async(64, GLib.PRIORITY_LOW, cancellable, (source, done) => {
                        let infos = [];
                        try {
                            infos = source.next_files_finish(done);
                        } catch (_error) {
                            infos = [];
                        }
                        for (const info of infos) {
                            if (info.get_file_type() === Gio.FileType.REGULAR && isPhoto(info.get_name()))
                                names.push(info.get_name());
                        }
                        if (infos.length && names.length < MAX_NAMES) {
                            next();
                            return;
                        }
                        source.close_async(GLib.PRIORITY_LOW, null, (closing, closed) => {
                            try {
                                closing.close_finish(closed);
                            } catch (_error) {
                                // Nothing was being written.
                            }
                        });
                        resolve(names.slice(0, MAX_NAMES).sort());
                    });
                };
                next();
            });
    });
}

export class PhotoFolders {
    constructor(onChange = () => {}, {list = listPhotos} = {}) {
        this._onChange = onChange;
        this._list = list;
        this._folders = new Map(); // directory -> {names, listedAt, listing}
        this._offsets = new Map(); // widget id -> pictures skipped ahead
        this._cancellable = new Gio.Cancellable();
    }

    // {directory, names, offset}, {error}, or null while the first listing runs.
    data(widget) {
        const directory = widget.options.directory || picturesDir();
        const now = GLib.get_monotonic_time() / 1e6;
        let folder = this._folders.get(directory);
        if (!folder) {
            folder = {names: undefined, listedAt: -Infinity, listing: false};
            this._folders.set(directory, folder);
        }
        if (!folder.listing && now - folder.listedAt >= RELIST_SECONDS) {
            folder.listing = true;
            folder.listedAt = now;
            this._list(directory, this._cancellable).then(names => {
                folder.listing = false;
                if (this._cancellable.is_cancelled())
                    return;
                folder.names = names;
                this._onChange?.();
            });
        }
        if (folder.names === undefined)
            return null;
        if (folder.names === null)
            return {error: 'no-folder'};
        return {directory, names: folder.names, offset: this._offsets.get(widget.id) ?? 0};
    }

    next(widget) {
        this._offsets.set(widget.id, (this._offsets.get(widget.id) ?? 0) + 1);
        this._onChange?.();
    }

    destroy() {
        this._cancellable.cancel();
        this._folders.clear();
        this._onChange = null;
    }
}
