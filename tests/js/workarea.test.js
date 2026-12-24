import GLib from 'gi://GLib';

import {
    clearWorkAreaCache, publishedWorkAreas, workAreaFor, workAreaPath,
} from '../../gnome-extension/lib/workarea.js';
import {assertEqual, describe, it} from './harness.js';

describe('published work areas', () => {
    it('reads the extension file and falls back cleanly', () => {
        const path = workAreaPath();
        GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700);
        GLib.file_set_contents(path, JSON.stringify({monitors: [
            {x: 0, y: 0, width: 1920, height: 1080,
                workArea: {x: 0, y: 32, width: 1920, height: 1048}},
        ]}));
        clearWorkAreaCache();
        assertEqual(publishedWorkAreas().length, 1);
        assertEqual(workAreaFor(0, null), {x: 0, y: 32, width: 1920, height: 1048});
        const fallback = {x: 0, y: 0, width: 10, height: 10};
        assertEqual(workAreaFor(3, fallback), fallback);
        GLib.unlink(path);
        clearWorkAreaCache();
        assertEqual(workAreaFor(0, fallback), fallback);
    });
});