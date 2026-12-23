// Minimal test API for tests/js/*.test.js (see runner.js). No dependencies.

const suites = [];
let current = null;

export function describe(name, body) {
    const suite = {name, tests: []};
    const previous = current;
    current = suite;
    try {
        body();
    } finally {
        current = previous;
    }
    suites.push(suite);
}

export function it(name, body) {
    if (!current)
        throw new Error(`it("${name}") must be inside describe()`);
    current.tests.push({name, body});
}

export function takeSuites() {
    return suites.splice(0, suites.length);
}

export class AssertionError extends Error {}

export function assert(condition, message = 'assertion failed') {
    if (!condition)
        throw new AssertionError(message);
}

function deepEqual(a, b) {
    if (Object.is(a, b))
        return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null)
        return false;
    if (Array.isArray(a) !== Array.isArray(b))
        return false;
    if (a instanceof Set || b instanceof Set) {
        if (!(a instanceof Set && b instanceof Set) || a.size !== b.size)
            return false;
        return [...a].every(value => b.has(value));
    }
    if (a instanceof Map || b instanceof Map) {
        if (!(a instanceof Map && b instanceof Map) || a.size !== b.size)
            return false;
        return [...a].every(([key, value]) => b.has(key) && deepEqual(value, b.get(key)));
    }
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length)
        return false;
    return keysA.every(key => Object.prototype.hasOwnProperty.call(b, key) &&
        deepEqual(a[key], b[key]));
}

function show(value) {
    try {
        return JSON.stringify(value, (_key, item) => {
            if (item instanceof Set)
                return {Set: [...item]};
            if (item instanceof Map)
                return {Map: [...item]};
            return item === undefined ? '<undefined>' : item;
        });
    } catch (_error) {
        return String(value);
    }
}

export function assertEqual(actual, expected, message = '') {
    if (!deepEqual(actual, expected)) {
        throw new AssertionError(`${message ? `${message}: ` : ''}expected ${show(expected)}, ` +
            `got ${show(actual)}`);
    }
}

export async function assertThrows(body, pattern = null, message = 'expected an exception') {
    let thrown = null;
    try {
        await body();
    } catch (error) {
        thrown = error;
    }
    if (!thrown)
        throw new AssertionError(message);
    if (pattern && !pattern.test(String(thrown)))
        throw new AssertionError(`${message}: ${thrown} does not match ${pattern}`);
    return thrown;
}
