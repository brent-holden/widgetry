import {placement, slideshowImage} from '../../gnome-extension/lib/backdrop.js';
import {assert, assertEqual, describe, it} from './harness.js';

describe('backdrop placement', () => {
    it('uses separate horizontal and vertical scale for stretched', () => {
        const place = placement('stretched', 960, 405, 1920, 1080);
        assertEqual([place.x, place.y], [0, 0]);
        assert(Math.abs(place.scale - 2) < 1e-9);
        assert(Math.abs(place.scaleY - 1080 / 405) < 1e-9);
        const zoom = placement('zoom', 960, 405, 1920, 1080);
        assertEqual(zoom.scaleY, zoom.scale);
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