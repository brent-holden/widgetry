// Structured record-list options.
//
// Some widgets need more than a flat string list but less than a bespoke
// form: countdown events, trash rules, and later provider checks. One option
// stores an array of strings, one JSON object per line, and the per-key
// validator below is shared by lenient normalization, strict validation and
// the prefs editor. Invalid lines are reported; they are never silently
// accepted or rewritten into a different meaning.
//
// This module is pure (no GNOME imports) so config.js can import it without
// a cycle. Calendar helpers live here too so countdown and trash agree on
// local-date arithmetic.

export const MAX_RECORD_ITEMS = 64;
export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
// Non-enumerable property attached to normalized options when lenient
// normalization had to drop invalid record lines. It lets cards explain the
// misconfiguration without making the invalid text part of a config write.
export const RECORD_ERRORS = '_record_errors';

export function recordErrors(options, key) {
    const errors = options?.[RECORD_ERRORS];
    return errors && Array.isArray(errors[key]) ? errors[key] : [];
}

const DAY = 86400;
const CONTROL = /[\u0000-\u001f\u007f]/;
const URL_PATTERN = /^https?:\/\/[^\s\x00-\x1f\x7f]{1,490}$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
// A DNS host name (one label is enough for localhost/test names). The TLS
// endpoint uses the same host; the port is a separate field.
const HOSTNAME_PATTERN = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function isLeapYear(year) {
    return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

export function daysInMonth(year, month) {
    if (month === 2 && isLeapYear(year))
        return 29;
    return MONTH_DAYS[month - 1] ?? 0;
}

export function validDate(year, month, day) {
    return Number.isInteger(year) && year >= 1000 && year <= 9999 &&
        Number.isInteger(month) && month >= 1 && month <= 12 &&
        Number.isInteger(day) && day >= 1 && day <= daysInMonth(year, month);
}

export function parseDate(text) {
    const match = DATE_PATTERN.exec(typeof text === 'string' ? text : '');
    if (!match)
        return null;
    const [year, month, day] = match.slice(1).map(Number);
    return validDate(year, month, day) ? {year, month, day} : null;
}

export function parseTime(text) {
    const match = TIME_PATTERN.exec(typeof text === 'string' ? text : '');
    if (!match)
        return null;
    return {hour: Number(match[1]), minute: Number(match[2])};
}

const pad2 = value => String(value).padStart(2, '0');

export function formatDate({year, month, day}) {
    return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

export function formatTime({hour, minute}) {
    return `${pad2(hour)}:${pad2(minute)}`;
}

export function dateKeyOf(year, month, day) {
    return formatDate({year, month, day});
}

export function compareDateKeys(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
}

// Calendar arithmetic in UTC so a 23/25-hour local day cannot shift a date.
export function addDays(key, amount) {
    const date = parseDate(key);
    if (!date)
        return null;
    const shifted = new Date(Date.UTC(date.year, date.month - 1, date.day) + amount * DAY * 1000);
    return dateKeyOf(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

export function daysBetween(from, to) {
    const a = parseDate(from);
    const b = parseDate(to);
    if (!a || !b)
        return 0;
    return Math.round((Date.UTC(b.year, b.month - 1, b.day) -
        Date.UTC(a.year, a.month - 1, a.day)) / (DAY * 1000));
}

export function weekdayOf(key) {
    const date = parseDate(key);
    if (!date)
        return 0;
    return new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
}

// A local wall-clock time as Unix seconds. Date normalizes a time skipped by
// a DST transition forward, which is the same policy as the platform clock.
export function localEpoch(year, month, day, hour = 0, minute = 0, second = 0) {
    const date = new Date(year, month - 1, day, hour, minute, second, 0);
    // Date maps years 0-99 to 1900-1999; the validators reject those years,
    // but keep the helper correct for callers that pass one.
    if (year >= 0 && year < 100)
        date.setFullYear(year);
    return date.getTime() / 1000;
}

export function todayKey(nowSeconds) {
    const date = new Date(nowSeconds * 1000);
    const year = date.getFullYear();
    const month = date.getMonth() + 1;
    const day = date.getDate();
    return {year, month, day, key: dateKeyOf(year, month, day)};
}

export function toSeconds(now) {
    if (now instanceof Date)
        return now.getTime() / 1000;
    const number = Number(now);
    return Number.isFinite(number) ? number : Date.now() / 1000;
}

function parseObject(line) {
    if (typeof line !== 'string')
        return {error: 'must be text'};
    if ([...line].length > 2000)
        return {error: 'is too long'};
    let value;
    try {
        value = JSON.parse(line);
    } catch (_error) {
        return {error: 'is not valid JSON'};
    }
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return {error: 'must be a JSON object'};
    return {value};
}

function unknownField(value, allowed) {
    const unknown = Object.keys(value).find(key => !allowed.includes(key));
    return unknown ? `has unknown field "${unknown}"` : null;
}

function cleanText(value, maximum) {
    if (typeof value !== 'string')
        return null;
    const text = value.trim();
    if (!text || [...text].length > maximum || CONTROL.test(text))
        return null;
    return text;
}

function readTypes(value) {
    let raw = value.types;
    // The singular alias is accepted so a hand-written one-type rule stays
    // readable; canonical output is always a `types` array.
    if (raw === undefined && value.type !== undefined)
        raw = [value.type];
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > 4)
        return {error: 'types must be a list of 1-4 names'};
    const types = [];
    for (const item of raw) {
        const text = cleanText(item, 32);
        if (!text)
            return {error: 'each type must be 1-32 printable characters'};
        if (!types.includes(text))
            types.push(text);
    }
    return {types};
}

function readEvent(line) {
    const parsed = parseObject(line);
    if (parsed.error)
        return parsed;
    const value = parsed.value;
    const unknown = unknownField(value, ['title', 'date', 'time', 'yearly', 'url', 'notify']);
    if (unknown)
        return {error: unknown};
    const title = cleanText(value.title, 80);
    if (!title)
        return {error: 'needs a title of 1-80 printable characters'};
    const date = parseDate(value.date);
    if (!date)
        return {error: 'needs a real date as YYYY-MM-DD'};
    let time = {hour: 0, minute: 0};
    if (value.time !== undefined) {
        time = parseTime(value.time);
        if (!time)
            return {error: 'time must be HH:MM in 24-hour form'};
    }
    if (value.yearly !== undefined && typeof value.yearly !== 'boolean')
        return {error: 'yearly must be true or false'};
    if (value.notify !== undefined && typeof value.notify !== 'boolean')
        return {error: 'notify must be true or false'};
    let url = '';
    if (value.url !== undefined && value.url !== null && value.url !== '') {
        if (typeof value.url !== 'string' || !URL_PATTERN.test(value.url))
            return {error: 'url must be an http(s) address'};
        url = value.url;
    }
    return {
        record: {
            title,
            date: formatDate(date),
            time: formatTime(time),
            yearly: value.yearly === true,
            url,
            notify: value.notify === true,
        },
    };
}

function readRule(line) {
    const parsed = parseObject(line);
    if (parsed.error)
        return parsed;
    const value = parsed.value;
    const unknown = unknownField(value,
        ['types', 'type', 'weekly', 'biweekly', 'monthly', 'time']);
    if (unknown)
        return {error: unknown};
    const {types, error} = readTypes(value);
    if (error)
        return {error};
    const schedules = ['weekly', 'biweekly', 'monthly']
        .filter(key => value[key] !== undefined);
    if (schedules.length !== 1)
        return {error: 'use exactly one of weekly, biweekly, or monthly'};
    let time = {hour: 7, minute: 0};
    if (value.time !== undefined) {
        time = parseTime(value.time);
        if (!time)
            return {error: 'time must be HH:MM in 24-hour form'};
    }
    const record = {types, time: formatTime(time)};
    if (value.weekly !== undefined) {
        if (!Array.isArray(value.weekly) || value.weekly.length < 1 || value.weekly.length > 7)
            return {error: 'weekly must list 1-7 weekdays'};
        const days = [];
        for (const day of value.weekly) {
            if (typeof day !== 'string' || !WEEKDAYS.includes(day.toLowerCase()))
                return {error: 'weekdays must be sun, mon, tue, wed, thu, fri, or sat'};
            const lower = day.toLowerCase();
            if (!days.includes(lower))
                days.push(lower);
        }
        record.weekly = days;
    } else if (value.biweekly !== undefined) {
        const anchor = parseDate(value.biweekly);
        if (!anchor)
            return {error: 'biweekly must be an anchor date as YYYY-MM-DD'};
        record.biweekly = formatDate(anchor);
    } else {
        if (!Array.isArray(value.monthly) || value.monthly.length < 1 || value.monthly.length > 8)
            return {error: 'monthly must list 1-8 days of the month'};
        const days = [];
        for (const day of value.monthly) {
            if (!Number.isInteger(day) || day < 1 || day > 31)
                return {error: 'monthly days must be whole numbers from 1 to 31'};
            if (!days.includes(day))
                days.push(day);
        }
        record.monthly = days.sort((a, b) => a - b);
    }
    return {record};
}

function readException(line) {
    const parsed = parseObject(line);
    if (parsed.error)
        return parsed;
    const value = parsed.value;
    const unknown = unknownField(value, ['date', 'skip', 'types', 'type', 'note']);
    if (unknown)
        return {error: unknown};
    const date = parseDate(value.date);
    if (!date)
        return {error: 'needs a real date as YYYY-MM-DD'};
    if (value.skip !== undefined && typeof value.skip !== 'boolean')
        return {error: 'skip must be true or false'};
    let types = null;
    if (value.types !== undefined || value.type !== undefined) {
        const read = readTypes(value);
        if (read.error)
            return {error: read.error};
        types = read.types;
    }
    if (value.skip !== true && !types)
        return {error: 'use skip: true or a replacement types list'};
    let note = '';
    if (value.note !== undefined) {
        const text = cleanText(value.note, 80);
        if (!text)
            return {error: 'note must be 1-80 printable characters'};
        note = text;
    }
    const record = {date: formatDate(date), skip: value.skip === true};
    if (types)
        record.types = types;
    if (note)
        record.note = note;
    return {record};
}

// A domain card entry: a host, an optional TLS port, and an optional manual
// registration expiry used when RDAP is unsupported or unreachable. `expiry`
// and `expiration` are accepted aliases; the canonical field is `expires`.
function readDomain(line) {
    const parsed = parseObject(line);
    if (parsed.error)
        return parsed;
    const value = parsed.value;
    const unknown = unknownField(value,
        ['host', 'port', 'expires', 'expiry', 'expiration', 'name', 'label']);
    if (unknown)
        return {error: unknown};
    const host = typeof value.host === 'string' ? value.host.trim().toLowerCase() : '';
    if (!HOSTNAME_PATTERN.test(host))
        return {error: 'needs a host name such as example.com'};
    let port = 443;
    if (value.port !== undefined) {
        if (!Number.isInteger(value.port) || value.port < 1 || value.port > 65535)
            return {error: 'port must be a whole number from 1 to 65535'};
        port = value.port;
    }
    let expires = '';
    const rawExpiry = value.expires ?? value.expiry ?? value.expiration;
    if (rawExpiry !== undefined && rawExpiry !== null && rawExpiry !== '') {
        const date = parseDate(rawExpiry);
        if (!date)
            return {error: 'expires must be a real date as YYYY-MM-DD'};
        expires = formatDate(date);
    }
    let name = '';
    const rawName = value.name ?? value.label;
    if (rawName !== undefined && rawName !== null && rawName !== '') {
        const text = cleanText(rawName, 80);
        if (!text)
            return {error: 'name must be 1-80 printable characters'};
        name = text;
    }
    return {record: {host, port, expires, name}};
}

export function validateEventRecord(line) {
    return readEvent(line).error ?? null;
}

export function validateTrashRuleRecord(line) {
    return readRule(line).error ?? null;
}

export function validateTrashExceptionRecord(line) {
    return readException(line).error ?? null;
}

export function validateDomainRecord(line) {
    return readDomain(line).error ?? null;
}

export function parseEventRecord(line) {
    return readEvent(line).record ?? null;
}

export function parseTrashRuleRecord(line) {
    return readRule(line).record ?? null;
}

export function parseTrashExceptionRecord(line) {
    return readException(line).record ?? null;
}

export function parseDomainRecord(line) {
    return readDomain(line).record ?? null;
}

// A Prometheus check: a label, one instant PromQL query, an optional unit
// suffix, optional warning/critical thresholds, and an optional click target
// (for example a Grafana panel URL). Threshold direction is
// inferred by prometheus.js from the pair (critical below warn means low
// values are bad); a lone threshold is a high-value limit.
function readCheck(line) {
    const parsed = parseObject(line);
    if (parsed.error)
        return parsed;
    const value = parsed.value;
    const unknown = unknownField(value, ['label', 'query', 'unit', 'warn', 'critical', 'link']);
    if (unknown)
        return {error: unknown};
    const label = cleanText(value.label, 80);
    if (!label)
        return {error: 'needs a label of 1-80 printable characters'};
    const query = cleanText(value.query, 1000);
    if (!query)
        return {error: 'needs an instant PromQL query'};
    let unit = '';
    if (value.unit !== undefined && value.unit !== null && value.unit !== '') {
        unit = cleanText(value.unit, 16);
        if (!unit)
            return {error: 'unit must be 1-16 printable characters'};
    }
    const thresholds = {};
    for (const key of ['warn', 'critical']) {
        const raw = value[key];
        if (raw === undefined || raw === null || raw === '') {
            thresholds[key] = null;
            continue;
        }
        if (typeof raw !== 'number' || !Number.isFinite(raw))
            return {error: `${key} must be a finite number`};
        thresholds[key] = raw;
    }
    let link = '';
    if (value.link !== undefined && value.link !== null && value.link !== '') {
        if (typeof value.link !== 'string' || !URL_PATTERN.test(value.link))
            return {error: 'link must be an http(s) address'};
        link = value.link;
    }
    return {
        record: {label, query, unit, warn: thresholds.warn, critical: thresholds.critical, link},
    };
}

export function validateCheckRecord(line) {
    return readCheck(line).error ?? null;
}

export function parseCheckRecord(line) {
    return readCheck(line).record ?? null;
}

// -- Service records with per-record secrets ---------------------------------
//
// A service record names one self-hosted service (for example a Sonarr or
// Radarr instance) with its own address and its own secret. The record has a
// stable `id`; the secret is stored by lib/credentials.js under the widget
// id with the name `<secret name>:<record id>` (for example
// `api_key:sonarr`) and is bound to that record's kind and address, so
// editing one record's address withholds only that record's secret, and
// removing or reordering other lines never moves a secret to another
// service. The id is optional when a line is written by hand: it then
// defaults to `<kind>-<hash of the address>`, and the editor writes that
// default into the line so it stays stable when the address is edited.

export const RECORD_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;
// Kinds accepted in a `services` record and their display names. Phase 9c
// adds Lidarr and Prowlarr here.
export const SERVICE_KINDS = {
    sonarr: 'Sonarr',
    radarr: 'Radarr',
};
// How the editor and the runtime find a service record's secret.
export const SERVICE_SECRET = {name: 'api_key', label: 'API key', bind: ['kind', 'url']};

// FNV-1a (32-bit) as 8 hex digits: a short, deterministic default id. It is
// an identifier, not a secret or a security boundary.
function shortHash(text) {
    let hash = 0x811c9dc5;
    for (const byte of new TextEncoder().encode(String(text))) {
        hash ^= byte;
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
}

export function defaultRecordId(kind, url) {
    return `${kind}-${shortHash(url)}`;
}

// The credentials.js name of a record's secret.
export function recordSecretName(name, id) {
    return `${name}:${id}`;
}

// The value a record's secret is bound to: the listed record fields joined
// with "|", like the `bind` of an ordinary secret row.
export function recordSecretBound(record, bind) {
    return bind.map(key => String(record?.[key] ?? '')).join('|');
}

// An http(s) service root without user name, password, query, or fragment.
// Trailing slashes are dropped so "http://h:8989/" and "http://h:8989"
// are the same service (and the same secret binding).
function serviceUrl(value) {
    const text = typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '';
    if (!URL_PATTERN.test(text) || /[?#]/.test(text))
        return '';
    const authority = /^https?:\/\/([^/]*)/.exec(text)?.[1] ?? '';
    return authority && !authority.includes('@') ? text : '';
}

function readService(line) {
    const parsed = parseObject(line);
    if (parsed.error)
        return parsed;
    const value = parsed.value;
    const unknown = unknownField(value, ['id', 'kind', 'url', 'name', 'enabled']);
    if (unknown)
        return {error: unknown};
    const kind = typeof value.kind === 'string' ? value.kind.trim().toLowerCase() : '';
    if (!Object.hasOwn(SERVICE_KINDS, kind))
        return {error: `kind must be one of ${Object.keys(SERVICE_KINDS).join(', ')}`};
    const url = serviceUrl(value.url);
    if (!url)
        return {error: 'url must be an http(s) address without a user name, query, or #'};
    let id;
    const explicit = value.id !== undefined && value.id !== null && value.id !== '';
    if (explicit) {
        if (typeof value.id !== 'string' || !RECORD_ID_PATTERN.test(value.id))
            return {error: 'id must be 1-32 lower-case letters, digits, "-" or "_"'};
        id = value.id;
    } else {
        id = defaultRecordId(kind, url);
    }
    let name = SERVICE_KINDS[kind];
    if (value.name !== undefined && value.name !== null && value.name !== '') {
        const text = cleanText(value.name, 40);
        if (!text)
            return {error: 'name must be 1-40 printable characters'};
        name = text;
    }
    if (value.enabled !== undefined && typeof value.enabled !== 'boolean')
        return {error: 'enabled must be true or false'};
    return {record: {id, kind, url, name, enabled: value.enabled !== false}, explicitId: explicit};
}

export function validateServiceRecord(line) {
    return readService(line).error ?? null;
}

export function parseServiceRecord(line) {
    return readService(line).record ?? null;
}

// The line with its default id written in, or null when the line is
// invalid or already names an id. The editor uses this so an id never
// changes after the line was first saved. The id is only inserted before
// the closing brace: everything the user typed (spacing included) stays
// where it was, so the editor can insert the text without moving the
// cursor. An empty or null id value is replaced in place by JSON
// re-serialization as a fallback (rare: only hand-written "id":"").
export function withServiceId(line) {
    const read = readService(line);
    if (!read.record || read.explicitId)
        return null;
    const text = line.trimEnd();
    const value = JSON.parse(text);
    if (!Object.hasOwn(value, 'id') && text.endsWith('}')) {
        const close = text.length - 1;
        return `${text.slice(0, close)},"id":${JSON.stringify(read.record.id)}}`;
    }
    value.id = read.record.id;
    return JSON.stringify(value);
}

// Problems that span lines: two records with the same id would share one
// secret. Returns [{index, error}] for every repeated line after the first.
function serviceListProblems(lines) {
    const seen = new Map();
    const problems = [];
    (Array.isArray(lines) ? lines : []).forEach((line, index) => {
        const record = parseServiceRecord(line);
        if (!record)
            return;
        if (seen.has(record.id)) {
            problems.push({
                index,
                error: `has the same id "${record.id}" as line ${seen.get(record.id) + 1}; ` +
                    'give each service its own "id"',
            });
        } else {
            seen.set(record.id, index);
        }
    });
    return problems;
}

export function parseRecords(lines, parser) {
    return (Array.isArray(lines) ? lines : [])
        .map(line => parser(line))
        .filter(Boolean);
}

// key -> {max, validate, parse[, listProblems, fill, secret]}. config.js uses
// this map for both lenient normalization and strict validation;
// prefs/forms.js uses validate to mark bad lines in the record editor.
// Optional fields: listProblems(lines) -> [{index, error}] for problems that
// span lines (lenient normalization drops those lines, strict validation
// rejects them); fill(line) -> the line with defaults the editor should
// persist (or null); secret {name, label, bind} gives every valid record its
// own secret (see recordSecretName/recordSecretBound).
export const RECORD_OPTIONS = {
    events: {
        max: MAX_RECORD_ITEMS,
        validate: validateEventRecord,
        parse: parseEventRecord,
    },
    rules: {
        max: 32,
        validate: validateTrashRuleRecord,
        parse: parseTrashRuleRecord,
    },
    exceptions: {
        max: 128,
        validate: validateTrashExceptionRecord,
        parse: parseTrashExceptionRecord,
    },
    domains: {
        max: 8,
        validate: validateDomainRecord,
        parse: parseDomainRecord,
    },
    checks: {
        max: 12,
        validate: validateCheckRecord,
        parse: parseCheckRecord,
    },
    services: {
        max: 8,
        validate: validateServiceRecord,
        parse: parseServiceRecord,
        listProblems: serviceListProblems,
        fill: withServiceId,
        secret: SERVICE_SECRET,
    },
};