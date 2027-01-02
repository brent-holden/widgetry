// View models for the online and productivity widgets, ported from the
// retired Python editor. tests/js/golden.test.js compares them with the
// frozen tests/fixtures/models.json oracle. List rows may carry `tone`
// ("good"/"bad") and `link` (opened when the row is clicked).

import {SEVERITY_RANK, activeAlerts} from './alerts.js';
import {moonPhase, sunTimes} from './astro.js';
import {arrModel} from './arr.js';
import {countdownModel} from './countdown.js';
import {domainsModel} from './domains.js';
import {downloadsModel} from './downloads.js';
import {inferenceModel} from './inference.js';
import {plexLoadModel} from './plexload.js';
import {pluginModel} from './plugins.js';
import {prometheusModel} from './prometheus.js';
import {sessionsModel} from './sessions.js';
import {roundHalfEven, formatBytes, formatFixed} from './stats.js';
import {
    NOAA_LOOKUP_URL, formatTideHeight, formatTideTime, nextTides, stationPageUrl,
    stationZoneLabel, tideCurve,
} from './tides.js';
import {
    LEAGUES, MILESTONES, TRANSIT, aqiCategory, auroraOutlook, distanceKm, fileUri, formatCoordinate,
    groupDigits, hostOf, parseParcel, pickPhoto, pollenLevel, RADAR_CREDIT, radarPageUrl, stargazingLabel,
} from './sources.js';
import {trashModel} from './trash.js';

export const LIVE_TYPES = new Set([
    'stocks', 'rss', 'server_status', 'air_quality', 'sports', 'iss', 'stargazing',
    'transit', 'next_meeting', 'github', 'home_assistant', 'pihole', 'syncthing', 'email',
    'packages', 'tasks', 'backup', 'pomodoro', 'clipboard', 'photo', 'plugin',
    'radar', 'alerts', 'tides', 'countdown', 'trash', 'domains', 'plex', 'jellyfin',
    'prometheus', 'plex_load', 'inference', 'downloads', 'arr',
]);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MINUS = '−';
const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const pad2 = value => String(value).padStart(2, '0');
const twelveHour = clockFormat => clockFormat === '12h';

function hm(date, twelve) {
    const hours = date.getHours(), minutes = date.getMinutes();
    if (twelve)
        return `${hours % 12 || 12}:${pad2(minutes)} ${hours < 12 ? 'AM' : 'PM'}`;
    return `${pad2(hours)}:${pad2(minutes)}`;
}

const at = seconds => new Date(seconds * 1000);
const dayIndex = date => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;

export function ago(seconds) {
    seconds = Math.max(0, seconds);
    if (seconds < 90)
        return 'just now';
    if (seconds < 3600)
        return `${Math.floor(seconds / 60)} min ago`;
    if (seconds < 86400)
        return `${Math.floor(seconds / 3600)} h ago`;
    return `${Math.floor(seconds / 86400)} d ago`;
}

// Compact elapsed time: "Now", "12 min", "5 h", "3 d".
function age(seconds) {
    const text = ago(seconds);
    return text === 'just now' ? 'Now' : text.replace(/ ago$/, '');
}

export function span(seconds) {
    const minutes = Math.max(0, Math.floor(seconds / 60));
    if (minutes < 60)
        return `${minutes} min`;
    const hours = Math.floor(minutes / 60), rest = minutes % 60;
    return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

function signed(value, digits, suffix = '') {
    let sign = '';
    if (value > 0)
        sign = '+';
    else if (value < 0)
        sign = MINUS;
    return `${sign}${formatFixed(Math.abs(value), digits)}${suffix}`;
}

function dayLabel(moment, today) {
    const delta = dayIndex(moment) - dayIndex(today);
    if (delta === 0)
        return 'Today';
    if (delta === 1)
        return 'Tomorrow';
    return SHORT_DAYS[moment.getDay()];
}

function pickCity(options) {
    if (options.latitude === null || options.latitude === undefined)
        return {layout: 'big', value: 'Pick a city', primary: 'Open Widgetry to choose a location'};
    return null;
}

// A ticker symbol for a URL path (^GSPC -> %5EGSPC).
export function quoteSymbol(symbol) {
    return [...symbol.toUpperCase()].map(char => (/[A-Za-z0-9.-]/.test(char) ? char
        : `%${char.codePointAt(0).toString(16).toUpperCase().padStart(2, '0')}`)).join('');
}

const PHASES = {work: 'Focus', short: 'Short break', long: 'Long break'};

export function pomodoroDurations(options) {
    return {work: options.work * 60, short: options.short_break * 60, long: options.long_break * 60};
}

const clock = seconds => `${Math.floor(seconds / 60)}:${pad2(seconds % 60)}`;

// The first non-blank line, whitespace collapsed (at most 80 characters), and the line count.
export function clipboardLabel(text) {
    const lines = text.split(/\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/).filter(line => line.trim());
    const first = lines.length ? lines[0].trim().split(/\s+/).join(' ') : '';
    const chars = [...first];
    return [chars.length > 80 ? `${chars.slice(0, 79).join('')}…` : first, lines.length];
}

// The picture to show now: the folder's names rotate every `interval` seconds.
export function photoPath(options, data, moment) {
    if (!data || typeof data !== 'object' || !data.names?.length)
        return null;
    const cycle = Math.floor(moment / options.interval) + Math.trunc(data.offset || 0);
    const name = pickPhoto(data.names, cycle, options.shuffle);
    return name ? `${data.directory.replace(/\/+$/, '')}/${name}` : null;
}

const capitalize = text => text.charAt(0).toUpperCase() + text.slice(1);
const shortDate = day => `${MONTHS[day.getMonth()]} ${day.getDate()}`;

function snippet(text, maximum = 180) {
    const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
    return [...flat].length > maximum ? `${[...flat].slice(0, maximum - 1).join('')}…` : flat;
}

function alertWhen(seconds, now, twelve) {
    const when = at(seconds);
    return `${dayLabel(when, now)} ${hm(when, twelve)}`;
}

// A local Date at midnight for "YYYY-MM-DD", or null when it isn't a real day.
function isoDay(text) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text ?? '');
    if (!match)
        return null;
    const [year, month, day] = match.slice(1).map(Number);
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

