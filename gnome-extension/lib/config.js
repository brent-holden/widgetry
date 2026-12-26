// Lenient normalization of ~/.config/widgetry/config.json for the extension.
//
// The Python editor validates strictly (widgetry/model.py) and writes the
// file; the extension only reads it and must survive anything, so unknown
// values fall back to defaults instead of failing.

import GLib from 'gi://GLib';

export const CONFIG_SCHEMA = 1;

export const WIDGET_DEFAULTS = {
    clock: {
        title: 'Clock', refresh: 1,
        options: {show_date: true, show_seconds: false, time_format: 'auto'},
    },
    cpu: {
        title: 'CPU', refresh: 2, options: {show_bar: true},
    },
    memory: {
        title: 'Memory', refresh: 2, options: {show_bar: true},
    },
    disk: {
        title: 'Disk', refresh: 30, options: {path: '/', show_bar: true},
    },
    network: {
        title: 'Network', refresh: 2, options: {show_bar: false, interfaces: []},
    },
    battery: {
        title: 'Battery', refresh: 30, options: {show_bar: true},
    },
    temperature: {
        title: 'Temperature', refresh: 5, options: {show_bar: false},
    },
    uptime: {title: 'Uptime', refresh: 60, options: {}},
    system: {
        title: 'System', refresh: 3600,
        options: {show_os: true, show_host: true},
    },
    note: {
        title: 'Note', refresh: 3600,
        options: {text: 'Remember something important.', align: 'left'},
    },
    fact: {
        title: 'Daily Discovery', refresh: 3600,
        options: {category: 'mixed'},
    },
    netperf: {
        title: 'Network Performance', refresh: 2,
        options: {target: 'gateway', host: '', show_graph: true},
    },
    now_playing: {title: 'Now Playing', refresh: 1, options: {show_art: true}},
    calendar: {
        title: 'Calendar', refresh: 60,
        options: {show_month: true, days: 7, max_events: 4},
    },
    processes: {
        title: 'Top Processes', refresh: 3,
        options: {sort: 'cpu', count: 5, group: true},
    },
    gpu: {title: 'GPU', refresh: 2, options: {show_bar: true}},
    world_clock: {
        title: 'World Clock', refresh: 1,
        options: {zones: ['America/New_York', 'Europe/London', 'Asia/Tokyo'], time_format: 'auto'},
    },
    cores: {title: 'CPU Cores', refresh: 1, options: {}},
    disk_io: {title: 'Disk Activity', refresh: 1, options: {show_graph: true}},
    sky: {
        title: 'Sun & Moon', refresh: 60,
        options: {location: '', latitude: null, longitude: null, show_moon: true},
    },
    devices: {title: 'Device Batteries', refresh: 60, options: {include_system: false}},
    updates: {title: 'Updates', refresh: 1800, options: {system: true, flatpak: true}},
    weather: {
        title: 'Weather', refresh: 900,
        options: {
            location: '', latitude: null, longitude: null,
            units: 'auto', show_forecast: true,
        },
    },
    wind: {
        title: 'Wind', refresh: 900,
        options: {
            location: '', latitude: null, longitude: null,
            units: 'auto', show_hourly: true, hours: 6, show_peak: true,
        },
    },
    template: {
        title: 'Template', refresh: 2,
        options: {template: '${time %H:%M}\nCPU ${cpu}%', align: 'left'},
    },
    command: {
        title: 'Command', refresh: 5,
        options: {argv: [], timeout: 10, parse: 'text', max_lines: 6, unit: ''},
    },
    stocks: {title: 'Stocks', refresh: 300, options: {symbols: ['AAPL', 'MSFT', '^GSPC']}},
    rss: {title: 'News Feeds', refresh: 1800, options: {feeds: ['https://fedoramagazine.org/feed/'], count: 5}},
    server_status: {title: 'Server Status', refresh: 300, options: {urls: ['https://fedoraproject.org']}},
    air_quality: {
        title: 'Air Quality', refresh: 1800,
        options: {location: '', latitude: null, longitude: null, index: 'us', show_pollen: true},
    },
    sports: {title: 'Sports Scores', refresh: 300, options: {league: 'nfl', teams: [], count: 5}},
    iss: {title: 'ISS & Aurora', refresh: 120, options: {location: '', latitude: null, longitude: null}},
    stargazing: {title: 'Stargazing', refresh: 1800, options: {location: '', latitude: null, longitude: null}},
    transit: {title: 'Transit Departures', refresh: 60, options: {provider: 'mbta', stop: '', count: 5}},
    next_meeting: {title: 'Next Meeting', refresh: 30, options: {lookahead: 12}},
    github: {title: 'GitHub', refresh: 300, options: {count: 5, participating: false}},
    home_assistant: {title: 'Home Assistant', refresh: 30, options: {url: 'http://homeassistant.local:8123', entities: []}},
    pihole: {title: 'Pi-hole', refresh: 300, options: {url: 'http://pi.hole'}},
    syncthing: {title: 'Syncthing', refresh: 120, options: {url: 'http://127.0.0.1:8384'}},
    email: {title: 'Email', refresh: 300, options: {host: '', port: 993, username: '', folder: 'INBOX'}},
    packages: {title: 'Package Tracker', refresh: 3600, options: {parcels: []}},
    tasks: {title: 'Tasks', refresh: 60, options: {file: '', count: 5, show_done: false}},
    backup: {title: 'Backup Status', refresh: 600, options: {file: '', warn_days: 7}},
    pomodoro: {title: 'Focus Timer', refresh: 1, options: {work: 25, short_break: 5, long_break: 15, rounds: 4, notify: true}},
    clipboard: {title: 'Clipboard History', refresh: 2, options: {count: 5}},
    photo: {title: 'Photo Frame', refresh: 10, options: {directory: '', interval: 300, shuffle: true, show_caption: false}},
    plugin: {title: 'Community Widget', refresh: 600, options: {plugin: '', settings: {}}},
    radar: {
        title: 'Rain Radar', refresh: 600,
        options: {location: '', latitude: null, longitude: null, area: 'local', basemap: 'dark'},
    },
};

