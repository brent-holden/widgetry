// *arr card (Sonarr, Radarr): phase 9b review fixes.
//
// B1 (blocking): Radarr stores release dates as midnight UTC and compares
//     instants on the server, so the request window is widened by a day on
//     each side and cut back to the local window by the parser. Checked in a
//     fresh process under a negative UTC offset (GJS caches the time zone).
// B2 (blocking): the default service id is inserted before the closing
//     brace, keeping everything the user typed in place (the prefs host
//     smoke test checks the cursor in the real editor).
// N1: problem and health rows count toward the row limit.
// N2: upcoming items outside today's local window are never shown, even
//     from data reused after midnight.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    arrCacheKey, arrModel, attentionLimit, calendarWindow, configuredServices, parseHealth,
    parseQueue, parseRadarrCalendar, parseSonarrCalendar, parseTimeLeft, problemText, queueState,
    radarr, serverHost, serviceSecretBound, serviceSecretName, sonarr, staleLimit, whenLabel,
} from '../../gnome-extension/lib/arr.js';
import {normalizeConfig, recordErrors, validateConfig, WIDGET_DEFAULTS} from '../../gnome-extension/lib/config.js';
import {BLOCKED, Online} from '../../gnome-extension/lib/online.js';
import {
    defaultRecordId, parseServiceRecord, RECORD_OPTIONS, SERVICE_SECRET, validateServiceRecord,
    withServiceId,
} from '../../gnome-extension/lib/records.js';
import {assert, assertEqual, describe, it} from './harness.js';
import {sleep} from './helpers.js';

const ROOT = GLib.get_current_dir();
const ARR_MODULE = Gio.File.new_for_path(`${ROOT}/gnome-extension/lib/arr.js`).get_uri();
const DIR = 'tests/fixtures/services/arr';
const fixture = name => JSON.parse(new TextDecoder().decode(GLib.file_get_contents(`${DIR}/${name}`)[1]));
const responses = fixture('responses.json');
const configs = fixture('configs.json');

// Runs `code` (which prints JSON) in a fresh gjs with TZ set.
function inZone(zone, code) {
    const gjs = GLib.find_program_in_path('gjs');
    assert(gjs, 'gjs is required for the timezone probe');
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
    });
    launcher.set_cwd(ROOT);
    launcher.setenv('TZ', zone, true);
    const process = launcher.spawnv([gjs, '-c', code]);
    const [, stdout, stderr] = process.communicate_utf8(null, null);
    assert(process.get_successful(), `timezone probe failed: ${stderr}`);
    return JSON.parse(stdout);
}

describe('arr: Radarr calendar window (B1)', () => {
    it('keeps today\'s midnight-UTC release west of UTC', () => {
        const result = inZone('America/Los_Angeles', `
import('${ARR_MODULE}').then(m => {
    const now = new Date(2026, 11, 28, 9, 0, 0);
    const window = m.calendarWindow(now, 7);
    const request = m.radarr.calendarRequest('http://192.0.2.30:7878', 'k', window);
    const start = decodeURIComponent(/start=([^&]+)/.exec(request.url)[1]);
    const end = decodeURIComponent(/end=([^&]+)/.exec(request.url)[1]);
    const sonarrStart = decodeURIComponent(/start=([^&]+)/.exec(
        m.sonarr.calendarRequest('http://192.0.2.30:8989', 'k', window).url)[1]);
    const items = m.parseRadarrCalendar([
        {id: 1, title: 'Today Digital', year: 2026, digitalRelease: '2026-12-28T00:00:00Z'},
        {id: 2, title: 'Yesterday', year: 2026, digitalRelease: '2026-12-27T00:00:00Z'},
        {id: 3, title: 'Last Day', year: 2027, inCinemas: '2027-01-03T00:00:00Z'},
        {id: 4, title: 'After Window', year: 2027, inCinemas: '2027-01-04T00:00:00Z'},
    ], window);
    const model = m.arrModel(
        {services: ['{"id":"r","kind":"radarr","url":"http://192.0.2.30:7878"}'], days: 7, count: 6},
        {services: [{id: 'r', queue: {total: 0, items: [], counts: {}}, upcoming: items,
            health: {issues: [], errors: 0, warnings: 0}}]}, now);
    print(JSON.stringify({
        offset: now.getTimezoneOffset(), start, end, sonarrStart,
        titles: items.map(item => item.title),
        days: items.map(item => new Date(item.at * 1000).getDate()),
        values: model.rows.map(row => row.value),
    }));
}).catch(error => printerr(String(error?.stack ?? error)));
`);
        assert(result.offset > 0, `expected a negative UTC offset, got ${result.offset}`);
        // The request reaches back past midnight UTC of today's date ...
        assert(result.start <= '2026-12-28T00:00:00.000Z', `start ${result.start}`);
        assert(result.end >= '2027-01-04T00:00:00.000Z', `end ${result.end}`);
        // ... while Sonarr's instant-based window is unchanged.
        assertEqual(result.sonarrStart, '2026-12-28T08:00:00.000Z');
        assertEqual(result.titles, ['Today Digital (2026)', 'Last Day (2027)']);
        assertEqual(result.days, [28, 3]);
        assertEqual(result.values, ['Today', 'Sun']);
    });

    it('keeps the last day of the window east of UTC', () => {
        const result = inZone('Asia/Tokyo', `
import('${ARR_MODULE}').then(m => {
    const now = new Date(2026, 11, 28, 9, 0, 0);
    const window = m.calendarWindow(now, 7);
    const request = m.radarr.calendarRequest('http://192.0.2.30:7878', 'k', window);
    const end = decodeURIComponent(/end=([^&]+)/.exec(request.url)[1]);
    const items = m.parseRadarrCalendar([
        {id: 1, title: 'Today', digitalRelease: '2026-12-28T00:00:00Z'},
        {id: 2, title: 'Last Day', physicalRelease: '2027-01-03T00:00:00Z'},
    ], window);
    print(JSON.stringify({offset: now.getTimezoneOffset(), end, titles: items.map(item => item.title)}));
}).catch(error => printerr(String(error?.stack ?? error)));
`);
        assert(result.offset < 0, `expected a positive UTC offset, got ${result.offset}`);
        assert(result.end >= '2027-01-04T00:00:00.000Z', `end ${result.end}`);
        assertEqual(result.titles, ['Today', 'Last Day']);
    });
});

describe('arr: default ids keep the typed text (B2)', () => {
    it('inserts the id before the closing brace and keeps spacing', () => {
        const line = '{"kind": "sonarr",  "url": "http://127.0.0.1:8989/" }';
        const filled = withServiceId(line);
        assert(filled.startsWith(line.slice(0, -1)), filled);
        assert(/,"id":"sonarr-[0-9a-f]{8}"\}$/.test(filled), filled);
        assertEqual(parseServiceRecord(filled), parseServiceRecord(line));
        assertEqual(withServiceId(filled), null);
    });

    it('leaves explicit ids and invalid lines alone', () => {
        assertEqual(withServiceId('{"id":"tv","kind":"sonarr","url":"http://h:8989"}'), null);
        assertEqual(withServiceId('{"kind":"sonarr","url":"http://h:89'), null);
        assertEqual(withServiceId('{"kind":"lidarr","url":"http://h:8686"}'), null);
    });
});

