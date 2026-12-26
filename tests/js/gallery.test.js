// Frozen from the Python parity test (tests/test_gallery.py, retired with
// the Python reference). tests/fixtures/gallery_expected.json holds the
// queries, signal sets, app sets and the JS output they produced.

import GLib from 'gi://GLib';

import * as gallery from '../../gnome-extension/lib/gallery.js';
import {assertEqual, describe, it} from './harness.js';

const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const read = path => new TextDecoder().decode(GLib.file_get_contents(path)[1]);
const fixture = JSON.parse(read(`${here}/../fixtures/gallery_expected.json`));
const expected = fixture.expected;

describe('gallery (frozen from Python parity)', () => {
    it('keeps categories, keywords, rules and app ids', () => {
        assertEqual(gallery.CATEGORIES, expected.categories);
        assertEqual(gallery.KEYWORDS, expected.keywords);
        assertEqual(gallery.RULES, expected.rules);
        assertEqual([gallery.CALENDAR_APPS, gallery.MEDIA_APPS, gallery.PHOTO_SUFFIXES], expected.apps);
        assertEqual(gallery.MAX_SUGGESTIONS, expected.max);
    });

    it('searches every frozen query', () => {
        assertEqual(fixture.queries.map(query => gallery.search(query)), expected.search);
    });

    it('suggests for every frozen signal set', () => {
        assertEqual(fixture.signalSets.map(([signals, existing]) => gallery.suggest(signals, existing)),
            expected.suggest);
    });

    it('derives signals for every frozen app set', () => {
        assertEqual(fixture.appSets.map(([apps, facts]) => [...gallery.signalsFrom(apps, facts)].sort()),
            expected.signals);
    });
});