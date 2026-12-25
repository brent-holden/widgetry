import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {BLOCKED, Online, imapStatus, readLocal, redirectTarget, soupFetch} from '../../gnome-extension/lib/online.js';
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

describe('redirectTarget', () => {
    it('resolves relative locations and compares normalized host[:port]', () => {
        assertEqual(redirectTarget('https://Example.com/a/b', '../c', ['example.com']), 'https://Example.com/c');
        assertEqual(redirectTarget('https://example.com/a', 'https://EXAMPLE.com/x', ['example.com']),
            'https://EXAMPLE.com/x');
        assertEqual(redirectTarget('https://example.com/a', '//example.com:443/x', ['example.com:443']),
            'https://example.com:443/x');
        // GLib normalizes the candidate and the allow-list entry alike.
        assertEqual(redirectTarget('https://example.com/a', 'https://example.com:0443/x', ['example.com:0443']),
            'https://example.com:443/x');
        assertEqual(redirectTarget('https://example.com/a', 'https://bücher.example/x', ['xn--bcher-kva.example']),
            'https://xn--bcher-kva.example/x');
        assertEqual(redirectTarget('https://example.com/a', 'https://bücher.example/x', ['bücher.example']),
            'https://xn--bcher-kva.example/x');
        assertEqual(redirectTarget('https://example.com/a', 'https://xn--bcher-kva.example/x', ['bücher.example']),
            'https://xn--bcher-kva.example/x');
        assertEqual(redirectTarget('https://example.com/a', 'https://faß.example/x', ['xn--fa-hia.example']),
            'https://xn--fa-hia.example/x');
        assertEqual(redirectTarget('https://example.com/a', 'https://βόλος.example/x', ['xn--nxasmm1c.example']),
            'https://xn--nxasmm1c.example/x');
        assertEqual(redirectTarget('https://example.com/a', 'https://example.com:/x', ['example.com']),
            'https://example.com/x');
    });

    it('refuses other hosts, ports, userinfo, downgrades and non-http(s)', () => {
        assertEqual(redirectTarget('https://example.com/a', '//evil.com/x', ['example.com']), BLOCKED);
        assertEqual(redirectTarget('https://example.com/a', 'https://example.com:443/x', ['example.com']), BLOCKED);
        assertEqual(redirectTarget('https://example.com/a', 'https://user:pass@example.com/x', ['example.com']),
            BLOCKED);
        // The HTTP stack must not see a different host than the check did.
        assertEqual(redirectTarget('https://example.com/a', 'https://user@evil.example@example.com/x',
            ['example.com']), BLOCKED);
        assertEqual(redirectTarget('https://example.com/a', 'https://example.com@evil.com/x', ['example.com']),
            BLOCKED);
        // IDNA 2003 (fass) and IDNA 2008 (xn--fa-hia) are different names.
        assertEqual(redirectTarget('https://example.com/a', 'https://faß.example/x', ['fass.example']), BLOCKED);
        assertEqual(redirectTarget('https://example.com/a', 'http://example.com/x', ['example.com']), BLOCKED);
        assertEqual(redirectTarget('https://example.com/a', 'file:///etc/passwd', ['example.com']), BLOCKED);
        assertEqual(redirectTarget('https://example.com/a', '', ['example.com']), null);
        assertEqual(redirectTarget('https://example.com/a', '   ', ['example.com']), null);
    });

    it('ignores allow-list entries that are not bare host[:port]', () => {
        const current = 'https://example.com/a';
        const location = 'https://example.com/x';
        for (const entry of ['user@example.com', 'user:pass@example.com', 'example.com/path',
            'example.com?query', 'example.com#fragment', 'example.com:bad', '', 'example.com:443:444'])
            assertEqual(redirectTarget(current, location, [entry]), BLOCKED);
        // The allow-list is normalized too: case, empty port and IPv6 brackets.
        assertEqual(redirectTarget(current, location, ['EXAMPLE.COM']), location);
        assertEqual(redirectTarget(current, location, ['example.com:']), location);
        assertEqual(redirectTarget('http://[::1]:8080/a', 'http://[::1]:8080/x', ['[::1]:8080']),
            'http://[::1]:8080/x');
    });

    it('treats missing/non-string locations as no redirect and malformed URLs as blocked', () => {
        const current = 'https://example.com/a';
        assertEqual(redirectTarget(current, null, ['example.com']), null);
        assertEqual(redirectTarget(current, undefined, ['example.com']), null);
        assertEqual(redirectTarget(current, 42, ['example.com']), null);
        assertEqual(redirectTarget(current, 'http://[::1', ['example.com']), BLOCKED);
    });
});

