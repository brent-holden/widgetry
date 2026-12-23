// The desktop: widget actors in the Shell's background group, driven by
// ~/.config/widgetry/config.json. Created by extension.js enable() and
// destroyed by disable().

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {BackdropManager, pixbufToSurface} from '../lib/backdrop.js';
import {defaultConfig, normalizeConfig} from '../lib/config.js';
import {dailyFact} from '../lib/facts.js';
import {readText} from '../lib/io.js';
import {Providers} from '../lib/providers.js';
import {History, SHADOW, drawCard, measure, palette, viewModel} from '../lib/render.js';
import {DiskReader, StatsProvider, readGpu} from '../lib/stats.js';
import {WeatherService} from '../lib/weather.js';
import {ShellCalendar} from './calendar.js';

export class Desktop {
    constructor() {
        this._destroyed = false;
        this._provider = new StatsProvider();
        this._disks = new DiskReader();
        this._history = new History();
        this._lastSample = 0;
        this._colors = null;
        this._actors = new Map();
        this._weather = new WeatherService(() => this._refreshType('weather'));
        this._providers = new Providers(type => this._refreshType(type));
        this._art = new Map();
        this._artCancellable = new Gio.Cancellable();
        this._calendar = new ShellCalendar(() => this._refreshType('calendar'));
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

    destroy() {
        this._destroyed = true;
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
        this._artCancellable = null;
        this._art = null;
        this._disks?.destroy();
        this._disks = null;
        this._calendar?.destroy();
        this._calendar = null;
        this._backdrops?.destroy();
        this._backdrops = null;
        this._provider = null;
        this._history = null;
        this._colors = null;
        this._interfaceSettings = null;
        this._config = null;
        this._configText = null;
        this._configPath = null;
    }

    // -- Configuration --------------------------------------------------
    _readConfigText() {
        return readText(this._configPath);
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

    _dataFor(widget) {
        switch (widget.type) {
        case 'netperf':
            return this._providers.netperf(widget);
        case 'now_playing':
            return this._providers.nowPlaying(widget);
        case 'calendar':
            return this._calendar.data(widget);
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
            extras.disk = this._disks.read(options.path, widget.refresh, () => this._refreshType('disk'));
        if (widget.type === 'fact')
            extras.fact = dailyFact(options.category);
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
