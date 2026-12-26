// Frozen golden view models: the JS renderer must reproduce models.json.
//
// tests/fixtures/model_inputs.json is built into raw models by
// tests/golden_models.js (the same mapping tests/test_golden.py uses), then
// reduced to the display contract in tests/fixtures/model_contract.json and
// compared with the committed tests/fixtures/models.json. The fixture is the
// Python oracle's output and must not change; regenerate it only with
// tests/test_golden.py --regen-golden while Python still exists.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {WIDGET_TYPES} from '../../gnome-extension/lib/config.js';
import {formatFixed} from '../../gnome-extension/lib/stats.js';
import {assert, assertEqual, describe, it} from './harness.js';

const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const ROOT = Gio.File.new_for_path(GLib.build_filenamev([here, '..', '..'])).get_path();
const FIXTURES = `${ROOT}/tests/fixtures`;
const GOLDEN_SCRIPT = `${ROOT}/tests/golden_models.js`;
const ENV = {TZ: 'America/New_York', LC_ALL: 'C.UTF-8'};

function readJson(path) {
    const [ok, bytes] = GLib.file_get_contents(path);
    assert(ok, `could not read ${path}`);
    return JSON.parse(new TextDecoder().decode(bytes));
}

const CONTRACT = readJson(`${FIXTURES}/model_contract.json`);
const GOLDEN = readJson(`${FIXTURES}/models.json`);
const INPUTS = readJson(`${FIXTURES}/model_inputs.json`);
const KNOWN = readJson(`${FIXTURES}/model_known_differences.json`);

// Python's re.sub(r"(?<!^)([A-Z])", r"_\1", key).lower().
function snake(key) {
    return key.replace(/[A-Z]/g, (char, index) =>
        `${index ? '_' : ''}${char.toLowerCase()}`);
}

// tests/test_golden.py's _plain: round floats to 4 places (ties to even),
// map non-finite values to Python's spellings, snake-case keys, and drop
// private/contract-dropped keys.
function plain(value) {
    if (typeof value === 'number') {
        if (Number.isNaN(value))
            return 'nan';
        if (value === Infinity)
            return 'inf';
        if (value === -Infinity)
            return '-inf';
        const rounded = Number(formatFixed(value, 4));
        return rounded === 0 ? 0 : rounded;
    }
    if (typeof value === 'boolean' || value === null || typeof value === 'string')
        return value;
    if (value === undefined)
        return null;
    if (Array.isArray(value))
        return value.map(plain);
    if (value instanceof Set)
        return [...value].sort().map(plain);
    if (typeof value === 'object') {
        const result = {};
        for (const [key, item] of Object.entries(value)) {
            const snaked = snake(key);
            if (key.startsWith('_') || CONTRACT.dropped.includes(snaked))
                continue;
            result[snaked] = plain(item);
        }
        return result;
    }
    throw new Error(`unexpected value in a view model: ${value}`);
}

function contract(model) {
    const snaked = plain(model);
    const layoutKeys = CONTRACT.layouts[snaked.layout];
    assert(Array.isArray(layoutKeys), `unknown layout in display contract: ${snaked.layout}`);
    const keys = CONTRACT.common.concat(layoutKeys);
    const result = {};
    for (const key of keys) {
        if (key in snaked)
            result[key] = snaked[key];
    }
    return result;
}

function knownDifferences() {
    return Object.fromEntries(Object.entries(KNOWN).filter(([key]) => !key.startsWith('_')));
}

function snakeKeys(value, path = '') {
    if (Array.isArray(value))
        return value.flatMap((item, index) => snakeKeys(item, `${path}[${index}]`));
    if (value && typeof value === 'object') {
        const found = Object.keys(value)
            .filter(key => key.replace(/^_+/, '').includes('_'))
            .map(key => `${path}.${key}`);
        return found.concat(...Object.entries(value)
            .map(([key, child]) => snakeKeys(child, `${path}.${key}`)));
    }
    return [];
}

