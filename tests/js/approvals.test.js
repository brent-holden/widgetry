import GLib from 'gi://GLib';

import {approve, isApproved, pluginApprovalId, revoke} from '../../gnome-extension/lib/approvals.js';
import {assert, assertEqual, describe, it} from './harness.js';

describe('command approvals', () => {
    it('approves one exact argument list and revokes it', () => {
        const saved = GLib.getenv('XDG_STATE_HOME');
        const dir = GLib.build_filenamev([
            GLib.get_tmp_dir(), `widgetry-approvals-${GLib.uuid_string_random()}`,
        ]);
        GLib.mkdir_with_parents(dir, 0o700);
        GLib.setenv('XDG_STATE_HOME', dir, true);
        try {
            const argv = ['printf', 'hello world'];
            assert(!isApproved('cmd', argv));
            assert(approve('cmd', argv));
            assert(isApproved('cmd', argv));
            assert(!isApproved('cmd', ['printf', 'goodbye']));
            assert(!isApproved('other', argv));
            // No prefix, extension, substring or joined-argument aliases.
            for (const other of [
                ['printf'],
                ['printf', 'hello world', 'extra'],
                ['printf', 'hello worl'],
                ['printf', 'hello world '],
                ['xprintf', 'hello world'],
                ['printf hello world'],
                ['printf', 'hello world\n'],
                [],
            ])
                assert(!isApproved('cmd', other), `unexpected approval for ${JSON.stringify(other)}`);
            revoke('cmd');
            assert(!isApproved('cmd', argv));

            const pluginId = pluginApprovalId('demo');
            assert(pluginId === 'plugin:demo', 'plugin approval id is namespaced');
            assert(approve(pluginId, argv));
            assert(isApproved(pluginId, argv));
            assert(!isApproved('demo', argv), 'widget ids are a different namespace');
            assert(!isApproved(pluginId, ['printf', 'goodbye']));
            revoke(pluginId);
            assert(!isApproved(pluginId, argv));
        } finally {
            if (saved === null)
                GLib.unsetenv('XDG_STATE_HOME');
            else
                GLib.setenv('XDG_STATE_HOME', saved, true);
        }
    });
});