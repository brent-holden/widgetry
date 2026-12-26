// EGO prep dead-code removal (Item 2): the modules must still import and
// keep their live exports after the unused validators/helpers were removed.
import * as scene from '../../gnome-extension/lib/scene.js';
import * as sources from '../../gnome-extension/lib/sources.js';
import {assert, assertEqual, describe, it} from './harness.js';

describe('EGO prep dead-code removal', () => {
    it('imports scene.js without isAnchor', () => {
        assertEqual(typeof scene.Scene, 'function');
        assertEqual(typeof scene.nearestAnchor, 'function');
        assertEqual(typeof scene.placeCard, 'function');
        assert(!('isAnchor' in scene), 'isAnchor is still exported');
        assert(!('ANCHORS' in scene), 'ANCHORS is still exported');
    });

    it('imports sources.js without the unused validators', () => {
        assertEqual(typeof sources.stockUrl, 'function');
        assertEqual(typeof sources.parseStock, 'function');
        assertEqual(typeof sources.parseFeed, 'function');
        assertEqual(typeof sources.transitUrl, 'function');
        assertEqual(typeof sources.haStateUrl, 'function');
        for (const name of ['SYMBOL_RE', 'TEAM_RE', 'STOP_RE', 'ENTITY_RE'])
            assert(!(name in sources), `${name} is still exported`);
    });
});