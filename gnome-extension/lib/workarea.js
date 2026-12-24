// The real monitor work areas, published by the Shell extension for the
// GTK editors. GNOME's panel may be hidden or on another edge, so a fixed
// 32 px top-bar assumption puts preview cards in the wrong place.

import GLib from 'gi://GLib';

const CACHE_SECONDS = 1;
let cache = {at: -Infinity, areas: null};

export function workAreaPath() {
    return GLib.build_filenamev([GLib.get_user_runtime_dir(), 'widgetry', 'workarea.json']);
}

export function clearWorkAreaCache() {
    cache = {at: -Infinity, areas: null};
}

// [{x, y, width, height, workArea: {x, y, width, height}}], or null.
export function publishedWorkAreas() {
    const now = GLib.get_monotonic_time() / 1e6;
    if (now - cache.at < CACHE_SECONDS)
        return cache.areas;
    cache.at = now;
    try {
        const [ok, bytes] = GLib.file_get_contents(workAreaPath());
        if (!ok) {
            cache.areas = null;
            return null;
        }
        const data = JSON.parse(new TextDecoder().decode(bytes));
        cache.areas = Array.isArray(data.monitors) ? data.monitors : null;
    } catch (_error) {
        cache.areas = null;
    }
    return cache.areas;
}

export function workAreaFor(index, fallback) {
    const monitor = publishedWorkAreas()?.[index];
    const area = monitor?.workArea;
    if (!area || ![area.x, area.y, area.width, area.height].every(Number.isFinite))
        return fallback;
    return area;
}