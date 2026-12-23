import GLib from 'gi://GLib';

import {assert, assertEqual, assertThrows, describe, it} from './harness.js';

describe('runner', () => {
    it('compares deeply', () => {
        assertEqual({a: [1, {b: 2}], c: new Set([1])}, {a: [1, {b: 2}], c: new Set([1])});
        assert(true);
    });

    it('waits for async tests on the GLib main loop', async () => {
        const value = await new Promise(resolve => {
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
                resolve(42);
                return GLib.SOURCE_REMOVE;
            });
        });
        assertEqual(value, 42);
    });

    it('detects exceptions', async () => {
        await assertThrows(() => {
            throw new Error('boom');
        }, /boom/);
        await assertThrows(() => assertEqual(1, 2), /expected 2, got 1/);
    });
});
