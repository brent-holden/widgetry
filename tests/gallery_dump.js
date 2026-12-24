// Prints lib/gallery.js results for tests/test_gallery.py.
import * as gallery from '../gnome-extension/lib/gallery.js';

const [queries, signalSets, appSets] = JSON.parse(ARGV[0]);
print(JSON.stringify({
    categories: gallery.CATEGORIES,
    keywords: gallery.KEYWORDS,
    rules: gallery.RULES,
    apps: [gallery.CALENDAR_APPS, gallery.MEDIA_APPS, gallery.PHOTO_SUFFIXES],
    max: gallery.MAX_SUGGESTIONS,
    search: queries.map(query => gallery.search(query)),
    suggest: signalSets.map(([signals, existing]) => gallery.suggest(signals, existing)),
    signals: appSets.map(([apps, facts]) => [...gallery.signalsFrom(apps, facts)].sort()),
}));
