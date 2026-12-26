// Conky-style text templates, ported from the retired Python editor.
// Read-only: variables come from the statistics snapshot; commands are never
// run here.

import {formatBytes, formatDuration, formatFixed, formatRate} from './stats.js';

const TOKEN = /\$\$|\$\{([^}]+)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;

function number(value, digits = 0) {
    if (value === null || value === undefined || !Number.isFinite(Number(value)))
        return '–';
    return formatFixed(Number(value), digits);
}

function lookup(name, args, snapshot, now) {
    const cpu = snapshot.cpu || {};
    const memory = snapshot.memory || {};
    const network = snapshot.network || {};
    const battery = snapshot.battery || {};
    const temperature = snapshot.temperature || {};
    const system = snapshot.system || {};
    const disk = snapshot.disk || {};
    switch (name) {
    case 'cpu':
        return number(cpu.percent);
    case 'memperc':
        return number(memory.percent);
    case 'mem':
        return formatBytes(memory.used || 0);
    case 'memmax':
        return formatBytes(memory.total || 0);
    case 'memfree':
        return formatBytes(memory.available || 0);
    case 'downspeed':
    case 'downspeedf':
        return formatRate(network.received_per_second || 0);
    case 'upspeed':
    case 'upspeedf':
        return formatRate(network.transmitted_per_second || 0);
    case 'uptime':
    case 'uptime_short':
        return formatDuration(snapshot.uptime || 0);
    case 'time': {
        const format = args.trim() || '%H:%M';
        // The formats used by the editor; unknown directives are left as-is.
        const pad = value => String(value).padStart(2, '0');
        return format
            .replace('%H', pad(now.getHours()))
            .replace('%M', pad(now.getMinutes()))
            .replace('%S', pad(now.getSeconds()))
            .replace('%Y', String(now.getFullYear()))
            .replace('%m', pad(now.getMonth() + 1))
            .replace('%d', pad(now.getDate()));
    }
    case 'kernel':
        return String(system.kernel || '');
    case 'nodename':
    case 'hostname':
        return String(system.hostname || '');
    case 'battery_percent':
        return number(battery.percent);
    case 'battery_status':
        return String(battery.status || 'Unknown');
    case 'acpitemp':
        return number(temperature.celsius);
    case 'loadavg':
        return (cpu.load || [0, 0, 0]).slice(0, 3).map(value => number(value, 2)).join(' ');
    case 'fs_used':
    case 'fs_free':
    case 'fs_size': {
        const path = args.trim() || '/';
        if (path !== '/' || !disk || !Object.keys(disk).length)
            return `?${name}`;
        const key = {fs_used: 'used', fs_free: 'free', fs_size: 'total'}[name];
        return formatBytes(disk[key] || 0);
    }
    case 'processes':
    case 'running_processes':
        return '–';
    default:
        return `?${name}`;
    }
}

export function renderTemplate(text, snapshot, now = new Date()) {
    return String(text || '').replace(TOKEN, (match, braced, bare) => {
        if (match === '$$')
            return '$';
        let name;
        let args = '';
        if (braced === undefined) {
            name = bare;
        } else {
            const parts = braced.split(/\s+/);
            name = parts[0];
            args = parts.slice(1).join(' ');
        }
        const lower = name.toLowerCase();
        if (['color', 'font', 'alignr', 'alignc', 'alignl', 'offset',
            'voffset', 'goto', 'image', 'lua', 'lua_parse', 'texeci'].includes(lower))
            return '';
        if (lower === 'hr')
            return '─'.repeat(24);
        if (['exec', 'execi', 'execpi', 'execbar', 'execibar'].includes(lower))
            return '?exec';
        return lookup(lower, args, snapshot, now);
    });
}