describe('arr: row budget (N1)', () => {
    it('leaves room for the queue and calendar', () => {
        const rows = Array.from({length: 6}, (_, index) => ({
            label: `Problem ${index}`, value: 'Offline', detail: '', tone: index ? 'warn' : 'bad',
            service: `S${index}`,
        }));
        const shown = attentionLimit(rows, 6, 10);
        assertEqual(shown.length, 3);
        assertEqual(shown[2].label, '4 more issues');
        assertEqual(shown[2].detail, 'S2, S3, S4, S5');
        assertEqual(attentionLimit(rows, 6, 0).length, 6);
        assertEqual(attentionLimit(rows.slice(0, 2), 1, 5).map(row => row.label), ['2 issues']);
        assertEqual(attentionLimit([], 6, 5), []);
    });

    it('never lets health rows crowd out every queue and upcoming row', () => {
        const now = new Date(2026, 11, 28, 10, 0, 0);
        const window = calendarWindow(now, 7);
        const health = {
            issues: Array.from({length: 3}, (_, index) =>
                ({type: 'warning', source: 'Check', message: `Warning ${index}`})),
            errors: 0, warnings: 3,
        };
        const queue = sonarr.parseQueue(responses['sonarr-queue'].body, now.getTime() / 1000);
        const upcoming = radarr.parseCalendar(responses['radarr-calendar'].body, window);
        const options = {...configs['sonarr-and-radarr'], count: 4};
        const model = arrModel(options, {services: [
            {id: 'sonarr', queue, upcoming: [], health},
            {id: 'radarr', queue: {total: 0, items: [], counts: {}}, upcoming, health},
        ]}, now);
        assertEqual(model.rows.length, 4);
        assert(model.rows.some(row => row.link?.endsWith('/activity/queue')), JSON.stringify(model.rows));
        assert(model.rows.some(row => row.link?.endsWith('/calendar')), JSON.stringify(model.rows));
        assert(model.rows.every(row => !('service' in row)), 'internal service field leaked');
        assert(model.headlineDetail.includes('6 warnings'), model.headlineDetail);
    });
});

describe('arr: upcoming after midnight (N2)', () => {
    it('drops items from before today in reused data', () => {
        const yesterday = new Date(2026, 11, 28, 10, 0, 0);
        const upcoming = sonarr.parseCalendar(responses['sonarr-calendar'].body,
            calendarWindow(yesterday, 7));
        assert(upcoming.some(item => item.title === 'Lantern House'), 'fixture changed');
        const nextDay = new Date(2026, 11, 29, 0, 5, 0);
        const model = arrModel({...configs['sonarr-and-radarr'], services: [configs['sonarr-and-radarr'].services[0]]},
            {services: [{id: 'sonarr', queue: {total: 0, items: [], counts: {}}, upcoming,
                health: {issues: [], errors: 0, warnings: 0}, stale: true, last_error: 'unreachable'}]},
            nextDay);
        const labels = model.rows.map(row => row.label);
        assert(!labels.includes('Lantern House'), JSON.stringify(labels));
        for (const row of model.rows.filter(item => item.link?.endsWith('/calendar')))
            assert(!row.value.startsWith('Dec 28'), row.value);
    });
});

// -- Unit A test-engineering coverage ---------------------------------------
//
// The tests below exercise the public parser/model/config surface plus the
// Online integration with injected fetch/secret. They avoid the GTK editor
// (the prefs host smoke owns that) and the live network.

const NOW = new Date(2026, 11, 28, 10, 0, 0);
const localIso = (year, month, day, hour = 12, minute = 0) =>
    new Date(year, month, day, hour, minute, 0, 0).toISOString();
const jsonBytes = value => new TextEncoder().encode(JSON.stringify(value));
const emptyQueue = () => ({total: 0, items: [], counts: {}});
const okHealth = () => ({issues: [], errors: 0, warnings: 0, notices: 0});
const serviceResult = (id, extra = {}) => ({
    id, queue: emptyQueue(), upcoming: [], health: okHealth(), ...extra,
});
const queueItem = (state, extra = {}) => ({
    id: 'q1', title: 'Release', state, progress: null, size_bytes: null,
    remaining_bytes: null, eta: null, message: '', client: '', ...extra,
});
const upcomingItem = (title, at, extra = {}) => ({
    id: title, title, subtitle: '', at, date_only: false, release: '', has_file: false, ...extra,
});
const oneService = (extra = '') => ({
    services: [`{"id":"s","kind":"sonarr","url":"http://192.0.2.40:8989"${extra}}`],
    days: 7, count: 6,
});

// Replies are selected by request path so a midnight rollover cannot make a
// calendar URL differ between the test's setup and Online's request.
function fakeFetch(route) {
    const calls = [];
    const fetch = (url, options = {}) => {
        const call = {
            url,
            method: options.method ?? 'GET',
            headers: options.headers ?? {},
            body: options.body ?? null,
            allowedHosts: options.allowedHosts ?? null,
        };
        calls.push(call);
        return Promise.resolve(route(call, calls.length));
    };
    return {fetch, calls};
}

function apiRoute(handlers) {
    return call => {
        if (call.url.includes('/api/v3/queue'))
            return handlers.queue(call);
        if (call.url.includes('/api/v3/calendar'))
            return handlers.calendar ? handlers.calendar(call) : [200, jsonBytes([])];
        if (call.url.includes('/api/v3/health'))
            return handlers.health ? handlers.health(call) : [200, jsonBytes([])];
        return [null, new Uint8Array()];
    };
}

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

async function settle(online, widget) {
    online.data(widget);
    await sleep(20);
    return online.data(widget);
}

const card = options => ({id: 'arr-1', type: 'arr', refresh: 60, options});
const sonarrBase = 'http://192.0.2.30:8989';
const radarrBase = 'http://192.0.2.30:7878';

