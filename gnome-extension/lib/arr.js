// Sonarr and Radarr (the "*arr" media managers), read-only.
//
// One card combines several services. Each service is a `services` record
// (lib/records.js) with a stable id, its own address, and its own API key,
// stored by lib/credentials.js as `api_key:<record id>` and bound to that
// record's kind and address. Every service has its own cache key, so one
// unreachable or misconfigured server never blanks the others.
//
// Sonarr v4 and Radarr v5 (and v3/v4) share API v3 for the endpoints read
// here: /api/v3/queue, /api/v3/calendar, and /api/v3/health. The key is sent
// only in the X-Api-Key header, never in a URL, so request URLs and
// diagnostics carry no secret; cache keys hold only a fingerprint. Nothing
// is searched, grabbed, removed, or changed.
//
// A provider is a plain object like downloads.js and sessions.js:
//   { id, name, media, request builders, parseCalendar, page URLs }
// Phase 9c adds Lidarr and Prowlarr to PROVIDERS and records.js
// SERVICE_KINDS.

import {fingerprint, formatEta, formatSize} from './downloads.js';
import {serviceBase} from './prometheus.js';
import {
    RECORD_OPTIONS, SERVICE_SECRET, parseRecords, parseServiceRecord, recordErrors,
    recordSecretBound, recordSecretName,
} from './records.js';
import {hostOf} from './sources.js';

export const DEFAULT_POLL = 60;
export const MIN_POLL = 30;
export const MAX_POLL = 3600;
export const MAX_SERVICES = RECORD_OPTIONS.services.max;
// Queue records asked for per poll; the card shows at most `count` rows.
export const QUEUE_PAGE_SIZE = 50;
export const MAX_UPCOMING = 50;
export const MAX_HEALTH = 20;
// Health issues shown per service before a "+N more" row.
const HEALTH_ROWS = 2;

const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function pollInterval(refresh) {
    return Math.min(MAX_POLL, Math.max(MIN_POLL, Number(refresh) || DEFAULT_POLL));
}

// Last good data is shown as stale for at most this long.
export function staleLimit(poll = DEFAULT_POLL) {
    return Math.max(600, 3 * pollInterval(poll));
}

const clean = (value, maximum = 200) => (typeof value === 'string' || typeof value === 'number'
    ? String(value).replace(/\s+/g, ' ').trim().slice(0, maximum) : '');

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function decodeJson(payload) {
    if (payload && typeof payload === 'object' && !(payload instanceof Uint8Array))
        return payload;
    const text = (typeof payload === 'string' ? payload
        : payload instanceof Uint8Array ? new TextDecoder().decode(payload) : '').trim();
    if (!text)
        return undefined;
    try {
        return JSON.parse(text);
    } catch (_error) {
        return undefined;
    }
}

function nonNegative(value) {
    const parsed = typeof value === 'number' ? value
        : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

// Unix seconds from an ISO 8601 date-time, or null.
function isoSeconds(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value))
        return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms / 1000 : null;
}

const pad2 = value => String(value).padStart(2, '0');

// -- Services and secrets --------------------------------------------------

export function arrBase(url) {
    return serviceBase(url);
}

// The credentials.js name and binding of one service's API key.
export function serviceSecretName(record) {
    return recordSecretName(SERVICE_SECRET.name, record.id);
}

export function serviceSecretBound(record) {
    return recordSecretBound(record, SERVICE_SECRET.bind);
}

// Configured services in order, with disabled ones kept (the model says
// they are off) and at most MAX_SERVICES lines. A repeated id is dropped
// after its first line, exactly as config normalization does: two lines
// with one id would share one secret and one cache entry.
export function configuredServices(options) {
    const seen = new Set();
    return parseRecords(options?.services, parseServiceRecord).filter(record => {
        if (seen.has(record.id))
            return false;
        seen.add(record.id);
        return true;
    }).slice(0, MAX_SERVICES);
}

// One service's cache identity: the widget, the record, its kind, and
// fingerprints of its address and key. Never the key or address itself.
export function arrCacheKey(widgetId, record, secret, days) {
    return `arr:${widgetId}:${record.id}:${record.kind}:` +
        `${fingerprint(arrBase(record.url))}:${fingerprint(secret)}:${days}`;
}

