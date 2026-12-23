// The desktop: widget actors in the Shell's background group, driven by
// ~/.config/widgetry/config.json. Created by extension.js enable() and
// destroyed by disable().
//
// Nothing here waits for the disk on the main loop: the configuration, the
// statistics and every cache are read asynchronously (see lib/io.js).

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {BackdropManager, closeStream, pixbufToSurface} from '../lib/backdrop.js';
import {MAX_CONFIG_BYTES, defaultConfig, normalizeConfig, onlyPositionsChanged} from '../lib/config.js';
import {dailyFact} from '../lib/facts.js';
import {decodeText, queryInfoAsync} from '../lib/io.js';
import {Providers} from '../lib/providers.js';
import {History, SHADOW, drawCard, measure, palette, viewModel} from '../lib/render.js';
import {DiskReader, GpuReader, StatsProvider, needsFor} from '../lib/stats.js';
import {WeatherService} from '../lib/weather.js';
import {ShellCalendar} from './calendar.js';

const TICK_MS = 250;
const SAMPLE_MS = 1000;
// Card updates per tick stop after this much main-loop time; the rest wait
// for the next tick, so many widgets that fall due together do not add up
// to one long frame.
const TICK_BUDGET_US = 4000;
const RELOAD_DELAY_MS = 120;
const CONFIG_POLL_SECONDS = 10;