describe('arr: queue parsing', () => {
    it('reads the paged Sonarr queue, totals, states, ETA, and progress', () => {
        const parsed = parseQueue('sonarr', responses['sonarr-queue'].body, NOW.getTime() / 1000);
        assertEqual(parsed.total, 9);
        assertEqual(parsed.counts, {
            downloading: 1, queued: 1, paused: 1, importing: 1, warning: 1, error: 1, other: 0,
        });
        assertEqual(parsed.items.map(item => [item.title, item.state]), [
            ['Northern Lights S02E05', 'downloading'],
            ['Harbor Watch S01E03', 'warning'],
            ['Quiet Orbit S04E01', 'error'],
            ['Paper Cities S01E08', 'queued'],
            ['Copper Road S03E02', 'paused'],
            ['Glass Valley S01E01', 'importing'],
        ]);
        const [first, blocked, failed] = parsed.items;
        assertEqual([first.progress, first.eta, first.size_bytes, first.remaining_bytes, first.client],
            [0.75, 750, 2147483648, 536870912, 'SABnzbd']);
        assertEqual(blocked.message, 'Unable to parse episode numbers from file name');
        assertEqual(failed.message, 'Download failed: not enough repair blocks');
        assertEqual(parsed.items[5].progress, 1);
    });

    it('reads Radarr titles, day-long time left, delay, and unavailable clients', () => {
        const parsed = parseQueue('radarr', responses['radarr-queue'].body, NOW.getTime() / 1000);
        assertEqual(parsed.total, 3);
        assertEqual(parsed.counts, {
            downloading: 1, queued: 1, paused: 0, importing: 0, warning: 1, error: 0, other: 0,
        });
        assertEqual(parsed.items.map(item => [item.title, item.state, item.eta]), [
            ['The Long Meridian (2026)', 'downloading', 93784],
            ['Small Hours (2025)', 'queued', null],
            ['Ash and Ember (2024)', 'warning', null],
        ]);
        assertEqual(parsed.items[2].message, 'Download client unavailable');
    });

    it('keeps the full total of a legacy unpaged queue beyond the row cap', () => {
        const records = Array.from({length: 100}, (_, index) => ({
            id: index, title: `Release ${index}`, status: 'queued',
        }));
        const parsed = parseQueue('sonarr', records, NOW.getTime() / 1000);
        assertEqual([parsed.total, parsed.items.length, parsed.counts.queued], [100, 50, 50]);
        const one = parseQueue('radarr', responses['radarr-queue-legacy-array'].body, NOW.getTime() / 1000);
        assertEqual([one.total, one.items.length, one.items[0].title],
            [1, 1, 'The Long Meridian (2026)']);
    });

    it('falls back to the record count when totalRecords is absent or invalid', () => {
        const records = [{id: 1, title: 'One', status: 'queued'}, {id: 2, title: 'Two', status: 'queued'}];
        assertEqual(parseQueue('sonarr', {records}, NOW.getTime() / 1000).total, 2);
        assertEqual(parseQueue('sonarr', {records, totalRecords: '7'}, NOW.getTime() / 1000).total, 7);
        assertEqual(parseQueue('sonarr', {records, totalRecords: -3}, NOW.getTime() / 1000).total, 2);
        assertEqual(parseQueue('sonarr', jsonBytes({records}), NOW.getTime() / 1000).total, 2);
    });

    it('rejects payloads that are not a queue', () => {
        for (const payload of [null, '', 'not json', '{}', {records: 'no'}, 42])
            assertEqual(parseQueue('sonarr', payload), null);
    });

    it('maps every tracked and client state', () => {
        const cases = [
            [{status: 'downloading'}, 'downloading'],
            [{status: 'queued'}, 'queued'],
            [{status: 'paused'}, 'paused'],
            [{status: 'delay'}, 'queued'],
            [{status: 'completed'}, 'importing'],
            [{status: 'other', trackedDownloadState: 'importPending'}, 'importing'],
            [{status: 'other', trackedDownloadState: 'importing'}, 'importing'],
            [{status: 'completed', trackedDownloadStatus: 'warning', trackedDownloadState: 'importBlocked'}, 'warning'],
            [{status: 'failed'}, 'error'],
            [{status: 'other', trackedDownloadState: 'failedPending'}, 'error'],
            [{status: 'other', trackedDownloadStatus: 'error'}, 'error'],
            [{status: 'warning'}, 'warning'],
            [{status: 'downloadClientUnavailable'}, 'warning'],
            [{status: 'fallback'}, 'other'],
            [{status: 'unknown'}, 'other'],
            [{}, 'other'],
        ];
        for (const [record, expected] of cases)
            assertEqual(queueState(record), expected, JSON.stringify(record));
    });

    it('parses .NET TimeSpan time left and rejects malformed values', () => {
        assertEqual(parseTimeLeft('00:12:30'), 750);
        assertEqual(parseTimeLeft('1.02:03:04'), 93784);
        assertEqual(parseTimeLeft('1:02:03'), 3723);
        assertEqual(parseTimeLeft('00:00:00.5'), 0);
        for (const value of ['', '12:34', 'soon', null, undefined, '1.2.3.4'])
            assertEqual(parseTimeLeft(value), null, String(value));
    });

    it('uses estimatedCompletionTime only when timeleft is unreadable', () => {
        const nowSeconds = Math.floor(NOW.getTime() / 1000);
        const done = new Date((nowSeconds + 125) * 1000).toISOString();
        const base = {id: 1, title: 'Release', size: 200, sizeleft: 50, status: 'downloading'};
        const fallback = parseQueue('radarr', {records: [
            {...base, timeleft: '', estimatedCompletionTime: done},
        ]}, nowSeconds).items[0];
        assertEqual([fallback.eta, fallback.progress], [125, 0.75]);
        const past = parseQueue('radarr', {records: [
            {...base, timeleft: null, estimatedCompletionTime: '2020-01-01T00:00:00Z'},
        ]}, nowSeconds).items[0];
        assertEqual(past.eta, null);
        const queued = parseQueue('radarr', {records: [
            {...base, status: 'queued', timeleft: '00:01:00', estimatedCompletionTime: done},
        ]}, nowSeconds).items[0];
        assertEqual(queued.eta, null);
    });

    it('clamps progress and leaves it unknown without sizes', () => {
        const progress = record => parseQueue('radarr', {records: [record]}).items[0].progress;
        assertEqual(progress({title: 'x', size: 200, sizeleft: 250}), 0);
        assertEqual(progress({title: 'x', size: 200, sizeleft: 0}), 1);
        assertEqual(progress({title: 'x', size: 0, sizeleft: 0}), null);
        assertEqual(progress({title: 'x', size: 200}), null);
    });
});

