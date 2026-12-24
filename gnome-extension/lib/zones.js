// Time-zone lookup for the World Clock form (mirrors model.py resolve_zone).
// Zone and link names come from tzdata.zi, the same set Python's
// zoneinfo.available_timezones() returns; zone ("Z") and link ("L") names
// are treated alike.

import GLib from 'gi://GLib';

import {readTextAsync} from './io.js';

export function tzdataPath() {
    return GLib.build_filenamev([GLib.getenv('TZDIR') || '/usr/share/zoneinfo', 'tzdata.zi']);
}

// Every zone and link name in tzdata.zi text, sorted in code-point order.
export function parseTzdata(text) {
    const names = new Set();
    for (const line of (text || '').split('\n')) {
        const fields = line.trim().split(/\s+/);
        if (fields[0] === 'Z' && fields[1])
            names.add(fields[1]);
        else if (fields[0] === 'L' && fields[2])
            names.add(fields[2]);
    }
    // Plain `<` comparison: code points, never localeCompare (Python sorts so).
    return [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export async function loadZones(path = tzdataPath()) {
    return parseTzdata(await readTextAsync(path));
}

// An IANA name as given ("Asia/Tokyo", or "UTC"), or a city matched against
// the last part of each name ("tokyo", "New York"): the first match in
// code-point order. null when nothing matches.
export function resolveZone(text, zones) {
    const name = String(text ?? '').trim();
    if (!name)
        return null;
    if ((name.includes('/') || name === 'UTC') && zones.includes(name))
        return name;
    const wanted = name.replaceAll(' ', '_').toLowerCase();
    return zones.find(zone => zone.split('/').pop().toLowerCase() === wanted) ?? null;
}
