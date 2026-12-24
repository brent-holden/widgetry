import {mediaActionRects} from '../../gnome-extension/lib/cards.js';
import {assert, assertEqual, describe, it} from './harness.js';

describe('interactive cards', () => {
    it('places media controls inside the card', () => {
        const rects = mediaActionRects(250);
        assertEqual(rects.map(rect => rect.id), ['previous', 'playpause', 'next']);
        for (const rect of rects) {
            assertEqual(rect.width, 22);
            assertEqual(rect.height, 22);
            assert(rect.x >= 0 && rect.x + rect.width <= 250);
            assert(rect.y >= 0 && rect.y + rect.height <= 160);
        }
    });
});