describe('arr: calendar parsing', () => {
    const window = calendarWindow(new Date(2026, 11, 28, 9, 0, 0), 7);

    it('keeps Sonarr episodes in the local window and labels TBA/missing series', () => {
        const items = parseSonarrCalendar([
            {id: 1, seasonNumber: 2, episodeNumber: 5, title: 'Thaw',
                airDateUtc: localIso(2026, 11, 29, 2), series: {title: 'Northern Lights'}, hasFile: true},
            {id: 2, seasonNumber: 1, episodeNumber: 4, title: 'TBA',
                airDateUtc: localIso(2026, 11, 30, 1), series: {title: 'Harbor Watch'}},
            {id: 3, seasonNumber: 5, episodeNumber: 10, title: 'Finale',
                airDateUtc: localIso(2026, 11, 28, 6)},
            {id: 4, title: 'Standalone', airDateUtc: localIso(2026, 11, 29, 12)},
            {id: 5, seasonNumber: 1, episodeNumber: 1, airDateUtc: localIso(2026, 11, 29, 13)},
            {id: 6, title: 'Outside', airDateUtc: localIso(2027, 0, 4, 0)},
            {id: 7, title: 'Bad date', airDateUtc: 'not a date'},
        ], window);
        assertEqual(items.map(item => item.title), [
            'Finale', 'Northern Lights', 'Standalone', 'Unknown series', 'Harbor Watch',
        ]);
        const byTitle = Object.fromEntries(items.map(item => [item.title, item]));
        assertEqual(byTitle['Northern Lights'].subtitle, 'S02E05 · Thaw');
        assertEqual(byTitle['Northern Lights'].has_file, true);
        assertEqual(byTitle['Harbor Watch'].subtitle, 'S01E04');
        assertEqual(byTitle.Finale.subtitle, 'S05E10');
        assertEqual(byTitle.Standalone.subtitle, '');
        assertEqual(byTitle['Unknown series'].subtitle, 'S01E01');
    });

    it('sorts and caps Sonarr entries', () => {
        const payload = Array.from({length: 60}, (_, index) => ({
            id: index, title: `Show ${index}`, airDateUtc: localIso(2026, 11, 28 + (index % 5), 12),
        }));
        const items = parseSonarrCalendar(payload, window);
        assertEqual(items.length, 50);
        assert(items.every((item, index) => index === 0 || items[index - 1].at <= item.at), 'not sorted');
    });

    it('chooses the earliest in-window Radarr release type', () => {
        const items = parseRadarrCalendar([
            {id: 1, title: 'Digital Pick', year: 2026, inCinemas: '2026-11-20T00:00:00Z',
                digitalRelease: '2026-12-30T00:00:00Z', physicalRelease: '2027-02-10T00:00:00Z'},
            {id: 2, title: 'Cinema First', year: 2027, inCinemas: '2026-12-29T00:00:00Z',
                digitalRelease: '2026-12-30T00:00:00Z'},
            {id: 3, title: 'Physical Today', year: 2026, inCinemas: '2026-08-01T00:00:00Z',
                digitalRelease: '2026-10-01T00:00:00Z', physicalRelease: '2026-12-28T00:00:00Z', hasFile: true},
            {id: 4, title: 'Outside', inCinemas: '2026-11-01T00:00:00Z'},
            {id: 5, title: 'No Year', digitalRelease: '2026-12-31T00:00:00Z'},
        ], window);
        assertEqual(items.map(item => [item.title, item.release, item.has_file]), [
            ['Physical Today (2026)', 'Physical', true],
            ['Cinema First (2027)', 'In cinemas', false],
            ['Digital Pick (2026)', 'Digital', false],
            ['No Year', 'Digital', false],
        ]);
        for (const item of items) {
            assertEqual(item.date_only, true);
            assertEqual(new Date(item.at * 1000).getHours(), 0);
        }
    });

    it('uses a local-midnight window whose end is exclusive', () => {
        const start = window.start;
        const end = window.end;
        assertEqual([start.getHours(), start.getMinutes(), start.getDate()], [0, 0, 28]);
        assertEqual([end.getFullYear(), end.getMonth(), end.getDate()], [2027, 0, 4]);
        const atEnd = parseRadarrCalendar([
            {id: 1, title: 'Last Day', digitalRelease: '2027-01-03T00:00:00Z'},
            {id: 2, title: 'After', digitalRelease: '2027-01-04T00:00:00Z'},
        ], window);
        assertEqual(atEnd.map(item => item.title), ['Last Day']);
    });
});

describe('arr: health parsing and rows', () => {
    it('sorts by severity and counts every issue', () => {
        const health = parseHealth(responses['sonarr-health-issues'].body);
        assertEqual(health.issues.map(issue => issue.type), ['error', 'warning', 'warning', 'notice']);
        assertEqual([health.errors, health.warnings, health.notices], [1, 2, 1]);
        assertEqual(health.issues[0].source, 'DownloadClientCheck');
        assertEqual(parseHealth(responses['sonarr-health-ok'].body).issues, []);
    });

    it('ignores unknown types and supplies a fallback message', () => {
        const health = parseHealth([
            {source: 'A', type: 'ok', message: 'fine'},
            {source: 'B', type: 'weird', message: 'unknown'},
            {source: 'C', type: 'error'},
        ]);
        assertEqual(health.issues, [{type: 'error', source: 'C', message: 'Health check failed'}]);
        assertEqual(parseHealth({unexpected: true}), null);
        assertEqual(parseHealth('not json'), null);
    });

    it('caps stored issues without losing the counts', () => {
        const health = parseHealth(Array.from({length: 25}, (_, index) => ({
            source: 'Check', type: 'warning', message: `Warning ${index}`,
        })));
        assertEqual([health.issues.length, health.warnings], [20, 25]);
    });

    it('shows two health rows per service and summarizes the rest', () => {
        const health = {
            issues: [
                {type: 'warning', source: 'A', message: 'First warning'},
                {type: 'warning', source: 'B', message: 'Second warning'},
                {type: 'warning', source: 'C', message: 'Third warning'},
                {type: 'error', source: 'D', message: 'Hidden error'},
            ],
            errors: 1, warnings: 3, notices: 0,
        };
        const model = arrModel(oneService(), {services: [serviceResult('s', {health})]}, NOW);
        assertEqual(model.rows.map(row => [row.label, row.value, row.tone]), [
            ['First warning', 'Warning', 'warn'],
            ['Second warning', 'Warning', 'warn'],
            ['2 more health issues', '', 'bad'],
        ]);
        assertEqual(model.rows[2].detail, 'Sonarr');
    });

    it('does not render notices as health rows', () => {
        const health = {
            issues: [{type: 'notice', source: 'Update', message: 'New update'}],
            errors: 0, warnings: 0, notices: 1,
        };
        const model = arrModel(oneService(), {services: [serviceResult('s', {health})]}, NOW);
        assertEqual(model.rows, []);
        assertEqual(model.state, 'ok');
    });
});

