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
import {decodeText, queryInfoAsync} from '../lib/io.js';
import {Providers} from '../lib/providers.js';
import {SHADOW, drawCard, palette} from '../lib/render.js';
import {Scene, placeCard} from '../lib/scene.js';
import {DiskReader, GpuReader, StatsProvider} from '../lib/stats.js';
import {WeatherService} from '../lib/weather.js';
import {ShellCalendar} from './calendar.js';

const TICK_MS = 250;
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
        this._colors = null;
        this._actors = new Map();
        this._weather = new WeatherService(() => this._refreshType('weather'));
        this._providers = new Providers(type => this._refreshType(type));
        this._art = new Map();
        this._artCancellable = new Gio.Cancellable();
        this._calendar = new ShellCalendar(() => this._refreshType('calendar'));
        this._scene = new Scene({
            stats: this._provider, disks: this._disks, gpu: this._gpu, providers: this._providers,
            weather: this._weather, calendar: this._calendar, art: path => this._artSurface(path),
            clockFormat: () => this._clockFormat(), timer,
            onUpdate: entry => this._entryUpdated(entry),
        });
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
        this._scene.destroy();
        this._scene = null;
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
        this._scene.moveWidgets(this._config);
        for (const entry of this._actors.values())
            this._position(entry);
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
        const parent = Main.layoutManager._backgroundGroup || global.window_group;
        for (const entry of this._scene.setConfig(this._config)) {
            entry.actor = new St.DrawingArea({reactive: false});
            entry.actor.connect('repaint', area => this._paint(entry, area));
            parent.add_child(entry.actor);
            this._actors.set(entry.widget.id, entry);
        }
        // Within the tick budget; cards left over are due at the next tick.
        this._scene.updateDue(GLib.get_monotonic_time() / 1000, true);
    }

    // The scene rebuilt an entry's model: size, place and repaint its actor.
    _entryUpdated(entry) {
        if (!entry.actor)
            return;
        const scale = this._config.appearance.scale;
        const width = Math.ceil((entry.widget.width + SHADOW * 2) * scale);
        const height = Math.ceil((entry.height + SHADOW * 2) * scale);
        if (entry.actor.width !== width || entry.actor.height !== height)
            entry.actor.set_size(width, height);
        this._position(entry);
        entry.actor.queue_repaint();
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
        const monitors = Main.layoutManager.monitors || [];
        if (monitors.length === 0)
            return;
        const index = Math.min(entry.widget.monitor, monitors.length - 1);
        const area = Main.layoutManager.getWorkAreaForMonitor(index);
        const place = placeCard(entry.widget, entry.height, area, this._config.appearance.scale);
        entry.actor.set_position(place.actorX, place.actorY);
        const monitor = monitors[index];
        entry.monitor = monitor;
        entry.cardX = place.cardX - monitor.x;
        entry.cardY = place.cardY - monitor.y;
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
        if (!this._destroyed)
            this._scene.refreshType(type);
    }

    // -- Rendering ------------------------------------------------------
    _tick() {
        this._scene.tick(GLib.get_monotonic_time() / 1000);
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
}
