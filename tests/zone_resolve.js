// Prints resolveZone for each line of a JSON array file (tests/test_lib_parity.py).
import GLib from 'gi://GLib';

import {loadZones, resolveZone} from '../gnome-extension/lib/zones.js';

const loop = new GLib.MainLoop(null, false);
loadZones().then(zones => {
    const [, bytes] = GLib.file_get_contents(ARGV[0]);
    print(JSON.stringify(JSON.parse(new TextDecoder().decode(bytes)).map(text => resolveZone(text, zones))));
}).finally(() => loop.quit());
loop.run();
