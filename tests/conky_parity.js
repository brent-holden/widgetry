// Temporary Python/JS parity harness for tests/test_conky_parity.py.
import GLib from 'gi://GLib';

import {decodeUtf8, parseConky, parseFile} from '../gnome-extension/lib/conky.js';

const [ok, bytes] = GLib.file_get_contents(ARGV[0]);
if (!ok)
    throw new Error(`could not read ${ARGV[0]}`);
const input = JSON.parse(new TextDecoder().decode(bytes));
const result = {
    texts: (input.texts ?? []).map(text => parseConky(text)),
    files: (input.files ?? []).map(path => parseFile(path)),
    bytes: (input.bytes ?? []).map(values => decodeUtf8(Uint8Array.from(values))),
    attempts: (input.attempts ?? []).map(text => {
        try {
            return {ok: true, value: parseConky(text)};
        } catch (error) {
            return {ok: false, error: error.constructor.name, message: error.message};
        }
    }),
};
print(JSON.stringify(result));