// String-list options and their item patterns (model.py _LIST_OPTIONS).
const URL_PATTERN = /^https?:\/\/[^\s\x00-\x1f\x7f]{1,490}$/;
export const LIST_OPTIONS = {
    symbols: [/^[A-Za-z0-9^.=-]{1,16}$/, 'a ticker symbol such as AAPL or ^GSPC'],
    feeds: [URL_PATTERN, 'an http(s) address'],
    urls: [URL_PATTERN, 'an http(s) address'],
    teams: [/^[A-Za-z0-9]{1,6}$/, 'a team abbreviation such as BOS'],
    entities: [/^[a-z_]{1,32}\.[a-z0-9_]{1,64}$/, 'an entity ID such as sensor.outside_temperature'],
    parcels: [/^(?:[^=\x00-\x1f]{1,40}=)?[A-Za-z0-9]{6,40}$/u, 'a tracking number, optionally label=NUMBER'],
    interfaces: [/^[A-Za-z0-9_.-]{1,32}$/, 'an interface name'],
};
export const TEXT_PATTERNS = {
    plugin: [/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/, 'a plugin id'],
    stop: [/^[A-Za-z0-9:_.-]{1,100}$/, "a stop ID (letters, digits, ':', '_', '.', '-')"],
    url: [URL_PATTERN, 'an http(s) address'],
    username: [/^[^\x00-\x1f\x7f]{1,254}$/u, 'a user name without control characters'],
    folder: [/^[^\x00-\x1f\x7f]{1,100}$/u, 'a folder name without control characters'],
    file: [/^\/[^\x00-\x1f\x7f]{0,511}$/u, 'an absolute path'],
    directory: [/^\/[^\x00-\x1f\x7f]{0,511}$/u, 'an absolute path'],
};
const MAX_PATTERN_TEXT = 512;
export const MAX_LIST_ITEMS = 8;

export function defaultConfig() {
    return {
        schema_version: CONFIG_SCHEMA,
        appearance: {
            theme: 'auto',
            accent: 'blue',
            scale: 1.0,
            opacity: 0.90,
            blur: true,
            power_saving: true,
        },
        widgets: [
            {
                id: 'starter-clock', type: 'clock', title: 'Clock',
                monitor: 0, anchor: 'top-right', x: 36, y: 36,
                width: 250, refresh: 1, enabled: true,
                options: {...WIDGET_DEFAULTS.clock.options},
            },
            {
                id: 'starter-cpu', type: 'cpu', title: 'CPU',
                monitor: 0, anchor: 'top-right', x: 36, y: 190,
                width: 250, refresh: 2, enabled: true,
                options: {...WIDGET_DEFAULTS.cpu.options},
            },
            {
                id: 'starter-memory', type: 'memory', title: 'Memory',
                monitor: 0, anchor: 'top-right', x: 36, y: 350,
                width: 250, refresh: 2, enabled: true,
                options: {...WIDGET_DEFAULTS.memory.options},
            },
        ],
    };
}

