// Lenient normalization of ~/.config/widgetry/config.json for the extension.
//
// The Python editor validates strictly (widgetry/model.py) and writes the
// file; the extension only reads it and must survive anything, so unknown
// values fall back to defaults instead of failing.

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
        title: 'Network', refresh: 2, options: {show_bar: false},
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
};

export function defaultConfig() {
    return {
        schema_version: CONFIG_SCHEMA,
        appearance: {
            theme: 'auto',
            accent: 'blue',
            scale: 1.0,
            opacity: 0.90,
            blur: true,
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

function clampNumber(value, low, high, fallback) {
    const number = Number(value);
    return Number.isFinite(number)
        ? Math.max(low, Math.min(high, number))
        : fallback;
}

function normalizeWidget(raw, index) {
    if (!raw || typeof raw !== 'object' || !WIDGET_DEFAULTS[raw.type])
        return null;
    const defaults = WIDGET_DEFAULTS[raw.type];
    const anchor = ['top-left', 'top-right', 'bottom-left', 'bottom-right']
        .includes(raw.anchor) ? raw.anchor : 'top-right';
    const options = {...defaults.options};
    if (raw.options && typeof raw.options === 'object') {
        for (const key of Object.keys(options)) {
            if (Object.prototype.hasOwnProperty.call(raw.options, key))
                options[key] = raw.options[key];
        }
    }
    if ('zones' in options) {
        options.zones = Array.isArray(options.zones)
            ? options.zones.filter(zone => typeof zone === 'string').slice(0, 6) : [];
    }
    for (const [key, low, high] of [['count', 1, 10], ['days', 1, 31], ['max_events', 1, 8]]) {
        if (key in options)
            options[key] = Math.round(clampNumber(options[key], low, high, defaults.options[key]));
    }
    if ('host' in options && !/^[A-Za-z0-9](?:[A-Za-z0-9.:-]{0,252}[A-Za-z0-9])?$/.test(String(options.host)))
        options.host = ''; // never hand ping something that looks like an option
    for (const key of ['latitude', 'longitude']) {
        if (key in options && !(typeof options[key] === 'number' && Number.isFinite(options[key])))
            options[key] = null;
    }
    return {
        id: typeof raw.id === 'string' && raw.id ? raw.id : `widget-${index}`,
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
}

export function normalizeConfig(raw) {
    if (!raw || raw.schema_version !== CONFIG_SCHEMA || !Array.isArray(raw.widgets))
        return null;
    const appearance = raw.appearance && typeof raw.appearance === 'object'
        ? raw.appearance : {};
    const theme = ['auto', 'light', 'dark', 'transparent'].includes(appearance.theme)
        ? appearance.theme : 'auto';
    const accent = ['blue', 'teal', 'green', 'yellow', 'orange', 'red', 'purple']
        .includes(appearance.accent) ? appearance.accent : 'blue';
    return {
        schema_version: CONFIG_SCHEMA,
        appearance: {
            theme,
            accent,
            scale: clampNumber(appearance.scale, 0.75, 2.0, 1.0),
            opacity: clampNumber(appearance.opacity, 0.25, 1.0, 0.90),
            blur: appearance.blur !== false,
        },
        widgets: raw.widgets
            .slice(0, 40)
            .map((widget, index) => normalizeWidget(widget, index))
            .filter(widget => widget !== null),
    };
}
