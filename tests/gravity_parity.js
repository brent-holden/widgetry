// Prints gravitySnap for each case of a JSON array file (tests/test_lib_parity.py).
import GLib from 'gi://GLib';

import {gravitySnap} from '../gnome-extension/lib/scene.js';

const [, bytes] = GLib.file_get_contents(ARGV[0]);
const cases = JSON.parse(new TextDecoder().decode(bytes));
const results = cases.map(c => gravitySnap(
    c.x, c.y, c.w, c.h, c.others,
    {x: c.area[0], y: c.area[1], width: c.area[2], height: c.area[3]},
));
print(JSON.stringify(results));