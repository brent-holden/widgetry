// Rain radar images for the Rain Radar widget (mirrors widgetry/radar.py).
//
// The newest RainViewer frame is drawn over NASA GIBS basemap tiles (city
// lights or satellite) into one PNG in the cache folder, centred on the
// chosen city; the card shows it like a photo. Basemap tiles never change,
// so they are kept on disk and fetched once. Decoding, encoding and file
// access are all asynchronous so the Shell never blocks.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';

import * as sources from './sources.js';

const RADAR_ALPHA = 210;
const BACKGROUND = 0x1E1E1EFF;
const MAX_TILE = 512 * 1024;

// Read at call time (GLib caches its user folders), so tests can redirect it.
export const cacheDir = () =>
    GLib.build_filenamev([GLib.getenv('XDG_CACHE_HOME') || GLib.get_user_cache_dir(), 'widgetry']);

function decode(bytes, cancellable) {
    if (!bytes?.length || bytes.length > MAX_TILE)
        return Promise.resolve(null);
    const stream = Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(bytes));
    return new Promise(resolve => {
        GdkPixbuf.Pixbuf.new_from_stream_async(stream, cancellable, (_source, result) => {
            try {
                resolve(GdkPixbuf.Pixbuf.new_from_stream_finish(result));
            } catch (_error) {
                resolve(null);
            }
        });
    });
}

function draw(canvas, pixbuf, tile, alpha) {
    const width = canvas.get_width(), height = canvas.get_height();
    const {left, top} = tile;
    const x0 = Math.max(0, left), y0 = Math.max(0, top);
    const x1 = Math.min(width, left + pixbuf.get_width());
    const y1 = Math.min(height, top + pixbuf.get_height());
    if (x1 <= x0 || y1 <= y0)
        return;
    pixbuf.composite(canvas, x0, y0, x1 - x0, y1 - y0, left, top, 1, 1, GdkPixbuf.InterpType.NEAREST, alpha);
}

function writeBytes(path, bytes, cancellable) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700);
    return new Promise(resolve => {
        Gio.File.new_for_path(path).replace_contents_bytes_async(new GLib.Bytes(bytes), null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable, (file, result) => {
                try {
                    file.replace_contents_finish(result);
                } catch (_error) {
                    // A cache miss next time, nothing worse.
                }
                resolve();
            });
    });
}

function savePng(pixbuf, path, cancellable) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700);
    const file = Gio.File.new_for_path(path);
    return new Promise(resolve => {
        file.replace_async(null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, GLib.PRIORITY_LOW, cancellable,
            (_file, opened) => {
                let stream;
                try {
                    stream = file.replace_finish(opened);
                } catch (_error) {
                    resolve(false);
                    return;
                }
                pixbuf.save_to_streamv_async(stream, 'png', [], [], cancellable, (_source, saved) => {
                    let ok = false;
                    try {
                        ok = GdkPixbuf.Pixbuf.save_to_stream_finish(saved);
                    } catch (_error) {
                        ok = false;
                    }
                    stream.close_async(GLib.PRIORITY_LOW, null, (closing, closed) => {
                        try {
                            closing.close_finish(closed);
                        } catch (_error) {
                            ok = false;
                        }
                        resolve(ok);
                    });
                });
            });
    });
}

// A basemap tile from the disk cache, fetched (and cached) the first time.
// `fetch(url)` and `read(path)` resolve to bytes or null.
async function basemapTile(style, zoom, x, y, {fetch, read, cancellable}) {
    const path = GLib.build_filenamev([cacheDir(), 'tiles', style, `${zoom}`, `${x}`, `${y}.img`]);
    const cached = await read(path);
    if (cached?.length)
        return cached;
    const bytes = await fetch(sources.basemapUrl(style, zoom, x, y));
    if (bytes?.length && await decode(bytes, cancellable))
        await writeBytes(path, bytes, cancellable);
    return bytes;
}

// Path of the composed radar PNG for one frame, or null when no radar tile loaded.
export async function compose(frame, latitude, longitude, area, style, {fetch, read, cancellable = null}) {
    const zoom = sources.RADAR_ZOOM[area] ?? 7;
    const place = `${latitude.toFixed(4)},${longitude.toFixed(4)},${zoom},${style}`;
    const stem = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, place, -1).slice(0, 16);
    const target = GLib.build_filenamev([cacheDir(), 'radar', `${stem}-${frame.time}.png`]);
    const tiles = sources.radarTiles(latitude, longitude, zoom);
    const canvas = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, sources.RADAR_WIDTH, sources.RADAR_HEIGHT);
    canvas.fill(BACKGROUND);
    const options = {fetch, read, cancellable};
    const bases = await Promise.all(tiles.map(async tile =>
        decode(await basemapTile(style, zoom, tile.x, tile.y, options), cancellable)));
    bases.forEach((pixbuf, index) => pixbuf && draw(canvas, pixbuf, tiles[index], 255));
    const rains = await Promise.all(tiles.map(async tile =>
        decode(await fetch(sources.radarTileUrl(frame.host, frame.path, zoom, tile.x, tile.y)), cancellable)));
    let drawn = 0;
    rains.forEach((pixbuf, index) => {
        if (pixbuf) {
            draw(canvas, pixbuf, tiles[index], RADAR_ALPHA);
            drawn++;
        }
    });
    if (!drawn || cancellable?.is_cancelled())
        return null;
    return await savePng(canvas, target, cancellable) ? target : null;
}

// Removes an earlier composed image (best effort).
export function forget(path) {
    if (!path)
        return;
    Gio.File.new_for_path(path).delete_async(GLib.PRIORITY_LOW, null, (file, result) => {
        try {
            file.delete_finish(result);
        } catch (_error) {
            // Already gone.
        }
    });
}