describe('arr: model states', () => {
    it('asks for a server, and reports malformed lines', () => {
        assertEqual(arrModel(configs.empty, {services: []}, NOW), {
            layout: 'big', value: 'Add a server', primary: 'Add your Sonarr or Radarr servers in Widgetry',
        });
        const model = arrModel(configs['invalid-lines'], {services: []}, NOW);
        assertEqual(model.value, 'Add a server');
        assertEqual(model.primary, '5 server lines are invalid; fix them in Widgetry');
    });

    it('reports all servers off, including malformed lines in that state', () => {
        assertEqual(arrModel(configs['all-disabled'], {services: []}, NOW), {
            layout: 'big', value: 'All servers off', primary: 'Turn a server back on in Widgetry',
        });
        const options = {services: [
            '{"id":"off","kind":"sonarr","url":"http://192.0.2.40:8989","enabled":false}',
            'not json',
        ], days: 7, count: 6};
        assertEqual(arrModel(options, {services: []}, NOW), {
            layout: 'big', value: 'All servers off',
            primary: '1 server line is invalid; fix them in Widgetry',
        });
    });

    it('drops raw duplicate ids and reports the repeated line', () => {
        const options = configs['duplicate-ids'];
        assertEqual(configuredServices(options).map(service => [service.id, service.kind]),
            [['one', 'sonarr']]);
        const model = arrModel(options, {services: [serviceResult('one')]}, NOW);
        assertEqual(model.headline, 'Queue empty');
        assert(model.headlineDetail.includes('1 invalid line'), model.headlineDetail);
        assertEqual(model.rows, []);
    });

    it('shows every enabled service connecting while there is no data', () => {
        const model = arrModel(configs['sonarr-and-radarr'], {services: []}, NOW);
        assertEqual([model.state, model.headline, model.headlineGood], ['loading', '–', false]);
        assertEqual(model.rows.map(row => [row.label, row.value]), [
            ['Sonarr', 'Connecting…'], ['Movies', 'Connecting…'],
        ]);
    });

    it('keeps rendering healthy services when another one fails', () => {
        const radarrQueue = parseQueue('radarr', responses['radarr-queue'].body, NOW.getTime() / 1000);
        const upcoming = parseRadarrCalendar(responses['radarr-calendar'].body, calendarWindow(NOW, 7));
        const model = arrModel(configs['sonarr-and-radarr'], {services: [
            {id: 'sonarr', error: 'auth'},
            serviceResult('radarr', {queue: radarrQueue, upcoming}),
        ]}, NOW);
        assertEqual([model.state, model.headline], ['error', '3 queued']);
        assert(model.headlineDetail.includes('Sonarr unavailable'), model.headlineDetail);
        assert(model.rows.some(row => row.value === 'Key rejected'), JSON.stringify(model.rows));
        assert(model.rows.some(row => row.label === 'The Long Meridian (2026)'), JSON.stringify(model.rows));
        assert(model.rows.every(row => !('service' in row)), 'internal service field leaked');
    });

    it('uses the single failure text, or Unavailable for several', () => {
        const one = arrModel(oneService(), {services: [{id: 's', error: 'auth'}]}, NOW);
        assertEqual([one.headline, one.state], ['Key rejected', 'error']);
        const options = {services: [
            '{"id":"a","kind":"sonarr","url":"http://192.0.2.41:8989"}',
            '{"id":"b","kind":"radarr","url":"http://192.0.2.42:7878"}',
        ], days: 7, count: 6};
        const many = arrModel(options, {services: [
            {id: 'a', error: 'offline'}, {id: 'b', error: 'unreachable'},
        ]}, NOW);
        assertEqual([many.headline, many.state], ['Unavailable', 'error']);
    });

    it('marks retained data stale with a warning', () => {
        const model = arrModel(oneService(), {services: [
            serviceResult('s', {stale: true, last_error: 'offline'}),
        ]}, NOW);
        assertEqual([model.state, model.headlineGood], ['warning', false]);
        assert(model.headlineDetail.includes('stale'), model.headlineDetail);
        assertEqual(model.rows.map(row => [row.label, row.value, row.tone]),
            [['Sonarr', 'Stale', 'warn']]);
        assertEqual(model.rows[0].detail, 'Reconnect to check Sonarr');
    });

    it('links queue, calendar, and health rows to their own pages', () => {
        const base = 'http://192.0.2.30:7878';
        const options = {
            services: [`{"id":"r","kind":"radarr","url":"${base}","name":"Movies"}`],
            days: 7, count: 10,
        };
        const queue = parseQueue('radarr', responses['radarr-queue'].body, NOW.getTime() / 1000);
        const upcoming = parseRadarrCalendar(responses['radarr-calendar'].body, calendarWindow(NOW, 7));
        const health = parseHealth(responses['sonarr-health-issues'].body);
        const model = arrModel(options, {services: [serviceResult('r', {queue, upcoming, health})]}, NOW);
        assertEqual(model.link, `${base}/`);
        assert(model.rows.some(row => row.link === `${base}/activity/queue`), 'queue link');
        assert(model.rows.some(row => row.link === `${base}/calendar`), 'calendar link');
        assert(model.rows.some(row => row.link === `${base}/system/status`), 'health link');
        const many = arrModel(configs['sonarr-and-radarr'], {services: [
            serviceResult('sonarr'), serviceResult('radarr'),
        ]}, NOW);
        assertEqual(many.link, `${sonarrBase}/activity/queue`);
    });

    it('formats 12-hour and 24-hour labels', () => {
        const now = new Date(2026, 11, 28, 10, 0, 0);
        const at = (day, hour, minute = 0) => ({
            at: new Date(2026, 11, day, hour, minute).getTime() / 1000, date_only: false,
        });
        assertEqual(whenLabel(at(28, 21, 5), now, false), 'Today 21:05');
        assertEqual(whenLabel(at(28, 21, 5), now, true), 'Today 9:05 PM');
        assertEqual(whenLabel(at(29, 0, 5), now, true), 'Tomorrow 12:05 AM');
        assertEqual(whenLabel(at(29, 12, 0), now, true), 'Tomorrow 12:00 PM');
        assertEqual(whenLabel(at(30, 9, 0), now, false), 'Wed 09:00');
        assertEqual(whenLabel({at: new Date(2027, 0, 5, 9).getTime() / 1000, date_only: true}, now),
            'Jan 5');
        assertEqual(whenLabel({at: new Date(2026, 11, 29, 9).getTime() / 1000, date_only: true}, now),
            'Tomorrow');
        const options = oneService();
        const data = {services: [serviceResult('s', {
            upcoming: [upcomingItem('Show', new Date(2026, 11, 28, 21, 5).getTime() / 1000)],
        })]};
        assertEqual(arrModel(options, data, now, '24h').rows[0].value, 'Today 21:05');
        assertEqual(arrModel(options, data, now, '12h').rows[0].value, 'Today 9:05 PM');
    });

    it('shows Calendar unavailable when the last good entries aged out', () => {
        const options = {services: oneService().services, days: 1, count: 6};
        const now = new Date(2026, 11, 29, 0, 5, 0);
        const old = upcomingItem('Yesterday', new Date(2026, 11, 28, 12).getTime() / 1000,
            {date_only: true});
        const result = serviceResult('s', {upcoming: [old], calendar_error: 'bad-reply'});
        const model = arrModel(options, {services: [result]}, now);
        assert(model.rows.some(row => row.label === 'Calendar unavailable'), JSON.stringify(model.rows));
        assert(!model.rows.some(row => row.label === 'Yesterday'), JSON.stringify(model.rows));
        const current = upcomingItem('Today', new Date(2026, 11, 29, 12).getTime() / 1000,
            {date_only: true});
        const visible = arrModel(options, {services: [
            serviceResult('s', {upcoming: [current], calendar_error: 'bad-reply'}),
        ]}, now);
        assert(!visible.rows.some(row => row.label === 'Calendar unavailable'),
            JSON.stringify(visible.rows));
        assert(visible.rows.some(row => row.label === 'Today'), JSON.stringify(visible.rows));
    });

    it('rolls queue item failures and warnings into the headline state', () => {
        const base = {total: 1, counts: {}};
        const failed = arrModel(oneService(), {services: [serviceResult('s', {
            queue: {...base, items: [queueItem('error')], counts: {error: 1}},
        })]}, NOW);
        assertEqual([failed.state, failed.headlineGood], ['error', false]);
        const warned = arrModel(oneService(), {services: [serviceResult('s', {
            queue: {...base, items: [queueItem('warning')], counts: {warning: 1}},
        })]}, NOW);
        assertEqual([warned.state, warned.headlineGood], ['warning', false]);
        const healthy = arrModel(oneService(), {services: [serviceResult('s', {
            queue: {...base, items: [queueItem('downloading')], counts: {downloading: 1}},
        })]}, NOW);
        assertEqual([healthy.state, healthy.headlineGood], ['ok', true]);
    });

    it('describes known and unknown failures', () => {
        assertEqual(problemText('auth', 'Sonarr'), {
            value: 'Key rejected', detail: 'Sonarr did not accept the API key',
        });
        assertEqual(problemText('something-new', 'Sonarr'), {
            value: 'Error', detail: 'Request failed',
        });
    });
});

