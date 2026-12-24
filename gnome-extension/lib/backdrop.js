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
const SLIDESHOW_POLL_SECONDS = 60;

function xmlText(block, tag) {
    const match = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`).exec(block);
    return match ? match[1].trim() : null;
}

function decodeXml(text) {
    return text
        .replaceAll('&lt;', '<').replaceAll('&gt;', '>')
        .replaceAll('&quot;', '"').replaceAll('&apos;', "'")
        .replaceAll('&amp;', '&');
}

// The image a GNOME time-based wallpaper shows at `nowSeconds`.
export function slideshowImage(xml, nowSeconds) {
    const startBlock = /<starttime\b[^>]*>([\s\S]*?)<\/starttime>/.exec(xml);
    let start = 0;
    if (startBlock) {
        const number = tag => Number(xmlText(startBlock[1], tag) || 0);
        start = new Date(
            number('year') || 2000, (number('month') || 1) - 1, number('day') || 1,
            number('hour'), number('minute'), number('second'),
        ).getTime() / 1000;
    }
    const entries = [];
    const pattern = /<(static|transition)\b[^>]*>([\s\S]*?)<\/\1>/g;
    let match;
    while ((match = pattern.exec(xml)) !== null) {
        const kind = match[1];
        const body = match[2];
        const duration = Number(xmlText(body, 'duration'));
        if (!(duration > 0))
            continue;
        if (kind === 'static') {
            const file = xmlText(body, 'file');
            if (file)
                entries.push({kind, duration, from: decodeXml(file), to: decodeXml(file)});
        } else {
            const from = xmlText(body, 'from');
            const to = xmlText(body, 'to');
            if (from && to)
                entries.push({kind, duration, from: decodeXml(from), to: decodeXml(to)});
        }
    }
    if (!entries.length)
        return null;
    const total = entries.reduce((sum, entry) => sum + entry.duration, 0);
    let elapsed = ((nowSeconds - start) % total + total) % total;
    for (const entry of entries) {
        if (elapsed < entry.duration) {
            if (entry.kind === 'static')
                return entry.from;
            return elapsed / entry.duration >= 0.5 ? entry.to : entry.from;
        }
        elapsed -= entry.duration;
    }
    return entries.at(-1).from;
}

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
        return {x: 0, y: 0, scale: monitorW / imageW, scaleY: monitorH / imageH};
    let scale;
    if (option === 'scaled')
        scale = Math.min(monitorW / imageW, monitorH / imageH);
    else if (option === 'centered')
        scale = 1;
    else // zoom (GNOME's default), spanned, wallpaper: cover the monitor
        scale = Math.max(monitorW / imageW, monitorH / imageH);
    return {
        x: (monitorW - imageW * scale) / 2,
        y: (monitorH - imageH * scale) / 2,
        scale,
        scaleY: scale,
    };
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
        this._slideshowTimer = 0;
        this._settings = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        this._changedId = this._settings.connect('changed', () => this.reload());
        this.reload();
    }

    destroy() {
        this._cancellable?.cancel();
        if (this._slideshowTimer) {
            GLib.source_remove(this._slideshowTimer);
            this._slideshowTimer = 0;
        }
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
            this._clearSlideshow();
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
        if (!path) {
            this._clearSlideshow();
            this._onReady?.();
            return;
        }
        const cancellable = this._cancellable;
        if (path.endsWith('.xml')) {
            this._armSlideshow();
            Gio.File.new_for_path(path).load_contents_async(cancellable, (file, result) => {
                try {
                    const [, contents] = file.load_contents_finish(result);
                    const image = slideshowImage(
                        new TextDecoder().decode(contents), Date.now() / 1000);
                    if (cancellable.is_cancelled())
                        return;
                    if (image)
                        this._loadImage(image, cancellable);
                    else
                        this._onReady?.();
                } catch (_error) {
                    if (!cancellable.is_cancelled())
                        this._onReady?.();
                }
            });
            return;
        }
        this._clearSlideshow();
        this._loadImage(path, cancellable);
    }

    _armSlideshow() {
        if (this._slideshowTimer)
            return;
        this._slideshowTimer = GLib.timeout_add_seconds(
            GLib.PRIORITY_LOW, SLIDESHOW_POLL_SECONDS, () => {
                this._key = null; // re-resolve the current frame
                this.reload();
                return GLib.SOURCE_CONTINUE;
            });
    }

    _clearSlideshow() {
        if (this._slideshowTimer) {
            GLib.source_remove(this._slideshowTimer);
            this._slideshowTimer = 0;
        }
    }

    _loadImage(path, cancellable) {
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

    // Backdrop in monitor coordinates: {surface, x, y, scale, scaleY}, or null.
    forMonitor(monitorW, monitorH) {
        if (!this._surface)
            return null;
        if (this._solid) {
            const scale = Math.max(monitorW, monitorH) / 4;
            return {surface: this._surface, x: 0, y: 0, scale, scaleY: scale};
        }
        const {x, y, scale, scaleY} = placement(this._option, this._surface.getWidth(),
            this._surface.getHeight(), monitorW, monitorH);
        return {surface: this._surface, x, y, scale, scaleY};
    }
}