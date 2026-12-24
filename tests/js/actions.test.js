import GLib from 'gi://GLib';

import {actionAt, actionTargets, cardHeight, listGeometry} from '../../gnome-extension/lib/cards.js';
import {ClipboardHistory} from '../../gnome-extension/lib/clipboard.js';
import {liveModel} from '../../gnome-extension/lib/livecards.js';
import {PhotoFolders} from '../../gnome-extension/lib/photos.js';
import {PomodoroTimers, applyAction, cleanState, expired, freshState, nextPhase} from '../../gnome-extension/lib/pomodoro.js';
import {assertEqual, describe, it} from './harness.js';
import {sleep} from './helpers.js';

const OPTIONS = {work: 25, short_break: 5, long_break: 15, rounds: 2, notify: true};

describe('pomodoro transitions', () => {
    it('starts, pauses and resumes with the time left', () => {
        let state = applyAction(null, 'toggle', OPTIONS, 1000);
        assertEqual(state, {phase: 'work', running: true, ends_at: 2500, remaining: null, round: 1});
        state = applyAction(state, 'toggle', OPTIONS, 1600);
        assertEqual([state.running, state.remaining, state.ends_at], [false, 900, null]);
        state = applyAction(state, 'toggle', OPTIONS, 2000);
        assertEqual(state.ends_at, 2900);
    });

    it('goes work, short break, work, long break, then starts over', () => {
        let state = freshState();
        const phases = [];
        for (let step = 0; step < 5; step++) {
            state = nextPhase(state, OPTIONS);
            phases.push(`${state.phase}${state.round}`);
        }
        assertEqual(phases, ['short1', 'work2', 'long2', 'work1', 'short1']);
        assertEqual(nextPhase(freshState(), OPTIONS).remaining, 300);
    });

    it('expires only running sessions, and cleans untrusted state', () => {
        assertEqual(expired({running: true, ends_at: 10}, 10), true);
        assertEqual(expired({running: false, ends_at: 10}, 20), false);
        assertEqual(cleanState({phase: 'nap'}), null);
        assertEqual(cleanState({phase: 'work', running: true, ends_at: 'soon', round: 99}),
            {phase: 'work', running: false, ends_at: null, remaining: null, round: 12});
        assertEqual(applyAction({...freshState(), round: 3}, 'reset', OPTIONS, 0), freshState());
    });

    it('notifies once when a session ends and forgets removed widgets', async () => {
        const path = GLib.build_filenamev([GLib.dir_make_tmp('widgetry-pomodoro-XXXXXX'), 'pomodoro.json']);
        const notes = [];
        const timers = new PomodoroTimers({path, onExpire: (_widget, title) => notes.push(title)});
        const widget = {id: 'p1', type: 'pomodoro', options: OPTIONS};
        timers.act(widget, 'toggle', 100);
        timers.check([widget], 1599);
        assertEqual(notes, []);
        timers.check([widget], 1600);
        timers.check([widget], 1700);
        assertEqual(notes, ['Focus session done']);
        assertEqual(timers.state('p1').phase, 'short');
        await sleep(100);
        const saved = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(path)[1]));
        assertEqual(saved.timers.p1.phase, 'short');
        timers.check([], 1800);
        assertEqual(timers.state('p1'), null);
        timers.destroy();
    });
});

