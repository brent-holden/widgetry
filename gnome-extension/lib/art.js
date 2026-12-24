// Album art for the Now Playing card: local files only (file:// URLs from
// MPRIS), decoded off the main thread at 128 px and cached per path. Used by
// the desktop and the preferences preview through Scene's art source.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';

import {closeStream, pixbufToSurface} from './backdrop.js';

const MAX_CACHED = 16;

export class ArtLoader {
    // onReady() runs when a new image has been decoded. `directory` is where
    // pixbufToSurface may put its temporary PNG ($XDG_RUNTIME_DIR by default).
    constructor(onReady, {directory = null} = {}) {
        this._onReady = onReady;
        this._directory = directory;
        this._art = new Map();
        this._cancellable = new Gio.Cancellable();
    }

    // The decoded surface for `path`, or null while loading or unreadable.
    surface(path) {
        if (!path || this._cancellable.is_cancelled())
            return null;
        if (this._art.has(path))
            return this._art.get(path);
        if (this._art.size > MAX_CACHED)
            this._art.clear();
        this._art.set(path, null);
        const cancellable = this._cancellable;
        Gio.File.new_for_path(path).read_async(GLib.PRIORITY_LOW, cancellable, (file, result) => {
            let stream;
            try {
                stream = file.read_finish(result);
            } catch (_error) {
                return;
            }
            GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, 128, 128, true, cancellable,
                (_source, loaded) => {
                    closeStream(stream);
                    try {
                        const pixbuf = GdkPixbuf.Pixbuf.new_from_stream_finish(loaded);
                        if (cancellable.is_cancelled())
                            return;
                        this._art.set(path, pixbufToSurface(pixbuf, this._directory));
                        this._onReady?.();
                    } catch (_error) {
                        // Unreadable art: keep the placeholder.
                    }
                });
        });
        return null;
    }

    destroy() {
        this._cancellable.cancel();
        this._art.clear();
        this._onReady = null;
    }
}
