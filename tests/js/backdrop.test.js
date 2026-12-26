import Cairo from 'cairo';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    BackdropManager, placement, slideshowImage,
} from '../../gnome-extension/lib/backdrop.js';
import {frost} from '../../gnome-extension/lib/render.js';
import {assert, assertEqual, describe, it} from './harness.js';
import {sleep} from './helpers.js';
import {nonBlank, pixel, readPixels} from './pixels.js';

describe('backdrop placement', () => {
    it('uses separate horizontal and vertical scale for stretched', () => {
        const place = placement('stretched', 960, 405, 1920, 1080);
        assertEqual([place.x, place.y], [0, 0]);
        assert(Math.abs(place.scale - 2) < 1e-9);
        assert(Math.abs(place.scaleY - 1080 / 405) < 1e-9);
        const zoom = placement('zoom', 960, 405, 1920, 1080);
        assertEqual(zoom.scaleY, zoom.scale);
    });

    it('matches GNOME placement for every option', () => {
        const cases = [
            ['zoom', -320, 0, 1080 / 405],
            ['scaled', 0, 135, 2],
            ['centered', 480, 337.5, 1],
            ['stretched', 0, 0, 2],
        ];
        for (const [option, x, y, scale] of cases) {
            const place = placement(option, 960, 405, 1920, 1080);
            assertEqual([place.x, place.y], [x, y], option);
            assert(Math.abs(place.scale - scale) < 1e-9, `${option}: ${place.scale}`);
        }
    });
});

describe('frost', () => {
    it('preserves size and colour', () => {
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 20, 10);
        const cr = new Cairo.Context(surface);
        cr.setSourceRGB(0.4, 0.6, 0.8);
        cr.paint();
        const blurred = frost(surface);
        assertEqual([blurred.getWidth(), blurred.getHeight()], [20, 10]);
        const [red, green, blue] = pixel(readPixels(blurred), 0, 0);
        // Repeated 1/9 additions round slightly; colour must stay close.
        assert(Math.abs(red - 102) <= 6 && Math.abs(green - 153) <= 6 &&
            Math.abs(blue - 204) <= 6, `unexpected frost colour ${[red, green, blue]}`);
        assert(nonBlank(blurred));
        cr.$dispose();
    });

    it('softens a hard edge into a gradient', () => {
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 20, 1);
        const cr = new Cairo.Context(surface);
        cr.setSourceRGB(0, 0, 0);
        cr.paint();
        cr.setSourceRGB(1, 1, 1);
        cr.rectangle(10, 0, 10, 1);
        cr.fill();
        const row = readPixels(frost(surface));
        const reds = Array.from({length: 20}, (_unused, x) => pixel(row, x, 0)[0]);
        assert(reds[9] > 0 && reds[9] < reds[10] && reds[10] < 255,
            `expected a gradient across the edge: ${reds.join(',')}`);
        cr.$dispose();
    });
});