export function serverHost(url) {
    const root = arrBase(url);
    return root ? hostOf(root) : '';
}

// The upcoming window: local midnight today to midnight `days` days later.
export function calendarWindow(now, days) {
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() + days);
    return {start: today, end};
}

function apiHeaders(apiKey) {
    // The key travels only in this header; diagnostics never include headers.
    return {'Accept': 'application/json', 'X-Api-Key': apiKey ?? ''};
}

function getRequest(url, apiKey) {
    return {url, method: 'GET', headers: apiHeaders(apiKey), body: null, diagnostic: `GET ${url}`};
}

// -- Parsers ---------------------------------------------------------------

// .NET TimeSpan text: "hh:mm:ss", "d.hh:mm:ss", optionally with fractional
// seconds. Null when absent or unreadable.
export function parseTimeLeft(value) {
    const match = /^(?:(\d+)\.)?(\d{1,2}):(\d{2}):(\d{2})(?:\.\d+)?$/.exec(clean(value, 40));
    if (!match)
        return null;
    const [days, hours, minutes, seconds] = match.slice(1).map(part => Number(part ?? 0));
    return days * 86400 + hours * 3600 + minutes * 60 + seconds;
}

// One queue record's state for display. trackedDownloadStatus (ok, warning,
// error) and trackedDownloadState (downloading, importPending, importing,
// importBlocked, imported, failedPending, failed, ignored) win over the
// download client's status (downloading, paused, queued, completed, delay,
// warning, failed, downloadClientUnavailable, fallback, unknown).
export function queueState(record) {
    const status = clean(record?.status, 40).toLowerCase();
    const tracked = clean(record?.trackedDownloadStatus, 40).toLowerCase();
    const stage = clean(record?.trackedDownloadState, 40).toLowerCase();
    if (tracked === 'error' || status === 'failed' || stage === 'failed' || stage === 'failedpending')
        return 'error';
    if (tracked === 'warning' || status === 'warning' || status === 'downloadclientunavailable' ||
            stage === 'importblocked')
        return 'warning';
    if (stage === 'importpending' || stage === 'importing')
        return 'importing';
    if (status === 'downloading')
        return 'downloading';
    if (status === 'paused')
        return 'paused';
    if (status === 'queued' || status === 'delay')
        return 'queued';
    if (status === 'completed')
        return 'importing';
    return 'other';
}

function statusMessage(record) {
    const messages = Array.isArray(record?.statusMessages) ? record.statusMessages : [];
    for (const entry of messages) {
        const first = Array.isArray(entry?.messages) ? entry.messages.find(text => clean(text)) : null;
        if (first)
            return clean(first, 160);
        if (clean(entry?.title))
            return clean(entry.title, 160);
    }
    return clean(record?.errorMessage, 160);
}

function episodeCode(season, episode) {
    if (!Number.isInteger(season) || !Number.isInteger(episode))
        return '';
    return `S${pad2(season)}E${pad2(episode)}`;
}

function queueTitle(kind, record) {
    if (kind === 'sonarr') {
        const series = clean(record?.series?.title, 120);
        const code = episodeCode(record?.episode?.seasonNumber ?? record?.seasonNumber,
            record?.episode?.episodeNumber);
        if (series)
            return code ? `${series} ${code}` : series;
    } else if (kind === 'radarr') {
        const movie = clean(record?.movie?.title, 120);
        const year = record?.movie?.year;
        if (movie)
            return Number.isInteger(year) && year > 0 ? `${movie} (${year})` : movie;
    }
    return clean(record?.title, 160) || 'Unnamed release';
}