// The configuration a script starts from: the desktop's appearance, no
// widgets. The Python CLI used Config() here so `add` never silently created
// the editor's starter layout.
export function emptyConfig() {
    const base = defaultConfig();
    return {
        schema_version: CONFIG_SCHEMA,
        appearance: base.appearance,
        widgets: [],
    };
}

// The same rule as widgetry/model.py. Ids become file and unit names later,
// so anything else (for example "../x") is dropped, never repaired.
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const STACK_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const SIZES = ['small', 'medium', 'large'];
export const SIZE_WIDTHS = {small: 180, medium: 250, large: 340};
const HOST_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9.:-]{0,252}[A-Za-z0-9])?$/;
export const ANCHORS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
// The CLI's `add` choices, in the same order as model.py's WIDGET_TYPES.
export const WIDGET_TYPES = [
    'clock', 'cpu', 'memory', 'disk', 'network', 'battery', 'temperature',
    'uptime', 'system', 'note', 'fact', 'weather', 'wind', 'template',
    'command', 'netperf', 'now_playing', 'calendar', 'processes', 'gpu',
    'world_clock', 'cores', 'disk_io', 'sky', 'devices', 'updates', 'stocks',
    'rss', 'server_status', 'air_quality', 'sports', 'iss', 'stargazing',
    'transit', 'next_meeting', 'github', 'home_assistant', 'pihole',
    'syncthing', 'email', 'packages', 'tasks', 'backup', 'pomodoro',
    'clipboard', 'photo', 'plugin', 'radar',
];
const THEMES = ['auto', 'light', 'dark', 'transparent'];
export const ACCENTS = ['blue', 'teal', 'green', 'yellow', 'orange', 'red', 'purple'];
export const MAX_WIDGETS = 40;
export const MAX_CONFIG_BYTES = 1024 * 1024; // model.py's limit
export const FONT_SCALE_MIN = 0.5;
export const FONT_SCALE_MAX = 2.0;
export const FONT_FAMILY_MAX = 100;
// Unicode control (Cc), format (Cf) and surrogate (Cs) code points are not
// printable. Lone surrogates must be rejected: Python cannot encode them and
// JS would silently replace them with U+FFFD. This is the one shared
// argv/manifest policy (widgetry/model.py has the Python equivalent); the
// character class brackets are required.
export function hasForbiddenControls(text) {
    return /[\p{Cc}\p{Cf}\p{Cs}]/u.test(text);
}

export function isValidId(id) {
    return typeof id === 'string' && ID_PATTERN.test(id);
}

function clampNumber(value, low, high, fallback) {
    const number = Number(value);
    return Number.isFinite(number)
        ? Math.max(low, Math.min(high, number))
        : fallback;
}

// Optional common font fields. An empty family means "inherit", and invalid
// values are dropped by the lenient normalizer (model.py _optional_font_*).
function normalizeFontFamily(value) {
    if (typeof value !== 'string' || value === '')
        return null;
    if ([...value].length > FONT_FAMILY_MAX || hasForbiddenControls(value))
        return null;
    return value;
}

function normalizeFontScale(value) {
    return typeof value === 'number' && Number.isFinite(value) &&
        value >= FONT_SCALE_MIN && value <= FONT_SCALE_MAX ? value : null;
}