// WIDGETRY_DEBUG_TIMING=<ms> logs callbacks slower than <ms> (see
// docs/manual-tests.md). Read once per enable().
function timingThreshold() {
    const value = GLib.getenv('WIDGETRY_DEBUG_TIMING');
    const number = value === null || value.trim() === '' ? NaN : Number(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
}

export class Desktop {
    constructor() {
        this._destroyed = false;
        this._timing = timingThreshold();
        const timer = (name, body) => this._time(name, body);
        this._cancellable = new Gio.Cancellable();
        this._provider = new StatsProvider({timer});
        this._disks = new DiskReader();
        this._gpu = new GpuReader();
        this._history = new History();
        this._needs = new Set();
        this._sampling = false;
        this._freshNeeds = false;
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
        this._configStamp = null;
        this._configLoading = false;
        this._configReload = false;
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
        // The top bar, docks and panels change the work area after start-up.
        this._workAreasId = global.display.connect(
            'workareas-changed', () => this._reposition());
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
        this._loadConfig();

        this._tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TICK_MS, () => {
            this._time('tick', () => this._tick());
            return GLib.SOURCE_CONTINUE;
        });
        // A fallback for file systems without change notification.
        this._configPollId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT, CONFIG_POLL_SECONDS, () => {
                this._pollConfig();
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
        this._cancellable.cancel();
        if (this._configMonitor) {
            this._configMonitor.cancel();
            this._configMonitor = null;
        }
        this._interfaceSettings.disconnect(this._colorSchemeId);
        this._interfaceSettings.disconnect(this._themeNameId);
        this._interfaceSettings.disconnect(this._clockFormatId);
        Main.layoutManager.disconnect(this._monitorsId);
        global.display.disconnect(this._workAreasId);
        Main.overview.disconnect(this._overviewShowingId);
        Main.overview.disconnect(this._overviewHiddenId);
        this._destroyActors();
        this._actors = null;
        this._weather.destroy();
        this._weather = null;
        this._providers.destroy();
        this._providers = null;
        this._artCancellable.cancel();
        this._artCancellable = null;
        this._art = null;
        this._disks.destroy();
        this._disks = null;
        this._gpu.destroy();
        this._gpu = null;
        this._provider.destroy();
        this._provider = null;
        this._calendar.destroy();
        this._calendar = null;
        this._backdrops.destroy();
        this._backdrops = null;
        this._history = null;
        this._colors = null;
        this._interfaceSettings = null;
        this._config = null;
        this._configText = null;
        this._configPath = null;
    }

    _time(name, body) {
        if (this._timing === null)
            return body();
        const start = GLib.get_monotonic_time();
        try {
            return body();
        } finally {
            const elapsed = (GLib.get_monotonic_time() - start) / 1000;
            if (elapsed >= this._timing)
                console.log(`Widgetry timing: ${name} ${elapsed.toFixed(3)}`);
        }
    }

    // -- Configuration --------------------------------------------------
    _startConfigMonitor() {
        try {
            const file = Gio.File.new_for_path(this._configPath);
            this._configMonitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
        } catch (_error) {
            this._configMonitor = null; // the 10 s poll still notices changes
            return;
        }
        this._configMonitor.connect('changed', () => {
            if (this._reloadSource)
                GLib.source_remove(this._reloadSource);
            this._reloadSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RELOAD_DELAY_MS, () => {
                this._reloadSource = 0;
                this._loadConfig();
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    async _stamp() {
        const info = await queryInfoAsync(this._configPath, 'time::modified,time::modified-usec,standard::size',
            Gio.FileQueryInfoFlags.NONE, this._cancellable);
        if (!info)
            return 'missing';
        return `${info.get_attribute_uint64('time::modified')}.` +
            `${info.get_attribute_uint32('time::modified-usec')}:${info.get_size()}`;
    }

    async _pollConfig() {
        const stamp = await this._stamp();
        if (!this._destroyed && stamp !== this._configStamp)
            this._loadConfig();
    }

    async _loadConfig() {
        if (this._configLoading) {
            this._configReload = true;
            return;
        }
        this._configLoading = true;
        const stamp = await this._stamp();
        if (this._destroyed)
            return;
        const text = await new Promise(resolve => {
            Gio.File.new_for_path(this._configPath).load_contents_async(this._cancellable, (file, result) => {
                try {
                    const [, contents] = file.load_contents_finish(result);
                    // Too large: unusable like a broken edit (keeps the last good layout).
                    resolve(contents.length > MAX_CONFIG_BYTES ? '' : decodeText(contents));
                } catch (_error) {
                    resolve(null);
                }
            });
        });
        this._configLoading = false;
        if (this._destroyed)
            return;
        this._configStamp = stamp;
        this._applyConfigText(text);
        if (this._configReload) {
            this._configReload = false;
            this._loadConfig();
        }
    }

    _applyConfigText(text) {
        if (this._config && text === this._configText)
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
        // An unreadable edit keeps the last good layout; no file means the starter.
        if (!parsed && this._config && text !== null)
            return;
        const config = parsed ?? defaultConfig();
        const previous = this._config;
        this._config = config;
        if (onlyPositionsChanged(previous, config))
            this._reposition();
        else
            this._rebuild();
    }

    // -- Actor lifecycle ------------------------------------------------
    _destroyActors() {
        for (const entry of this._actors.values())
            entry.actor.destroy();
        this._actors.clear();
    }

    _setActorsVisible(visible) {
        for (const entry of this._actors.values())
            entry.actor.visible = visible;
    }

    _isDark() {
        const scheme = this._interfaceSettings.get_string('color-scheme');
        const themeName = this._interfaceSettings.get_string('gtk-theme');
        return scheme === 'prefer-dark' || /-dark$/i.test(themeName);
    }

    _clockFormat() {
        return this._interfaceSettings.get_string('clock-format');
    }

    // Moves the existing actors (after an edit that only changed positions,
    // or a work-area change).
    _reposition() {
        if (!this._config)
            return;
        for (const widget of this._config.widgets) {
            const entry = this._actors.get(widget.id);
            if (!entry)
                continue;
            entry.widget = widget;
            this._position(entry);
        }
    }

    _rebuild() {
        if (this._config)
            this._time('rebuild', () => this._rebuildActors());
    }

    _rebuildActors() {
        this._destroyActors();
        this._backdrops.reload();
        const appearance = this._config.appearance;
        this._colors = palette(
            appearance.theme, appearance.accent, appearance.opacity, this._isDark());
        const enabled = this._config.widgets.filter(widget => widget.enabled);
        const needs = needsFor(enabled.map(widget => widget.type));
        if ([...needs].some(field => !this._needs.has(field)))
            this._freshNeeds = true;
        this._needs = needs;
        const parent = Main.layoutManager._backgroundGroup || global.window_group;
        const deadline = GLib.get_monotonic_time() + TICK_BUDGET_US;
        for (const widget of enabled) {
            const actor = new St.DrawingArea({reactive: false});
            // Cards left over when the budget runs out are due at the next tick.
            const entry = {actor, widget, model: null, height: 0, lastUpdate: 0};
            actor.connect('repaint', area => this._paint(entry, area));
            parent.add_child(actor);
            this._actors.set(widget.id, entry);
            if (GLib.get_monotonic_time() < deadline) {
                this._update(entry);
                entry.lastUpdate = GLib.get_monotonic_time() / 1000;
            }
        }
    }

    _paint(entry, area) {
        if (!entry.model || !this._colors)
            return;
        const cr = area.get_context();
        try {
            this._time(`paint:${entry.widget.type}`, () => {
                const scale = this._config.appearance.scale;
                cr.scale(scale, scale);
                cr.translate(SHADOW, SHADOW);
                drawCard(cr, entry.model, entry.widget.width, this._colors, this._backdropFor(entry));
            });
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
        const area = Main.layoutManager.getWorkAreaForMonitor(index);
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
        if (!this._config.appearance.blur || !entry.monitor)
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
        for (const entry of this._actors.values())
            entry.actor.queue_repaint();
    }

    _refreshType(type) {
        if (this._destroyed)
            return;
        for (const entry of this._actors.values()) {
            if (entry.widget.type === type)
                this._update(entry);
        }
    }

    // -- Rendering ------------------------------------------------------
    _tick() {
        const now = GLib.get_monotonic_time() / 1000;
        // Sample once a second so sparklines cover the last minute; only the
        // files that enabled widgets need are read.
        if (this._needs.size && !this._sampling && now - this._lastSample >= SAMPLE_MS) {
            this._sampling = true;
            this._lastSample = now;
            const needs = this._needs;
            this._provider.sample(needs).then(snapshot => {
                if (this._destroyed)
                    return;
                this._history.record(snapshot, needs);
                if (this._freshNeeds) { // show the first real values at once
                    this._freshNeeds = false;
                    for (const entry of this._actors.values())
                        this._update(entry);
                }
            }).catch(error => {
                console.warn(`Widgetry: could not sample statistics: ${error}`);
            }).finally(() => {
                this._sampling = false;
            });
        }
        const deadline = GLib.get_monotonic_time() + TICK_BUDGET_US;
        const due = [...this._actors.values()]
            .filter(entry => now - entry.lastUpdate >= entry.widget.refresh * 1000)
            .sort((a, b) => a.lastUpdate - b.lastUpdate);
        for (const entry of due) {
            this._update(entry);
            entry.lastUpdate = now;
            if (GLib.get_monotonic_time() >= deadline)
                break;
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
            return this._provider.processes(widget.options, () => this._refreshType('processes'));
        case 'gpu':
            return this._providers.nvidia() ?? this._gpu.read(widget.refresh, () => this._refreshType('gpu'));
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
        if (!path)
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
                    closeStream(stream);
                    try {
                        const pixbuf = GdkPixbuf.Pixbuf.new_from_stream_finish(loaded);
                        if (!this._destroyed) {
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
        this._time(`update:${entry.widget.type}`, () => {
            const {actor, widget} = entry;
            const options = widget.options;
            const extras = {clockFormat: this._clockFormat()};
            if (widget.type === 'disk')
                extras.disk = this._disks.read(options.path, widget.refresh, () => this._refreshType('disk'));
            if (widget.type === 'fact')
                extras.fact = dailyFact(options.category);
            if (widget.type === 'weather')
                extras.weather = this._weather.get(widget);
            extras.data = this._time(`data:${widget.type}`, () => this._dataFor(widget));
            if (widget.type === 'now_playing')
                extras.artSurface = this._artSurface(extras.data?.artPath);
            try {
                entry.model = viewModel(widget, this._provider.snapshot, this._history, extras);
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
        });
    }
}
