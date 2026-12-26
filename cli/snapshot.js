// `widgetry snapshot`: the Python CLI's payload and human text.
//
// The extension's StatsProvider samples the same /proc, /sys and filesystem
// values as widgetry/stats.py. Two samples are taken `interval` seconds apart
// so CPU, network and disk rates have a delta, and queryDisk('/') supplies the
// disk section the Python collector reads with shutil.disk_usage().

import GLib from 'gi://GLib';

export const SNAPSHOT_TYPES = [
    'cpu', 'memory', 'disk', 'network', 'battery', 'temperature', 'uptime', 'system',
];

// The widget-type names whose needs cover every snapshot field.
const SAMPLE_TYPES = [
    'cpu', 'memory', 'network', 'battery', 'temperature', 'uptime', 'system',
    'cores', 'disk_io',
];

function sleepSeconds(seconds) {
    const milliseconds = Math.max(0, Math.round(Number(seconds) * 1000));
    return new Promise(resolve => {
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, milliseconds, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        });
    });
}

function pick(source, keys) {
    const result = {};
    for (const key of keys)
        result[key] = source?.[key];
    return result;
}

// Build the dict returned by widgetry/stats.py StatsCollector.snapshot().
// `stats` is the active extension's lib/stats.js; `wait` is injectable for
// tests so they do not have to sleep for the sampling interval.
export async function buildSnapshot(stats, {interval = 0.25, diskPath = '/', wait = null} = {}) {
    const provider = new stats.StatsProvider({temperatureDetails: true});
    try {
        const needs = stats.needsFor(SAMPLE_TYPES);
        await provider.sample(needs);
        await (wait ? wait(interval) : sleepSeconds(interval));
        const sampled = await provider.sample(needs);
        const disk = await stats.queryDisk(diskPath);
        if (!disk)
            throw new Error(`could not read disk usage for ${diskPath}`);
        return {
            timestamp: Date.now() / 1000,
            cpu: pick(sampled.cpu, ['percent', 'cores', 'load']),
            memory: pick(sampled.memory, ['total', 'available', 'used', 'percent']),
            disk: {
                path: disk.path,
                total: disk.total,
                used: disk.used,
                free: disk.free,
                percent: disk.percent,
            },
            network: pick(sampled.network, [
                'received', 'transmitted',
                'received_per_second', 'transmitted_per_second',
            ]),
            battery: sampled.battery ?? null,
            temperature: sampled.temperature ?? null,
            uptime: sampled.uptime,
            cores: [...(sampled.cores ?? [])],
            disk_io: pick(sampled.disk_io, [
                'read_per_second', 'write_per_second', 'busy', 'disks',
            ]),
            system: pick(sampled.system, ['hostname', 'os', 'kernel']),
        };
    } finally {
        provider.destroy();
    }
}

// Port of widgetry/stats.py snapshot_text(). `stats` supplies the shared
// Python-compatible formatters (formatFixed, formatBytes, ...).
export function snapshotText(payload, stats) {
    const fixed = stats.formatFixed;
    const memory = payload.memory;
    const disk = payload.disk;
    const network = payload.network;
    const lines = [
        `CPU: ${fixed(payload.cpu.percent, 1)}% ` +
            `(load ${fixed(payload.cpu.load[0], 2)}, ${payload.cpu.cores} cores)`,
        `Memory: ${fixed(memory.percent, 1)}% ` +
            `(${stats.formatBytes(memory.used)} / ${stats.formatBytes(memory.total)})`,
        `Disk ${disk.path}: ${fixed(disk.percent, 1)}% ` +
            `(${stats.formatBytes(disk.free)} free)`,
        `Network: down ${stats.formatRate(network.received_per_second)}, ` +
            `up ${stats.formatRate(network.transmitted_per_second)}`,
        `Uptime: ${stats.formatDuration(payload.uptime)}`,
    ];
    const battery = payload.battery;
    if (battery)
        lines.push(`Battery: ${battery.percent}% (${battery.status})`);
    const temperature = payload.temperature;
    if (temperature) {
        lines.push(
            `Temperature: ${fixed(temperature.celsius, 1)}°C (${temperature.sensor})`);
    }
    return lines.join('\n');
}