function normalizeWidget(raw) {
    if (!raw || typeof raw !== 'object' || !Object.hasOwn(WIDGET_DEFAULTS, raw.type) ||
            !isValidId(raw.id))
        return null;
    const defaults = WIDGET_DEFAULTS[raw.type];
    const anchor = ANCHORS.includes(raw.anchor) ? raw.anchor : 'top-right';
    const options = {...defaults.options};
    if (raw.options && typeof raw.options === 'object') {
        for (const key of Object.keys(options)) {
            if (Object.hasOwn(raw.options, key))
                options[key] = raw.options[key];
        }
    }
    if ('zones' in options) {
        options.zones = Array.isArray(options.zones)
            ? options.zones.filter(zone => typeof zone === 'string').slice(0, 6) : [];
    }
    if ('argv' in options) {
        options.argv = Array.isArray(options.argv)
            ? options.argv.filter(arg => typeof arg === 'string').slice(0, 16) : [];
    }
    if ('settings' in options) {
        try {
            options.settings = pluginSettings(options.settings);
        } catch (_error) {
            options.settings = {};
        }
    }
    for (const [key, [pattern]] of Object.entries(LIST_OPTIONS)) {
        if (key in options) {
            options[key] = Array.isArray(options[key])
                ? options[key].filter(item => typeof item === 'string' && pattern.test(item))
                    .slice(0, MAX_LIST_ITEMS)
                : [...defaults.options[key]];
        }
    }
    for (const [key, [pattern]] of Object.entries(TEXT_PATTERNS)) {
        if (key in options && !(typeof options[key] === 'string' &&
                (options[key] === '' || pattern.test(options[key]))))
            options[key] = defaults.options[key];
    }
    for (const key of ['index', 'league', 'provider']) {
        if (key in options && !OPTION_CHOICES[key].includes(options[key]))
            options[key] = defaults.options[key];
    }
    for (const [key, low, high] of [['count', 1, 10], ['days', 1, 31], ['max_events', 1, 8],
        ['hours', 3, 12], ['timeout', 1, 30], ['max_lines', 1, 12], ['lookahead', 1, 48],
        ['port', 1, 65535], ['warn_days', 1, 90], ['work', 1, 180], ['short_break', 1, 60],
        ['long_break', 1, 120], ['rounds', 1, 12], ['interval', 10, 86400]]) {
        if (key in options)
            options[key] = Math.round(clampNumber(options[key], low, high, defaults.options[key]));
    }
    if ('host' in options && !HOST_PATTERN.test(String(options.host)))
        options.host = ''; // never hand ping something that looks like an option
    for (const key of ['latitude', 'longitude']) {
        if (key in options && !(typeof options[key] === 'number' && Number.isFinite(options[key])))
            options[key] = null;
    }
    const accent = raw.accent === null || raw.accent === undefined ? null
        : (ACCENTS.includes(raw.accent) ? raw.accent : null);
    const opacity = typeof raw.opacity === 'number' && Number.isFinite(raw.opacity)
        ? Math.max(0.25, Math.min(1, raw.opacity)) : null;
    const widget = {
        id: raw.id,
        type: raw.type,
        title: typeof raw.title === 'string' && raw.title
            ? raw.title.slice(0, 80) : defaults.title,
        monitor: Math.round(clampNumber(raw.monitor, 0, 15, 0)),
        anchor,
        x: clampNumber(raw.x, 0, 8192, 32),
        y: clampNumber(raw.y, 0, 8192, 32),
        width: clampNumber(raw.width, 140, 640, 250),
        refresh: clampNumber(raw.refresh, 0.25, 86400, defaults.refresh),
        enabled: raw.enabled !== false,
        options,
    };
    // Missing means "inherit the global appearance" (model.py omits these).
    if (accent !== null)
        widget.accent = accent;
    if (opacity !== null)
        widget.opacity = opacity;
    if (typeof raw.stack === 'string' && STACK_PATTERN.test(raw.stack))
        widget.stack = raw.stack;
    if (Number.isInteger(raw.stack_rotate) && raw.stack_rotate > 0)
        widget.stack_rotate = Math.min(3600, raw.stack_rotate);
    if (SIZES.includes(raw.size))
        widget.size = raw.size;
    const fontFamily = normalizeFontFamily(raw.font_family);
    if (fontFamily !== null)
        widget.font_family = fontFamily;
    const fontScale = normalizeFontScale(raw.font_scale);
    if (fontScale !== null)
        widget.font_scale = fontScale;
    return widget;
}

