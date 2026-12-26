import {formatBytes, formatFixed, roundHalfEven} from '../../gnome-extension/lib/stats.js';
import {assertEqual, describe, it} from './harness.js';

// Python formats floats with correct rounding and ties to even; the frozen
// golden fixtures were made by the retired Python renderer, so the extension
// must agree.
describe('formatFixed matches Python format()', () => {
    it('rounds exact ties to even', () => {
        assertEqual([0.5, 1.5, 2.5, 70.5, 50.5].map(value => formatFixed(value)),
            ['0', '2', '2', '70', '50']);
        assertEqual(formatFixed(0.25, 1), '0.2');
        assertEqual(formatFixed(0.75, 1), '0.8');
        assertEqual(formatFixed(0.125, 2), '0.12');
        assertEqual(formatFixed(1.25, 1), '1.2');
    });

    it('uses the exact binary value when it is not a tie', () => {
        assertEqual(formatFixed(0.15, 1), '0.1'); // 0.1499999...
        assertEqual(formatFixed(2.675, 2), '2.67');
        assertEqual(formatFixed(1.005, 2), '1.00');
        assertEqual(formatFixed(0.35, 1), '0.3');
        assertEqual(formatFixed(9.96, 1), '10.0');
        assertEqual(formatFixed(99.5), '100');
    });

    it('keeps the sign like Python', () => {
        assertEqual(formatFixed(-1.5), '-2');
        assertEqual(formatFixed(-0.4), '-0');
        assertEqual(formatFixed(-2.25, 1), '-2.2');
        assertEqual(roundHalfEven(-0.4), 0);
        assertEqual(roundHalfEven(-1.5), -2);
        assertEqual(roundHalfEven(2.5), 2);
    });

    it('truncates whole bytes like int()', () => {
        assertEqual(formatBytes(999.6), '999 B');
        assertEqual(formatBytes(1250), '1.2 KB');
        assertEqual(formatBytes(1500), '1.5 KB');
    });
});
