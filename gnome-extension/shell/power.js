// Watches what lib/power.js decides on: whether the computer runs on battery
// (UPower over D-Bus, asynchronously), whether the session is idle (Mutter's
// idle monitor), and which monitors show a fullscreen window. onChange()
// runs whenever one of them changes.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const IDLE_MS = 5 * 60 * 1000;

export class PowerWatch {
    constructor(onChange) {
        this._onChange = onChange;
        this.onBattery = false;
        this.idle = false;
        this._cancellable = new Gio.Cancellable();
        this._proxy = null;
        this._proxyId = 0;
        Gio.DBusProxy.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.DO_NOT_AUTO_START, null,
            'org.freedesktop.UPower', '/org/freedesktop/UPower', 'org.freedesktop.UPower',
            this._cancellable, (_source, result) => {
                try {
                    this._proxy = Gio.DBusProxy.new_for_bus_finish(result);
                } catch (_error) {
                    return; // no UPower: treat as mains power
                }
                this._proxyId = this._proxy.connect('g-properties-changed', () => this._readBattery());
                this._readBattery();
            });
        this._idleMonitor = global.backend.get_core_idle_monitor();
        this._idleWatch = this._idleMonitor.add_idle_watch(IDLE_MS, () => {
            this.idle = true;
            this._changed();
            this._activeWatch = this._idleMonitor.add_user_active_watch(() => {
                this._activeWatch = 0;
                this.idle = false;
                this._changed();
            });
        });
        this._activeWatch = 0;
        this._fullscreenId = global.display.connect('in-fullscreen-changed', () => this._changed());
    }

    _readBattery() {
        const value = this._proxy?.get_cached_property('OnBattery');
        const onBattery = value ? value.unpack() === true : false;
        if (onBattery !== this.onBattery) {
            this.onBattery = onBattery;
            this._changed();
        }
    }

    _changed() {
        // Signals can arrive in bursts (several monitors); coalesce them.
        if (this._pending)
            return;
        this._pending = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._pending = 0;
            this._onChange?.();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Indexes of monitors with a fullscreen window.
    fullscreenMonitors() {
        const result = new Set();
        const count = global.display.get_n_monitors();
        for (let index = 0; index < count; index++) {
            if (global.display.get_monitor_in_fullscreen(index))
                result.add(index);
        }
        return result;
    }

    destroy() {
        this._cancellable.cancel();
        if (this._proxyId)
            this._proxy.disconnect(this._proxyId);
        this._proxy = null;
        if (this._idleWatch)
            this._idleMonitor.remove_watch(this._idleWatch);
        if (this._activeWatch)
            this._idleMonitor.remove_watch(this._activeWatch);
        global.display.disconnect(this._fullscreenId);
        if (this._pending)
            GLib.source_remove(this._pending);
        this._onChange = null;
    }
}
