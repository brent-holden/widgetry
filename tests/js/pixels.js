// Pixel inspection for renderer tests. GJS's Cairo binding does not expose
// surface bytes, so write a PNG and decode it through GdkPixbuf.
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';

export function readPixels(surface) {
    const [fd, path] = GLib.file_open_tmp('widgetry-pixels-XXXXXX.png');
    GLib.close(fd);
    try {
        surface.writeToPNG(path);
        const pixbuf = GdkPixbuf.Pixbuf.new_from_file(path);
        return {
            width: pixbuf.get_width(),
            height: pixbuf.get_height(),
            channels: pixbuf.get_n_channels(),
            stride: pixbuf.get_rowstride(),
            data: pixbuf.get_pixels(),
        };
    } finally {
        GLib.unlink(path);
    }
}

export function pixel(image, x, y) {
    const offset = y * image.stride + x * image.channels;
    return [...image.data.slice(offset, offset + image.channels)];
}

export function nonBlank(surface) {
    return readPixels(surface).data.some(byte => byte !== 0);
}
