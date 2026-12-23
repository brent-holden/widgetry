// Runs tests/js/*.test.js under gjs:   gjs -m tests/js/runner.js [name-filter...]
//
// Prints "ok" or "not ok" per test and a summary; exits 1 on any failure.
// Tests may be async; a GLib main loop runs so GIO callbacks fire.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import System from 'system';

import {takeSuites} from './harness.js';

const TEST_TIMEOUT_MS = 20000;
const directory = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const filters = ARGV;

function testFiles() {
    const names = [];
    const enumerator = Gio.File.new_for_path(directory).enumerate_children(
        'standard::name', Gio.FileQueryInfoFlags.NONE, null);
    let info;
    while ((info = enumerator.next_file(null)) !== null) {
        const name = info.get_name();
        if (name.endsWith('.test.js') &&
                (!filters.length || filters.some(filter => name.includes(filter))))
            names.push(name);
    }
    enumerator.close(null);
    return names.sort();
}

function withTimeout(promise, name) {
    let timer = 0;
    const timeout = new Promise((_resolve, reject) => {
        timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TEST_TIMEOUT_MS, () => {
            timer = 0;
            reject(new Error(`timed out after ${TEST_TIMEOUT_MS} ms: ${name}`));
            return GLib.SOURCE_REMOVE;
        });
    });
    return Promise.race([promise, timeout]).finally(() => {
        if (timer)
            GLib.source_remove(timer);
    });
}

async function main() {
    let passed = 0;
    let failed = 0;
    for (const file of testFiles()) {
        try {
            await import(`file://${directory}/${file}`);
        } catch (error) {
            failed++;
            print(`not ok - ${file} failed to load: ${error}\n${error.stack ?? ''}`);
            continue;
        }
        for (const suite of takeSuites()) {
            for (const test of suite.tests) {
                const name = `${file.replace(/\.test\.js$/, '')} > ${suite.name} > ${test.name}`;
                try {
                    await withTimeout(Promise.resolve().then(() => test.body()), name);
                    passed++;
                    print(`ok - ${name}`);
                } catch (error) {
                    failed++;
                    print(`not ok - ${name}\n    ${error}\n${(error.stack ?? '').replace(/^/gm, '    ')}`);
                }
            }
        }
    }
    print(`\n# ${passed} passed, ${failed} failed`);
    if (passed + failed === 0) {
        print('not ok - no tests found');
        return 1;
    }
    return failed ? 1 : 0;
}

const loop = new GLib.MainLoop(null, false);
let status = 1;
main().then(code => {
    status = code;
}, error => {
    print(`not ok - runner crashed: ${error}\n${error.stack ?? ''}`);
}).finally(() => loop.quit());
loop.run();
System.exit(status);