// Returns a usable configuration, or null when the file is not schema 1.
// Unknown widget types, widgets with a missing or invalid id, and repeated
// ids (after the first) are skipped; other values are clamped.
export function normalizeConfig(raw) {
    // A missing widget list is an empty layout, as in model.py.
    const items = raw && !Object.hasOwn(raw, 'widgets') ? [] : raw?.widgets;
    if (!raw || raw.schema_version !== CONFIG_SCHEMA || !Array.isArray(items))
        return null;
    const appearance = raw.appearance && typeof raw.appearance === 'object'
        ? raw.appearance : {};
    const seen = new Set();
    const widgets = [];
    for (const item of items.slice(0, MAX_WIDGETS)) {
        const widget = normalizeWidget(item);
        if (widget && !seen.has(widget.id)) {
            seen.add(widget.id);
            widgets.push(widget);
        }
    }
    return {
        schema_version: CONFIG_SCHEMA,
        appearance: {
            theme: THEMES.includes(appearance.theme) ? appearance.theme : 'auto',
            accent: ACCENTS.includes(appearance.accent) ? appearance.accent : 'blue',
            scale: clampNumber(appearance.scale, 0.75, 2.0, 1.0),
            opacity: clampNumber(appearance.opacity, 0.25, 1.0, 0.90),
            blur: appearance.blur !== false,
            power_saving: appearance.power_saving !== false,
        },
        widgets,
    };
}

// A new widget with the type's defaults and a random 12-character id (like
// model.py Widget.create).
export function newWidget(type, changes = {}) {
    const defaults = WIDGET_DEFAULTS[type];
    const id = GLib.uuid_string_random().replaceAll('-', '').slice(0, 12);
    return {
        id, type, title: defaults.title, monitor: 0, anchor: 'top-right', x: 32, y: 32, width: 250,
        refresh: defaults.refresh, enabled: true, options: JSON.parse(JSON.stringify(defaults.options)),
        ...changes,
    };
}

export const PRESETS = ['starter', 'minimal', 'system'];

// The widgets of a preset (model.py _preset), with new ids.
export function presetWidgets(name) {
    const layouts = {
        starter: [['clock', 'top-right', 36, 36], ['cpu', 'top-right', 36, 190], ['memory', 'top-right', 36, 350]],
        minimal: [['clock', 'top-right', 40, 40]],
        system: [
            ['clock', 'top-left', 36, 36], ['cpu', 'top-right', 36, 36], ['memory', 'top-right', 36, 190],
            ['disk', 'top-right', 36, 350], ['network', 'top-right', 36, 510], ['battery', 'bottom-right', 36, 36],
            ['uptime', 'bottom-left', 36, 36],
        ],
    };
    return layouts[name].map(([type, anchor, x, y]) => newWidget(type, {anchor, x, y}));
}

const POSITION_FIELDS = ['x', 'y', 'anchor', 'monitor'];

// True when two normalized configurations differ only in where widgets sit
// (same widgets, order, appearance and settings), so the desktop can move
// its existing cards instead of rebuilding them.
export function onlyPositionsChanged(before, after) {
    if (!before || JSON.stringify(before.appearance) !== JSON.stringify(after.appearance) ||
            before.widgets.length !== after.widgets.length)
        return false;
    const shape = widget => JSON.stringify({...widget, ...Object.fromEntries(
        POSITION_FIELDS.map(field => [field, null]))});
    return before.widgets.every((widget, index) => shape(widget) === shape(after.widgets[index]));
}

// -- Strict validation (mirrors widgetry/model.py Config.from_dict) ---------
// Not used by the extension itself; tests/test_config_oracle.py keeps it in
// agreement with the Python validator for the writers that come later.
const OPTION_CHOICES = {
    time_format: ['auto', '12-hour', '24-hour'],
    align: ['left', 'center', 'right'],
    category: ['mixed', 'fedora', 'linux'],
    units: ['auto', 'celsius', 'fahrenheit'],
    target: ['gateway', 'internet', 'custom'],
    sort: ['cpu', 'memory'],
    parse: ['text', 'number', 'lines'],
    index: ['us', 'european'],
    league: ['nfl', 'ncaaf', 'nba', 'wnba', 'ncaab', 'mlb', 'nhl', 'mls', 'epl'],
    provider: ['mbta', 'tfl', 'transitous'],
    area: ['local', 'regional', 'wide'],
    basemap: ['dark', 'light'],
};
const BOOLEAN_OPTIONS = [
    'show_date', 'show_seconds', 'show_bar', 'show_os', 'show_host', 'show_forecast',
    'show_graph', 'show_art', 'show_month', 'group', 'show_moon', 'include_system',
    'show_hourly', 'system', 'flatpak', 'show_pollen', 'participating', 'show_done',
    'notify', 'shuffle', 'show_caption', 'show_peak',
];
const INTEGER_OPTIONS = {
    count: [1, 10], days: [1, 31], max_events: [1, 8], hours: [3, 12],
    timeout: [1, 30], max_lines: [1, 12], lookahead: [1, 48],
    port: [1, 65535], warn_days: [1, 90],
    work: [1, 180], short_break: [1, 60], long_break: [1, 120], rounds: [1, 12], interval: [10, 86400],
};
const MAX_ZONES = 6;