// The paged queue (API v3: {page, pageSize, totalRecords, records}). The
// unpaged array some older builds return is accepted too.
export function parseQueue(kind, payload, nowSeconds = Date.now() / 1000) {
    const data = decodeJson(payload);
    let records;
    let total;
    if (isObject(data) && Array.isArray(data.records)) {
        records = data.records;
        total = nonNegative(data.totalRecords) ?? records.length;
    } else if (Array.isArray(data)) {
        // Legacy unpaged reply: keep the full queue length even though only
        // the first QUEUE_PAGE_SIZE records are counted and shown.
        records = data;
        total = data.length;
    } else {
        return null;
    }
    const counts = {downloading: 0, queued: 0, paused: 0, importing: 0, warning: 0, error: 0, other: 0};
    const items = [];
    for (const [index, record] of records.slice(0, QUEUE_PAGE_SIZE).entries()) {
        if (!isObject(record))
            continue;
        const state = queueState(record);
        counts[state]++;
        const size = nonNegative(record.size);
        const left = nonNegative(record.sizeleft);
        let eta = parseTimeLeft(record.timeleft);
        if (eta === null) {
            const done = isoSeconds(record.estimatedCompletionTime);
            eta = done !== null && done >= nowSeconds ? Math.round(done - nowSeconds) : null;
        }
        items.push({
            id: clean(record.id ?? index, 40),
            title: queueTitle(kind, record),
            state,
            progress: size && left !== null ? Math.max(0, Math.min(1, 1 - left / size)) : null,
            size_bytes: size,
            remaining_bytes: left,
            eta: state === 'downloading' ? eta : null,
            message: state === 'error' || state === 'warning' ? statusMessage(record) : '',
            client: clean(record.downloadClient, 40),
        });
    }
    return {
        total: Math.max(items.length, Math.trunc(total ?? items.length)),
        counts,
        items,
    };
}

// Sonarr calendar entries are episodes with airDateUtc; includeSeries adds
// the series title.
export function parseSonarrCalendar(payload, window = null) {
    const data = decodeJson(payload);
    if (!Array.isArray(data))
        return null;
    const start = window ? window.start.getTime() / 1000 : -Infinity;
    const end = window ? window.end.getTime() / 1000 : Infinity;
    const items = [];
    for (const [index, episode] of data.entries()) {
        if (!isObject(episode))
            continue;
        const at = isoSeconds(episode.airDateUtc);
        if (at === null || at < start || at >= end)
            continue;
        const series = clean(episode.series?.title ?? episode.seriesTitle, 120);
        const code = episodeCode(episode.seasonNumber, episode.episodeNumber);
        const name = clean(episode.title, 120);
        items.push({
            id: clean(episode.id ?? index, 40),
            title: series || name || 'Unknown series',
            subtitle: [code, series && name && name !== 'TBA' ? name : ''].filter(Boolean).join(' · '),
            at,
            date_only: false,
            release: '',
            has_file: episode.hasFile === true,
        });
    }
    return items.sort((a, b) => a.at - b.at).slice(0, MAX_UPCOMING);
}

const RELEASES = [
    ['inCinemas', 'In cinemas'],
    ['digitalRelease', 'Digital'],
    ['physicalRelease', 'Physical'],
];

// A release date as local midnight of its calendar date. Radarr stores
// release dates as midnight UTC; reading the date part keeps "Dec 30" on
// Dec 30 in every time zone.
function releaseDay(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(typeof value === 'string' ? value : '');
    if (!match)
        return null;
    const [year, month, day] = match.slice(1).map(Number);
    const date = new Date(year, month - 1, day);
    return Number.isFinite(date.getTime()) ? date.getTime() / 1000 : null;
}

// Radarr calendar entries are movies with cinema, digital, and physical
// release dates; the earliest one inside the window is shown.
export function parseRadarrCalendar(payload, window = null) {
    const data = decodeJson(payload);
    if (!Array.isArray(data))
        return null;
    const start = window ? window.start.getTime() / 1000 : -Infinity;
    const end = window ? window.end.getTime() / 1000 : Infinity;
    const items = [];
    for (const [index, movie] of data.entries()) {
        if (!isObject(movie))
            continue;
        const releases = RELEASES
            .map(([key, label]) => ({at: releaseDay(movie[key]), label}))
            .filter(release => release.at !== null && release.at >= start && release.at < end)
            .sort((a, b) => a.at - b.at);
        if (!releases.length)
            continue;
        const title = clean(movie.title, 120) || 'Unknown movie';
        const year = Number.isInteger(movie.year) && movie.year > 0 ? movie.year : null;
        items.push({
            id: clean(movie.id ?? index, 40),
            title: year ? `${title} (${year})` : title,
            subtitle: releases[0].label,
            at: releases[0].at,
            date_only: true,
            release: releases[0].label,
            has_file: movie.hasFile === true,
        });
    }
    return items.sort((a, b) => a.at - b.at).slice(0, MAX_UPCOMING);
}

