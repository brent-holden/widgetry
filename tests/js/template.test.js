import {renderTemplate} from '../../gnome-extension/lib/template.js';
import {assert, assertEqual, describe, it} from './harness.js';

const SNAPSHOT = {
    cpu: {percent: 42, load: [1.5, 1, 0.5]},
    memory: {used: 4_000_000_000, total: 16_000_000_000, available: 12_000_000_000, percent: 25},
    network: {received_per_second: 1500, transmitted_per_second: 2500},
    battery: {percent: 80, status: 'Discharging'},
    temperature: {celsius: 55},
    system: {hostname: 'host', kernel: '6.0'},
    uptime: 3661,
    disk: {used: 1, free: 2, total: 3},
};

describe('template', () => {
    it('substitutes snapshot values and strips style', () => {
        const now = new Date(2026, 11, 24, 9, 8, 7);
        assertEqual(
            renderTemplate('${color red}CPU ${cpu}% ${alignr}$memperc%\n$time', SNAPSHOT, now),
            'CPU 42% 25%\n09:08',
        );
    });

    it('supports common variables and marks unknown ones', () => {
        const text = renderTemplate(
            '${mem} ${memmax} ${downspeed} ${upspeed} ${uptime} ${battery_percent} ' +
            '${kernel} ${hostname} ${loadavg} ${fs_free /} ${nope}',
            SNAPSHOT,
        );
        assert(text.includes('4.0 GB'));
        assert(text.includes('1.5 KB/s') && text.includes('2.5 KB/s'));
        assert(text.includes('1h 1m'));
        assert(text.includes('80') && text.includes('6.0') && text.includes('host'));
        assert(text.includes('1.50 1.00 0.50'));
        assert(text.includes('2 B'));
        assert(text.includes('?nope'));
    });

    it('never executes commands', () => {
        assertEqual(renderTemplate('${exec echo hi}', SNAPSHOT), '?exec');
        assertEqual(renderTemplate('${lua foo}', SNAPSHOT), '');
    });
});