describe('clipboard history', () => {
    function fake(types = ['text/plain']) {
        const state = {text: '', types, set: []};
        let notify = null;
        const history = new ClipboardHistory({
            clipboard: {
                getText: callback => callback(state.text),
                setText: text => {
                    state.set.push(text);
                    state.text = text;
                    notify?.();
                },
                mimeTypes: () => state.types,
            },
            watch: callback => {
                notify = callback;
                return () => {
                    notify = null;
                };
            },
            now: () => 50,
        });
        const copy = text => {
            state.text = text;
            notify?.();
        };
        return {history, state, copy};
    }

    it('records new text, newest first, without duplicates', () => {
        const {history, copy} = fake();
        assertEqual(history.data(), null);
        history.setActive(true);
        copy('one');
        copy('two');
        copy('one');
        assertEqual(history.data().items.map(item => item.text), ['one', 'two']);
    });

    it('skips password-manager secrets and forgets everything when inactive', () => {
        const {history, state, copy} = fake();
        history.setActive(true);
        copy('visible');
        state.types = ['text/plain', 'x-kde-passwordManagerHint'];
        copy('hunter2');
        assertEqual(history.data().items.map(item => item.text), ['visible']);
        history.setActive(false);
        assertEqual(history.data(), null);
        history.setActive(true);
        assertEqual(history.data().items.map(item => item.text), []);
    });

    it('copies an entry back without recording it twice', () => {
        const {history, state, copy} = fake();
        history.setActive(true);
        copy('a');
        copy('b');
        history.copy(1);
        assertEqual(state.set, ['a']);
        assertEqual(history.data().items.map(item => item.text), ['a', 'b']);
        history.clear();
        assertEqual(history.data().items, []);
    });
});

describe('photo folders', () => {
    it('lists once per folder, then reports names and clicks ahead', async () => {
        const listed = [];
        const folders = new PhotoFolders(() => {}, {list: directory => {
            listed.push(directory);
            return Promise.resolve(directory === '/pics' ? ['a.jpg', 'b.png'] : null);
        }});
        const widget = {id: 'w', options: {directory: '/pics'}};
        assertEqual(folders.data(widget), null);
        await sleep(10);
        assertEqual(folders.data(widget), {directory: '/pics', names: ['a.jpg', 'b.png'], offset: 0});
        folders.next(widget);
        assertEqual(folders.data(widget).offset, 1);
        folders.data({id: 'x', options: {directory: '/gone'}});
        await sleep(10);
        assertEqual(folders.data({id: 'x', options: {directory: '/gone'}}), {error: 'no-folder'});
        assertEqual(listed, ['/pics', '/gone']);
        folders.destroy();
    });
});

describe('card actions', () => {
    it('finds row links and actions, buttons, and the card link in that order', () => {
        const model = {
            layout: 'list', link: 'https://github.com/notifications', empty: '',
            rows: [{label: 'A', detail: 'x', link: 'https://example.org/a'},
                {label: 'B', link: 'javascript:alert(1)'}, {label: 'C', action: 'copy:2'}],
            buttons: [{id: 'clear', label: 'Clear'}],
        };
        const height = cardHeight(model, 250);
        const geometry = listGeometry(model);
        assertEqual(geometry.height, height);
        const middle = place => place.y + place.height / 2;
        assertEqual(actionAt(model, 250, height, 100, middle(geometry.rows[0])),
            {kind: 'link', uri: 'https://example.org/a'});
        // An unsafe row link falls through to the card's own link.
        assertEqual(actionAt(model, 250, height, 100, middle(geometry.rows[1])),
            {kind: 'link', uri: 'https://github.com/notifications'});
        assertEqual(actionAt(model, 250, height, 100, middle(geometry.rows[2])), {kind: 'button', id: 'copy:2'});
        assertEqual(actionAt(model, 250, height, 100, geometry.buttonsY + 10), {kind: 'button', id: 'clear'});
    });

    it('gives the timer three buttons and plain cards no targets', () => {
        const now = new Date(2026, 11, 23, 14, 37, 5);
        const timer = liveModel('pomodoro', OPTIONS, now, null, '24h');
        const ids = actionTargets(timer, 250, cardHeight(timer, 250)).map(target => target.action.id);
        assertEqual(ids, ['toggle', 'skip', 'reset']);
        assertEqual(actionTargets({layout: 'list', rows: [{label: 'x'}], empty: ''}, 250, 96), []);
        assertEqual(actionTargets({layout: 'big', value: 'x', link: 'app:org.gnome.Software'}, 250, 96)
            .map(target => target.action), [{kind: 'link', uri: 'app:org.gnome.Software'}]);
    });
});
