// Prints validateConfig's verdict for each config in a JSON array file.
//   gjs -m tests/js_validate_config.js CORPUS.json
import GLib from 'gi://GLib';

import {validateConfig} from '../gnome-extension/lib/config.js';

const [, bytes] = GLib.file_get_contents(ARGV[0]);
const corpus = JSON.parse(new TextDecoder().decode(bytes));
const zoneExists = name => GLib.TimeZone.new_identifier(name) !== null;
print(JSON.stringify(corpus.map(item => {
    const result = validateConfig(item, zoneExists);
    return result.ok ? null : result.error;
})));