// The Python snapshot payload's field types. JSON itself has one number
// type, but Python's json.dumps spells integral floats with `.0`; the human
// `snapshot [types...]` path must reproduce that byte-for-byte.
export const SNAPSHOT_SCHEMA = {
    timestamp: 'float',
    cpu: {percent: 'float', cores: 'int', load: ['float']},
    memory: {total: 'int', available: 'int', used: 'int', percent: 'float'},
    disk: {path: 'string', total: 'int', used: 'int', free: 'int', percent: 'float'},
    network: {
        received: 'int', transmitted: 'int',
        received_per_second: 'float', transmitted_per_second: 'float',
    },
    battery: {
        name: 'string', percent: 'int', status: 'string',
        charging: 'bool', full: 'bool',
    },
    temperature: {sensor: 'string', celsius: 'float', all: {'*': 'float'}},
    uptime: 'float',
    cores: ['float'],
    disk_io: {
        read_per_second: 'float', write_per_second: 'float',
        busy: 'float', disks: 'int',
    },
    system: {hostname: 'string', os: 'string', kernel: 'string'},
};

function exponent(text) {
    const value = Number.parseInt(text, 10);
    const sign = value < 0 ? '-' : '+';
    return `${sign}${String(Math.abs(value)).padStart(2, '0')}`;
}

// Convert an unsigned decimal string (JS toString, no exponent) to Python's
// scientific form, e.g. "12340000000000000" -> "1.234e+16".
function scientific(text) {
    const [integer, fraction = ''] = text.split('.');
    let power;
    let digits;
    if (integer !== '0') {
        power = integer.length - 1;
        digits = `${integer}${fraction}`;
    } else {
        const leading = fraction.match(/^0*/)[0].length;
        power = -(leading + 1);
        digits = fraction.slice(leading);
    }
    digits = digits.replace(/0+$/, '');
    const mantissa = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
    return `${mantissa}e${exponent(power)}`;
}

// Python's float repr as used by json.dumps. Both runtimes produce the same
// shortest round-trip digits; they differ in when they choose exponent
// notation and in the `.0` on integral floats.
export function pythonFloat(value) {
    const number = Number(value);
    if (Number.isNaN(number))
        return 'NaN';
    if (number === Infinity)
        return 'Infinity';
    if (number === -Infinity)
        return '-Infinity';
    if (number === 0)
        return Object.is(number, -0) ? '-0.0' : '0.0';
    const sign = number < 0 ? '-' : '';
    const magnitude = Math.abs(number);
    const text = magnitude.toString();
    if (text.includes('e')) {
        const [mantissa, power] = text.split('e');
        return `${sign}${mantissa}e${exponent(power)}`;
    }
    if (magnitude >= 1e16 || magnitude < 1e-4)
        return `${sign}${scientific(text)}`;
    if (Number.isInteger(number))
        return `${sign}${text}.0`;
    return `${sign}${text}`;
}

function pythonInt(value) {
    const number = Number(value);
    if (!Number.isFinite(number))
        return pythonFloat(number);
    return JSON.stringify(Math.trunc(number));
}

// Python json.dumps(..., ensure_ascii=False) with default separators, for
// `snapshot [types...]` human output. `schema` restores the int/float
// distinction that JSON.parse/JSON.stringify erase. Machine --json output
// stays structural per M9.
export function pythonJson(value, schema = null) {
    if (value === null || value === undefined)
        return 'null';
    if (schema === 'float')
        return pythonFloat(value);
    if (schema === 'int')
        return pythonInt(value);
    if (schema === 'bool')
        return value ? 'true' : 'false';
    if (schema === 'string')
        return JSON.stringify(String(value));
    if (Array.isArray(schema)) {
        const itemSchema = schema.length ? schema[0] : null;
        return `[${(value ?? []).map(item => pythonJson(item, itemSchema)).join(', ')}]`;
    }
    if (schema && typeof schema === 'object') {
        const wildcard = Object.hasOwn(schema, '*') ? schema['*'] : null;
        return `{${Object.entries(value).map(([key, item]) =>
            `${JSON.stringify(key)}: ${pythonJson(item,
                Object.hasOwn(schema, key) ? schema[key] : wildcard)}`).join(', ')}}`;
    }
    if (value === true)
        return 'true';
    if (value === false)
        return 'false';
    if (typeof value === 'number') {
        if (Number.isNaN(value))
            return 'NaN';
        if (value === Infinity)
            return 'Infinity';
        if (value === -Infinity)
            return '-Infinity';
        return JSON.stringify(value);
    }
    if (typeof value === 'string')
        return JSON.stringify(value);
    if (Array.isArray(value))
        return `[${value.map(item => pythonJson(item)).join(', ')}]`;
    if (typeof value === 'object') {
        return `{${Object.entries(value).map(([key, item]) =>
            `${JSON.stringify(key)}: ${pythonJson(item)}`).join(', ')}}`;
    }
    return 'null';
}