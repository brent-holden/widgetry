// Pure parsers and URL builders for the online widgets (a line-for-line port
// of widgetry/sources.py; tests/test_sources.py requires identical results).
// Nothing here touches the network: lib/online.js fetches, these functions
// turn replies into plain objects, and lib/livecards.js builds view models.
// Every parser accepts anything and returns null or an empty result.

import {formatFixed} from './stats.js';

const MAX_ITEMS = 50;
const MAX_TEXT = 300;

// -- Small helpers ---------------------------------------------------------
export function number(value) {
    let result;
    if (typeof value === 'number')
        result = value;
    else if (typeof value === 'string' && /^\s*-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?\s*$/.test(value))
        result = Number(value);
    else
        return null;
    return Number.isFinite(result) ? result : null;
}

export function text(value, maximum = MAX_TEXT) {
    if (typeof value !== 'string')
        return '';
    return [...value.replace(/\s+/g, ' ').trim()].slice(0, maximum).join('');
}

export function groupDigits(value, digits = 0) {
    const formatted = formatFixed(Math.abs(value), digits);
    let [whole, fraction] = formatted.split('.');
    const groups = [];
    while (whole.length > 3) {
        groups.unshift(whole.slice(-3));
        whole = whole.slice(0, -3);
    }
    groups.unshift(whole);
    const result = groups.join(',') + (fraction ? `.${fraction}` : '');
    return value < 0 && Number(formatted) !== 0 ? `-${result}` : result;
}

export function isHttpUrl(value) {
    return typeof value === 'string' && /^https?:\/\/[^\s\x00-\x1f\x7f]{1,490}$/.test(value);
}

