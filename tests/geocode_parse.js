// Prints parseGeocoding for each fixture and geocodingUrl for each name
// (tests/test_lib_parity.py).   gjs -m tests/geocode_parse.js NAMES.json FIXTURE...
import GLib from 'gi://GLib';

import {geocodingUrl, parseGeocoding} from '../gnome-extension/lib/weather.js';

const read = path => JSON.parse(new TextDecoder().decode(GLib.file_get_contents(path)[1]));
print(JSON.stringify({
    urls: read(ARGV[0]).map(name => geocodingUrl(name)),
    places: ARGV.slice(1).map(path => parseGeocoding(read(path))),
}));
