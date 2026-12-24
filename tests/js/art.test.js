// lib/art.js: a local album-art file becomes a Cairo surface for the card.
import Cairo from 'cairo';
import GLib from 'gi://GLib';

import {ArtLoader} from '../../gnome-extension/lib/art.js';
import {defaultConfig} from '../../gnome-extension/lib/config.js';
import {Scene} from '../../gnome-extension/lib/scene.js';
import {emptySnapshot} from '../../gnome-extension/lib/stats.js';
import {assert, assertEqual, describe, it} from './harness.js';
import {sleep} from './helpers.js';

describe('ArtLoader', () => {
    it('decodes a local PNG once and serves it to the Now Playing card', async () => {
        const dir = `${GLib.get_tmp_dir()}/widgetry-art-${GLib.uuid_string_random()}`;
        GLib.mkdir_with_parents(dir, 0o700);
        const png = `${dir}/cover.png`;
        const image = new Cairo.ImageSurface(Cairo.Format.ARGB32, 300, 300);
        const cr = new Cairo.Context(image);
        cr.setSourceRGB(0.8, 0.2, 0.1);
        cr.paint();
        cr.$dispose();
        image.writeToPNG(png);
        let ready = 0;
        const loader = new ArtLoader(() => ready++, {directory: dir});
        assertEqual(loader.surface(png), null);
        for (let wait = 0; wait < 50 && !ready; wait++)
            await sleep(20);
        const surface = loader.surface(png);
        assert(surface, 'no surface after loading');
        assertEqual([surface.getWidth(), surface.getHeight()], [128, 128]);
        assertEqual(loader.surface(`${dir}/missing.png`), null);

        const data = {player: 'Test', status: 'Paused', title: 'Song', artist: 'A', album: '', length: 0,
            position: 0, artPath: png};
        const stats = {snapshot: emptySnapshot(), sample: () => Promise.resolve(emptySnapshot()), processes: () => []};
        const scene = new Scene({stats, providers: {nowPlaying: () => data}, art: path => loader.surface(path)});
        const config = defaultConfig();
        config.widgets = [{
            id: 'np', type: 'now_playing', title: 'Now Playing', monitor: 0, anchor: 'top-left', x: 0, y: 0,
            width: 250, refresh: 1, enabled: true, options: {show_art: true},
        }];
        const [entry] = scene.setConfig(config);
        scene.update(entry);
        assert(entry.model.artSurface === surface, 'the card did not get the art surface');
        assertEqual(entry.model.artPath, png);
        scene.destroy();
        loader.destroy();
        GLib.unlink(png);
        GLib.rmdir(dir);
    });
});
