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