describe('arr: config and service secrets', () => {
    const valid = [
        '{"id":"tv","kind":"sonarr","url":"http://192.0.2.30:8989"}',
        '{"id":"films","kind":"radarr","url":"http://192.0.2.30:7878","name":"Movies"}',
    ];
    const configWith = services => ({
        schema_version: 1, appearance: {}, widgets: [{
            id: 'arr-1', type: 'arr', title: 'Media', x: 0, y: 0, options: {services, days: 7, count: 6},
        }],
    });
    const zoneExists = () => true;

    it('has arr defaults and normalizes valid service lines', () => {
        assertEqual(WIDGET_DEFAULTS.arr.options, {services: [], days: 7, count: 6});
        const normalized = normalizeConfig(configWith(valid));
        const options = normalized.widgets[0].options;
        assertEqual(options.services, valid);
        assertEqual(recordErrors(options, 'services'), []);
    });

    it('drops invalid service lines and records why', () => {
        const lines = ['not json', valid[0], '{"kind":"lidarr","url":"http://192.0.2.30:8686"}'];
        const options = normalizeConfig(configWith(lines)).widgets[0].options;
        assertEqual(options.services, [valid[0]]);
        assertEqual(recordErrors(options, 'services'), [lines[0], lines[2]]);
    });

    it('drops only the later duplicate id', () => {
        const lines = configs['duplicate-ids'].services;
        const options = normalizeConfig(configWith(lines)).widgets[0].options;
        assertEqual(options.services, [lines[0]]);
        assertEqual(recordErrors(options, 'services'), [lines[1]]);
    });

    it('caps a service list at eight records', () => {
        const lines = Array.from({length: 10}, (_, index) =>
            `{"id":"s${index}","kind":"sonarr","url":"http://192.0.2.${index + 1}:8989"}`);
        const options = normalizeConfig(configWith(lines)).widgets[0].options;
        assertEqual(options.services, lines.slice(0, 8));
        assertEqual(normalizeConfig(configWith('not a list')).widgets[0].options.services, []);
    });

    it('strictly validates service lines and reports their line numbers', () => {
        const ok = validateConfig(configWith(valid), zoneExists);
        assertEqual(ok.ok, true);
        assertEqual(ok.config.widgets[0].options.services, valid);
        const invalid = validateConfig(configWith([valid[0], '{"kind":"lidarr"}']), zoneExists);
        assertEqual(invalid.ok, false);
        assert(/^services line 2: kind must be one of sonarr, radarr/.test(invalid.error), invalid.error);
        const duplicate = validateConfig(configWith(configs['duplicate-ids'].services), zoneExists);
        assertEqual(duplicate.ok, false);
        assert(/^services line 2: has the same id "one" as line 1/.test(duplicate.error), duplicate.error);
        const many = validateConfig(configWith(Array.from({length: 9}, (_, index) =>
            `{"id":"s${index}","kind":"sonarr","url":"http://192.0.2.${index + 1}:8989"}`)), zoneExists);
        assertEqual(many.ok, false);
        assert(/at most 8/.test(many.error), many.error);
    });

    it('inserts a stable default id without rewriting typed text', () => {
        const line = '{"kind":"sonarr",  "url":"http://127.0.0.1:8989/" }';
        const filled = withServiceId(line);
        assert(filled.startsWith(line.slice(0, -1)), filled);
        assert(/,"id":"sonarr-[0-9a-f]{8}"\}$/.test(filled), filled);
        assertEqual(parseServiceRecord(filled), parseServiceRecord(line));
        assertEqual(withServiceId(`${line}   `), `${filled}`);
        assertEqual(withServiceId(filled), null);
        const expected = defaultRecordId('sonarr', 'http://127.0.0.1:8989');
        assertEqual(parseServiceRecord(filled).id, expected);
        // The service URL normalizes the trailing slash before the id is
        // derived, so the slash form resolves to the same record id.
        assertEqual(parseServiceRecord('{"kind":"sonarr","url":"http://127.0.0.1:8989/"}').id,
            expected);
    });

    it('replaces an empty id value and leaves invalid or explicit lines alone', () => {
        const empty = '{"id":"","kind":"radarr","url":"http://192.0.2.30:7878"}';
        const filled = withServiceId(empty);
        assert(filled !== null, 'empty id was not filled');
        assertEqual(parseServiceRecord(filled).id, defaultRecordId('radarr', 'http://192.0.2.30:7878'));
        assertEqual(withServiceId('{"id":"mine","kind":"sonarr","url":"http://h:8989"}'), null);
        assertEqual(withServiceId('{"kind":"sonarr","url":"http://h:89'), null);
        assertEqual(withServiceId('{"kind":"lidarr","url":"http://h:8686"}'), null);
        assertEqual(withServiceId(''), null);
    });

    it('binds each API key to the record id, kind, and normalized address', () => {
        assertEqual(SERVICE_SECRET, {name: 'api_key', label: 'API key', bind: ['kind', 'url']});
        assertEqual(RECORD_OPTIONS.services.secret, SERVICE_SECRET);
        assertEqual(RECORD_OPTIONS.services.max, 8);
        const record = parseServiceRecord('{"kind":"sonarr","url":"https://media.example.test/sonarr/"}');
        assertEqual(record, {
            id: defaultRecordId('sonarr', 'https://media.example.test/sonarr'),
            kind: 'sonarr', url: 'https://media.example.test/sonarr', name: 'Sonarr', enabled: true,
        });
        assertEqual(serviceSecretName(record), `api_key:${record.id}`);
        assertEqual(serviceSecretBound(record), 'sonarr|https://media.example.test/sonarr');
        assertEqual(serviceSecretName({id: 'tv'}), 'api_key:tv');
        assertEqual(serviceSecretBound({kind: 'radarr', url: 'http://h:7878'}), 'radarr|http://h:7878');
        assertEqual(validateServiceRecord(valid[0]), null);
        assert(/kind must be/.test(validateServiceRecord('{"kind":"lidarr","url":"http://h:8686"}')),
            'bad kind accepted');
        assert(/user name/.test(validateServiceRecord(
            '{"kind":"sonarr","url":"http://user:pass@h:8989"}')), 'userinfo accepted');
        assert(/query/.test(validateServiceRecord(
            '{"kind":"sonarr","url":"http://h:8989?apikey=x"}')), 'query accepted');
        assert(/id must be/.test(validateServiceRecord(
            '{"id":"Bad Id","kind":"sonarr","url":"http://h:8989"}')), 'bad id accepted');
        assertEqual(serverHost('http://192.0.2.30:8989/base'), '192.0.2.30:8989');
        assertEqual(serverHost('not a url'), '');
    });
});

