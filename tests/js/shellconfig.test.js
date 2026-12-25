// Shell-harness configuration coverage (tests/shell/*.json).
//
// The main shell config is capped at MAX_WIDGETS; three widget types live in
// a supplemental file so the harness keeps coverage of every type without
// normalizeConfig silently dropping the tail. These checks keep that split
// honest and the demo stack turnable.

import GLib from 'gi://GLib';

import {MAX_WIDGETS} from '../../gnome-extension/lib/config.js';
import {assert, assertEqual, describe, it} from './harness.js';

const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const read = name => JSON.parse(new TextDecoder().decode(
    GLib.file_get_contents(`${here}/../shell/${name}`)[1]));

const main = read('config.json');
const extra = read('extra-config.json');
const widgets = [...main.widgets, ...extra.widgets];

describe('shell harness config', () => {
    it('keeps each file within the widget cap', () => {
        assert(main.widgets.length <= MAX_WIDGETS, `main config has ${main.widgets.length} widgets`);
        assert(extra.widgets.length <= MAX_WIDGETS, `extra config has ${extra.widgets.length} widgets`);
        assertEqual([main.widgets.length, extra.widgets.length], [39, 3]);
    });

    it('uses unique ids across the main and supplemental configs', () => {
        const ids = widgets.map(widget => widget.id);
        assertEqual(new Set(ids).size, ids.length);
        const mainIds = new Set(main.widgets.map(widget => widget.id));
        assert(extra.widgets.every(widget => !mainIds.has(widget.id)),
            'a supplemental id also exists in the main config');
    });

    it('covers the three supplemental types exactly once and nowhere else', () => {
        const expected = {
            'h-pihole': 'pihole',
            'h-server-status': 'server_status',
            'h-syncthing': 'syncthing',
        };
        assertEqual(
            Object.fromEntries(extra.widgets.map(widget => [widget.id, widget.type])),
            expected);
        const mainTypes = new Set(main.widgets.map(widget => widget.type));
        for (const type of Object.values(expected))
            assert(!mainTypes.has(type), `${type} is still in the main config`);
    });

    it('keeps 39 distinct widget types covered across the two files', () => {
        const mainTypes = new Set(main.widgets.map(widget => widget.type));
        const extraTypes = new Set(extra.widgets.map(widget => widget.type));
        assertEqual(mainTypes.size, 36);
        assertEqual(new Set([...mainTypes, ...extraTypes]).size, 39);
    });

    it('defines a turnable three-member demo stack in the leader slot', () => {
        const members = main.widgets.filter(widget => widget.stack === 'demo');
        assertEqual(members.map(widget => widget.id), ['h-stack-a', 'h-stack-b', 'h-stack-c']);
        for (const member of members) {
            assertEqual(member.type, 'note');
            assertEqual(member.stack_rotate, 5);
            assert(member.enabled !== false, `${member.id} is disabled`);
            for (const key of ['monitor', 'anchor', 'x', 'y', 'width'])
                assertEqual(member[key], members[0][key], `${member.id} ${key}`);
        }
    });

    it('leaves exactly one non-stack note in the main config', () => {
        const notes = main.widgets.filter(widget => widget.type === 'note' && !widget.stack);
        assertEqual(notes.map(widget => widget.id), ['h-note']);
    });
});