const HEALTH_TYPES = ['error', 'warning', 'notice'];

// /api/v3/health: [{source, type: ok|notice|warning|error, message, wikiUrl}].
export function parseHealth(payload) {
    const data = decodeJson(payload);
    if (!Array.isArray(data))
        return null;
    const issues = [];
    for (const entry of data) {
        if (!isObject(entry))
            continue;
        const type = clean(entry.type, 20).toLowerCase();
        if (!HEALTH_TYPES.includes(type))
            continue;
        issues.push({
            type,
            source: clean(entry.source, 80),
            message: clean(entry.message, 200) || 'Health check failed',
        });
    }
    issues.sort((a, b) => HEALTH_TYPES.indexOf(a.type) - HEALTH_TYPES.indexOf(b.type));
    return {
        issues: issues.slice(0, MAX_HEALTH),
        errors: issues.filter(issue => issue.type === 'error').length,
        warnings: issues.filter(issue => issue.type === 'warning').length,
        notices: issues.filter(issue => issue.type === 'notice').length,
    };
}

// -- Providers -------------------------------------------------------------

// `requestPadDays` widens the calendar request on both sides. Radarr stores
// release dates as midnight UTC and compares instants on the server, so the
// UTC instant of local midnight would drop today's releases west of UTC (and
// the last day's east of it). The wider reply is cut back to the local window
// by parseRadarrCalendar. Sonarr's airDateUtc is a real instant: no padding.
function provider(id, name, media, queueExtra, calendarExtra, parseCalendar, requestPadDays = 0) {
    return {
        id,
        name,
        media,
        queueRequest(base, apiKey) {
            const root = arrBase(base);
            return getRequest(`${root}/api/v3/queue?page=1&pageSize=${QUEUE_PAGE_SIZE}${queueExtra}`, apiKey);
        },
        calendarRequest(base, apiKey, window) {
            const root = arrBase(base);
            const pad = requestPadDays * 86400 * 1000;
            const start = encodeURIComponent(new Date(window.start.getTime() - pad).toISOString());
            const end = encodeURIComponent(new Date(window.end.getTime() + pad).toISOString());
            return getRequest(`${root}/api/v3/calendar?start=${start}&end=${end}` +
                `&unmonitored=false${calendarExtra}`, apiKey);
        },
        healthRequest(base, apiKey) {
            return getRequest(`${arrBase(base)}/api/v3/health`, apiKey);
        },
        parseQueue: (payload, nowSeconds) => parseQueue(id, payload, nowSeconds),
        parseCalendar,
        parseHealth,
        webUrl: base => (arrBase(base) ? `${arrBase(base)}/` : ''),
        queueUrl: base => (arrBase(base) ? `${arrBase(base)}/activity/queue` : ''),
        calendarUrl: base => (arrBase(base) ? `${arrBase(base)}/calendar` : ''),
        // Health checks are listed on System > Status in both apps.
        healthUrl: base => (arrBase(base) ? `${arrBase(base)}/system/status` : ''),
    };
}

export const sonarr = provider('sonarr', 'Sonarr', 'episodes',
    '&includeSeries=true&includeEpisode=true', '&includeSeries=true', parseSonarrCalendar);
export const radarr = provider('radarr', 'Radarr', 'movies',
    '&includeMovie=true', '', parseRadarrCalendar, 1);

export const PROVIDERS = {sonarr, radarr};

export function providerFor(kind) {
    return PROVIDERS[kind] ?? null;
}

// -- View model ------------------------------------------------------------

const PROBLEMS = {
    'no-token': ['Add API key', name => `Enter the ${name} API key in Widgetry`],
    'auth': ['Key rejected', name => `${name} did not accept the API key`],
    'offline': ['Offline', name => `Reconnect to check ${name}`],
    'unreachable': ['Offline', name => `Can't reach ${name}`],
    'bad-reply': ['Unexpected reply', () => 'Check the address and any URL base'],
    'not-found': ['Not found', () => 'No API v3 at this address; check the URL base'],
    'blocked': ['Redirect blocked', name => `${name} redirected to another host`],
    'rate-limited': ['Rate limited', name => `${name} asked Widgetry to slow down`],
};