describe('arr: Online integration', () => {
    const options = () => configs['sonarr-and-radarr'];
    const secretFor = name => ({
        'api_key:sonarr': 'sonarr-secret-key',
        'api_key:radarr': 'radarr-secret-key',
    })[name] ?? null;
    const routeBoth = handlers => apiRoute({
        queue: call => (call.url.startsWith(sonarrBase)
            ? handlers.sonarrQueue(call) : handlers.radarrQueue(call)),
        calendar: call => (call.url.startsWith(sonarrBase)
            ? (handlers.sonarrCalendar?.(call) ?? [200, jsonBytes([])])
            : (handlers.radarrCalendar?.(call) ?? [200, jsonBytes([])])),
        health: call => (call.url.startsWith(sonarrBase)
            ? (handlers.sonarrHealth?.(call) ?? [200, jsonBytes([])])
            : (handlers.radarrHealth?.(call) ?? [200, jsonBytes([])])),
    });
    const okReplies = {
        sonarrQueue: () => [200, jsonBytes(responses['sonarr-queue'].body)],
        radarrQueue: () => [200, jsonBytes(responses['radarr-queue'].body)],
    };

    it('uses per-service cache keys, bound secrets, and X-Api-Key only', networked(async () => {
        const seenSecrets = [];
        const {fetch, calls} = fakeFetch(routeBoth(okReplies));
        const online = new Online(() => {}, {
            fetch,
            secret: (id, name, bound) => {
                seenSecrets.push([id, name, bound]);
                return secretFor(name);
            },
        });
        try {
            const widget = card(options());
            const data = await settle(online, widget);
            assertEqual(data.services.map(service => [service.id, service.error ?? null]),
                [['sonarr', null], ['radarr', null]]);
            assertEqual(calls.length, 6);
            for (const call of calls) {
                const sonarrCall = call.url.startsWith(sonarrBase);
                assertEqual(call.headers, {
                    Accept: 'application/json',
                    'X-Api-Key': sonarrCall ? 'sonarr-secret-key' : 'radarr-secret-key',
                });
                assertEqual(call.allowedHosts, [sonarrCall ? '192.0.2.30:8989' : '192.0.2.30:7878']);
                assertEqual(call.body, null);
                assert(!call.url.includes('secret'), call.url);
                assert(!/[?&](api_?key|apikey)=/i.test(call.url), call.url);
            }
            const uniqueSecrets = [...new Set(seenSecrets.map(entry => JSON.stringify(entry)))].sort();
            assertEqual(uniqueSecrets, [
                JSON.stringify(['arr-1', 'api_key:radarr', 'radarr|http://192.0.2.30:7878']),
                JSON.stringify(['arr-1', 'api_key:sonarr', 'sonarr|http://192.0.2.30:8989']),
            ]);
            const keys = [...online._arrGood.keys()].sort();
            assertEqual(keys.length, 2);
            for (const key of keys) {
                assert(/^arr:arr-1:(sonarr|radarr):(sonarr|radarr):[0-9a-f]{12}:[0-9a-f]{12}:7$/.test(key),
                    key);
                assert(!key.includes('192.0.2.30') && !key.includes('secret'), key);
            }
            const sonarrRecord = parseServiceRecord(options().services[0]);
            const radarrRecord = parseServiceRecord(options().services[1]);
            assert(keys.includes(arrCacheKey('arr-1', sonarrRecord, 'sonarr-secret-key', 7)),
                JSON.stringify(keys));
            assert(keys.includes(arrCacheKey('arr-1', radarrRecord, 'radarr-secret-key', 7)),
                JSON.stringify(keys));
            const serialized = JSON.stringify(data);
            assert(!serialized.includes('sonarr-secret-key') && !serialized.includes('radarr-secret-key'),
                serialized);
            const model = arrModel(options(), data, NOW);
            const modelText = JSON.stringify(model);
            assert(!modelText.includes('sonarr-secret-key') && !modelText.includes('radarr-secret-key'),
                modelText);
            for (const provider of [sonarr, radarr]) {
                for (const request of [
                    provider.queueRequest(provider === sonarr ? sonarrBase : radarrBase, 'secret-key'),
                    provider.calendarRequest(provider === sonarr ? sonarrBase : radarrBase, 'secret-key',
                        calendarWindow(NOW, 7)),
                    provider.healthRequest(provider === sonarr ? sonarrBase : radarrBase, 'secret-key'),
                ]) {
                    assert(!request.diagnostic.includes('secret-key'), request.diagnostic);
                    assert(!request.url.includes('secret-key'), request.url);
                }
            }
        } finally {
            online.destroy();
        }
    }));

    it('does not call a service without its key', networked(async () => {
        const {fetch, calls} = fakeFetch(apiRoute({queue: () => [200, jsonBytes(responses['sonarr-queue'].body)]}));
        const online = new Online(() => {}, {fetch, secret: () => null});
        try {
            const data = await settle(online, card({services: [options().services[0]], days: 7, count: 6}));
            assertEqual(data.services.map(service => service.error), ['no-token']);
            assertEqual(calls, []);
        } finally {
            online.destroy();
        }
    }));

    it('maps 401 and 404 before making optional requests', networked(async () => {
        for (const [status, error] of [[401, 'auth'], [404, 'not-found']]) {
            const {fetch, calls} = fakeFetch(apiRoute({queue: () => [status, new Uint8Array()]}));
            const online = new Online(() => {}, {fetch, secret: (_id, name) => secretFor(name)});
            try {
                const data = await settle(online, card({services: [options().services[0]], days: 7, count: 6}));
                assertEqual(data.services[0].error, error);
                assertEqual(calls.length, 1);
            } finally {
                online.destroy();
            }
        }
    }));

    it('maps blocked redirects and unreadable success replies', networked(async () => {
        for (const [reply, error] of [
            [[BLOCKED, new Uint8Array()], 'blocked'],
            [[200, jsonBytes('<!doctype html><html></html>')], 'bad-reply'],
        ]) {
            const {fetch} = fakeFetch(apiRoute({queue: () => reply}));
            const online = new Online(() => {}, {fetch, secret: (_id, name) => secretFor(name)});
            try {
                const data = await settle(online, card({services: [options().services[0]], days: 7, count: 6}));
                assertEqual(data.services[0].error, error);
            } finally {
                online.destroy();
            }
        }
    }));

    it('keeps the queue when calendar and health fail independently', networked(async () => {
        const {fetch} = fakeFetch(apiRoute({
            queue: () => [200, jsonBytes(responses['sonarr-queue'].body)],
            calendar: () => [500, jsonBytes(responses['calendar-error'].body)],
            health: () => [200, jsonBytes(responses['health-malformed'].body)],
        }));
        const online = new Online(() => {}, {fetch, secret: (_id, name) => secretFor(name)});
        try {
            const widget = card({services: [options().services[0]], days: 7, count: 6});
            const data = await settle(online, widget);
            const service = data.services[0];
            assertEqual(service.queue.total, 9);
            assertEqual(service.calendar_error, 'bad-reply');
            assertEqual(service.health_error, 'bad-reply');
            assertEqual(service.health, null);
            const model = arrModel(widget.options, data, NOW);
            assert(model.rows.some(row => row.label === 'Calendar unavailable'), JSON.stringify(model.rows));
            assert(model.rows.some(row => row.label === 'Northern Lights S02E05'),
                JSON.stringify(model.rows));
        } finally {
            online.destroy();
        }
    }));

    it('retains the last good calendar and health parts on later failures', networked(async () => {
        let failing = false;
        const now = new Date();
        // Tomorrow midday stays inside the seven-day window even if the test
        // crosses local midnight between setup and the request.
        const episode = {
            id: 1, seasonNumber: 1, episodeNumber: 2, title: 'Current Episode',
            airDateUtc: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 12).toISOString(),
            series: {title: 'Current Show'},
        };
        const {fetch} = fakeFetch(apiRoute({
            queue: () => [200, jsonBytes(responses['sonarr-queue-empty'].body)],
            calendar: () => (failing ? [500, jsonBytes({})] : [200, jsonBytes([episode])]),
            health: () => (failing ? [200, jsonBytes({unexpected: true})] : [200, jsonBytes(
                responses['sonarr-health-issues'].body)]),
        }));
        const online = new Online(() => {}, {fetch, secret: (_id, name) => secretFor(name)});
        try {
            const widget = card({services: [options().services[0]], days: 7, count: 6});
            const first = await settle(online, widget);
            assertEqual(first.services[0].upcoming.map(item => item.title), ['Current Show']);
            assertEqual(first.services[0].health.errors, 1);
            failing = true;
            online.refresh(widget);
            const second = await settle(online, widget);
            assertEqual(second.services[0].calendar_error, 'bad-reply');
            assertEqual(second.services[0].health_error, 'bad-reply');
            assertEqual(second.services[0].upcoming.map(item => item.title), ['Current Show']);
            assertEqual(second.services[0].health.errors, 1);
        } finally {
            online.destroy();
        }
    }));

    it('keeps transient failures stale until the limit, then expires them', networked(async () => {
        let queueStatus = 200;
        const {fetch} = fakeFetch(apiRoute({
            queue: () => [queueStatus, jsonBytes(queueStatus === 200 ? responses['sonarr-queue'].body : {})],
        }));
        const online = new Online(() => {}, {fetch, secret: (_id, name) => secretFor(name)});
        try {
            const widget = card({services: [options().services[0]], days: 7, count: 6});
            const first = await settle(online, widget);
            assertEqual(first.services[0].queue.total, 9);
            assertEqual(first.services[0].stale, undefined);
            queueStatus = 500;
            online.refresh(widget);
            const stale = await settle(online, widget);
            assertEqual(stale.services[0].stale, true);
            assertEqual(stale.services[0].last_error, 'bad-reply');
            assertEqual(stale.services[0].queue.total, 9);
            for (const value of online._arrGood.values())
                value.updated_at -= staleLimit(60) + 1;
            online.refresh(widget);
            const expired = await settle(online, widget);
            assertEqual(expired.services[0].error, 'bad-reply');
            assertEqual(expired.services[0].stale, undefined);
            assertEqual(online._arrGood.size, 0);
        } finally {
            online.destroy();
        }
    }));

    it('replaces stale data at once on an auth failure', networked(async () => {
        let queueStatus = 200;
        const {fetch} = fakeFetch(apiRoute({
            queue: () => [queueStatus, jsonBytes(queueStatus === 200 ? responses['sonarr-queue'].body : {})],
        }));
        const online = new Online(() => {}, {fetch, secret: (_id, name) => secretFor(name)});
        try {
            const widget = card({services: [options().services[0]], days: 7, count: 6});
            await settle(online, widget);
            queueStatus = 401;
            online.refresh(widget);
            const data = await settle(online, widget);
            assertEqual(data.services[0].error, 'auth');
            assertEqual(data.services[0].stale, undefined);
            assertEqual(online._arrGood.size, 0);
        } finally {
            online.destroy();
        }
    }));

    it('isolates one failing service from a healthy one', networked(async () => {
        const {fetch, calls} = fakeFetch(routeBoth({
            sonarrQueue: () => [401, new Uint8Array()],
            radarrQueue: () => [200, jsonBytes(responses['radarr-queue'].body)],
        }));
        const online = new Online(() => {}, {fetch, secret: (_id, name) => secretFor(name)});
        try {
            const widget = card(options());
            const data = await settle(online, widget);
            assertEqual(data.services.map(service => [service.id, service.error ?? null]),
                [['sonarr', 'auth'], ['radarr', null]]);
            const model = arrModel(widget.options, data, NOW);
            assert(model.rows.some(row => row.value === 'Key rejected'), JSON.stringify(model.rows));
            assert(model.rows.some(row => row.label === 'The Long Meridian (2026)'),
                JSON.stringify(model.rows));
            assert(calls.filter(call => call.url.startsWith(sonarrBase)).length === 1,
                'the failing service should stop after its queue request');
            assert(calls.filter(call => call.url.startsWith(radarrBase)).length === 3,
                'the healthy service should fetch all three endpoints');
        } finally {
            online.destroy();
        }
    }));
});
