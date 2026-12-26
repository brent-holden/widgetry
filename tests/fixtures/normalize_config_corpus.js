// Print normalizeConfig's lenient result for each config in a JSON array.
//   gjs -m tests/fixtures/normalize_config_corpus.js CORPUS.json
//
// Used by make_config_corpus.py to freeze the normalization half of
// tests/fixtures/config_corpus.json. Python has no lenient normalizer, so
// these expectations are a JS regression snapshot; the strict accept/reject
// expectations come from the Python oracle in tests/test_config_oracle.py.
import GLib from 'gi://GLib';

import {normalizeConfig} from '../../gnome-extension/lib/config.js';

const [, bytes] = GLib.file_get_contents(ARGV[0]);
const corpus = JSON.parse(new TextDecoder().decode(bytes));
print(JSON.stringify(corpus.map(item => normalizeConfig(item))));