// A loopback HTTP server for redirect tests; `hits` records request paths.
function httpServer() {
    const server = new Soup.Server({});
    const hits = [];
    const bytes = text => new TextEncoder().encode(text);
    server.add_handler('/ok', (_server, msg) => {
        hits.push('/ok');
        msg.set_status(200, null);
        msg.set_response('application/json', Soup.MemoryUse.COPY, bytes('{"ok":true}'));
    });
    server.add_handler('/redirect', (_server, msg, _path, query) => {
        msg.set_status(302, null);
        msg.get_response_headers().append('Location', query?.to ?? '/ok');
        msg.set_response('text/plain', Soup.MemoryUse.COPY, bytes('redirect'));
    });
    server.add_handler('/empty', (_server, msg) => {
        msg.set_status(302, null);
        msg.get_response_headers().append('Location', '');
        msg.set_response('text/plain', Soup.MemoryUse.COPY, bytes(''));
    });
    server.add_handler('/status', (_server, msg, _path, query) => {
        hits.push(`/status${query?.code ?? ''}`);
        msg.set_status(Number(query?.code ?? 302), null);
        msg.get_response_headers().append('Location', query?.to ?? '/ok');
    });
    server.add_handler('/file', (_server, msg) => {
        msg.set_status(302, null);
        msg.get_response_headers().append('Location', 'file:///etc/passwd');
    });
    server.add_handler('/loop', (_server, msg) => {
        hits.push('/loop');
        msg.set_status(302, null);
        msg.get_response_headers().append('Location', '/loop');
    });
    server.listen_local(0, Soup.ServerListenOptions.IPV4_ONLY);
    return {
        hits,
        base: `http://127.0.0.1:${server.get_uris()[0].get_port()}`,
        port: server.get_uris()[0].get_port(),
        stop: () => server.disconnect(),
    };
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

describe('weather provider', () => {
    const fakeProvider = {
        id: 'fake',
        name: 'Fake',
        forecastUrl: () => 'https://fake.invalid/forecast',
        parseForecast: () => ({}),
        geocodingUrl: () => 'https://fake.invalid/geocode',
        parseGeocoding: () => [],
        airQualityUrl: (latitude, longitude) =>
            `https://fake.invalid/air?lat=${latitude}&lon=${longitude}`,
        parseAirQuality: raw => ({
            fake: JSON.parse(new TextDecoder().decode(raw)).marker === 'fake-air' ? 'air' : 'wrong',
        }),
        cloudsUrl: (latitude, longitude) =>
            `https://fake.invalid/clouds?lat=${latitude}&lon=${longitude}`,
        parseClouds: raw => (
            JSON.parse(new TextDecoder().decode(raw)).marker === 'fake-clouds' ? [[123, 4]] : []),
    };

    it('uses the injected provider for air quality and stargazing', networked(async () => {
        const {fetch, calls} = fakeFetch({
            [`GET ${fakeProvider.airQualityUrl(1, 2)}`]: [[200, new TextEncoder().encode(
                '{"marker":"fake-air"}')]],
            [`GET ${fakeProvider.cloudsUrl(1, 2)}`]: [[200, new TextEncoder().encode(
                '{"marker":"fake-clouds"}')]],
        });
        const online = new Online(() => {}, {fetch, weatherProvider: fakeProvider});
        const air = await settle(online, card('air_quality', {latitude: 1, longitude: 2}));
        assertEqual(air, {fake: 'air'});
        const clouds = await settle(online, card('stargazing', {latitude: 1, longitude: 2}));
        assertEqual(clouds, [[123, 4]]);
        assertEqual(calls.map(call => call.url), [
            fakeProvider.airQualityUrl(1, 2), fakeProvider.cloudsUrl(1, 2),
        ]);
        online.destroy();
    }));

    it('uses Open-Meteo for air quality and stargazing by default', networked(async () => {
        const {fetch, calls} = fakeFetch({
            [`GET ${sources.airQualityUrl(1, 2)}`]: [[200, new TextEncoder().encode(
                '{"current":{"us_aqi":7}}')]],
            [`GET ${sources.cloudsUrl(1, 2)}`]: [[200, new TextEncoder().encode(
                '{"hourly":{"time":[1],"cloud_cover":[20]}}')]],
        });
        const online = new Online(() => {}, {fetch});
        const air = await settle(online, card('air_quality', {latitude: 1, longitude: 2}));
        assertEqual(air.us_aqi, 7);
        const clouds = await settle(online, card('stargazing', {latitude: 1, longitude: 2}));
        assertEqual(clouds, [[1, 20]]);
        assertEqual(calls.map(call => call.url), [
            sources.airQualityUrl(1, 2), sources.cloudsUrl(1, 2),
        ]);
        online.destroy();
    }));

    it('treats a null weather provider as Open-Meteo', networked(async () => {
        const {fetch} = fakeFetch({
            [`GET ${sources.airQualityUrl(1, 2)}`]: [[200, new TextEncoder().encode(
                '{"current":{"us_aqi":7}}')]],
        });
        const online = new Online(() => {}, {fetch, weatherProvider: null});
        const air = await settle(online, card('air_quality', {latitude: 1, longitude: 2}));
        assertEqual(air.us_aqi, 7);
        online.destroy();
    }));
});

describe('pinned redirects', () => {
    it('follows allow-listed hops only and leaves other callers automatic', networked(async () => {
        const server = httpServer();
        if (!loopbackWorks(server.port)) {
            server.stop();
            return;
        }
        const other = httpServer();
        const session = new Soup.Session({timeout: 5});
        try {
            const host = `127.0.0.1:${server.port}`;
            assertEqual((await soupFetch(session, `${server.base}/ok`, {allowedHosts: [host]}))[0], 200);
            const relative = await soupFetch(session, `${server.base}/redirect?to=/ok`, {allowedHosts: [host]});
            assertEqual([relative[0], JSON.parse(new TextDecoder().decode(relative[1])).ok], [200, true]);

            let before = server.hits.length;
            const crossHost = await soupFetch(session,
                `${server.base}/redirect?to=${encodeURIComponent(`http://localhost:${server.port}/ok`)}`,
                {allowedHosts: [host]});
            assertEqual(crossHost[0], BLOCKED);
            assertEqual(server.hits.length, before);

            const otherPort = await soupFetch(session,
                `${server.base}/redirect?to=${encodeURIComponent(`${other.base}/ok`)}`,
                {allowedHosts: [host]});
            assertEqual(otherPort[0], BLOCKED);
            assertEqual(other.hits, []);

            const loop = await soupFetch(session, `${server.base}/loop`, {allowedHosts: [host]});
            assertEqual(loop[0], BLOCKED);
            assertEqual(server.hits.filter(path => path === '/loop').length, 6);

            const empty = await soupFetch(session, `${server.base}/empty`, {allowedHosts: [host]});
            assertEqual(empty[0], 302);

            const userinfo = await soupFetch(session,
                `${server.base}/redirect?to=${encodeURIComponent(`http://user@${host}/ok`)}`,
                {allowedHosts: [host]});
            assertEqual(userinfo[0], BLOCKED);

            // Every redirect status used by the manual loop is followed.
            for (const code of [301, 302, 303, 307, 308]) {
                const result = await soupFetch(session,
                    `${server.base}/status?code=${code}&to=/ok`, {allowedHosts: [host]});
                assertEqual([result[0], JSON.parse(new TextDecoder().decode(result[1])).ok], [200, true]);
            }

            // Non-http(s) targets are refused before any local/file access.
            const file = await soupFetch(session, `${server.base}/file`, {allowedHosts: [host]});
            assertEqual(file[0], BLOCKED);

            // An empty allow-list still permits direct requests, but no hops.
            assertEqual((await soupFetch(session, `${server.base}/ok`, {allowedHosts: []}))[0], 200);
            const noHop = await soupFetch(session, `${server.base}/redirect?to=/ok`, {allowedHosts: []});
            assertEqual(noHop[0], BLOCKED);

            // No allowedHosts: libsoup keeps following redirects as before.
            before = server.hits.length;
            const automatic = await soupFetch(session,
                `${server.base}/redirect?to=${encodeURIComponent(`http://localhost:${server.port}/ok`)}`);
            assertEqual([automatic[0], JSON.parse(new TextDecoder().decode(automatic[1])).ok], [200, true]);
            assertEqual(server.hits.length > before, true);
        } finally {
            session.abort();
            server.stop();
            other.stop();
        }
    }));
});