describe('backdrop loading', () => {
    it('loads a local image into a frosted monitor/card backdrop', async () => {
        const dir = `${GLib.get_tmp_dir()}/widgetry-backdrop-${GLib.uuid_string_random()}`;
        GLib.mkdir_with_parents(dir, 0o700);
        const path = `${dir}/wall.png`;
        const image = new Cairo.ImageSurface(Cairo.Format.ARGB32, 1600, 900);
        const imageCr = new Cairo.Context(image);
        imageCr.setSourceRGB(0.2, 0.4, 0.6);
        imageCr.paint();
        imageCr.$dispose();
        image.writeToPNG(path);

        // Exercise BackdropManager's async loader without depending on the
        // host's org.gnome.desktop.background settings.
        const manager = Object.create(BackdropManager.prototype);
        manager._cancellable = new Gio.Cancellable();
        manager._solid = false;
        manager._option = 'zoom';
        let ready = 0;
        manager._onReady = () => ready++;
        manager._loadImage(path, manager._cancellable);
        for (let wait = 0; wait < 100 && !ready; wait++)
            await sleep(20);
        assert(ready > 0, 'backdrop load did not finish');
        assert(manager._surface, 'no backdrop surface');
        assertEqual(manager._surface.getWidth(), 160);
        assert(nonBlank(manager._surface));

        const mapped = manager.forMonitor(1920, 1080);
        assert(mapped.surface === manager._surface);
        // 1600x900 is the monitor's 16:9 aspect, so zoom fills it exactly.
        assertEqual([mapped.x, mapped.y], [0, 0]);
        assertEqual(mapped.scale, 1920 / 160);
        // The desktop maps monitor coordinates into card coordinates.
        const card = {
            x: (mapped.x - 100) / 2,
            y: (mapped.y - 50) / 2,
            scale: mapped.scale / 2,
            scaleY: mapped.scaleY / 2,
        };
        assertEqual(card, {x: -50, y: -25, scale: 6, scaleY: 6});

        // Solid-colour backdrops use the 4x4 surface as a scaled fill.
        manager._solid = true;
        const solid = manager.forMonitor(1920, 1080);
        assertEqual([solid.x, solid.y, solid.scale, solid.scaleY], [0, 0, 480, 480]);
        manager._cancellable.cancel();
        GLib.unlink(path);
        GLib.rmdir(dir);
    });

    it('ignores an unreadable image', async () => {
        const manager = Object.create(BackdropManager.prototype);
        manager._cancellable = new Gio.Cancellable();
        manager._solid = false;
        manager._option = 'zoom';
        let ready = 0;
        manager._onReady = () => ready++;
        manager._loadImage(
            `${GLib.get_tmp_dir()}/widgetry-missing-${GLib.uuid_string_random()}.png`,
            manager._cancellable);
        await sleep(150);
        assertEqual(ready, 0);
        assert(!manager._surface, 'a missing image produced a surface');
        manager._cancellable.cancel();
    });

    it('uses a solid colour when picture-options is none', () => {
        const manager = Object.create(BackdropManager.prototype);
        const settings = {
            'picture-options': 'none',
            'primary-color': '#1A1427',
            'picture-uri': '',
            'picture-uri-dark': '',
        };
        manager._settings = {get_string: key => settings[key] ?? ''};
        manager._interface = {get_string: () => 'default'};
        manager._key = null;
        manager._cancellable = null;
        manager._slideshowTimer = 0;
        let ready = 0;
        manager._onReady = () => ready++;
        manager.reload();
        assertEqual(ready, 1);
        assert(manager._solid);
        assertEqual([manager._surface.getWidth(), manager._surface.getHeight()], [4, 4]);
        const [red, green, blue] = pixel(readPixels(manager._surface), 0, 0);
        assertEqual([red, green, blue], [0x1a, 0x14, 0x27]);
        const mapped = manager.forMonitor(1920, 1080);
        assertEqual([mapped.x, mapped.y, mapped.scale, mapped.scaleY], [0, 0, 480, 480]);
    });
});

describe('slideshow wallpaper', () => {
    const xml = `<background>
      <starttime><year>2020</year><month>1</month><day>1</day>
        <hour>0</hour><minute>0</minute><second>0</second></starttime>
      <static><duration>10</duration><file>/first.png</file></static>
      <transition><duration>10</duration><from>/first.png</from><to>/second.png</to></transition>
    </background>`;
    const start = new Date(2020, 0, 1).getTime() / 1000;

    it('selects the static or transition frame for the current time', () => {
        assertEqual(slideshowImage(xml, start + 5), '/first.png');
        assertEqual(slideshowImage(xml, start + 12), '/first.png');
        assertEqual(slideshowImage(xml, start + 16), '/second.png');
        assertEqual(slideshowImage(xml, start + 25), '/first.png'); // wraps
    });
});