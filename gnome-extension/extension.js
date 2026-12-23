// Widgetry desktop renderer.
//
// GNOME/Wayland does not let regular application windows place themselves on
// the desktop.  This small companion therefore draws the configured widgets
// in the background actor, below normal windows.  The GTK app only edits the
// JSON configuration; this extension only reads it.

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {StatsProvider, readDisk} from './stats.js';
import {History, SHADOW, drawCard, measure, palette, viewModel} from './render.js';
import {BackdropManager, pixbufToSurface} from './backdrop.js';
import {Providers} from './providers.js';
import {readGpu} from './stats.js';
import {WeatherService} from './weather.js';
import GdkPixbuf from 'gi://GdkPixbuf';

const CONFIG_SCHEMA = 1;
const decoder = new TextDecoder();

const WIDGET_DEFAULTS = {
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

const FACTS = {
    fedora: [
        'Fedora names its releases with numbers, while each branched development tree has a codename.',
        'Fedora Workstation uses GNOME as its default desktop experience.',
        'DNF5 is Fedora\'s next-generation package manager.',
        'Fedora Atomic Desktops use image-based updates and rollbacks.',
        'Fedora Kinoite combines KDE Plasma with an atomic Fedora base.',
        'Fedora Silverblue keeps the base system immutable and apps mostly in Flatpak.',
    ],
    linux: [
        'Linux exposes many live system counters through the /proc virtual filesystem.',
        'Wayland applications cannot globally position their own windows; compositors decide placement.',
        'The kernel\'s load average includes runnable tasks and tasks in uninterruptible sleep.',
        'Linux memory marked as cache or buffers can usually be reclaimed for applications.',
        'The Tux penguin has represented Linux since the mid-1990s.',
        'Linux supports control groups, commonly called cgroups, for resource management.',
        'Each network interface has its own queues, addresses, routes, and statistics.',
    ],
};

function defaultConfig() {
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

function normalizeConfig(raw) {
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

export default class WidgetryExtension extends Extension {
    enable() {
        this._provider = new StatsProvider();
        this._history = new History();
        this._lastSample = 0;
        this._colors = null;
        this._actors = new Map();
        this._weather = new WeatherService(() => this._refreshType('weather'));
        this._providers = new Providers(type => this._refreshType(type));
        this._art = new Map();
        this._artCancellable = new Gio.Cancellable();
        this._calendarSourceWatched = null;
        this._calendarChangedId = 0;
        this._calendarCacheText = null;
        this._config = null;
        this._configText = null;
        this._configMonitor = null;
        this._reloadSource = 0;
        this._interfaceSettings = new Gio.Settings({
            schema_id: 'org.gnome.desktop.interface',
        });
        this._colorSchemeId = this._interfaceSettings.connect(
            'changed::color-scheme', () => this._rebuild());
        this._themeNameId = this._interfaceSettings.connect(
            'changed::gtk-theme', () => this._rebuild());
        this._clockFormatId = this._interfaceSettings.connect(
            'changed::clock-format', () => this._rebuild());
        this._monitorsId = Main.layoutManager.connect(
            'monitors-changed', () => this._rebuild());
        this._overviewShowingId = Main.overview.connect(
            'showing', () => this._setActorsVisible(false));
        this._overviewHiddenId = Main.overview.connect(
            'hidden', () => this._setActorsVisible(true));

        this._backdrops = new BackdropManager(
            this._interfaceSettings, () => this._repaintAll());
        this._configPath = GLib.build_filenamev([
            GLib.get_user_config_dir(), 'widgetry', 'config.json',
        ]);
        this._startConfigMonitor();
        this._readAndApplyConfig(true);

        this._tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            this._tick();
            return GLib.SOURCE_CONTINUE;
        });
        this._configPollId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT, 3, () => {
                const text = this._readConfigText();
                if (text !== this._configText)
                    this._readAndApplyConfig(false);
                return GLib.SOURCE_CONTINUE;
            });
    }

    disable() {
        if (this._tickId) {
            GLib.source_remove(this._tickId);
            this._tickId = 0;
        }
        if (this._configPollId) {
            GLib.source_remove(this._configPollId);
            this._configPollId = 0;
        }
        if (this._reloadSource) {
            GLib.source_remove(this._reloadSource);
            this._reloadSource = 0;
        }
        if (this._configMonitor) {
            this._configMonitor.cancel();
            this._configMonitor = null;
        }
        if (this._colorSchemeId) {
            this._interfaceSettings.disconnect(this._colorSchemeId);
            this._colorSchemeId = 0;
        }
        if (this._themeNameId) {
            this._interfaceSettings.disconnect(this._themeNameId);
            this._themeNameId = 0;
        }
        if (this._clockFormatId) {
            this._interfaceSettings.disconnect(this._clockFormatId);
            this._clockFormatId = 0;
        }
        if (this._monitorsId) {
            Main.layoutManager.disconnect(this._monitorsId);
            this._monitorsId = 0;
        }
        if (this._overviewShowingId) {
            Main.overview.disconnect(this._overviewShowingId);
            this._overviewShowingId = 0;
        }
        if (this._overviewHiddenId) {
            Main.overview.disconnect(this._overviewHiddenId);
            this._overviewHiddenId = 0;
        }
        this._destroyActors();
        this._actors = null;
        this._weather?.destroy();
        this._weather = null;
        this._providers?.destroy();
        this._providers = null;
        this._artCancellable?.cancel();
        this._art = null;
        if (this._calendarSourceWatched && this._calendarChangedId)
            this._calendarSourceWatched.disconnect(this._calendarChangedId);
        this._calendarSourceWatched = null;
        this._calendarChangedId = 0;
        this._backdrops?.destroy();
        this._backdrops = null;
        this._provider = null;
        this._history = null;
        this._colors = null;
        this._interfaceSettings = null;
    }

    // -- Configuration --------------------------------------------------
    _readConfigText() {
        try {
            const [ok, contents] = GLib.file_get_contents(this._configPath);
            return ok ? decoder.decode(contents) : null;
        } catch (_error) {
            return null;
        }
    }

    _startConfigMonitor() {
        try {
            const file = Gio.File.new_for_path(this._configPath);
            this._configMonitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
            this._configMonitor.connect('changed', () => {
                if (this._reloadSource)
                    GLib.source_remove(this._reloadSource);
                this._reloadSource = GLib.timeout_add(
                    GLib.PRIORITY_DEFAULT, 120, () => {
                        this._reloadSource = 0;
                        this._readAndApplyConfig(false);
                        return GLib.SOURCE_REMOVE;
                    });
            });
        } catch (_error) {
            this._configMonitor = null;
        }
    }

    _readAndApplyConfig(initial) {
        const text = this._readConfigText();
        if (text === this._configText && !initial)
            return;
        this._configText = text;
        let parsed = null;
        if (text !== null) {
            try {
                parsed = normalizeConfig(JSON.parse(text));
            } catch (_error) {
                parsed = null;
            }
        }
        if (parsed)
            this._config = parsed;
        else if (!this._config || text === null)
            this._config = defaultConfig();
        this._rebuild();
    }

    // -- Actor lifecycle ------------------------------------------------
    _destroyActors() {
        if (!this._actors)
            return;
        for (const entry of this._actors.values())
            entry.actor.destroy();
        this._actors.clear();
    }

    _setActorsVisible(visible) {
        if (!this._actors)
            return;
        for (const entry of this._actors.values())
            entry.actor.visible = visible;
    }

    _isDark() {
        try {
            const scheme = this._interfaceSettings.get_string('color-scheme');
            const themeName = this._interfaceSettings.get_string('gtk-theme');
            return scheme === 'prefer-dark' || /-dark$/i.test(themeName);
        } catch (_error) {
            return false;
        }
    }

    _clockFormat() {
        try {
            return this._interfaceSettings.get_string('clock-format');
        } catch (_error) {
            return '24h';
        }
    }

    _rebuild() {
        if (!this._actors || !this._config)
            return;
        this._destroyActors();
        this._backdrops?.reload();
        const appearance = this._config.appearance;
        this._colors = palette(
            appearance.theme, appearance.accent, appearance.opacity, this._isDark());
        const parent = Main.layoutManager._backgroundGroup || global.window_group;
        for (const widget of this._config.widgets) {
            if (!widget.enabled)
                continue;
            const actor = new St.DrawingArea({reactive: false});
            const entry = {actor, widget, model: null, height: 0, lastUpdate: 0};
            actor.connect('repaint', area => this._paint(entry, area));
            parent.add_child(actor);
            this._actors.set(widget.id, entry);
            this._update(entry);
        }
    }

    _paint(entry, area) {
        if (!entry.model || !this._colors)
            return;
        const cr = area.get_context();
        try {
            const scale = this._config.appearance.scale;
            cr.scale(scale, scale);
            cr.translate(SHADOW, SHADOW);
            drawCard(cr, entry.model, entry.widget.width, this._colors, this._backdropFor(entry));
        } catch (error) {
            console.error(`Widgetry: could not draw ${entry.widget.type}: ${error}`);
        } finally {
            cr.$dispose();
        }
    }

    _position(entry) {
        const {actor, widget} = entry;
        const monitors = Main.layoutManager.monitors || [];
        if (monitors.length === 0)
            return;
        const index = Math.min(widget.monitor, monitors.length - 1);
        let area;
        try {
            area = Main.layoutManager.getWorkAreaForMonitor(index);
        } catch (_error) {
            area = monitors[index];
        }
        const scale = this._config.appearance.scale;
        const margin = SHADOW * scale;
        const cardWidth = widget.width * scale;
        const cardHeight = entry.height * scale;
        const right = widget.anchor.endsWith('right');
        const bottom = widget.anchor.startsWith('bottom');
        const x = right
            ? area.x + area.width - cardWidth - widget.x
            : area.x + widget.x;
        const y = bottom
            ? area.y + area.height - cardHeight - widget.y
            : area.y + widget.y;
        actor.set_position(Math.round(x - margin), Math.round(y - margin));
        const monitor = monitors[index];
        entry.monitor = monitor;
        entry.cardX = Math.round(x - margin) + margin - monitor.x;
        entry.cardY = Math.round(y - margin) + margin - monitor.y;
    }

    _backdropFor(entry) {
        if (!this._config.appearance.blur || !this._backdrops || !entry.monitor)
            return null;
        const monitor = entry.monitor;
        const backdrop = this._backdrops.forMonitor(monitor.width, monitor.height);
        if (!backdrop)
            return null;
        const scale = this._config.appearance.scale;
        return {
            surface: backdrop.surface,
            x: (backdrop.x - entry.cardX) / scale,
            y: (backdrop.y - entry.cardY) / scale,
            scale: backdrop.scale / scale,
        };
    }

    _repaintAll() {
        if (!this._actors)
            return;
        for (const entry of this._actors.values())
            entry.actor.queue_repaint();
    }

    _refreshType(type) {
        if (!this._actors)
            return;
        for (const entry of this._actors.values()) {
            if (entry.widget.type === type)
                this._update(entry);
        }
    }

    // -- Rendering ------------------------------------------------------
    _tick() {
        if (!this._actors)
            return;
        const now = GLib.get_monotonic_time() / 1000;
        if (now - this._lastSample >= 1000) {
            // Sample once a second so sparklines cover the last minute.
            this._history.record(this._provider.snapshot());
            this._lastSample = now;
        }
        for (const entry of this._actors.values()) {
            if (now - entry.lastUpdate >= entry.widget.refresh * 1000) {
                this._update(entry);
                entry.lastUpdate = now;
            }
        }
    }

    _fact(category) {
        let choices;
        if (category === 'fedora')
            choices = FACTS.fedora;
        else if (category === 'linux')
            choices = FACTS.linux;
        else
            choices = FACTS.fedora.concat(FACTS.linux);
        const day = Math.floor(Date.now() / 86400000);
        return choices[day % choices.length];
    }

    _dataFor(widget) {
        switch (widget.type) {
        case 'netperf':
            return this._providers.netperf(widget);
        case 'now_playing':
            return this._providers.nowPlaying(widget);
        case 'calendar':
            return this._calendarData(widget);
        case 'processes':
            return this._provider.processes(widget.options);
        case 'gpu':
            return this._providers.nvidia() ?? readGpu();
        case 'devices':
            return this._providers.devices(widget);
        case 'updates':
            return this._providers.updates(widget);
        default:
            return undefined;
        }
    }

    // GNOME Shell already keeps the events shown in its calendar menu. Reading
    // that list (rather than calling the calendar server ourselves) avoids
    // changing the server's single shared date range under the Shell.
    _calendarData(widget) {
        let source = null;
        try {
            source = Main.panel.statusArea.dateMenu?._eventSource ?? null;
        } catch (_error) {
            source = null;
        }
        if (!source || typeof source.getEvents !== 'function')
            return null;
        if (source !== this._calendarSourceWatched) {
            if (this._calendarSourceWatched && this._calendarChangedId)
                this._calendarSourceWatched.disconnect(this._calendarChangedId);
            this._calendarSourceWatched = source;
            this._calendarChangedId = source.connect('changed', () => this._refreshType('calendar'));
        }
        const now = new Date();
        const begin = new Date(now.getFullYear(), now.getMonth(), 1);
        const horizon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + widget.options.days + 1);
        const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1);
        const until = horizon > monthEnd ? horizon : monthEnd;
        let events = [];
        try {
            events = source.getEvents(begin, until).map(event => ({
                summary: String(event.summary || ''),
                start: event.date.getTime() / 1000,
                end: event.end.getTime() / 1000,
            }));
        } catch (_error) {
            events = [];
        }
        const data = {hasCalendars: source.hasCalendars !== false, events};
        this._publishCalendar(data);
        return data;
    }

    // The editor cannot see the Shell's events; share a private copy (0600).
    _publishCalendar(data) {
        const text = JSON.stringify({has_calendars: data.hasCalendars, events: data.events});
        if (text === this._calendarCacheText)
            return;
        this._calendarCacheText = text;
        try {
            const directory = GLib.build_filenamev([GLib.get_user_cache_dir(), 'widgetry']);
            GLib.mkdir_with_parents(directory, 0o700);
            const file = Gio.File.new_for_path(GLib.build_filenamev([directory, 'calendar.json']));
            file.replace_contents(new TextEncoder().encode(text), null, false,
                Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        } catch (_error) {
            // The preview copy is optional.
        }
    }

    // Album art is local only (file:// URLs) and decoded off the main thread.
    _artSurface(path) {
        if (!path || !this._art)
            return null;
        if (this._art.has(path))
            return this._art.get(path);
        if (this._art.size > 16)
            this._art.clear();
        this._art.set(path, null);
        const cancellable = this._artCancellable;
        Gio.File.new_for_path(path).read_async(GLib.PRIORITY_LOW, cancellable, (file, result) => {
            let stream;
            try {
                stream = file.read_finish(result);
            } catch (_error) {
                return;
            }
            GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, 128, 128, true, cancellable,
                (_source, loaded) => {
                    try {
                        const pixbuf = GdkPixbuf.Pixbuf.new_from_stream_finish(loaded);
                        stream.close(null);
                        if (this._art && !cancellable.is_cancelled()) {
                            this._art.set(path, pixbufToSurface(pixbuf));
                            this._refreshType('now_playing');
                        }
                    } catch (_error) {
                        // Unreadable art: keep the placeholder.
                    }
                });
        });
        return null;
    }

    _update(entry) {
        const {actor, widget} = entry;
        const options = widget.options;
        const extras = {clockFormat: this._clockFormat()};
        if (widget.type === 'disk')
            extras.disk = readDisk(options.path);
        if (widget.type === 'fact')
            extras.fact = this._fact(options.category);
        if (widget.type === 'weather')
            extras.weather = this._weather.get(widget);
        extras.data = this._dataFor(widget);
        if (widget.type === 'now_playing')
            extras.artSurface = this._artSurface(extras.data?.artPath);
        try {
            entry.model = viewModel(widget, this._provider.snapshot(), this._history, extras);
            const height = measure(entry.model, widget.width);
            const scale = this._config.appearance.scale;
            if (height !== entry.height) {
                entry.height = height;
                actor.set_size(
                    Math.ceil((widget.width + SHADOW * 2) * scale),
                    Math.ceil((height + SHADOW * 2) * scale));
            }
            this._position(entry);
            actor.queue_repaint();
        } catch (error) {
            console.error(`Widgetry: could not update ${widget.type}: ${error}`);
        }
    }
}