class Invalid extends Error {}

function text(value, name, maximum, allowEmpty = true) {
    if (typeof value !== 'string')
        throw new Invalid(`${name} must be a string`);
    if (!allowEmpty && !value.trim())
        throw new Invalid(`${name} must not be empty`);
    if ([...value].length > maximum)
        throw new Invalid(`${name} exceeds ${maximum} characters`);
    if (value.includes('\0'))
        throw new Invalid(`${name} contains a NUL character`);
    return value;
}

function boolean(value, name) {
    if (typeof value !== 'boolean')
        throw new Invalid(`${name} must be true or false`);
    return value;
}

// JSON cannot tell 2 from 2.0 here; Python rejects 2.0 for integer fields.
function integer(value, name, low, high) {
    if (!Number.isInteger(value))
        throw new Invalid(`${name} must be an integer`);
    if (value < low || value > high)
        throw new Invalid(`${name} must be between ${low} and ${high}`);
    return value;
}

// Python prints float bounds with a trailing .0 (86400.0, 1.0); match it in
// validation messages so the CLI's errors read like the Python CLI's.
function numberText(value) {
    return Number.isInteger(value) ? `${value}.0` : `${value}`;
}

function number(value, name, low, high) {
    if (typeof value !== 'number')
        throw new Invalid(`${name} must be a number`);
    // Python's `not low <= value <= high` also catches NaN and infinities, so
    // they get the range message rather than "must be a number".
    if (!Number.isFinite(value) || value < low || value > high)
        throw new Invalid(`${name} must be between ${numberText(low)} and ${numberText(high)}`);
    return value;
}

function optionalFontFamily(value) {
    if (value === null)
        return null;
    if (typeof value !== 'string')
        throw new Invalid('font_family must be a string');
    if (value === '')
        return null; // inherit, like a missing field
    if ([...value].length > FONT_FAMILY_MAX)
        throw new Invalid(`font_family exceeds ${FONT_FAMILY_MAX} characters`);
    if (hasForbiddenControls(value))
        throw new Invalid('font_family must contain only printable characters');
    return value;
}

function optionalFontScale(value) {
    if (value === null)
        return null;
    return number(value, 'font_scale', FONT_SCALE_MIN, FONT_SCALE_MAX);
}

const SETTING_KEY = /^[a-z_][a-z0-9_]{0,31}$/;

// A plugin widget's settings; lib/plugins.js checks them against the manifest.
function pluginSettings(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 12)
        throw new Invalid('plugin settings must be an object with at most 12 entries');
    const result = {};
    for (const [key, item] of Object.entries(value)) {
        if (!SETTING_KEY.test(key))
            throw new Invalid('plugin setting names must be lower-case letters, digits or _');
        if (typeof item === 'boolean') {
            result[key] = item;
        } else if (Number.isInteger(item)) {
            if (Math.abs(item) > 1000000)
                throw new Invalid(`plugin setting ${key} is out of range`);
            result[key] = item;
        } else if (typeof item === 'string') {
            // eslint-disable-next-line no-control-regex
            if (item.length > 200 || /[\u0000-\u001f]/.test(item))
                throw new Invalid(`plugin setting ${key} must be at most 200 printable characters`);
            result[key] = item;
        } else {
            throw new Invalid(`plugin setting ${key} must be text, a whole number or true/false`);
        }
    }
    return result;
}

function validZone(name, zoneExists) {
    return (name.includes('/') || name === 'UTC') && zoneExists(name);
}

function field(raw, key, fallback) {
    return Object.hasOwn(raw, key) ? raw[key] : fallback;
}