export function hostOf(url) {
    const match = /^https?:\/\/([^/?#]+)/.exec(url || '');
    if (!match)
        return url || '';
    return match[1].split('@').pop();
}

// The host without port or brackets: "127.0.0.1", "::1", "nas.lan".
export function hostnameOf(url) {
    const host = hostOf(url);
    if (host.startsWith('['))
        return host.includes(']') ? host.slice(1, host.indexOf(']')) : host;
    return host.split(':').length === 2 ? host.slice(0, host.lastIndexOf(':')) : host;
}

const MONTHS = Object.fromEntries(
    ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
        .map((name, index) => [name, index + 1]));
const ZONES = {
    gmt: 0, ut: 0, utc: 0, z: 0, est: -5, edt: -4, cst: -6, cdt: -5,
    mst: -7, mdt: -6, pst: -8, pdt: -7,
};
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?/i;
const RFC822_RE = /(\d{1,2})\s+([A-Za-z]{3})[A-Za-z]*\s+(\d{2,4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([+-]\d{4}|[A-Za-z]{1,3})?/;

function offsetMinutes(zone) {
    if (!zone)
        return 0;
    if (zone[0] === '+' || zone[0] === '-') {
        const digits = zone.slice(1).replace(':', '');
        if (!/^\d{4}$/.test(digits))
            return 0;
        const minutes = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2));
        return zone[0] === '-' ? -minutes : minutes;
    }
    return (ZONES[zone.toLowerCase()] ?? 0) * 60;
}

function epoch(year, month, day, hour, minute, second, offset) {
    if (!(month >= 1 && month <= 12 && day >= 1 && day <= 31 && hour <= 23 && minute <= 59 && second <= 60))
        return null;
    return Date.UTC(year, month - 1, day, hour, minute, second) / 1000 - offset * 60;
}

export function parseDate(value) {
    if (typeof value !== 'string')
        return null;
    value = value.trim();
    let match = ISO_RE.exec(value);
    if (match) {
        const [year, month, day] = [1, 2, 3].map(index => Number(match[index]));
        const [hour, minute, second] = [4, 5, 6].map(index => Number(match[index] || 0));
        return epoch(year, month, day, hour, minute, second, offsetMinutes(match[7]));
    }
    match = RFC822_RE.exec(value);
    if (match) {
        const month = MONTHS[match[2].toLowerCase()];
        if (month === undefined)
            return null;
        let year = Number(match[3]);
        if (year < 100)
            year += year < 70 ? 2000 : 1900;
        return epoch(year, month, Number(match[1]), Number(match[4]), Number(match[5]),
            Number(match[6] || 0), offsetMinutes(match[7]));
    }
    return null;
}

function json(raw) {
    if (raw instanceof Uint8Array)
        raw = new TextDecoder().decode(raw);
    if (typeof raw === 'string') {
        try {
            return JSON.parse(raw);
        } catch (_error) {
            return null;
        }
    }
    return raw;
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// -- Stocks (Yahoo Finance chart API, no key) -------------------------------
export const SYMBOL_RE = /^[A-Za-z0-9^.=-]{1,16}$/;

export function stockUrl(symbol) {
    return `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1d`;
}

export function parseStock(raw) {
    const data = json(raw);
    const meta = data?.chart?.result?.[0]?.meta;
    if (!isObject(meta))
        return null;
    const price = number(meta.regularMarketPrice);
    let previous = number(meta.chartPreviousClose);
    if (previous === null)
        previous = number(meta.previousClose);
    if (price === null)
        return null;
    const change = previous ? price - previous : null;
    return {
        symbol: text(meta.symbol, 16),
        name: text(meta.shortName || meta.longName, 80),
        currency: text(meta.currency, 8),
        price,
        change,
        change_percent: change !== null ? change / previous * 100 : null,
    };
}

// -- RSS and Atom -----------------------------------------------------------
const ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0'};

function entity(whole, name) {
    if (name.startsWith('#')) {
        let code;
        if (name[1] === 'x' || name[1] === 'X')
            code = /^[0-9a-fA-F]+$/.test(name.slice(2)) ? parseInt(name.slice(2), 16) : NaN;
        else
            code = /^\d+$/.test(name.slice(1)) ? Number(name.slice(1)) : NaN;
        if (!Number.isFinite(code) || !(code > 0 && code < 0x110000) || (code >= 0xD800 && code <= 0xDFFF))
            return '';
        return String.fromCodePoint(code);
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
}

export function xmlText(fragment) {
    if (!fragment)
        return '';
    // CDATA usually holds HTML itself, so both kinds of part lose their tags
    // before entities are decoded (an escaped "&lt;b&gt;" stays visible).
    const parts = fragment.split(/<!\[CDATA\[([\s\S]*?)\]\]>/);
    return text(parts.map(part =>
        part.replace(/<[^>]*>/g, ' ').replace(/&(#?[A-Za-z0-9]{1,8});/g, entity)).join(''));
}

function element(block, names) {
    for (const name of names) {
        const match = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}\\s*>`, 'i').exec(block);
        if (match)
            return match[1];
    }
    return null;
}

function atomLink(block) {
    let fallback = '';
    for (const [tag] of block.matchAll(/<link\b[^>]*>/gi)) {
        const href = /\bhref\s*=\s*["']([^"']*)["']/i.exec(tag);
        if (!href)
            continue;
        const rel = /\brel\s*=\s*["']([^"']*)["']/i.exec(tag);
        const url = xmlText(href[1]);
        if (!rel || rel[1].toLowerCase() === 'alternate')
            return url;
        fallback ||= url;
    }
    return fallback;
}

export function parseFeed(raw) {
    if (raw instanceof Uint8Array)
        raw = new TextDecoder().decode(raw);
    if (typeof raw !== 'string' || !raw.includes('<'))
        return null;
    const atom = /<feed\b/i.test(raw) && !/<item\b/i.test(raw);
    const tag = atom ? 'entry' : 'item';
    const first = new RegExp(`<${tag}\\b`, 'i').exec(raw);
    const head = first ? raw.slice(0, first.index) : raw;
    const title = xmlText(element(head, ['title']));
    const items = [];
    const blocks = [...raw.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}\\s*>`, 'gi'))]
        .slice(0, MAX_ITEMS);
    for (const [, block] of blocks) {
        let link = atom ? atomLink(block) : xmlText(element(block, ['link']));
        if (!link) {
            const guid = xmlText(element(block, ['guid']));
            link = isHttpUrl(guid) ? guid : '';
        }
        const date = element(block, ['published', 'updated', 'pubDate', 'dc:date']);
        items.push({
            title: xmlText(element(block, ['title'])) || 'Untitled',
            link: isHttpUrl(link) ? link : '',
            published: date ? parseDate(xmlText(date)) : null,
        });
    }
    return {title, items};
}

export function mergeFeeds(feeds, count) {
    const merged = [];
    feeds.forEach((feed, order) => {
        if (!feed)
            return;
        feed.items.forEach((item, index) => merged.push({...item, source: feed.title, _order: [order, index]}));
    });
    merged.sort((a, b) => {
        const nullA = a.published === null, nullB = b.published === null;
        if (nullA !== nullB)
            return nullA ? 1 : -1;
        const byDate = (b.published || 0) - (a.published || 0);
        if (byDate)
            return byDate;
        return a._order[0] - b._order[0] || a._order[1] - b._order[1];
    });
    return merged.slice(0, count).map(({_order, ...item}) => item);
}

// -- Air quality and pollen (Open-Meteo, no key) ------------------------------
export const POLLEN = ['grass', 'birch', 'alder', 'ragweed', 'mugwort', 'olive'];

export function airQualityUrl(latitude, longitude) {
    const fields = ['us_aqi', 'european_aqi', 'pm2_5', 'pm10', 'ozone', ...POLLEN.map(name => `${name}_pollen`)];
    return 'https://air-quality-api.open-meteo.com/v1/air-quality' +
        `?latitude=${formatFixed(latitude, 4)}&longitude=${formatFixed(longitude, 4)}` +
        `&current=${fields.join(',')}&timezone=auto`;
}

export function parseAirQuality(raw) {
    const data = json(raw);
    const current = isObject(data) ? data.current : null;
    if (!isObject(current))
        return null;
    const result = {};
    for (const key of ['us_aqi', 'european_aqi', 'pm2_5', 'pm10', 'ozone'])
        result[key] = number(current[key]);
    if (Object.values(result).every(value => value === null))
        return null;
    result.pollen = Object.fromEntries(POLLEN.map(name => [name, number(current[`${name}_pollen`])]));
    return result;
}

export function aqiCategory(value, index) {
    if (value === null || value === undefined)
        return 'No data';
    let bands, fallback;
    if (index === 'european') {
        bands = [[20, 'Good'], [40, 'Fair'], [60, 'Moderate'], [80, 'Poor'], [100, 'Very poor']];
        fallback = 'Extremely poor';
    } else {
        bands = [[50, 'Good'], [100, 'Moderate'], [150, 'Unhealthy for sensitive groups'],
            [200, 'Unhealthy'], [300, 'Very unhealthy']];
        fallback = 'Hazardous';
    }
    for (const [limit, label] of bands) {
        if (value <= limit)
            return label;
    }
    return fallback;
}

export function pollenLevel(value) {
    if (value === null || value === undefined)
        return '';
    if (value < 1)
        return 'None';
    if (value < 10)
        return 'Low';
    if (value < 50)
        return 'Moderate';
    if (value < 200)
        return 'High';
    return 'Very high';
}

// -- Sports scores (ESPN's public scoreboard) ---------------------------------
export const LEAGUES = {
    nfl: ['football', 'nfl', 'NFL'],
    ncaaf: ['football', 'college-football', 'College football'],
    nba: ['basketball', 'nba', 'NBA'],
    wnba: ['basketball', 'wnba', 'WNBA'],
    ncaab: ['basketball', 'mens-college-basketball', 'College basketball'],
    mlb: ['baseball', 'mlb', 'MLB'],
    nhl: ['hockey', 'nhl', 'NHL'],
    mls: ['soccer', 'usa.1', 'MLS'],
    epl: ['soccer', 'eng.1', 'Premier League'],
};
export const TEAM_RE = /^[A-Za-z0-9]{1,6}$/;

export function scoreboardUrl(league) {
    const [sport, name] = LEAGUES[league] ?? LEAGUES.nfl;
    return `https://site.api.espn.com/apis/site/v2/sports/${sport}/${name}/scoreboard`;
}

export function parseScoreboard(raw) {
    const data = json(raw);
    const events = isObject(data) ? data.events : null;
    if (!Array.isArray(events))
        return null;
    const games = [];
    for (const event of events.slice(0, MAX_ITEMS)) {
        const competitors = event?.competitions?.[0]?.competitors;
        const status = event?.status?.type;
        if (competitors === undefined || status === undefined)
            continue;
        const sides = {};
        for (const competitor of Array.isArray(competitors) ? competitors : []) {
            if (!isObject(competitor) || !['home', 'away'].includes(competitor.homeAway))
                continue;
            const team = isObject(competitor.team) ? competitor.team : {};
            sides[competitor.homeAway] = {
                team: text(team.abbreviation, 8) || text(team.shortDisplayName, 20),
                score: isObject(competitor.score)
                    ? text(competitor.score.displayValue, 6) : text(competitor.score, 6),
            };
        }
        if (Object.keys(sides).length !== 2 || !isObject(status))
            continue;
        const state = ['pre', 'in', 'post'].includes(status.state) ? status.state : 'pre';
        games.push({
            home: sides.home.team, away: sides.away.team,
            home_score: sides.home.score, away_score: sides.away.score,
            state, detail: text(status.shortDetail || status.detail, 40),
            start: parseDate(event.date),
        });
    }
    return games;
}

// -- ISS and aurora --------------------------------------------------------
export const ISS_URL = 'https://api.wheretheiss.at/v1/satellites/25544';
export const KP_URL = 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json';

export function parseIss(raw) {
    const data = json(raw);
    if (!isObject(data))
        return null;
    const result = {};
    for (const key of ['latitude', 'longitude', 'altitude', 'velocity'])
        result[key] = number(data[key]);
    if (result.latitude === null || result.longitude === null)
        return null;
    result.visibility = text(data.visibility, 20);
    return result;
}

export function parseKp(raw) {
    const data = json(raw);
    if (!Array.isArray(data))
        return null;
    for (const row of [...data].reverse()) {
        let value = null;
        if (Array.isArray(row) && row.length > 1)
            value = number(row[1]);
        else if (isObject(row))
            value = number(row.Kp ?? row.kp_index ?? row.kp);
        if (value !== null && value >= 0 && value <= 9)
            return value;
    }
    return null;
}

const radians = degrees => degrees * Math.PI / 180;

export function distanceKm(lat1, lon1, lat2, lon2) {
    const phi1 = radians(lat1), phi2 = radians(lat2);
    const dphi = phi2 - phi1;
    const dlam = radians(lon2 - lon1);
    const a = Math.sin(dphi / 2) ** 2 + Math.cos(phi1) * Math.cos(phi2) * Math.sin(dlam / 2) ** 2;
    return 6371.0 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

export function auroraOutlook(kp, latitude) {
    if (kp === null || kp === undefined)
        return 'No space weather data';
    const overhead = 66.0 - 2.5 * kp;
    const where = Math.abs(latitude);
    if (where >= overhead)
        return 'Likely overhead when dark';
    if (where >= overhead - 5)
        return 'Possible low on the horizon';
    return 'Unlikely at your latitude';
}

export function formatCoordinate(latitude, longitude) {
    const ns = latitude >= 0 ? 'N' : 'S';
    const ew = longitude >= 0 ? 'E' : 'W';
    return `${formatFixed(Math.abs(latitude), 1)}°${ns} ${formatFixed(Math.abs(longitude), 1)}°${ew}`;
}

// -- Stargazing (Open-Meteo cloud cover) ----------------------------------------
export function cloudsUrl(latitude, longitude) {
    return 'https://api.open-meteo.com/v1/forecast' +
        `?latitude=${formatFixed(latitude, 4)}&longitude=${formatFixed(longitude, 4)}` +
        '&hourly=cloud_cover&forecast_days=2&timeformat=unixtime&timezone=auto';
}

export function parseClouds(raw) {
    const data = json(raw);
    const hourly = isObject(data) ? data.hourly : null;
    if (!isObject(hourly))
        return null;
    const times = hourly.time, covers = hourly.cloud_cover;
    if (!Array.isArray(times) || !Array.isArray(covers))
        return null;
    const pairs = [];
    const length = Math.min(times.length, covers.length, 96);
    for (let index = 0; index < length; index++) {
        const moment = number(times[index]), cover = number(covers[index]);
        if (moment !== null && cover !== null)
            pairs.push([moment, Math.max(0, Math.min(100, cover))]);
    }
    return pairs;
}

export function stargazingLabel(score) {
    if (score >= 70)
        return 'Excellent';
    if (score >= 50)
        return 'Good';
    if (score >= 30)
        return 'Fair';
    return 'Poor';
}

// -- Transit departures -------------------------------------------------------
export const STOP_RE = /^[A-Za-z0-9:_.-]{1,100}$/;
export const TRANSIT = {mbta: 'MBTA (Boston)', tfl: 'TfL (London)', transitous: 'Transitous'};

export function transitUrl(provider, stop) {
    stop = encodeURIComponent(stop);
    if (provider === 'tfl')
        return `https://api.tfl.gov.uk/StopPoint/${stop}/Arrivals`;
    if (provider === 'transitous')
        return `https://api.transitous.org/api/v1/stoptimes?stopId=${stop}&n=20`;
    return `https://api-v3.mbta.com/predictions?filter%5Bstop%5D=${stop}` +
        '&sort=departure_time&include=route,trip&page%5Blimit%5D=20';
}

export function parseTransit(provider, raw) {
    const data = json(raw);
    const departures = [];
    if (provider === 'tfl') {
        if (!Array.isArray(data))
            return null;
        for (const item of data.slice(0, MAX_ITEMS)) {
            if (!isObject(item))
                continue;
            const when = parseDate(item.expectedArrival);
            if (when === null)
                continue;
            departures.push({
                line: text(item.lineName, 30), destination: text(item.destinationName, 60),
                time: when, delay: null, cancelled: false,
            });
        }
    } else if (provider === 'transitous') {
        const items = isObject(data) ? data.stopTimes : null;
        if (!Array.isArray(items))
            return null;
        for (const item of items.slice(0, MAX_ITEMS)) {
            const place = isObject(item) ? item.place : null;
            if (!isObject(place))
                continue;
            const when = parseDate(place.departure);
            if (when === null)
                continue;
            const planned = parseDate(place.scheduledDeparture);
            departures.push({
                line: text(item.displayName || item.routeShortName, 30), destination: text(item.headsign, 60),
                time: when, delay: item.realTime === true && planned !== null ? when - planned : null,
                cancelled: item.cancelled === true || item.tripCancelled === true,
            });
        }
    } else {
        if (!isObject(data) || !Array.isArray(data.data))
            return null;
        const included = new Map();
        for (const item of Array.isArray(data.included) ? data.included : []) {
            if (isObject(item) && isObject(item.attributes))
                included.set(`${item.type}\u0000${item.id}`, item.attributes);
        }
        for (const item of data.data.slice(0, MAX_ITEMS)) {
            if (!isObject(item) || !isObject(item.attributes))
                continue;
            const attributes = item.attributes;
            const when = parseDate(attributes.departure_time);
            if (when === null)
                continue;
            const relations = isObject(item.relationships) ? item.relationships : {};
            const related = name => {
                const link = relations[name];
                const ref = isObject(link) ? link.data : null;
                if (!isObject(ref))
                    return {};
                return included.get(`${name}\u0000${ref.id}`) ?? {short_name: ref.id};
            };
            const route = related('route'), trip = related('trip');
            departures.push({
                line: text(route.short_name || route.long_name, 30),
                destination: text(trip.headsign, 60),
                time: when, delay: null,
                cancelled: attributes.schedule_relationship === 'CANCELLED',
            });
        }
    }
    departures.sort((a, b) => a.time - b.time);
    return departures;
}

// -- GitHub notifications ------------------------------------------------------
export const GITHUB_API = 'https://api.github.com';

export function githubUrl(participating) {
    return `${GITHUB_API}/notifications?participating=${participating ? 'true' : 'false'}&per_page=50`;
}

export function githubHtmlUrl(apiUrl, repo) {
    const match = typeof apiUrl === 'string'
        ? /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/(pulls|issues|commits|releases)\/([^/?#]+)$/.exec(apiUrl)
        : null;
    if (match) {
        const kind = {pulls: 'pull', issues: 'issues', commits: 'commit', releases: 'releases'}[match[2]];
        return `https://github.com/${match[1]}/${kind}/${match[3]}`;
    }
    return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo || '') ? `https://github.com/${repo}` : '';
}

export function parseGithubNotifications(raw) {
    const data = json(raw);
    if (!Array.isArray(data))
        return null;
    const items = [];
    for (const item of data.slice(0, MAX_ITEMS)) {
        if (!isObject(item) || !isObject(item.subject))
            continue;
        const subject = item.subject;
        const repository = isObject(item.repository) ? item.repository : {};
        const repo = text(repository.full_name, 100);
        items.push({
            title: text(subject.title) || 'Notification',
            repo,
            type: text(subject.type, 30),
            reason: text(item.reason, 30),
            updated: parseDate(item.updated_at),
            link: githubHtmlUrl(subject.url, repo),
        });
    }
    return items;
}

// -- Home Assistant ------------------------------------------------------------
export const ENTITY_RE = /^[a-z_]{1,32}\.[a-z0-9_]{1,64}$/;

export function haStateUrl(base, entity) {
    return `${base.replace(/\/+$/, '')}/api/states/${entity}`;
}

export function parseHaState(raw) {
    const data = json(raw);
    if (!isObject(data) || typeof data.entity_id !== 'string')
        return null;
    const attributes = isObject(data.attributes) ? data.attributes : {};
    return {
        entity: text(data.entity_id, 100),
        name: text(attributes.friendly_name, 80),
        state: typeof data.state === 'boolean' ? '' : text(data.state, 40),
        unit: text(attributes.unit_of_measurement, 12),
    };
}

// -- Pi-hole (version 6 API) ---------------------------------------------------
export function parsePiholeAuth(raw) {
    const data = json(raw);
    const session = isObject(data) ? data.session : null;
    if (!isObject(session) || session.valid !== true)
        return null;
    const sid = session.sid;
    return typeof sid === 'string' && /^[A-Za-z0-9+/=_-]{1,200}$/.test(sid) ? sid : null;
}

export function parsePiholeSummary(raw) {
    const data = json(raw);
    if (!isObject(data) || !isObject(data.queries))
        return null;
    const queries = data.queries;
    const gravity = isObject(data.gravity) ? data.gravity : {};
    const clients = isObject(data.clients) ? data.clients : {};
    return {
        total: number(queries.total),
        blocked: number(queries.blocked),
        percent: number(queries.percent_blocked),
        domains: number(gravity.domains_being_blocked),
        clients: number(clients.active),
    };
}

export function parsePiholeBlocking(raw) {
    const data = json(raw);
    const value = isObject(data) ? data.blocking : null;
    return ['enabled', 'disabled', 'failed', 'unknown'].includes(value) ? value : 'unknown';
}

// -- Syncthing -------------------------------------------------------------------
export function syncthingApiKey(configXml) {
    if (typeof configXml !== 'string')
        return null;
    const match = /<apikey>\s*([A-Za-z0-9_-]{8,128})\s*<\/apikey>/.exec(configXml);
    return match ? match[1] : null;
}

export function parseSyncthingFolders(raw) {
    const data = json(raw);
    if (!Array.isArray(data))
        return null;
    return data.slice(0, 20).filter(item => isObject(item) && typeof item.id === 'string').map(item => ({
        id: text(item.id, 64), label: text(item.label, 60) || text(item.id, 60), paused: item.paused === true,
    }));
}

export function parseSyncthingStatus(raw) {
    const data = json(raw);
    if (!isObject(data) || typeof data.state !== 'string')
        return null;
    return {
        state: text(data.state, 30),
        need_bytes: number(data.needBytes) || 0,
        global_bytes: number(data.globalBytes) || 0,
        need_items: number(data.needTotalItems) || 0,
        errors: (number(data.errors) || 0) + (number(data.pullErrors) || 0),
    };
}

export function parseSyncthingConnections(raw, myId = null) {
    const data = json(raw);
    const connections = isObject(data) ? data.connections : null;
    if (!isObject(connections))
        return null;
    const devices = Object.entries(connections).filter(([key, value]) => key !== myId && isObject(value))
        .map(([, value]) => value);
    return {devices: devices.length, connected: devices.filter(value => value.connected === true).length};
}

export function parseSyncthingMyId(raw) {
    const data = json(raw);
    const value = data && typeof data === 'object' && !Array.isArray(data) ? data.myID : null;
    return typeof value === 'string' && /^[A-Z0-9-]{10,80}$/.test(value) ? value : null;
}

// -- Backup (Déjà Dup settings) ---------------------------------------------------------
export function dejaDupState(lastBackup, lastRun, periodic, period) {
    const days = Number.isInteger(period) && period > 0 ? period : null;
    return {
        source: 'dejadup', name: 'Déjà Dup',
        last: lastBackup ? parseDate(lastBackup) : null,
        last_run: lastRun ? parseDate(lastRun) : null,
        period_days: periodic === true ? days : null,
    };
}

// -- IMAP ----------------------------------------------------------------------------
export function imapQuote(value) {
    return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

export function parseImapStatus(line) {
    if (typeof line !== 'string')
        return null;
    const match = /\*\s+STATUS\s+.*\(([^)]*)\)/i.exec(line);
    if (!match)
        return null;
    const pairs = Object.fromEntries([...match[1].toUpperCase().matchAll(/([A-Z]+)\s+(\d+)/g)]
        .map(([, key, value]) => [key, value]));
    if (!('UNSEEN' in pairs))
        return null;
    return {unread: Number(pairs.UNSEEN), total: Number(pairs.MESSAGES ?? '0')};
}

// -- Package tracking (Ship24) --------------------------------------------------------
export const SHIP24_URL = 'https://api.ship24.com/public/v1/trackers/track';
export const PARCEL_RE = /^(?:([^=\x00-\x1f]{1,40})=)?([A-Za-z0-9]{6,40})$/;
export const MILESTONES = {
    pending: 'Pending', info_received: 'Label created', in_transit: 'In transit',
    out_for_delivery: 'Out for delivery', failed_attempt: 'Delivery attempted',
    available_for_pickup: 'Ready for pickup', delivered: 'Delivered', exception: 'Problem',
};

export function parseParcel(entry) {
    const match = PARCEL_RE.exec(entry || '');
    if (!match)
        return null;
    return [(match[1] || '').trim() || match[2], match[2]];
}

export function parseShip24(raw) {
    const data = json(raw);
    const tracking = data?.data?.trackings?.[0];
    if (!isObject(tracking))
        return null;
    const shipment = isObject(tracking.shipment) ? tracking.shipment : {};
    const delivery = isObject(shipment.delivery) ? shipment.delivery : {};
    const events = Array.isArray(tracking.events) ? tracking.events : [];
    let latest = null;
    for (const event of events) {
        if (isObject(event)) {
            const when = parseDate(event.occurrenceDatetime || event.datetime);
            if (latest === null || (when || 0) > (latest[0] || 0))
                latest = [when, event];
        }
    }
    const milestone = shipment.statusMilestone;
    return {
        milestone: Object.hasOwn(MILESTONES, milestone) ? milestone : 'pending',
        eta: parseDate(delivery.estimatedDeliveryDate),
        event: latest ? text(latest[1].status, 80) : '',
        location: latest ? text(latest[1].location, 60) : '',
        event_time: latest ? latest[0] : null,
    };
}

// -- todo.txt --------------------------------------------------------------------------
const LINE_BREAKS = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;

function realDay(text) {
    const [year, month, day] = text.split('-').map(Number);
    // Day 0 of the next month is the last day of this one.
    return year >= 1 && month >= 1 && month <= 12 && day >= 1 &&
        day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function parseTodo(raw, limit = 200) {
    if (raw instanceof Uint8Array)
        raw = new TextDecoder().decode(raw);
    if (typeof raw !== 'string')
        return [];
    const tasks = [];
    let lines = raw.split(LINE_BREAKS);
    if (lines.length && lines.at(-1) === '')
        lines.pop();
    lines = lines.slice(0, 2000);
    for (const [index, original] of lines.entries()) {
        let line = original.trim();
        if (!line)
            continue;
        const done = line.startsWith('x ');
        if (done)
            line = line.slice(2).trimStart();
        let priority = '';
        let match = /^\(([A-Z])\)\s+/.exec(line);
        if (match) {
            priority = match[1];
            line = line.slice(match[0].length);
        }
        line = line.replace(/^(?:\d{4}-\d{2}-\d{2}\s+){1,2}/, '');
        let due = null;
        match = /(?:^|\s)due:(\d{4}-\d{2}-\d{2})(?=\s|$)/.exec(line);
        if (match) {
            due = realDay(match[1]) ? match[1] : null;
            line = (line.slice(0, match.index) + line.slice(match.index + match[0].length)).trim();
        }
        line = line.replace(/(?:^|\s)pri:[A-Z](?=\s|$)/g, '').trim();
        tasks.push({text: text(line, 200) || '(empty task)', priority, due, done, line: index + 1});
        if (tasks.length >= limit)
            break;
    }
    return tasks;
}


// -- Photo frame and file links ------------------------------------------------------------
const PHOTO_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];

export function isPhoto(name) {
    const lower = name.toLowerCase();
    return !name.startsWith('.') && PHOTO_EXTENSIONS.some(extension => lower.endsWith(extension));
}

function fnv1a(text) {
    let value = 0x811c9dc5;
    for (const byte of new TextEncoder().encode(text))
        value = Math.imul(value ^ byte, 0x01000193) >>> 0;
    return value;
}

// Python's sorted() order for strings: by code point.
const byCodePoint = (a, b) => {
    const x = [...a], y = [...b];
    for (let index = 0; index < Math.min(x.length, y.length); index++) {
        if (x[index] !== y[index])
            return x[index].codePointAt(0) - y[index].codePointAt(0);
    }
    return x.length - y.length;
};

// The name for rotation `cycle`: in order, or in a fixed shuffled order.
export function pickPhoto(names, cycle, shuffle) {
    if (!names?.length)
        return null;
    const ordered = [...names].sort(byCodePoint);
    if (shuffle)
        ordered.sort((a, b) => fnv1a(a) - fnv1a(b) || byCodePoint(a, b));
    const index = ((cycle % ordered.length) + ordered.length) % ordered.length;
    return ordered[index];
}

// file:// URI for an absolute path ('' for anything else).
export function fileUri(path) {
    if (typeof path !== 'string' || !path.startsWith('/'))
        return '';
    const safe = /[A-Za-z0-9/._~-]/;
    let uri = 'file://';
    for (const byte of new TextEncoder().encode(path)) {
        const char = String.fromCharCode(byte);
        uri += byte < 128 && safe.test(char) ? char : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    }
    return uri;
}

// -- Forecast page and rain radar (RainViewer + NASA GIBS basemap, no key) ----------
export const RADAR_MAPS_URL = 'https://api.rainviewer.com/public/weather-maps.json';
export const RADAR_ZOOM = {local: 7, regional: 6, wide: 5}; // RainViewer's free tiles stop at 7
export const RADAR_WIDTH = 512;
export const RADAR_HEIGHT = 320;
export const TILE = 256;
// NASA GIBS imagery: public, keyless, and fine for apps. [layer, date, format]
const BASEMAPS = {
    dark: ['VIIRS_Black_Marble', '2016-01-01', 'png'],
    light: ['BlueMarble_ShadedRelief_Bathymetry', '2004-08-01', 'jpeg'],
};
export const RADAR_CREDIT = 'RainViewer · NASA GIBS';
const RADAR_PATH = /^\/v2\/radar\/[A-Za-z0-9_-]{1,64}$/;

// The full forecast for a place on yr.no (Norwegian Meteorological Institute).
export function forecastUrl(latitude, longitude) {
    return `https://www.yr.no/en/forecast/daily-table/${formatFixed(latitude, 3)},${formatFixed(longitude, 3)}`;
}

// Windy's live wind map centred on a place.
export function windMapUrl(latitude, longitude) {
    return `https://www.windy.com/?${formatFixed(latitude, 3)},${formatFixed(longitude, 3)},8`;
}

export function radarPageUrl(latitude, longitude, area) {
    const zoom = RADAR_ZOOM[area] ?? 7;
    return `https://www.rainviewer.com/map.html?loc=${formatFixed(latitude, 4)},${formatFixed(longitude, 4)},${zoom}`;
}

// {host, path, time} of RainViewer's newest past radar frame.
export function parseRadarMaps(raw) {
    const data = json(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data))
        return null;
    const host = data.host;
    const radar = data.radar;
    const frames = radar && typeof radar === 'object' ? radar.past : null;
    if (typeof host !== 'string' || !/^https:\/\/[A-Za-z0-9.-]{1,253}$/.test(host))
        return null;
    if (!Array.isArray(frames))
        return null;
    for (const frame of [...frames].reverse()) {
        if (!frame || typeof frame !== 'object')
            continue;
        const {path, time} = frame;
        if (typeof path === 'string' && RADAR_PATH.test(path) && typeof time === 'number' && Number.isFinite(time))
            return {host, path, time: Math.trunc(time)};
    }
    return null;
}

// Web Mercator tiles covering a width x height image centred on a place.
// Each tile is {x, y, left, top}: its tile coordinates (x wraps around the
// world) and where its top-left corner lands in the image.
export function radarTiles(latitude, longitude, zoom, width = RADAR_WIDTH, height = RADAR_HEIGHT) {
    const count = 2 ** zoom;
    latitude = Math.max(-85.0511, Math.min(85.0511, latitude));
    const world = count * TILE;
    const centreX = (longitude + 180) / 360 * world;
    const centreY = (1 - Math.asinh(Math.tan(latitude * Math.PI / 180)) / Math.PI) / 2 * world;
    const originX = Math.floor(centreX - width / 2);
    const originY = Math.floor(centreY - height / 2);
    const tiles = [];
    for (let row = Math.floor(originY / TILE); row <= Math.floor((originY + height - 1) / TILE); row++) {
        if (row < 0 || row >= count)
            continue;
        for (let column = Math.floor(originX / TILE); column <= Math.floor((originX + width - 1) / TILE); column++) {
            tiles.push({
                x: ((column % count) + count) % count, y: row,
                left: column * TILE - originX, top: row * TILE - originY,
            });
        }
    }
    return tiles;
}

export function basemapUrl(style, zoom, x, y) {
    const [layer, day, extension] = BASEMAPS[style] ?? BASEMAPS.dark;
    return `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${layer}/default/${day}` +
        `/GoogleMapsCompatible_Level8/${zoom}/${y}/${x}.${extension}`;
}

// 256 px tiles, colour scheme 2 (the only one RainViewer still serves), smoothed, snow shown.
export function radarTileUrl(host, path, zoom, x, y) {
    return `${host}${path}/${TILE}/${zoom}/${x}/${y}/2/1_1.png`;
}
