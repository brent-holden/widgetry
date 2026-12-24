import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Online, imapStatus, readLocal} from '../../gnome-extension/lib/online.js';
import * as sources from '../../gnome-extension/lib/sources.js';
import {assertEqual, describe, it} from './harness.js';
import {sleep} from './helpers.js';

const fixture = name => {
    const [, bytes] = GLib.file_get_contents(`tests/fixtures/sources/${name}`);
    return bytes;
};

// Replies by "METHOD url"; a list is consumed in order, its last entry repeats.
function fakeFetch(replies) {
    const calls = [];
    const fetch = (url, options = {}) => {
        const method = options.method ?? 'GET';
        calls.push({url, method, headers: options.headers ?? {}, body: options.body ?? null});
        const queue = replies[`${method} ${url}`];
        if (!queue)
            return Promise.resolve([null, new Uint8Array()]);
        return Promise.resolve(queue.length > 1 ? queue.shift() : queue[0]);
    };
    return {fetch, calls};
}

// tests/headless.sh disables the network and host access; these tests use
// fakes and a localhost server, so lift both for their duration.
function networked(body) {
    return async () => {
        const names = ['WIDGETRY_WEATHER_OFFLINE', 'WIDGETRY_NO_HOST_ACCESS'];
        const saved = names.map(name => GLib.getenv(name));
        names.forEach(name => GLib.unsetenv(name));
        try {
            await body();
        } finally {
            names.forEach((name, index) => {
                if (saved[index] !== null)
                    GLib.setenv(name, saved[index], true);
            });
        }
    };
}

const card = (type, options) => ({id: `${type}-1`, type, refresh: 60, options});

// Online's first call starts the request; the second returns its result.
async function settle(online, widget) {
    online.data(widget);
    await sleep(20);
    return online.data(widget);
}

describe('online fetchers', () => {
    it('asks for a GitHub token and maps a 401 to auth', networked(async () => {
        const {fetch, calls} = fakeFetch({[`GET ${sources.githubUrl(false)}`]: [[401, new Uint8Array()]]});
        let token = null;
        const online = new Online(() => {}, {fetch, secret: () => token});
        const widget = card('github', {count: 5, participating: false});
        assertEqual(online.data(widget).error, 'no-token');
        assertEqual(calls.length, 0);
        token = 'ghp_secret';
        assertEqual((await settle(online, widget)).error, 'auth');
        assertEqual(calls[0].headers.Authorization, 'Bearer ghp_secret');
        online.destroy();
    }));

    it('logs in to Pi-hole once and reuses the session', networked(async () => {
        const base = 'http://pi.hole';
        const {fetch, calls} = fakeFetch({
            [`GET ${base}/api/stats/summary`]: [[401, new Uint8Array()], [200, fixture('pihole-summary.json')]],
            [`POST ${base}/api/auth`]: [[200, fixture('pihole-auth.json')]],
            [`GET ${base}/api/dns/blocking`]: [[200, new TextEncoder().encode('{"blocking": "enabled"}')]],
        });
        const online = new Online(() => {}, {fetch, secret: (id, name, bound) =>
            (name === 'password' && bound === base ? 'app-pass' : null)});
        const data = await settle(online, card('pihole', {url: base}));
        assertEqual([data.blocking, data.summary.total], ['enabled', 48213]);
        assertEqual(JSON.parse(calls[1].body), {password: 'app-pass'});
        assertEqual(calls[2].headers, {'X-FTL-SID': 'vFA+EP4MQ5JJvJg+3Q2Jnw='});
        online.destroy();
    }));

    it('withholds a Syncthing request without a key for another computer', networked(async () => {
        const {fetch, calls} = fakeFetch({});
        const online = new Online(() => {}, {fetch, secret: () => null});
        assertEqual((await settle(online, card('syncthing', {url: 'http://nas.lan:8384'}))).error, 'no-token');
        assertEqual(calls, []);
        online.destroy();
    }));

    it('posts each tracking number to Ship24', networked(async () => {
        const {fetch, calls} = fakeFetch({[`POST ${sources.SHIP24_URL}`]: [[201, fixture('ship24.json')]]});
        const online = new Online(() => {}, {fetch, secret: () => 'key'});
        const data = await settle(online, card('packages', {parcels: ['Boots=1Z999AA10123456784']}));
        assertEqual(data.parcels[0].milestone, 'out_for_delivery');
        assertEqual(JSON.parse(calls[0].body), {trackingNumber: '1Z999AA10123456784'});
        online.destroy();
    }));

    it('reads regular files only', networked(async () => {
        const dir = GLib.dir_make_tmp('widgetry-online-XXXXXX');
        const todo = GLib.build_filenamev([dir, 'todo.txt']);
        GLib.file_set_contents(todo, '(A) Call the plumber due:2026-12-22\n');
        const online = new Online(() => {}, {fetch: fakeFetch({}).fetch});
        const data = await settle(online, card('tasks', {file: todo, count: 5, show_done: false}));
        assertEqual(data.tasks[0].priority, 'A');
        assertEqual(await readLocal(dir), null);
        assertEqual(await readLocal(GLib.build_filenamev([dir, 'missing'])), null);
        online.destroy();
        GLib.unlink(todo);
        GLib.rmdir(dir);
    }));
});