// Run golden_models.js in a fresh process with the golden TZ/locale. The
// runner itself may have been started in another timezone; the fixture is
// defined in America/New_York.
function rawModels() {
    const gjs = GLib.find_program_in_path('gjs');
    assert(gjs, 'gjs is required for the golden oracle');
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
    });
    launcher.set_cwd(ROOT);
    for (const [name, value] of Object.entries(ENV))
        launcher.setenv(name, value, true);
    const process = launcher.spawnv([gjs, '-m', GOLDEN_SCRIPT, `${FIXTURES}/model_inputs.json`]);
    const [, stdout, stderr] = process.communicate_utf8(null, null);
    assert(process.get_successful(), `golden_models.js failed: ${stderr}`);
    return JSON.parse(stdout);
}

const RAW = rawModels();
const JS_MODELS = Object.fromEntries(
    Object.entries(RAW).map(([id, model]) => [id, contract(model)]));

function describeDifference(id, actual, expected) {
    const lines = [`${id}:`];
    for (const key of [...new Set([...Object.keys(actual), ...Object.keys(expected)])].sort()) {
        const left = Object.hasOwn(actual, key) ? JSON.stringify(actual[key]) : '<missing>';
        const right = Object.hasOwn(expected, key) ? JSON.stringify(expected[key]) : '<missing>';
        if (left !== right) {
            lines.push(`  ${key}: js=${left}`);
            lines.push(`  ${' '.repeat(key.length)}  py=${right}`);
        }
    }
    return lines.join('\n');
}

describe('golden model fixtures', () => {
    it('covers every widget type with unique case ids', () => {
        const cases = INPUTS.cases;
        assertEqual(cases.length, 234);
        const ids = cases.map(item => item.id);
        assertEqual(new Set(ids).size, ids.length);
        assertEqual(new Set(cases.map(item => item.type)), new Set(WIDGET_TYPES));
        assertEqual(Object.keys(GOLDEN).sort(), [...ids].sort());
    });

    it('keeps the raw JS models in the camelCase shape the drawers read', () => {
        const problems = {};
        for (const [id, model] of Object.entries(RAW)) {
            const keys = snakeKeys(model);
            if (keys.length)
                problems[id] = keys;
        }
        assertEqual(problems, {});
    });

    it('reduces every raw model to exactly its display-contract keys', () => {
        for (const [id, raw] of Object.entries(RAW)) {
            const snaked = plain(raw);
            const layoutKeys = CONTRACT.layouts[snaked.layout];
            assert(Array.isArray(layoutKeys), `${id}: unknown layout ${snaked.layout}`);
            const allowed = new Set(CONTRACT.common.concat(layoutKeys));
            for (const key of Object.keys(JS_MODELS[id]))
                assert(allowed.has(key), `${id}: ${key} is outside the display contract`);
            for (const key of allowed) {
                if (key in snaked) {
                    assert(Object.hasOwn(JS_MODELS[id], key),
                        `${id}: contract key ${key} was dropped`);
                }
            }
        }
    });

    it('matches the committed models under the display contract', () => {
        const known = knownDifferences();
        // Same key-set guard as tests/test_golden.py: an extra model emitted
        // by golden_models.js must not be silently ignored.
        assertEqual(Object.keys(JS_MODELS).sort(), Object.keys(GOLDEN).sort());
        const mismatches = [];
        for (const [id, expected] of Object.entries(GOLDEN)) {
            const ignored = new Set(known[id]?.keys ?? []);
            const actual = Object.fromEntries(Object.entries(JS_MODELS[id])
                .filter(([key]) => !ignored.has(key)));
            const wanted = Object.fromEntries(Object.entries(expected)
                .filter(([key]) => !ignored.has(key)));
            try {
                assertEqual(actual, wanted);
            } catch (_error) {
                mismatches.push(describeDifference(id, actual, wanted));
            }
        }
        assertEqual(mismatches, []);
    });

    it('justifies every known difference', () => {
        for (const [id, entry] of Object.entries(knownDifferences())) {
            assert(entry.reason, `${id} has no reason`);
            assert(entry.keys?.length, `${id} has no keys`);
        }
    });
});