function validateOptions(type, raw, zoneExists) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        throw new Invalid('options must be an object');
    const result = {...WIDGET_DEFAULTS[type].options};
    for (const [key, value] of Object.entries(raw)) {
        if (!Object.hasOwn(result, key))
            throw new Invalid(`unknown ${type} option: ${key}`);
        if (BOOLEAN_OPTIONS.includes(key)) {
            result[key] = boolean(value, key);
        } else if (Object.hasOwn(INTEGER_OPTIONS, key)) {
            result[key] = integer(value, key, ...INTEGER_OPTIONS[key]);
        } else if (key === 'host') {
            const host = text(value, 'host', 253).trim();
            if (host && !HOST_PATTERN.test(host))
                throw new Invalid('host must be a host name or IP address');
            result[key] = host;
        } else if (key === 'zones') {
            if (!Array.isArray(value) || value.length < 1 || value.length > MAX_ZONES)
                throw new Invalid(`zones must be a list of 1-${MAX_ZONES} time zones`);
            for (const zone of value) {
                if (typeof zone !== 'string' || !validZone(zone, zoneExists))
                    throw new Invalid(`unknown time zone: ${zone}`);
            }
            result[key] = [...value];
        } else if (key === 'path') {
            const path = text(value, 'disk path', 512, false);
            if (!path.startsWith('/'))
                throw new Invalid('disk path must be absolute');
            result[key] = path;
        } else if (key === 'text') {
            result[key] = text(value, 'note text', 2000);
        } else if (key === 'template') {
            result[key] = text(value, 'template', 4000);
        } else if (key === 'argv') {
            if (!Array.isArray(value) || value.length > 16)
                throw new Invalid('command can have at most 16 arguments');
            result[key] = value.map(arg => {
                const length = typeof arg === 'string' ? [...arg].length : 0;
                if (typeof arg !== 'string' || length < 1 || length > 512 ||
                    hasForbiddenControls(arg))
                    throw new Invalid('command arguments must be 1-512 printable characters');
                return arg;
            });
        } else if (Object.hasOwn(LIST_OPTIONS, key)) {
            const [pattern, what] = LIST_OPTIONS[key];
            if (!Array.isArray(value) || value.length > MAX_LIST_ITEMS)
                throw new Invalid(`${key} must be a list of at most ${MAX_LIST_ITEMS} items`);
            for (const item of value) {
                if (typeof item !== 'string' || !pattern.test(item))
                    throw new Invalid(`each of ${key} must be ${what}`);
            }
            result[key] = [...value];
        } else if (Object.hasOwn(TEXT_PATTERNS, key)) {
            const [pattern, what] = TEXT_PATTERNS[key];
            const item = text(value, key, MAX_PATTERN_TEXT);
            if (item && !pattern.test(item))
                throw new Invalid(`${key} must be ${what}`);
            result[key] = item;
        } else if (key === 'settings') {
            result[key] = pluginSettings(value);
        } else if (key === 'unit') {
            result[key] = text(value, 'unit', 16);
        } else if (key === 'location') {
            result[key] = text(value, 'location', 120);
        } else if (key === 'latitude' || key === 'longitude') {
            const limit = key === 'latitude' ? 90 : 180;
            result[key] = value === null ? null : number(value, key, -limit, limit);
        } else if (!OPTION_CHOICES[key]?.includes(value)) {
            throw new Invalid(`${key} must be one of: ${(OPTION_CHOICES[key] ?? []).join(', ')}`);
        } else {
            result[key] = value;
        }
    }
    if ('latitude' in result && (result.latitude === null) !== (result.longitude === null))
        throw new Invalid(`${type} latitude and longitude must be set together`);
    if (type === 'netperf' && result.target === 'custom' && !result.host)
        throw new Invalid('choose a host for a custom network target');
    return result;
}