// A scripted IMAP server on localhost (plain TCP; the client uses TLS outside tests).
function imapServer(password) {
    const service = new Gio.SocketService();
    const port = service.add_any_inet_port(null);
    const seen = [];
    service.connect('incoming', (_service, connection) => {
        const input = new Gio.DataInputStream({base_stream: connection.get_input_stream()});
        const output = connection.get_output_stream();
        const send = text => output.write_all(new TextEncoder().encode(text), null);
        send('* OK IMAP4rev1 ready\r\n');
        const next = () => input.read_line_async(GLib.PRIORITY_DEFAULT, null, (source, result) => {
            const [line] = source.read_line_finish_utf8(result);
            if (line === null)
                return;
            const command = line.replace(/\r$/, '');
            seen.push(command);
            const [tag, verb] = command.split(' ');
            if (verb === 'LOGIN') {
                send(command.endsWith(` ${sources.imapQuote(password)}`) ? `${tag} OK logged in\r\n` : `${tag} NO bad login\r\n`);
            } else if (verb === 'STATUS') {
                send('* STATUS "INBOX" (MESSAGES 231 UNSEEN 3)\r\n');
                send(`${tag} OK done\r\n`);
            } else if (verb === 'LOGOUT') {
                send('* BYE\r\n');
                send(`${tag} OK bye\r\n`);
                connection.close(null);
                return;
            }
            next();
        });
        next();
        return true;
    });
    service.start();
    return {port, seen, stop: () => service.stop()};
}

// tests/headless.sh runs in a network namespace where even loopback is down.
function loopbackWorks(port) {
    try {
        new Gio.SocketClient({timeout: 2}).connect_to_host('127.0.0.1', port, null).close(null);
        return true;
    } catch (_error) {
        print('# skipped: no loopback network here');
        return false;
    }
}

describe('imapStatus', () => {
    it('logs in, reads STATUS and logs out', networked(async () => {
        const server = imapServer('p"w');
        if (!loopbackWorks(server.port)) {
            server.stop();
            return;
        }
        const result = await imapStatus('127.0.0.1', server.port, 'me', 'p"w', 'INBOX', null, {tls: false});
        assertEqual(result, {unread: 3, total: 231});
        assertEqual(server.seen, ['a1 LOGIN "me" "p\\"w"', 'a2 STATUS "INBOX" (MESSAGES UNSEEN)', 'a3 LOGOUT']);
        server.stop();
    }));

    it('reports a rejected login and refuses line breaks', networked(async () => {
        const server = imapServer('right');
        if (!loopbackWorks(server.port)) {
            server.stop();
            return;
        }
        assertEqual(await imapStatus('127.0.0.1', server.port, 'me', 'wrong', 'INBOX', null, {tls: false}),
            {error: 'auth'});
        assertEqual(await imapStatus('127.0.0.1', server.port, 'me', 'a\r\nb', 'INBOX', null, {tls: false}),
            {error: 'auth'});
        server.stop();
    }));
});