export function problemText(error, name) {
    const [value, detail] = PROBLEMS[error] ?? ['Error', () => 'Request failed'];
    return {value, detail: detail(name)};
}

const QUEUE_ORDER = ['error', 'warning', 'downloading', 'importing', 'queued', 'paused', 'other'];
const QUEUE_LABELS = {
    error: 'Failed', warning: 'Warning', downloading: 'Downloading', importing: 'Importing',
    queued: 'Queued', paused: 'Paused', other: 'Queued',
};
const QUEUE_TONES = {error: 'bad', warning: 'warn', paused: 'warn'};

function queueRow(item, service, link) {
    const parts = [service.name];
    if (item.message) {
        parts.push(item.message);
    } else {
        if (item.size_bytes) {
            parts.push(item.remaining_bytes && item.state !== 'importing'
                ? `${formatSize(item.remaining_bytes)} of ${formatSize(item.size_bytes)} left`
                : formatSize(item.size_bytes));
        }
        if (item.state === 'downloading' && item.eta !== null)
            parts.push(`${formatEta(item.eta)} left`);
    }
    let value = QUEUE_LABELS[item.state] ?? 'Queued';
    if (item.state === 'downloading' && item.progress !== null)
        value = `${Math.floor(item.progress * 100)}%`;
    const row = {label: item.title, value, detail: parts.join(' · '), link};
    if (QUEUE_TONES[item.state])
        row.tone = QUEUE_TONES[item.state];
    if (item.progress !== null && ['downloading', 'paused'].includes(item.state))
        row.fraction = item.progress;
    return row;
}

function hm(date, twelve) {
    const hours = date.getHours();
    const minutes = date.getMinutes();
    if (twelve)
        return `${hours % 12 || 12}:${pad2(minutes)} ${hours < 12 ? 'AM' : 'PM'}`;
    return `${pad2(hours)}:${pad2(minutes)}`;
}

const dayIndex = date => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;

// "Today 21:00", "Tomorrow", "Fri 9:00 PM", or "Dec 30" beyond a week.
export function whenLabel(item, now, twelve = false) {
    const moment = new Date(item.at * 1000);
    const delta = dayIndex(moment) - dayIndex(now);
    let day;
    if (delta === 0)
        day = 'Today';
    else if (delta === 1)
        day = 'Tomorrow';
    else if (delta > 1 && delta < 7)
        day = SHORT_DAYS[moment.getDay()];
    else
        day = `${MONTHS[moment.getMonth()]} ${moment.getDate()}`;
    return item.date_only ? day : `${day} ${hm(moment, twelve)}`;
}

function upcomingRow(item, service, link, now, twelve) {
    const parts = [service.name];
    if (item.subtitle)
        parts.push(item.subtitle);
    if (item.has_file)
        parts.push('downloaded');
    const row = {label: item.title, value: whenLabel(item, now, twelve), detail: parts.join(' · '), link};
    if (item.has_file)
        row.tone = 'good';
    return row;
}

function healthRows(service, health, link) {
    const issues = (health?.issues ?? []).filter(issue => issue.type !== 'notice');
    const rows = issues.slice(0, HEALTH_ROWS).map(issue => ({
        label: issue.message,
        value: issue.type === 'error' ? 'Error' : 'Warning',
        detail: service.name,
        tone: issue.type === 'error' ? 'bad' : 'warn',
        link,
    }));
    if (issues.length > HEALTH_ROWS) {
        const more = issues.length - HEALTH_ROWS;
        rows.push({
            label: `${more} more health issue${more === 1 ? '' : 's'}`,
            value: '',
            detail: service.name,
            tone: issues.slice(HEALTH_ROWS).some(issue => issue.type === 'error') ? 'bad' : 'warn',
            link,
        });
    }
    return rows;
}

