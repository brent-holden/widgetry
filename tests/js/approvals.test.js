import GLib from 'gi://GLib';

import {approve, isApproved, revoke} from '../../gnome-extension/lib/approvals.js';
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
            revoke('cmd');
            assert(!isApproved('cmd', argv));
        } finally {
            if (saved === null)
                GLib.unsetenv('XDG_STATE_HOME');
            else
                GLib.setenv('XDG_STATE_HOME', saved, true);
        }
    });
});