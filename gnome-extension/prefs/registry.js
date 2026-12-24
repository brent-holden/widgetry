// Everything the preferences window creates that outlives a single call:
// GLib sources, signal connections on long-lived objects, file monitors,
// cancellables and objects with a destroy()/close(). The prefs host exits
// 2 s after its last window closes and may be reused before that, so close
// releases all of it at once and late callbacks check `disposed`.

import GLib from 'gi://GLib';

export class Registry {
    constructor() {
        this._items = new Set();
        this.disposed = false;
    }

    get size() {
        return this._items.size;
    }

    _track(release) {
        const item = {release};
        this._items.add(item);
        return () => {
            if (this._items.delete(item))
                release();
        };
    }

    // A GLib source id; returns a function that removes it.
    source(id) {
        return this._track(() => GLib.source_remove(id));
    }

    // A repeating timeout (body returns nothing; it keeps running until released).
    every(ms, body) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            if (!this.disposed)
                body();
            return GLib.SOURCE_CONTINUE;
        });
        return this.source(id);
    }

    // A one-shot timeout that untracks itself when it fires.
    once(ms, body) {
        let untrack = null;
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            untrack?.(true);
            if (!this.disposed)
                body();
            return GLib.SOURCE_REMOVE;
        });
        const item = {release: () => GLib.source_remove(id)};
        this._items.add(item);
        untrack = fired => {
            if (this._items.delete(item) && !fired)
                item.release();
        };
        return () => untrack(false);
    }

    connect(object, signal, handler) {
        const id = object.connect(signal, handler);
        return this._track(() => object.disconnect(id));
    }

    monitor(monitor) {
        return this._track(() => monitor.cancel());
    }

    cancellable(cancellable) {
        return this._track(() => cancellable.cancel());
    }

    // Anything with destroy() (providers, scene, readers, backdrops).
    own(object, method = 'destroy') {
        this._track(() => object[method]());
        return object;
    }

    // Releases everything, newest first.
    dispose() {
        this.disposed = true;
        for (const item of [...this._items].reverse()) {
            this._items.delete(item);
            try {
                item.release();
            } catch (error) {
                console.warn(`Widgetry: cleanup failed: ${error}`);
            }
        }
    }
}