// At most count - reserve attention rows (at least one when there is any),
// where reserve is half of `count` (at least one) or the available content.
export function attentionLimit(rows, count, content) {
    if (!rows.length)
        return [];
    const reserve = Math.min(content, Math.max(1, Math.floor(count / 2)));
    const limit = Math.max(1, count - reserve);
    if (rows.length <= limit)
        return rows;
    const shown = rows.slice(0, limit - 1);
    const hidden = rows.slice(limit - 1);
    shown.push({
        label: `${hidden.length} ${shown.length ? 'more ' : ''}issue${hidden.length === 1 ? '' : 's'}`,
        value: '',
        detail: [...new Set(hidden.map(row => row.service).filter(Boolean))].join(', '),
        tone: hidden.some(row => row.tone === 'bad') ? 'bad' : 'warn',
        link: hidden[0].link,
    });
    return shown;
}

// Attention rows carry their service name for the summary row only.
const withService = (row, service) => ({...row, service: service.name});
const withoutService = ({service: _service, ...row}) => row;

export function arrModel(options, data, now = new Date(), clockFormat = '24h') {
    const services = configuredServices(options);
    const lines = Array.isArray(options?.services) ? options.services : [];
    // Raw options (a preview, for example) have no RECORD_ERRORS metadata:
    // count malformed lines and the duplicate ids configuredServices drops
    // so this path reports the same invalid lines as normalized config.
    const malformed = lines.filter(line => parseServiceRecord(line) === null).length;
    const repeated = RECORD_OPTIONS.services.listProblems?.(lines)?.length ?? 0;
    const invalid = recordErrors(options, 'services').length || malformed + repeated;
    if (!services.length) {
        return {
            layout: 'big',
            value: 'Add a server',
            primary: invalid
                ? `${invalid} server line${invalid === 1 ? ' is' : 's are'} invalid; fix them in Widgetry`
                : 'Add your Sonarr or Radarr servers in Widgetry',
        };
    }
    const enabled = services.filter(service => service.enabled);
    if (!enabled.length) {
        return {
            layout: 'big',
            value: 'All servers off',
            primary: invalid
                ? `${invalid} server line${invalid === 1 ? ' is' : 's are'} invalid; fix them in Widgetry`
                : 'Turn a server back on in Widgetry',
        };
    }
    const twelve = clockFormat === '12h';
    const count = Math.max(1, Math.min(10, Math.trunc(Number(options?.count) || 6)));
    const days = Math.max(1, Math.min(31, Math.trunc(Number(options?.days) || 7)));
    // Upcoming items are cut to today's local window here, not only when
    // fetched: data reused after midnight (stale, or a failed calendar
    // request keeping the last good list) never shows yesterday's items.
    const window = calendarWindow(now, days);
    const windowStart = window.start.getTime() / 1000;
    const windowEnd = window.end.getTime() / 1000;
    const results = new Map((Array.isArray(data?.services) ? data.services : [])
        .filter(isObject).map(result => [result.id, result]));

    const problems = [];
    const health = [];
    const queue = [];
    const upcoming = [];
    let queued = 0;
    let downloading = 0;
    let queueErrors = 0;
    let queueWarnings = 0;
    let errors = 0;
    let warnings = 0;
    let stale = 0;
    let loading = 0;
    const failing = [];
    for (const service of enabled) {
        const kind = providerFor(service.kind);
        const base = arrBase(service.url);
        const result = results.get(service.id) ?? null;
        if (!result) {
            loading++;
            problems.push(withService({label: service.name, value: 'Connecting…', detail: kind.name,
                link: kind.webUrl(base)}, service));
            continue;
        }
        if (result.error) {
            const text = problemText(result.error, service.name);
            failing.push(service.name);
            problems.push(withService({label: service.name, value: text.value, detail: text.detail,
                tone: result.error === 'offline' ? 'warn' : 'bad', link: kind.webUrl(base)}, service));
            continue;
        }
        if (result.stale) {
            stale++;
            problems.push(withService({label: service.name, value: 'Stale',
                detail: problemText(result.last_error, service.name).detail, tone: 'warn',
                link: kind.webUrl(base)}, service));
        }
        const items = result.queue?.items ?? [];
        queued += result.queue?.total ?? items.length;
        downloading += result.queue?.counts?.downloading ?? 0;
        queueErrors += result.queue?.counts?.error ?? 0;
        queueWarnings += result.queue?.counts?.warning ?? 0;
        for (const item of items)
            queue.push({item, service, link: kind.queueUrl(base)});
        const visibleUpcoming = (result.upcoming ?? [])
            .filter(item => item?.at >= windowStart && item.at < windowEnd);
        for (const item of visibleUpcoming)
            upcoming.push({item, service, link: kind.calendarUrl(base)});
        errors += result.health?.errors ?? 0;
        warnings += result.health?.warnings ?? 0;
        health.push(...healthRows(service, result.health, kind.healthUrl(base))
            .map(row => withService(row, service)));
        // Judge a failed calendar by what is actually shown: last good
        // entries that have all aged out of today's window must not hide
        // the "Calendar unavailable" row.
        if (result.calendar_error && !visibleUpcoming.length) {
            health.push(withService({label: 'Calendar unavailable', value: '',
                detail: `${service.name} · ${problemText(result.calendar_error, service.name).detail}`,
                tone: 'warn', link: kind.calendarUrl(base)}, service));
        }
    }

    queue.sort((a, b) => QUEUE_ORDER.indexOf(a.item.state) - QUEUE_ORDER.indexOf(b.item.state));
    upcoming.sort((a, b) => a.item.at - b.item.at);
    // Service problems and health rows count toward `count`, but leave at
    // least half of it (when there is content) to the queue and calendar;
    // what does not fit collapses into one "N more issues" row. The
    // headline detail still counts every problem.
    const attentionRows = attentionLimit([...problems, ...health], count,
        queue.length + upcoming.length);
    const budget = Math.max(0, count - attentionRows.length);
    // Share the rest between the queue and the calendar so a long queue
    // never hides everything that is coming up (and the other way round).
    const queueRows = upcoming.length
        ? Math.min(queue.length, Math.ceil(budget / 2)) : Math.min(queue.length, budget);
    const upcomingRows = Math.min(upcoming.length, budget - queueRows);
    const extraQueue = Math.min(queue.length - queueRows, budget - queueRows - upcomingRows);
    const rows = [
        ...attentionRows.map(withoutService),
        ...queue.slice(0, queueRows + Math.max(0, extraQueue))
            .map(entry => queueRow(entry.item, entry.service, entry.link)),
        ...upcoming.slice(0, upcomingRows)
            .map(entry => upcomingRow(entry.item, entry.service, entry.link, now, twelve)),
    ];

    const reachable = enabled.length - failing.length - loading;
    let headline;
    let state;
    if (loading === enabled.length) {
        headline = '–';
        state = 'loading';
    } else if (reachable <= 0 && failing.length) {
        headline = failing.length === 1 && enabled.length === 1
            ? problemText(results.get(enabled[0].id)?.error, enabled[0].name).value : 'Unavailable';
        state = 'error';
    } else {
        headline = queued ? `${queued} queued` : 'Queue empty';
        // Queue item failures/warnings are part of the at-a-glance health
        // signal, just as they are on the Downloads card.
        state = errors || queueErrors || failing.length ? 'error'
            : warnings || queueWarnings || stale ? 'warning' : 'ok';
    }
    const detail = [];
    if (downloading)
        detail.push(`${downloading} downloading`);
    if (state !== 'loading' && reachable > 0)
        detail.push(`${upcoming.length} upcoming`);
    if (errors)
        detail.push(`${errors} health error${errors === 1 ? '' : 's'}`);
    if (warnings)
        detail.push(`${warnings} warning${warnings === 1 ? '' : 's'}`);
    if (failing.length && reachable > 0)
        detail.push(`${failing.join(', ')} unavailable`);
    if (stale)
        detail.push('stale');
    if (invalid)
        detail.push(`${invalid} invalid line${invalid === 1 ? '' : 's'}`);
    const first = providerFor(enabled[0].kind);
    return {
        layout: 'list',
        rows,
        empty: 'Nothing queued or coming up',
        link: enabled.length === 1 ? first.webUrl(arrBase(enabled[0].url)) : first.queueUrl(arrBase(enabled[0].url)),
        headline,
        headlineDetail: detail.join(' · '),
        headlineGood: state === 'ok',
        state,
    };
}