function validateWidget(raw, zoneExists) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        throw new Invalid('widget must be an object');
    if (!isValidId(raw.id))
        throw new Invalid("widget id must be 1-64 letters, digits, '_' or '-'");
    if (typeof raw.type !== 'string' || !Object.hasOwn(WIDGET_DEFAULTS, raw.type))
        throw new Invalid(`unknown widget type: ${raw.type}`);
    const anchor = field(raw, 'anchor', 'top-right');
    if (!ANCHORS.includes(anchor))
        throw new Invalid(`anchor must be one of: ${ANCHORS.join(', ')}`);
    const accent = field(raw, 'accent', null);
    if (accent !== null && !ACCENTS.includes(accent))
        throw new Invalid(`accent must be one of: ${ACCENTS.join(', ')}`);
    const opacity = field(raw, 'opacity', null);
    if (opacity !== null)
        number(opacity, 'opacity', 0.25, 1);
    const stack = field(raw, 'stack', null);
    if (stack !== null && (typeof stack !== 'string' || !STACK_PATTERN.test(stack)))
        throw new Invalid("stack must be 1-32 letters, digits, '_' or '-'");
    const stackRotate = field(raw, 'stack_rotate', 0);
    if (!Number.isInteger(stackRotate) || stackRotate < 0 || stackRotate > 3600)
        throw new Invalid('stack_rotate must be between 0 and 3600');
    const size = field(raw, 'size', null);
    if (size !== null && !SIZES.includes(size))
        throw new Invalid(`size must be one of: ${SIZES.join(', ')}`);
    const fontFamily = optionalFontFamily(field(raw, 'font_family', null));
    const fontScale = optionalFontScale(field(raw, 'font_scale', null));
    const widget = {
        id: raw.id,
        type: raw.type,
        title: text(field(raw, 'title', WIDGET_DEFAULTS[raw.type].title), 'title', 80, false),
        monitor: integer(field(raw, 'monitor', 0), 'monitor', 0, 15),
        anchor,
        x: integer(field(raw, 'x', 32), 'x', 0, 8192),
        y: integer(field(raw, 'y', 32), 'y', 0, 8192),
        width: integer(field(raw, 'width', 250), 'width', 140, 640),
        refresh: number(field(raw, 'refresh', 2.0), 'refresh', 0.25, 86400),
        enabled: boolean(field(raw, 'enabled', true), 'enabled'),
        options: validateOptions(raw.type, field(raw, 'options', {}), zoneExists),
    };
    if (accent !== null)
        widget.accent = accent;
    if (opacity !== null)
        widget.opacity = opacity;
    if (stack !== null)
        widget.stack = stack;
    if (stackRotate)
        widget.stack_rotate = stackRotate;
    if (size !== null)
        widget.size = size;
    if (fontFamily !== null)
        widget.font_family = fontFamily;
    if (fontScale !== null)
        widget.font_scale = fontScale;
    return widget;
}

// {ok: true, config} or {ok: false, error}. zoneExists(name) reports whether
// an IANA zone is installed (GLib.TimeZone in GJS).
export function validateConfig(raw, zoneExists) {
    try {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw))
            throw new Invalid('configuration root must be an object');
        const version = raw.schema_version;
        if (!Number.isInteger(version))
            throw new Invalid('schema_version must be an integer');
        if (version !== CONFIG_SCHEMA)
            throw new Invalid(`unsupported schema_version: ${version}`);
        const rawWidgets = field(raw, 'widgets', []);
        if (!Array.isArray(rawWidgets))
            throw new Invalid('widgets must be a list');
        if (rawWidgets.length > MAX_WIDGETS)
            throw new Invalid(`cannot configure more than ${MAX_WIDGETS} widgets`);
        const widgets = rawWidgets.map(item => validateWidget(item, zoneExists));
        if (new Set(widgets.map(widget => widget.id)).size !== widgets.length)
            throw new Invalid('widget ids must be unique');
        const appearance = field(raw, 'appearance', {});
        if (!appearance || typeof appearance !== 'object' || Array.isArray(appearance))
            throw new Invalid('appearance must be an object');
        const theme = field(appearance, 'theme', 'auto');
        const accent = field(appearance, 'accent', 'blue');
        const config = {
            schema_version: CONFIG_SCHEMA,
            appearance: {
                theme, accent,
                scale: number(field(appearance, 'scale', 1.0), 'scale', 0.75, 2.0),
                opacity: number(field(appearance, 'opacity', 0.90), 'opacity', 0.25, 1.0),
                blur: boolean(field(appearance, 'blur', true), 'blur'),
                power_saving: boolean(field(appearance, 'power_saving', true), 'power_saving'),
            },
            widgets,
        };
        if (!THEMES.includes(theme))
            throw new Invalid(`theme must be one of: ${THEMES.join(', ')}`);
        if (!ACCENTS.includes(accent))
            throw new Invalid(`accent must be one of: ${ACCENTS.join(', ')}`);
        return {ok: true, config};
    } catch (error) {
        if (error instanceof Invalid)
            return {ok: false, error: error.message};
        throw error;
    }
}
