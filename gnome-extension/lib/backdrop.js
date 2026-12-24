// Blurred wallpaper backdrops for frosted-glass cards (mirrors widgetry/backdrop.py).
//
// GNOME Shell 51's background blur cannot round its corners, so Widgetry
// blurs the wallpaper itself. Widgets sit directly on the desktop, so the
// wallpaper is exactly what is behind them. A small copy is decoded off the
// main thread, softened, and drawn inside each card's rounded shape.

import Cairo from 'cairo';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {frost} from './render.js';

const SMALL_WIDTH = 160;

// GJS cairo cannot wrap pixbuf memory directly; a tiny private PNG bridges
// it. This is the extension's one deliberate synchronous file write: it runs
// only when the wallpaper or album art changes, on a small (<= 160 px wide or
// 128 px) image, in $XDG_RUNTIME_DIR, which is a tmpfs.
export function pixbufToSurface(pixbuf, directory = null) {
    directory ??= GLib.build_filenamev([GLib.get_user_runtime_dir(), 'widgetry']);
    GLib.mkdir_with_parents(directory, 0o700);
    const tmp = GLib.build_filenamev([directory, `image-${GLib.uuid_string_random()}.png`]);
    try {
        pixbuf.savev(tmp, 'png', [], []);
        return Cairo.ImageSurface.createFromPNG(tmp);
    } finally {
        GLib.unlink(tmp);
    }
}

// Closes a stream we finished reading without blocking the main loop.
export function closeStream(stream) {
    stream.close_async(GLib.PRIORITY_LOW, null, (source, result) => {
        try {
            source.close_finish(result);
        } catch (_error) {
            // Nothing was written; a failed close loses nothing.
        }
    });
}

export function placement(option, imageW, imageH, monitorW, monitorH) {
    if (option === 'stretched')
        return {x: 0, y: 0, scale: monitorW / imageW};
    let scale;
    if (option === 'scaled')
        scale = Math.min(monitorW / imageW, monitorH / imageH);
    else if (option === 'centered')
        scale = 1;
    else // zoom (GNOME's default), spanned, wallpaper: cover the monitor
        scale = Math.max(monitorW / imageW, monitorH / imageH);
    return {x: (monitorW - imageW * scale) / 2, y: (monitorH - imageH * scale) / 2, scale};
}

function solid(color) {
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 4, 4);
    const cr = new Cairo.Context(surface);
    const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(color || '');
    const [red, green, blue] = match
        ? match.slice(1).map(part => Number.parseInt(part, 16) / 255)
        : [0.1, 0.1, 0.15];
    cr.setSourceRGB(red, green, blue);
    cr.paint();
    cr.$dispose();
    return surface;
}

export class BackdropManager {
    constructor(interfaceSettings, onReady) {
        this._interface = interfaceSettings;
        this._onReady = onReady;
        this._surface = null;
        this._key = null;
        this._cancellable = null;
        this._settings = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        this._changedId = this._settings.connect('changed', () => this.reload());
        this.reload();
    }

    destroy() {
        this._cancellable?.cancel();
        if (this._changedId)
            this._settings.disconnect(this._changedId);
        this._changedId = 0;
        this._settings = null;
        this._surface = null;
        this._onReady = null;
    }

    _dark() {
        try {
            return this._interface.get_string('color-scheme') === 'prefer-dark';
        } catch (_error) {
            return false;
        }
    }

    reload() {
        if (!this._settings)
            return;
        const option = this._settings.get_string('picture-options');
        const color = this._settings.get_string('primary-color');
        const uri = this._settings.get_string(this._dark() ? 'picture-uri-dark' : 'picture-uri') ||
            this._settings.get_string('picture-uri');
        const key = `${option}|${color}|${uri}`;
        if (key === this._key)
            return;
        this._key = key;
        this._option = option;
        this._surface = null;
        this._cancellable?.cancel();
        this._cancellable = new Gio.Cancellable();

        if (option === 'none') {
            this._surface = solid(color);
            this._solid = true;
            this._onReady?.();
            return;
        }
        this._solid = false;
        let path = null;
        try {
            path = uri ? GLib.filename_from_uri(uri)[0] : null;
        } catch (_error) {
            path = null;
        }
        if (!path || path.endsWith('.xml')) { // slideshows are skipped
            this._onReady?.();
            return;
        }
        const cancellable = this._cancellable;
        Gio.File.new_for_path(path).read_async(GLib.PRIORITY_LOW, cancellable, (file, result) => {
            let stream;
            try {
                stream = file.read_finish(result);
            } catch (_error) {
                return;
            }
            GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(
                stream, SMALL_WIDTH, -1, true, cancellable, (_source, loaded) => {
                    closeStream(stream);
                    try {
                        const pixbuf = GdkPixbuf.Pixbuf.new_from_stream_finish(loaded);
                        if (cancellable.is_cancelled())
                            return;
                        this._surface = this._toSurface(pixbuf);
                        this._onReady?.();
                    } catch (error) {
                        if (!cancellable.is_cancelled())
                            console.warn(`Widgetry: could not load wallpaper: ${error.message}`);
                    }
                });
        });
    }

    _toSurface(pixbuf) {
        return frost(pixbufToSurface(pixbuf));
    }

    // Backdrop in monitor coordinates: {surface, x, y, scale}, or null.
    forMonitor(monitorW, monitorH) {
        if (!this._surface)
            return null;
        if (this._solid)
            return {surface: this._surface, x: 0, y: 0, scale: Math.max(monitorW, monitorH) / 4};
        const {x, y, scale} = placement(this._option, this._surface.getWidth(),
            this._surface.getHeight(), monitorW, monitorH);
        return {surface: this._surface, x, y, scale};
    }
}