// "today", "tomorrow", a weekday within the week, otherwise "Dec 30".
function whenDay(day, today) {
    const delta = dayIndex(day) - dayIndex(today);
    if (delta === 0)
        return 'today';
    if (delta === 1)
        return 'tomorrow';
    if (delta > 1 && delta < 7)
        return SHORT_DAYS[day.getDay()];
    return shortDate(day);
}

// A card for provider errors (see online.js), or null when data is usable.
function problem(data, service, secret = 'token') {
    const error = data && typeof data === 'object' && !Array.isArray(data) ? data.error : null;
    if (!error)
        return null;
    const messages = {
        'no-token': [`Add ${'aeiou'.includes(secret[0]) ? 'an' : 'a'} ${secret}`,
            `Enter your ${service} ${secret} in Widgetry`],
        'offline': ['Offline', `Reconnect to check ${service}`],
        'no-coverage': ['Outside coverage', `${service} covers the US and its territories`],
        'rate-limited': ['Rate limited', `${service} asked Widgetry to slow down`],
        'provider-error': ['Service unavailable', `${service} is having trouble`],
        'auth': ['Sign-in failed', `${service} did not accept the ${secret}`],
        'unreachable': ['Offline', `Can't reach ${service}`],
        'bad-reply': ['Unexpected reply', `${service} sent something Widgetry can't read`],
        'not-found': ['Not found', `${service} doesn't know that`],
        'no-file': ['File not found', 'Check the file in Widgetry'],
        'no-folder': ['Folder not found', 'Check the folder in Widgetry'],
        // Legacy: only the retired Python Flatpak preview produced this
        // (widgetry/online.py sandboxed()); the extension runs in GNOME Shell
        // and cannot. The frozen golden fixture still exercises the wording.
        'sandboxed': ['On the desktop', "Settings can't read this file; the desktop card can"],
        'no-plugin': ['Plugin not installed', "Install the plugin's manifest"],
        'not-approved': ['Plugin changed', 'Its manifest changed; review it again'],
        'command-not-approved': ['Command not approved',
            'Its command is not approved'],
        'blocked': ['Redirect blocked', 'The plugin tried to leave its declared hosts'],
    };
    const [value, primary] = messages[error] ?? ['Error', `${service} failed`];
    return {layout: 'big', value, primary};
}

const loading = text => ({layout: 'list', rows: [], empty: text});

function checked(now, data) {
    const moment = now.getTime() / 1000;
    return `checked ${ago(moment - (data.updated_at ?? moment))}`;
}

function haValue(state) {
    const value = state.state;
    if (/^-?\d+(?:\.\d+)?$/.test(value)) {
        const unit = state.unit;
        return !unit || unit === '%' || unit === '°' ? `${value}${unit}` : `${value} ${unit}`;
    }
    const words = value.replaceAll('_', ' ');
    return words ? capitalize(words) : '–';
}

export function liveModel(kind, options, now, data, clockFormat) {
    return BUILDERS[kind](options, now, data, clockFormat);
}

