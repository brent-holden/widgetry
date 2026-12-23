import GLib from 'gi://GLib';

import {Providers} from '../../gnome-extension/lib/providers.js';
import {assertEqual, describe, it} from './harness.js';
import {FakeRunner, sleep} from './helpers.js';

function withHostAccessDisabled(body) {
    const saved = GLib.getenv('WIDGETRY_NO_HOST_ACCESS');
    GLib.setenv('WIDGETRY_NO_HOST_ACCESS', '1', true);
    return Promise.resolve().then(body).finally(() => {
        if (saved === null)
            GLib.unsetenv('WIDGETRY_NO_HOST_ACCESS');
        else
            GLib.setenv('WIDGETRY_NO_HOST_ACCESS', saved, true);
    });
}

describe('WIDGETRY_NO_HOST_ACCESS', () => {
    it('spawns nothing and calls no D-Bus for host widgets', () => withHostAccessDisabled(async () => {
        const fake = new FakeRunner();
        const calls = [];
        const providers = new Providers(() => {}, {
            run: argv => fake.run(argv),
            call: (...args) => {
                calls.push(args[4]);
                return Promise.reject(new Error('no bus in tests'));
            },
        });
        const netperf = {type: 'netperf', refresh: 1, options: {target: 'internet', host: ''}};
        providers.netperf(netperf);
        providers.updates({type: 'updates', refresh: 1800, options: {system: true, flatpak: true}});
        providers.devices({type: 'devices', refresh: 60, options: {include_system: false}});
        providers.nvidia();
        await sleep(100);
        assertEqual(fake.calls, []);
        assertEqual(calls, []);
        assertEqual(providers.devices({type: 'devices', refresh: 60, options: {include_system: false}}), null);
        assertEqual(providers.updates({type: 'updates', refresh: 1800,
            options: {system: true, flatpak: true}}).system, null);
        assertEqual(providers.netperf(netperf).quality, 'Offline'); // like providers.py: every ping fails
        assertEqual(providers.nvidia(), null);
        providers.destroy();
    }));
});