const BUILDERS = {
    stocks(options, now, data) {
        if (!options.symbols.length)
            return {layout: 'list', rows: [], empty: 'Add ticker symbols in Widgetry'};
        if (!data)
            return {layout: 'list', rows: [], empty: 'Loading quotes…'};
        const quotes = data.quotes || [];
        const rows = [];
        options.symbols.slice(0, quotes.length).forEach((symbol, index) => {
            const quote = quotes[index];
            if (!quote) {
                rows.push({label: symbol.toUpperCase(), value: '–', detail: 'Not found'});
                return;
            }
            // Currency pairs (EURUSD=X) need more digits and no currency sign.
            const pair = symbol.includes('=');
            const digits = pair ? 4 : 2;
            const prefix = quote.currency === 'USD' && !pair && !symbol.startsWith('^') ? '$' : '';
            let detail = '';
            let tone = '';
            if (quote.change !== null) {
                detail = `${signed(quote.change, digits)} (${signed(quote.change_percent, 2, '%')})`;
                if (quote.change > 0)
                    tone = 'good';
                else if (quote.change < 0)
                    tone = 'bad';
            }
            if (quote.name)
                detail = detail ? `${detail} · ${quote.name}` : quote.name;
            const row = {
                label: quote.symbol || symbol.toUpperCase(),
                value: prefix + groupDigits(quote.price, digits), detail,
                link: `https://finance.yahoo.com/quote/${quoteSymbol(symbol)}`,
            };
            if (tone)
                row.tone = tone;
            rows.push(row);
        });
        return {layout: 'list', rows, empty: 'No quotes'};
    },

    rss(options, now, data) {
        if (!options.feeds.length)
            return {layout: 'list', rows: [], empty: 'Add a feed in Widgetry'};
        if (data === null || data === undefined)
            return {layout: 'list', rows: [], empty: 'Loading feeds…'};
        const moment = now.getTime() / 1000;
        const rows = (data.items || []).map(item => {
            const parts = [item.source || '', item.published ? ago(moment - item.published) : '']
                .filter(Boolean);
            const row = {label: item.title, detail: parts.join(' · ')};
            if (item.link)
                row.link = item.link;
            return row;
        });
        return {layout: 'list', rows, empty: data.failed ? 'Could not read the feeds' : 'No items'};
    },

    server_status(options, now, data) {
        const urls = options.urls;
        if (!urls.length)
            return {layout: 'list', rows: [], empty: 'Add an address in Widgetry'};
        if (!data)
            return {layout: 'list', rows: [], headline: '–', headlineDetail: 'checking…', empty: ''};
        const results = data.results || [];
        const rows = [];
        let up = 0;
        urls.slice(0, results.length).forEach((url, index) => {
            const result = results[index];
            if (result === null || result === undefined) {
                rows.push({label: hostOf(url), value: '…', detail: 'checking'});
                return;
            }
            const hasStatus = result.status !== null && result.status !== undefined;
            const ok = hasStatus && result.status >= 200 && result.status < 400;
            if (ok)
                up += 1;
            const detail = hasStatus ? `HTTP ${result.status}` : result.error || 'No response';
            rows.push({
                label: hostOf(url),
                value: ok && result.ms !== null && result.ms !== undefined ? `${formatFixed(result.ms)} ms` : 'Down',
                detail, tone: ok ? 'good' : 'bad', link: url,
            });
        });
        const checked = results.filter(result => result !== null && result !== undefined).length;
        const down = checked - up;
        const moment = now.getTime() / 1000;
        return {
            layout: 'list', rows, empty: '',
            headline: down === 0 ? 'All up' : `${down} down`,
            headlineDetail: `${up} of ${urls.length} responding · checked ${ago(moment - (data.updated_at ?? moment))}`,
            headlineGood: down === 0 && checked > 0,
        };
    },

    air_quality(options, now, data) {
        const missing = pickCity(options);
        if (missing)
            return missing;
        if (!data)
            return {layout: 'list', rows: [], headline: '–', headlineDetail: 'loading…', empty: ''};
        const index = options.index;
        const aqi = data[`${index}_aqi`] ?? null;
        const label = index === 'us' ? 'US AQI' : 'European AQI';
        const rows = [];
        for (const [key, name, digits, unit] of [['pm2_5', 'Fine particles (PM2.5)', 1, ' µg/m³'],
            ['pm10', 'Coarse particles (PM10)', 1, ' µg/m³'], ['ozone', 'Ozone', 0, ' µg/m³']]) {
            if (data[key] !== null && data[key] !== undefined)
                rows.push({label: name, value: `${formatFixed(data[key], digits)}${unit}`});
        }
        if (options.show_pollen) {
            for (const [name, value] of Object.entries(data.pollen || {})) {
                if (value !== null && value >= 1) {
                    rows.push({
                        label: `${name.charAt(0).toUpperCase()}${name.slice(1)} pollen`,
                        value: pollenLevel(value), detail: `${formatFixed(value)} grains/m³`,
                    });
                }
            }
        }
        const goodLimit = index === 'us' ? 50 : 20;
        return {
            layout: 'list', rows, empty: '',
            headline: aqi === null ? '–' : formatFixed(aqi),
            headlineDetail: `${aqiCategory(aqi, index)} · ${label}`,
            headlineGood: aqi !== null && aqi <= goodLimit,
            fraction: aqi === null ? null : Math.min(1, aqi / (index === 'us' ? 300 : 100)),
        };
    },

    sports(options, now, data, clockFormat) {
        const league = (LEAGUES[options.league] ?? LEAGUES.nfl)[2];
        if (data === null || data === undefined)
            return {layout: 'list', rows: [], empty: `Loading ${league} scores…`};
        const teams = new Set(options.teams.map(team => team.toUpperCase()));
        const games = data.filter(game => !teams.size ||
            teams.has(game.home.toUpperCase()) || teams.has(game.away.toUpperCase()));
        const order = {in: 0, pre: 1, post: 2};
        const key = game => (game.start || 0) * (game.state === 'post' ? -1 : 1);
        games.sort((a, b) => order[a.state] - order[b.state] || key(a) - key(b));
        const twelve = twelveHour(clockFormat);
        const rows = games.slice(0, options.count).map(game => {
            const label = `${game.away} @ ${game.home}`;
            if (game.state === 'pre') {
                let value = game.detail;
                if (game.start !== null && game.start !== undefined) {
                    const start = at(game.start);
                    value = `${dayLabel(start, now)} ${hm(start, twelve)}`;
                }
                return {label, value, detail: ''};
            }
            return {label, value: `${game.away_score}–${game.home_score}`, detail: game.detail};
        });
        const empty = teams.size ? `No ${league} games for your teams` : `No ${league} games today`;
        return {layout: 'list', rows, empty};
    },

    iss(options, now, data) {
        const missing = pickCity(options);
        if (missing)
            return missing;
        if (!data)
            return {layout: 'list', rows: [], empty: 'Looking up the ISS…'};
        const rows = [];
        const iss = data.iss;
        if (iss) {
            const distance = distanceKm(options.latitude, options.longitude, iss.latitude, iss.longitude);
            let detail = `over ${formatCoordinate(iss.latitude, iss.longitude)}`;
            if (iss.velocity !== null && iss.velocity !== undefined)
                detail += ` · ${groupDigits(iss.velocity, 0)} km/h`;
            rows.push({label: 'ISS', value: `${groupDigits(distance, 0)} km away`, detail});
        } else {
            rows.push({label: 'ISS', value: '–', detail: 'Position unavailable'});
        }
        const kp = data.kp ?? null;
        rows.push({
            label: 'Aurora', value: kp === null ? '–' : `Kp ${formatFixed(kp, 1)}`,
            detail: auroraOutlook(kp, options.latitude),
            fraction: kp === null ? null : kp / 9, level: 'cpu',
        });
        return {layout: 'list', rows, empty: ''};
    },

    stargazing(options, now, data, clockFormat) {
        const missing = pickCity(options);
        if (missing)
            return missing;
        const {latitude, longitude} = options;
        const moment = now.getTime() / 1000;
        const sunFor = offset => {
            const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
            return sunTimes(day.getFullYear(), day.getMonth() + 1, day.getDate(), latitude, longitude);
        };
        const times = sunFor(0);
        if (times.polar === 'day') {
            return {
                layout: 'list', rows: [], headline: '–',
                headlineDetail: 'No darkness tonight (midnight sun)', empty: '',
            };
        }
        let start, end;
        if (times.polar === 'night') {
            [start, end] = [moment, moment + 12 * 3600];
        } else if (moment < times.sunrise) {
            start = sunFor(-1).sunset || moment;
            end = times.sunrise;
        } else {
            start = times.sunset;
            end = sunFor(1).sunrise || start + 8 * 3600;
        }
        // Astronomical darkness starts about 90 minutes after sunset.
        let [darkStart, darkEnd] = times.polar === 'night' ? [start, end] : [start + 5400, end - 5400];
        if (darkEnd <= darkStart)
            [darkStart, darkEnd] = [start, end];
        const moon = moonPhase((darkStart + darkEnd) / 2);
        const covers = (data || []).filter(([when]) => darkStart <= when && when <= darkEnd)
            .map(([, cover]) => cover);
        const cloud = covers.length ? covers.reduce((sum, value) => sum + value, 0) / covers.length : null;
        const twelve = twelveHour(clockFormat);
        const rows = [
            {
                label: 'Clouds', value: cloud === null ? '–' : `${formatFixed(cloud)}%`,
                detail: data === null || data === undefined ? 'loading forecast…' : 'average while dark',
            },
            {label: 'Moon', value: `${formatFixed(moon.illumination * 100)}% lit`, detail: moon.name},
            {
                label: 'Darkness', value: `${hm(at(darkStart), twelve)}–${hm(at(darkEnd), twelve)}`,
                detail: span(darkEnd - darkStart),
            },
        ];
        if (cloud === null)
            return {layout: 'list', rows, headline: '–', headlineDetail: 'tonight', empty: ''};
        const score = roundHalfEven(100 * (1 - cloud / 100) * (1 - 0.5 * moon.illumination));
        return {
            layout: 'list', rows, empty: '',
            headline: String(score), headlineDetail: `${stargazingLabel(score)} tonight`,
            headlineGood: score >= 70,
        };
    },

    transit(options, now, data, clockFormat) {
        if (!options.stop) {
            return {
                layout: 'big', value: 'Choose a stop',
                primary: `Enter a ${TRANSIT[options.provider] ?? 'transit'} stop ID in Widgetry`,
            };
        }
        if (data === null || data === undefined)
            return {layout: 'list', rows: [], empty: 'Loading departures…'};
        const moment = now.getTime() / 1000;
        const twelve = twelveHour(clockFormat);
        const rows = data.filter(item => item.time >= moment - 30).slice(0, options.count).map(departure => {
            const minutes = Math.floor((departure.time - moment) / 60);
            let label = departure.line || 'Departure';
            if (departure.destination)
                label = `${label} → ${departure.destination}`;
            let detail = hm(at(departure.time), twelve);
            const row = {label, value: minutes <= 0 ? 'now' : `${minutes} min`};
            if (departure.cancelled) {
                detail += ' · cancelled';
                row.tone = 'bad';
            } else if (departure.delay !== null && departure.delay >= 60) {
                detail += ` · +${Math.floor(departure.delay / 60)} min late`;
            } else if (departure.delay === 0) {
                detail += ' · on time';
            }
            row.detail = detail;
            return row;
        });
        return {layout: 'list', rows, empty: 'No departures soon'};
    },

    next_meeting(options, now, data, clockFormat) {
        if (data === null || data === undefined) {
            return {
                layout: 'system', value: '–',
                primary: 'Events appear once the desktop extension is running', secondary: '',
            };
        }
        if (data.hasCalendars === false) {
            return {
                layout: 'system', value: 'No calendars',
                primary: 'Add a calendar in Settings → Online Accounts', secondary: '',
            };
        }
        const moment = now.getTime() / 1000;
        const horizon = moment + options.lookahead * 3600;
        const twelve = twelveHour(clockFormat);
        const allDay = event => {
            const start = at(event.start);
            return (event.end - event.start) % 86400 === 0 && start.getHours() === 0 &&
                start.getMinutes() === 0 && start.getSeconds() === 0 && start.getMilliseconds() === 0;
        };
        const events = (data.events || [])
            .filter(event => !allDay(event) && event.end > moment && event.start < horizon)
            .sort((a, b) => a.start - b.start || a.end - b.end);
        if (!events.length) {
            return {
                layout: 'system', value: 'Free',
                primary: `No meetings in the next ${options.lookahead} h`, secondary: '',
            };
        }
        const [event] = events;
        const start = at(event.start), end = at(event.end);
        const times = `${hm(start, twelve)}–${hm(end, twelve)}`;
        const title = event.summary || 'Untitled event';
        if (event.start <= moment) {
            return {
                layout: 'system', value: 'Now', primary: title,
                secondary: `ends in ${span(event.end - moment)} · ${times}`,
                fraction: (moment - event.start) / Math.max(1, event.end - event.start),
            };
        }
        return {
            layout: 'system', value: `in ${span(event.start - moment)}`, primary: title,
            secondary: `${dayLabel(start, now)} ${times}`,
        };
    },

    github(options, now, data) {
        if (data === null || data === undefined)
            return loading('Loading notifications…');
        const failed = problem(data, 'GitHub');
        if (failed)
            return failed;
        const items = data.items || [];
        const moment = now.getTime() / 1000;
        const rows = items.slice(0, options.count).map(item => {
            const parts = [item.repo, item.reason.replaceAll('_', ' '),
                item.updated ? ago(moment - item.updated) : ''].filter(Boolean);
            const row = {label: item.title, detail: parts.join(' · ')};
            if (item.link)
                row.link = item.link;
            return row;
        });
        return {
            layout: 'list', rows, empty: '', link: 'https://github.com/notifications',
            headline: String(items.length),
            headlineDetail: items.length ? `unread · ${checked(now, data)}` : `All caught up · ${checked(now, data)}`,
            headlineGood: !items.length,
        };
    },

    home_assistant(options, now, data) {
        if (!options.entities.length)
            return loading('Add entities in Widgetry');
        if (data === null || data === undefined)
            return loading('Connecting to Home Assistant…');
        const failed = problem(data, 'Home Assistant');
        if (failed)
            return failed;
        const states = data.states || [];
        const rows = options.entities.slice(0, states.length).map((entity, index) => {
            const state = states[index];
            if (!state)
                return {label: entity, value: '–', detail: 'Not found'};
            const row = {label: state.name || entity, value: haValue(state)};
            if (['on', 'open', 'home', 'unlocked'].includes(state.state))
                row.tone = 'good';
            else if (['unavailable', 'problem'].includes(state.state))
                row.tone = 'bad';
            return row;
        });
        return {layout: 'list', rows, empty: 'No entities', link: options.url};
    },

    pihole(options, now, data) {
        if (data === null || data === undefined)
            return loading('Connecting to Pi-hole…');
        const failed = problem(data, 'Pi-hole', 'app password');
        if (failed)
            return failed;
        const summary = data.summary || {};
        const blocking = data.blocking ?? 'unknown';
        const percent = summary.percent ?? null;
        const count = key => summary[key] === null || summary[key] === undefined ? '–' : groupDigits(summary[key], 0);
        const rows = [
            {label: 'Blocking', value: capitalize(blocking), tone: blocking === 'enabled' ? 'good' : 'bad'},
            {label: 'Queries today', value: count('total')},
            {label: 'Blocked today', value: count('blocked')},
            {label: 'Domains on blocklists', value: count('domains')},
            {label: 'Active clients', value: count('clients')},
        ];
        return {
            layout: 'list', rows, empty: '', link: `${options.url.replace(/\/+$/, '')}/admin/`,
            headline: percent === null ? '–' : `${formatFixed(percent, 1)}%`,
            headlineDetail: `of queries blocked · ${checked(now, data)}`,
            headlineGood: blocking === 'enabled',
            fraction: percent === null ? null : Math.min(1, percent / 100),
        };
    },

    syncthing(options, now, data) {
        if (data === null || data === undefined)
            return loading('Connecting to Syncthing…');
        const failed = problem(data, 'Syncthing', 'API key');
        if (failed)
            return failed;
        let syncing = 0, errors = 0;
        const rows = (data.folders || []).map(folder => {
            const status = folder.status;
            const row = {label: folder.label};
            if (folder.paused) {
                Object.assign(row, {value: 'Paused', detail: ''});
            } else if (!status) {
                Object.assign(row, {value: '–', detail: 'No status'});
            } else if (status.errors) {
                errors += 1;
                Object.assign(row, {value: `${formatFixed(status.errors)} errors`, detail: status.state, tone: 'bad'});
            } else if (status.need_bytes > 0 || status.need_items > 0) {
                syncing += 1;
                const done = status.global_bytes ? 1 - status.need_bytes / status.global_bytes : 0;
                Object.assign(row, {
                    value: `${formatFixed(Math.max(0, done) * 100)}%`,
                    detail: `${status.state.replaceAll('-', ' ')} · ${formatBytes(status.need_bytes)} to go`,
                });
            } else if (!['idle', ''].includes(status.state)) {
                syncing += 1;
                Object.assign(row, {
                    value: capitalize(status.state.replaceAll('-', ' ')),
                    detail: formatBytes(status.global_bytes),
                });
            } else {
                Object.assign(row, {value: 'Up to date', detail: formatBytes(status.global_bytes), tone: 'good'});
            }
            return row;
        });
        let headline = 'Up to date';
        if (errors)
            headline = `${errors} with errors`;
        else if (syncing)
            headline = 'Syncing';
        return {
            layout: 'list', rows, empty: 'No folders', link: options.url, headline,
            headlineDetail: `${data.connected ?? 0} of ${data.devices ?? 0} devices connected`,
            headlineGood: !errors && !syncing,
        };
    },

    email(options, now, data) {
        if (!options.host || !options.username)
            return {layout: 'big', value: 'Set up email', primary: 'Enter your IMAP server in Widgetry'};
        if (data === null || data === undefined)
            return loading('Checking mail…');
        const failed = problem(data, options.host, 'password');
        if (failed)
            return failed;
        const unread = data.unread ?? 0;
        return {
            layout: 'list', empty: '',
            headline: groupDigits(unread, 0),
            headlineDetail: `unread in ${options.folder || 'INBOX'} · ${groupDigits(data.total ?? 0, 0)} messages`,
            headlineGood: unread === 0,
            rows: [{label: options.username, value: '', detail: `${options.host} · ${checked(now, data)}`}],
        };
    },

    packages(options, now, data) {
        const parcels = options.parcels.map(parseParcel).filter(Boolean);
        if (!parcels.length)
            return loading('Add tracking numbers in Widgetry');
        if (data === null || data === undefined)
            return loading('Tracking parcels…');
        const failed = problem(data, 'Ship24', 'API key');
        if (failed)
            return failed;
        const moment = now.getTime() / 1000;
        const results = data.parcels || [];
        const rows = parcels.slice(0, results.length).map(([label, number], index) => {
            const result = results[index];
            if (!result)
                return {label, value: '–', detail: `No updates for ${number}`};
            const milestone = result.milestone;
            const row = {label, value: MILESTONES[milestone], link: `https://www.ship24.com/tracking?p=${number}`};
            const parts = [];
            if (result.eta && milestone !== 'delivered')
                parts.push(`arrives ${whenDay(at(result.eta), now)}`);
            if (result.location)
                parts.push(result.location);
            if (result.event_time)
                parts.push(ago(moment - result.event_time));
            row.detail = parts.join(' · ') || result.event || '';
            if (milestone === 'delivered')
                row.tone = 'good';
            else if (['exception', 'failed_attempt'].includes(milestone))
                row.tone = 'bad';
            return row;
        });
        return {layout: 'list', rows, empty: 'No parcels'};
    },

    tasks(options, now, data) {
        if (!options.file)
            return {layout: 'big', value: 'Choose a file', primary: 'Pick a todo.txt file in Widgetry'};
        if (data === null || data === undefined)
            return loading('Reading tasks…');
        const failed = problem(data, 'todo.txt');
        if (failed)
            return failed;
        const tasks = data.tasks || [];
        const pending = tasks.filter(task => !task.done);
        const sortKey = task => [task.due || '9999-99-99', task.priority || '[', task.line];
        pending.sort((a, b) => {
            const [x, y] = [sortKey(a), sortKey(b)];
            for (let index = 0; index < 2; index++) {
                if (x[index] !== y[index])
                    return x[index] < y[index] ? -1 : 1;
            }
            return x[2] - y[2];
        });
        const shown = options.show_done ? [...pending, ...tasks.filter(task => task.done)] : pending;
        let overdue = 0, dueToday = 0;
        for (const task of pending) {
            const day = isoDay(task.due);
            if (day) {
                const delta = dayIndex(day) - dayIndex(now);
                overdue += delta < 0;
                dueToday += delta === 0;
            }
        }
        const rows = shown.slice(0, options.count).map(task => {
            const row = {label: task.text, value: '', detail: task.priority ? `Priority ${task.priority}` : ''};
            if (task.done) {
                Object.assign(row, {value: 'Done', tone: 'good'});
            } else {
                const day = isoDay(task.due);
                if (day) {
                    if (dayIndex(day) < dayIndex(now))
                        Object.assign(row, {value: 'Overdue', tone: 'bad'});
                    else
                        row.value = capitalize(whenDay(day, now));
                }
            }
            return row;
        });
        let detail = 'nothing due today';
        if (overdue)
            detail = `${overdue} overdue`;
        else if (dueToday)
            detail = `${dueToday} due today`;
        return {
            layout: 'list', rows, empty: 'Nothing to do', link: fileUri(options.file),
            headline: String(pending.length), headlineDetail: `open · ${detail}`,
            headlineGood: !overdue,
        };
    },

    backup(options, now, data, clockFormat) {
        if (data === null || data === undefined)
            return loading('Looking for backups…');
        const failed = problem(data, 'the backup');
        if (failed)
            return failed;
        if (data.source === null || data.source === undefined) {
            return {
                layout: 'big', value: 'No backups',
                primary: 'Set up Déjà Dup, or choose a stamp file in Widgetry',
            };
        }
        const moment = now.getTime() / 1000;
        const last = data.last ?? null;
        const warn = options.warn_days * 86400;
        const twelve = twelveHour(clockFormat);
        const rows = [];
        if (last !== null) {
            const when = at(last);
            const days = dayIndex(now) - dayIndex(when);
            let day = shortDate(when);
            if (days < 2)
                day = days > 0 ? 'Yesterday' : 'Today';
            rows.push({label: 'Last backup', value: `${day} ${hm(when, twelve)}`, detail: data.name ?? ''});
        } else {
            rows.push({label: 'Last backup', value: 'Never', detail: data.name ?? '', tone: 'bad'});
        }
        const lastRun = data.last_run ?? null;
        if (lastRun !== null && (last === null || lastRun > last + 60))
            rows.push({label: 'Last attempt', value: ago(moment - lastRun), detail: 'did not finish', tone: 'bad'});
        const period = data.period_days;
        if (period)
            rows.push({label: 'Schedule', value: period !== 1 ? `every ${period} days` : 'daily'});
        else if (data.source === 'dejadup')
            rows.push({label: 'Schedule', value: 'Manual', detail: 'automatic backups are off'});
        const late = last === null || moment - last > warn;
        return {
            layout: 'list', rows, empty: '', ...data.source === 'dejadup' ? {link: 'app:org.gnome.DejaDup'} : {},
            headline: last === null ? 'Never' : age(moment - last),
            headlineDetail: last !== null ? `since the last backup · warn after ${options.warn_days} d` : 'no backup yet',
            headlineGood: !late,
            fraction: last === null ? null : Math.min(1, (moment - last) / warn),
        };
    },

    pomodoro(options, now, data, clockFormat) {
        const durations = pomodoroDurations(options);
        const state = data && typeof data === 'object' && Object.hasOwn(PHASES, data.phase) ? data : {};
        const phase = state.phase ?? 'work';
        const running = state.running === true && typeof state.ends_at === 'number';
        const round = Math.min(Math.max(1, Math.trunc(state.round || 1)), options.rounds);
        const total = durations[phase];
        let left;
        if (running)
            left = Math.max(0, state.ends_at - now.getTime() / 1000);
        else
            left = typeof state.remaining !== 'number' ? total : Math.max(0, Math.min(total, state.remaining));
        const seconds = Math.ceil(left);
        const count = `Round ${round} of ${options.rounds}`;
        let secondary = `${count} · ready`;
        if (running && seconds === 0)
            secondary = `${count} · time's up`;
        else if (running)
            secondary = `${count} · ends ${hm(at(state.ends_at), twelveHour(clockFormat))}`;
        else if (seconds < total)
            secondary = `${count} · paused`;
        return {
            layout: 'timer', value: clock(seconds), primary: PHASES[phase], phase, secondary,
            fraction: total ? 1 - left / total : 0,
            buttons: [{id: 'toggle', label: running ? 'Pause' : 'Start', primary: true},
                {id: 'skip', label: 'Skip'}, {id: 'reset', label: 'Reset'}],
        };
    },

    clipboard(options, now, data) {
        if (data === null || data === undefined)
            return {layout: 'list', rows: [], empty: 'Copied text appears here on the desktop'};
        const moment = now.getTime() / 1000;
        const rows = (data.items || []).slice(0, options.count).map((item, index) => {
            const [label, lines] = clipboardLabel(item.text);
            const parts = [...lines > 1 ? [`${lines} lines`] : [], ago(moment - item.at)];
            return {label: label || '(blank)', detail: parts.join(' · '), action: `copy:${index}`};
        });
        const model = {layout: 'list', rows, empty: 'Nothing copied yet'};
        if (rows.length)
            model.buttons = [{id: 'clear', label: 'Clear history'}];
        return model;
    },

    plugin(options, now, data) {
        if (!options.plugin)
            return {layout: 'big', value: 'Choose a plugin', primary: 'Pick an installed plugin in Widgetry'};
        if (data === null || data === undefined)
            return loading('Loading…');
        const failed = problem(data, "the plugin's service");
        if (failed)
            return failed;
        return pluginModel(data.manifest, data.json ?? null, options.settings);
    },

    photo(options, now, data) {
        if (data === null || data === undefined)
            return {layout: 'photo', artPath: null, value: 'Loading pictures…', caption: ''};
        const failed = problem(data, 'the picture folder');
        if (failed)
            return failed;
        const path = photoPath(options, data, now.getTime() / 1000);
        if (path === null) {
            return {
                layout: 'big', value: 'No pictures',
                primary: `Add JPEG, PNG or WebP files to ${data.directory || 'the folder'}`,
            };
        }
        const name = path.slice(path.lastIndexOf('/') + 1);
        const stem = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name;
        return {
            layout: 'photo', artPath: path, value: name,
            caption: options.show_caption ? stem : '', next: true,
        };
    },

    radar(options, now, data) {
        const missing = pickCity(options);
        if (missing)
            return missing;
        const location = options.location || 'Rain radar';
        const link = radarPageUrl(options.latitude, options.longitude, options.area);
        if (data === null || data === undefined)
            return {layout: 'photo', artPath: null, value: 'Loading radar…', caption: location, link};
        const failed = problem(data, 'RainViewer');
        if (failed)
            return {...failed, link};
        const moment = now.getTime() / 1000;
        return {
            layout: 'photo', artPath: data.path ?? null, value: 'Radar unavailable',
            caption: `${location} · ${ago(moment - (data.time ?? moment))}`,
            marker: true, credit: RADAR_CREDIT, link,
        };
    },

    tides(options, now, data, clockFormat) {
        const stationId = typeof options.station === 'string' ? options.station.trim() : '';
        const stationLink = stationId ? stationPageUrl(stationId) : NOAA_LOOKUP_URL;
        if (!stationId) {
            return {
                layout: 'big', value: 'Choose a station',
                primary: 'Enter a NOAA tide station ID in Widgetry', link: NOAA_LOOKUP_URL,
            };
        }
        if (data === null || data === undefined)
            return {layout: 'list', rows: [], empty: 'Loading NOAA tide predictions…', link: stationLink};
        if (data.error) {
            const messages = {
                'no-station': ['Unknown station', `NOAA does not know station ${stationId}`],
                'no-data': ['No predictions', 'NOAA has no tide predictions for this station and datum'],
                'offline': ['Offline', 'Reconnect to load NOAA tide predictions'],
                'unreachable': ['Offline', "Can't reach NOAA tide predictions"],
                'rate-limited': ['Rate limited', 'NOAA asked Widgetry to slow down'],
                'provider-error': ['Service unavailable', 'NOAA is having trouble'],
                'bad-reply': ['Unexpected reply', "NOAA sent something Widgetry can't read"],
                'not-found': ['Unknown station', `NOAA does not know station ${stationId}`],
            };
            const [value, primary] = messages[data.error] ?? ['Error', 'NOAA tide request failed'];
            return {layout: 'big', value, primary, link: stationLink};
        }
        const moment = now.getTime() / 1000;
        const units = data.units === 'metric' ? 'metric' : 'english';
        const station = data.station ?? {
            id: stationId, name: '', timeZone: 'UTC', utcOffsetHours: 0,
            observesDst: false, fallback: true,
        };
        const upcoming = nextTides(data.events, moment);
        const next = upcoming.nextHigh && (!upcoming.nextLow || upcoming.nextHigh.at <= upcoming.nextLow.at)
            ? upcoming.nextHigh : upcoming.nextLow;
        if (!next) {
            return {
                layout: 'big', value: 'No tides',
                primary: 'No upcoming high/low predictions in this NOAA response',
                link: stationLink,
            };
        }
        const other = next === upcoming.nextHigh ? upcoming.nextLow : upcoming.nextHigh;
        const twelve = clockFormat === '12h';
        const state = upcoming.state === 'rising' ? 'Rising'
            : upcoming.state === 'falling' ? 'Falling' : 'Steady';
        const nextLabel = next.type === 'H' ? 'High' : 'Low';
        const nextZone = stationZoneLabel(station, next.at);
        const otherZone = other ? stationZoneLabel(station, other.at) : nextZone;
        // High and low can fall on opposite sides of a DST transition. Label
        // each time with its own zone when they differ; otherwise keep the
        // compact shared-zone form.
        const splitZones = other !== null && nextZone !== otherZone;
        const nextText = `${nextLabel} ${formatTideTime(next.at, station, moment, twelve)}` +
            (splitZones ? ` ${nextZone}` : '');
        const otherText = other
            ? `${other.type === 'H' ? 'High' : 'Low'} ${formatTideTime(other.at, station, moment, twelve)} ` +
                formatTideHeight(other.value, units) + (splitZones ? ` ${otherZone}` : '')
            : '';
        const secondary = [nextText, otherText, data.datum || 'MLLW', splitZones ? '' : nextZone]
            .filter(Boolean).join(' · ');
        // The latency layout's sparkline is reused for the optional curve. Its
        // scale is relative, so normalize the 24 hourly heights to 0..100.
        const curve = tideCurve(data.hourly, moment, 24);
        const values = curve.map(entry => entry.value);
        let history = [];
        if (values.length >= 2) {
            const low = Math.min(...values);
            const span = Math.max(0.001, Math.max(...values) - low);
            history = values.map(value => (value - low) / span * 100);
        }
        return {
            layout: 'latency',
            value: formatTideHeight(next.value, units),
            primary: state,
            secondary,
            history,
            showGraph: options.show_curve !== false && history.length >= 2,
            link: stationLink,
        };
    },

    alerts(options, now, data, clockFormat) {
        const missing = pickCity(options);
        if (missing)
            return missing;
        if (data === null || data === undefined)
            return loading('Checking National Weather Service alerts…');
        const failed = problem(data, 'the National Weather Service');
        if (failed)
            return {...failed, link: 'https://www.weather.gov/'};
        const moment = now.getTime() / 1000;
        const active = activeAlerts(data.alerts ?? [], moment);
        if (!active.length) {
            return {
                layout: 'big', value: 'No active alerts',
                primary: 'No National Weather Service watches or warnings for this city',
                secondary: '', link: 'https://www.weather.gov/',
            };
        }
        const twelve = twelveHour(clockFormat);
        const rank = alert => SEVERITY_RANK[String(alert.severity).toLowerCase()] ?? 0;
        const sorted = active.slice().sort((a, b) => rank(b) - rank(a) ||
            (a.expires ?? Infinity) - (b.expires ?? Infinity));
        const rows = sorted.map(alert => {
            const timing = [];
            if (alert.effective !== null) {
                timing.push(`${alert.effective > moment ? 'starts' : 'since'} ` +
                    alertWhen(alert.effective, now, twelve));
            }
            const expiry = alert.expires ?? alert.ends;
            if (expiry !== null && expiry !== undefined)
                timing.push(`until ${alertWhen(expiry, now, twelve)}`);
            const area = snippet(alert.area, 180);
            const instruction = snippet(alert.instruction, 220);
            const detail = [
                alert.urgency && alert.urgency !== 'Unknown' ? alert.urgency : '',
                timing.join(' · '), area, instruction,
            ].filter(Boolean).join(' · ');
            const row = {
                label: alert.event || 'Weather alert',
                value: alert.severity || 'Unknown',
                detail: snippet(detail, 600),
                link: alert.url,
            };
            if (rank(alert) >= SEVERITY_RANK.severe)
                row.tone = 'bad';
            return row;
        });
        const severe = active.filter(alert => rank(alert) >= SEVERITY_RANK.severe).length;
        return {
            layout: 'list', rows, empty: '', link: sorted[0].url,
            headline: String(active.length),
            headlineDetail: `${severe ? `${severe} severe · ` : ''}${checked(now, data)}`,
            headlineGood: severe === 0,
        };
    },

    countdown(options, now, _data, clockFormat) {
        return countdownModel(options, now, clockFormat);
    },

    trash(options, now, data, clockFormat) {
        return trashModel(options, data, now, clockFormat);
    },

    domains(options, now, data, _clockFormat) {
        return domainsModel(options, data, now);
    },

    plex(options, now, data, _clockFormat) {
        return sessionsModel(options, data, now);
    },
    jellyfin(options, now, data, _clockFormat) {
        return sessionsModel(options, data, now);
    },

    prometheus(options, now, data, _clockFormat) {
        return prometheusModel(options, data, now);
    },

    plex_load(options, now, data, _clockFormat) {
        return plexLoadModel(options, data, now);
    },

    inference(options, now, data, _clockFormat) {
        return inferenceModel(options, data, now);
    },

    downloads(options, now, data, _clockFormat) {
        return downloadsModel(options, data, now);
    },

    arr(options, now, data, clockFormat) {
        return arrModel(options, data, now, clockFormat);
    },
};
