// Community widgets: declarative plugins (API 2). Mirrors widgetry/plugins.py
// (models use this side's camelCase keys, e.g. headlineDetail)
// (tests/test_plugins.py requires the two to agree): manifest checks,
// templates, settings, the source address and the card model. Installing
// and reviewing happen in the widgetry CLI; this side only reads plugins
// whose review (plugins.json, bound to the manifest's SHA-256) still holds.

import GLib from 'gi://GLib';

import {hasForbiddenControls} from './config.js';
import {readTextAsync} from './io.js';

export const API = 2;
export const MAX_MANIFEST = 64 * 1024;
const MAX_TEXT = 200;
const MAX_ROWS = 10;
export const DEFAULT_ICON = 'application-x-addon-symbolic';

export const ID_RE = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;
const KEY_RE = /^[a-z_][a-z0-9_]{0,31}$/;
const HOST_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::[0-9]{1,5})?$/;
const ICON_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,19}$/;
const PATH_SEGMENT_RE = /^(?:[A-Za-z_][A-Za-z0-9_-]{0,63}|[0-9]{1,4})$/;
export const FILTERS = ['round', 'round1', 'upper', 'lower', 'percent', 'thousands'];
const KINDS = ['text', 'int', 'switch', 'choice'];

export class PluginError extends Error {}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isInt = value => Number.isInteger(value);
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f]/;

// Structural equality for JSON values (permissions and sources).
function jsonEqual(a, b) {
    if (a === b)
        return true;
    if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object')
        return false;
    if (Array.isArray(a) || Array.isArray(b)) {
        return Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
            a.every((item, index) => jsonEqual(item, b[index]));
    }
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    return aKeys.length === bKeys.length &&
        aKeys.every(key => Object.hasOwn(b, key) && jsonEqual(a[key], b[key]));
}

function commandArgv(value, what) {
    if (!Array.isArray(value) || value.length < 1 || value.length > 16)
        throw new PluginError(`${what} must be 1-16 arguments`);
    return value.map(arg => {
        const length = typeof arg === 'string' ? [...arg].length : 0;
        if (typeof arg !== 'string' || length < 1 || length > 512 || hasForbiddenControls(arg))
            throw new PluginError('command arguments must be 1-512 printable characters');
        return arg;
    });
}

// JSON with ASCII escapes, so argument boundaries are unambiguous and the
// review stays on one line (U+2028/U+2029 and other non-ASCII are escaped).
// Matches Python's json.dumps(..., separators=(",", ":")).
export function formatArgv(argv) {
    return JSON.stringify(argv).replace(/[\u007f-\uffff]/g, char =>
        `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

// -- Templates ----------------------------------------------------------------
function splitTemplate(template) {
    const parts = [];
    let text = '';
    let index = 0;
    while (index < template.length) {
        const char = template[index];
        if (template.startsWith('{{', index) || template.startsWith('}}', index)) {
            text += char;
            index += 2;
        } else if (char === '{') {
            const end = template.indexOf('}', index);
            if (end < 0)
                throw new PluginError(`unclosed { in template: ${template}`);
            if (text) {
                parts.push(['text', text]);
                text = '';
            }
            parts.push(['expr', template.slice(index + 1, end).trim()]);
            index = end + 1;
        } else if (char === '}') {
            throw new PluginError(`stray } in template: ${template}`);
        } else {
            text += char;
            index++;
        }
    }
    if (text)
        parts.push(['text', text]);
    return parts;
}

function parseExpr(expr, roots) {
    const pieces = expr.split('|').map(piece => piece.trim());
    const path = pieces[0] ? pieces[0].split('.') : [];
    if (!path.length || !roots.includes(path[0]))
        throw new PluginError(`template value must start with ${roots.join(', ')}: {${expr}}`);
    if (path.length > 12 || !path.every(segment => PATH_SEGMENT_RE.test(segment)))
        throw new PluginError(`bad template path: {${expr}}`);
    const filters = pieces.slice(1);
    for (const name of filters) {
        if (!FILTERS.includes(name))
            throw new PluginError(`unknown template filter '${name}'; use ${FILTERS.join(', ')}`);
    }
    return [path, filters];
}

export function checkTemplate(template, roots, what) {
    if (typeof template !== 'string' || template.length > 500)
        throw new PluginError(`${what} must be text of at most 500 characters`);
    for (const [kind, value] of splitTemplate(template)) {
        if (kind === 'expr')
            parseExpr(value, roots);
    }
    return template;
}

export function resolve(path, context) {
    let value = context;
    for (const segment of path) {
        if (isObject(value))
            value = Object.hasOwn(value, segment) ? value[segment] : null;
        else if (Array.isArray(value) && /^[0-9]+$/.test(segment))
            value = Number(segment) < value.length ? value[Number(segment)] : null;
        else
            return null;
    }
    return value ?? null;
}

function toNumber(value) {
    if (typeof value === 'number')
        return Number.isFinite(value) ? value : null;
    if (typeof value === 'string' && value.trim() && /^[\s+-]*[0-9.eE+-]+\s*$/.test(value)) {
        const number = Number(value.trim());
        return Number.isFinite(number) ? number : null;
    }
    return null;
}

const roundHalfUp = (number, digits = 0) => Math.floor(number * 10 ** digits + 0.5) / 10 ** digits;

export function toText(value) {
    if (value === null || value === undefined || typeof value === 'object')
        return '';
    if (typeof value === 'number')
        return Number.isFinite(value) ? String(value) : '';
    return String(value);
}

function thousands(whole) {
    const sign = whole < 0 ? '-' : '';
    return sign + String(Math.abs(whole)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function applyFilter(name, value) {
    if (name === 'upper' || name === 'lower') {
        const text = toText(value);
        return name === 'upper' ? text.toUpperCase() : text.toLowerCase();
    }
    const number = typeof value === 'boolean' ? null : toNumber(value);
    if (number === null)
        return value;
    switch (name) {
    case 'round':
        return roundHalfUp(number);
    case 'round1':
        return roundHalfUp(number, 1).toFixed(1);
    case 'percent':
        return `${roundHalfUp(number * 100)}%`;
    case 'thousands':
        return thousands(roundHalfUp(number));
    }
    return value;
}

export function render(template, context) {
    let out = '';
    for (const [kind, value] of splitTemplate(template)) {
        if (kind === 'text') {
            out += value;
            continue;
        }
        const pieces = value.split('|').map(piece => piece.trim());
        let result = resolve(pieces[0].split('.'), context);
        for (const name of pieces.slice(1))
            result = applyFilter(name, result);
        out += toText(result);
    }
    return [...out].slice(0, MAX_TEXT).join('');
}

// -- Manifests ----------------------------------------------------------------
function text(raw, key, maximum, required = true, fallback = '') {
    const value = Object.hasOwn(raw, key) ? raw[key] : (required ? null : fallback);
    if (typeof value !== 'string' || (required && !value.trim()) || value.length > maximum) {
        throw new PluginError(required ? `${key} must be text of 1-${maximum} characters`
            : `${key} must be text of at most ${maximum} characters`);
    }
    if (CONTROL.test(value))
        throw new PluginError(`${key} cannot contain control characters`);
    return value.trim();
}

function integer(value, what, low, high) {
    if (!isInt(value) || value < low || value > high)
        throw new PluginError(`${what} must be a whole number from ${low} to ${high}`);
    return value;
}

function httpUrl(value, what) {
    if (typeof value !== 'string' || value.length > 500 || !/^https?:\/\//.test(value))
        throw new PluginError(`${what} must be an http(s) address`);
    return value;
}

export function urlHost(url) {
    return url.split('://')[1].split(/[/?#]/)[0].toLowerCase();
}

export function textSettingOk(setting, value) {
    if (typeof value !== 'string' || value.length > setting.max_length || CONTROL.test(value))
        return false;
    return !setting.pattern || new RegExp(`^(?:${setting.pattern})$`).test(value);
}

function checkSetting(raw) {
    if (!isObject(raw))
        throw new PluginError('each setting must be an object');
    const key = raw.key;
    if (typeof key !== 'string' || !KEY_RE.test(key))
        throw new PluginError('setting keys must be 1-32 lower-case letters, digits or _');
    const kind = raw.kind;
    if (!KINDS.includes(kind))
        throw new PluginError(`setting ${key}: kind must be one of ${KINDS.join(', ')}`);
    const result = {key, kind, label: text(raw, 'label', 60)};
    const fallback = raw.default;
    if (kind === 'text') {
        result.max_length = integer(raw.max_length ?? 100, `setting ${key} max_length`, 1, MAX_TEXT);
        const pattern = raw.pattern ?? '';
        if (typeof pattern !== 'string' || pattern.length > 200)
            throw new PluginError(`setting ${key}: pattern must be text of at most 200 characters`);
        try {
            new RegExp(pattern);
        } catch (_error) {
            throw new PluginError(`setting ${key}: pattern is not a valid regular expression`);
        }
        result.pattern = pattern;
        if (typeof fallback !== 'string' || !textSettingOk(result, fallback))
            throw new PluginError(`setting ${key}: default must be valid text`);
    } else if (kind === 'int') {
        const low = integer(raw.min, `setting ${key} min`, -1000000, 1000000);
        const high = integer(raw.max, `setting ${key} max`, low, 1000000);
        Object.assign(result, {min: low, max: high});
        integer(fallback, `setting ${key} default`, low, high);
    } else if (kind === 'switch') {
        if (typeof fallback !== 'boolean')
            throw new PluginError(`setting ${key}: default must be true or false`);
    } else {
        const choices = raw.choices;
        if (!Array.isArray(choices) || choices.length < 1 || choices.length > 20 || !choices.every(choice =>
            Array.isArray(choice) && choice.length === 2 &&
                choice.every(part => typeof part === 'string' && part.length > 0 && part.length <= 60)))
            throw new PluginError(`setting ${key}: choices must be 1-20 [value, label] pairs`);
        result.choices = choices.map(choice => [...choice]);
        if (!choices.some(([value]) => value === fallback))
            throw new PluginError(`setting ${key}: default must be one of the choices`);
    }
    result.default = fallback;
    return result;
}

function localPath(value) {
    if (typeof value !== 'string' || value.length < 2 || value.length > 256 ||
            !(value.startsWith('/') || value.startsWith('~/')) || `${value}/`.includes('/../') || value.includes('\0'))
        throw new PluginError('file permissions must be absolute paths or start with ~/');
    return value;
}

export function validateManifest(raw) {
    if (!isObject(raw))
        throw new PluginError('a manifest must be a JSON object');
    const api = raw.api;
    if (!isInt(api) || api < 1)
        throw new PluginError('api must be a positive whole number');
    if (api > API)
        throw new PluginError(`this plugin needs a newer Widgetry (plugin API ${api})`);
    if (typeof raw.id !== 'string' || !ID_RE.test(raw.id))
        throw new PluginError("id must be 1-64 lower-case letters, digits, '.', '_' or '-'");
    const version = raw.version ?? '';
    if (typeof version !== 'string' || !VERSION_RE.test(version))
        throw new PluginError('version must look like 1.0.0');
    const icon = raw.icon ?? DEFAULT_ICON;
    if (typeof icon !== 'string' || !ICON_RE.test(icon))
        throw new PluginError('icon must be an icon name');
    const homepage = raw.homepage ?? '';
    if (homepage)
        httpUrl(homepage, 'homepage');
    const manifest = {
        api, id: raw.id, name: text(raw, 'name', 60), description: text(raw, 'description', MAX_TEXT, false),
        version, author: text(raw, 'author', 80, false), homepage, icon,
        refresh: integer(raw.refresh ?? 600, 'refresh', 60, 86400),
    };
    const permissions = raw.permissions ?? {};
    const allowed = api >= 2 ? ['hosts', 'files', 'commands'] : ['hosts', 'files'];
    if (!isObject(permissions) || Object.keys(permissions).some(key => !allowed.includes(key)))
        throw new PluginError(api >= 2 ? 'permissions may only list hosts, files and commands'
            : 'permissions may only list hosts and files');
    const hosts = permissions.hosts ?? [];
    const files = permissions.files ?? [];
    if (!Array.isArray(hosts) || hosts.length > 8 || !hosts.every(host => typeof host === 'string' && HOST_RE.test(host)))
        throw new PluginError('permissions.hosts must be up to 8 lower-case host names');
    if (!Array.isArray(files) || files.length > 8)
        throw new PluginError('permissions.files must be up to 8 paths');
    manifest.permissions = {hosts: [...hosts], files: files.map(localPath)};
    if (api >= 2) {
        const commands = permissions.commands === undefined ? [] : permissions.commands;
        if (!Array.isArray(commands) || commands.length > 4)
            throw new PluginError('permissions.commands must be up to 4 argument lists');
        manifest.permissions.commands = commands.map(argv => commandArgv(argv, 'each command'));
    }

    const settings = raw.settings ?? [];
    if (!Array.isArray(settings) || settings.length > 12)
        throw new PluginError('settings must be a list of up to 12 settings');
    manifest.settings = settings.map(checkSetting);
    const keys = manifest.settings.map(item => item.key);
    if (new Set(keys).size !== keys.length)
        throw new PluginError('setting keys must be unique');

    const source = raw.source;
    if (!isObject(source))
        throw new PluginError('source must be an object');
    if (source.type === 'http-json') {
        const url = httpUrl(source.url, 'source.url');
        const host = urlHost(url);
        if (host.includes('{') || host.includes('}'))
            throw new PluginError('settings cannot change the host of source.url');
        if (!manifest.permissions.hosts.includes(host))
            throw new PluginError(`source.url uses ${host}, which permissions.hosts does not list`);
        for (const [kind, value] of splitTemplate(url)) {
            if (kind === 'expr') {
                const [path, filters] = parseExpr(value, ['settings']);
                if (path.length !== 2 || !keys.includes(path[1]) || filters.length)
                    throw new PluginError('source.url may only use {settings.KEY} of declared settings');
            }
        }
        manifest.source = {type: 'http-json', url};
    } else if (source.type === 'file') {
        if (!manifest.permissions.files.includes(source.path))
            throw new PluginError('source.path must be one of permissions.files');
        const format = source.format ?? 'json';
        if (format !== 'json' && format !== 'text')
            throw new PluginError('source.format must be json or text');
        manifest.source = {type: 'file', path: source.path, format};
    } else if (api >= 2 && source.type === 'command') {
        const argv = commandArgv(source.argv, 'source.argv');
        if (!manifest.permissions.commands.some(entry => jsonEqual(entry, argv)))
            throw new PluginError('source.argv must be one of permissions.commands');
        const format = source.format === undefined ? 'json' : source.format;
        if (format !== 'json' && format !== 'text')
            throw new PluginError('source.format must be json or text');
        // Static argv only: no {settings.*} interpolation for commands.
        manifest.source = {type: 'command', argv: [...argv], format};
    } else {
        throw new PluginError(api >= 2 ? 'source.type must be http-json, file or command'
            : 'source.type must be http-json or file');
    }

    const view = raw.view;
    if (!isObject(view))
        throw new PluginError('view must be an object');
    const cardRoots = ['data', 'settings'];
    const result = {layout: view.layout};
    if (view.layout === 'big') {
        result.value = checkTemplate(view.value, cardRoots, 'view.value');
        for (const key of ['primary', 'link']) {
            if (Object.hasOwn(view, key))
                result[key] = checkTemplate(view[key], cardRoots, `view.${key}`);
        }
    } else if (view.layout === 'list') {
        for (const key of ['headline', 'headline_detail', 'empty', 'link']) {
            if (Object.hasOwn(view, key))
                result[key] = checkTemplate(view[key], cardRoots, `view.${key}`);
        }
        const items = view.items ?? 'data';
        if (typeof items !== 'string')
            throw new PluginError('view.items must be a path such as data.results');
        parseExpr(items, ['data']);
        result.items = items;
        const count = view.count ?? 5;
        if (typeof count === 'string')
            checkTemplate(count, ['settings'], 'view.count');
        else
            integer(count, 'view.count', 1, MAX_ROWS);
        result.count = count;
        const row = view.row;
        if (!isObject(row) || !Object.hasOwn(row, 'label') ||
                Object.keys(row).some(key => !['label', 'value', 'detail', 'link'].includes(key)))
            throw new PluginError('view.row needs a label and may have value, detail and link');
        const rowRoots = ['data', 'settings', 'item', 'index'];
        result.row = Object.fromEntries(Object.entries(row).map(([key, value]) =>
            [key, checkTemplate(value, rowRoots, `view.row.${key}`)]));
    } else {
        throw new PluginError('view.layout must be big or list');
    }
    manifest.view = result;
    return manifest;
}

export function parseManifest(text) {
    if (text.length > MAX_MANIFEST)
        throw new PluginError('the manifest is too large');
    let raw;
    try {
        raw = JSON.parse(text);
    } catch (error) {
        throw new PluginError(`the manifest is not valid JSON: ${error.message}`);
    }
    return validateManifest(raw);
}

// Python's str()/repr() for the JSON values an index may carry. JSON.parse
// loses the literal form of numbers (1.0 becomes 1), so Python's parse_index
// normalizes integral floats the same way.
function normalizeExponent(text) {
    return text.replace(/e([+-])(\d)$/, 'e$10$2');
}

function pythonNumber(value) {
    if (!Number.isFinite(value))
        return String(value);
    if (Number.isInteger(value)) {
        // BigInt gives the exact integer a Python float converts to, even for
        // 1e20 and beyond; String() would use exponent notation instead.
        try {
            return BigInt(value).toString();
        } catch (_error) {
            return String(value);
        }
    }
    const magnitude = Math.abs(value);
    if (magnitude !== 0 && magnitude < 1e-4)
        return normalizeExponent(value.toExponential());
    return normalizeExponent(String(value));
}

// Python's str.isprintable(): everything except Other (Cc/Cf/Cs/Co/Cn) and
// separators other than the ASCII space.
function pythonPrintable(char) {
    if (char === ' ')
        return true;
    return !/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u.test(char);
}

function pythonEscape(char) {
    const code = char.codePointAt(0);
    if (char === '\n')
        return '\\n';
    if (char === '\r')
        return '\\r';
    if (char === '\t')
        return '\\t';
    if (pythonPrintable(char))
        return char;
    if (code <= 0xff)
        return `\\x${code.toString(16).padStart(2, '0')}`;
    if (code <= 0xffff)
        return `\\u${code.toString(16).padStart(4, '0')}`;
    return `\\U${code.toString(16).padStart(8, '0')}`;
}

function pythonQuote(text) {
    const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
    let out = quote;
    for (const char of text) {
        if (char === '\\')
            out += '\\\\';
        else if (char === quote)
            out += `\\${char}`;
        else
            out += pythonEscape(char);
    }
    return `${out}${quote}`;
}

function pythonRepr(value) {
    if (typeof value === 'string')
        return pythonQuote(value);
    if (value === null)
        return 'None';
    if (value === true)
        return 'True';
    if (value === false)
        return 'False';
    if (typeof value === 'number')
        return pythonNumber(value);
    if (Array.isArray(value))
        return `[${value.map(pythonRepr).join(', ')}]`;
    if (isObject(value)) {
        return `{${Object.entries(value).map(([key, item]) =>
            `${pythonQuote(key)}: ${pythonRepr(item)}`).join(', ')}}`;
    }
    return String(value);
}

function pythonStr(value) {
    return typeof value === 'string' ? value : pythonRepr(value);
}

function codePoints(text, maximum) {
    return [...text].slice(0, maximum).join('');
}

export function parseIndex(text) {
    let raw;
    try {
        raw = JSON.parse(text);
    } catch (_error) {
        throw new PluginError('the plugin index is not valid JSON');
    }
    if (!isObject(raw) || raw.format !== 'widgetry-plugin-index' ||
            !(raw.version === 1 || raw.version === true))
        throw new PluginError('not a Widgetry plugin index');
    const result = [];
    const items = raw.plugins === undefined ? [] : raw.plugins;
    if (!Array.isArray(items))
        throw new PluginError('not a Widgetry plugin index');
    for (const item of items) {
        if (isObject(item) && typeof item.id === 'string' && ID_RE.test(item.id) &&
                typeof item.manifest === 'string' && /^https?:\/\//.test(item.manifest)) {
            result.push({
                id: item.id,
                name: codePoints(pythonStr(item.name === undefined ? item.id : item.name), 60),
                description: codePoints(
                    pythonStr(item.description === undefined ? '' : item.description), MAX_TEXT),
                manifest: item.manifest,
                sha256: pythonStr(item.sha256 === undefined ? '' : item.sha256),
            });
        }
    }
    return result;
}

// The review text shown by the CLI and preferences. Mirrors review_lines().
export function reviewLines(manifest) {
    const lines = [`${manifest.name} ${manifest.version}` +
        (manifest.author ? ` by ${manifest.author}` : '')];
    if (manifest.description)
        lines.push(manifest.description);
    const source = manifest.source;
    if (source.type === 'command') {
        lines.push(`Runs: ${formatArgv(source.argv)}`);
        lines.push('Runs on this computer with your user permissions.');
        lines.push('It can read your files and secrets and use the network.');
        lines.push(`Refreshes at most every ${manifest.refresh} s.`);
        return lines;
    }
    if (source.type === 'http-json')
        lines.push(`Fetches: ${source.url}`);
    else
        lines.push(`Reads: ${source.path} (${source.format})`);
    lines.push(`May contact: ${manifest.permissions.hosts.join(', ') || 'nothing'}`);
    lines.push(`May read: ${manifest.permissions.files.join(', ') || 'no files'}`);
    lines.push(`Refreshes at most every ${manifest.refresh} s. It cannot run commands.`);
    return lines;
}

// True when a re-review must show different access. commands is part of the
// permission set for API 2.
export function permissionsChanged(old, now) {
    return old === null || old === undefined ||
        !jsonEqual(old.permissions, now.permissions) || !jsonEqual(old.source, now.source);
}

// -- Settings, addresses and the card ----------------------------------------
export function effectiveSettings(manifest, raw) {
    raw = isObject(raw) ? raw : {};
    const result = {};
    for (const setting of manifest.settings) {
        const value = Object.hasOwn(raw, setting.key) ? raw[setting.key] : undefined;
        let ok;
        if (setting.kind === 'text')
            ok = textSettingOk(setting, value);
        else if (setting.kind === 'int')
            ok = isInt(value) && value >= setting.min && value <= setting.max;
        else if (setting.kind === 'switch')
            ok = typeof value === 'boolean';
        else
            ok = setting.choices.some(([choice]) => choice === value);
        result[setting.key] = ok ? value : setting.default;
    }
    return result;
}

// Like Python's urllib.parse.quote(safe=''): only A-Z a-z 0-9 _ . - ~ stay.
function quote(value) {
    return encodeURIComponent(value).replace(/[!'()*]/g, char =>
        `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function sourceUrl(manifest, settings) {
    let url = '';
    for (const [kind, value] of splitTemplate(manifest.source.url))
        url += kind === 'text' ? value : quote(toText(resolve(value.split('.'), {settings})));
    if (!manifest.permissions.hosts.includes(urlHost(url)))
        throw new PluginError('the address left the declared hosts');
    return url;
}

export function textData(text) {
    return {text: text.slice(0, 4000), lines: text.split(/\r\n|\r|\n/).filter(line => line.trim()).slice(0, 50)};
}

const linkOf = value => (/^https?:\/\/\S+$/.test(value) ? value : null);

export function pluginModel(manifest, data, rawSettings) {
    const settings = effectiveSettings(manifest, rawSettings);
    const view = manifest.view;
    const context = {data, settings};
    const link = view.link ? linkOf(render(view.link, context)) : null;
    let model;
    if (view.layout === 'big') {
        model = {layout: 'big', value: render(view.value, context) || '–', primary: render(view.primary ?? '', context)};
    } else {
        let count = view.count;
        if (typeof count === 'string') {
            const number = toNumber(render(count, context));
            count = number === null ? 5 : Math.trunc(number);
        }
        count = Math.max(1, Math.min(MAX_ROWS, count));
        const items = resolve(view.items.split('.'), context);
        const rows = [];
        if (Array.isArray(items)) {
            items.slice(0, count).forEach((item, index) => {
                const rowContext = {...context, item, index: index + 1};
                const row = {};
                for (const key of ['label', 'value', 'detail'])
                    row[key] = render(view.row[key] ?? '', rowContext);
                const rowLink = view.row.link ? linkOf(render(view.row.link, rowContext)) : null;
                if (rowLink)
                    row.link = rowLink;
                rows.push(row);
            });
        }
        model = {layout: 'list', rows, empty: rows.length ? '' : render(view.empty ?? 'Nothing to show', context)};
        if (Object.hasOwn(view, 'headline')) {
            model.headline = render(view.headline, context);
            model.headlineDetail = render(view.headline_detail ?? '', context);
        }
    }
    if (link)
        model.link = link;
    return model;
}

// -- Installed plugins (read only) -------------------------------------------
// The environment is read at each call (GLib caches its user folders), the
// same way widgetry/plugins.py finds them.
export function pluginsDir() {
    return GLib.build_filenamev([GLib.getenv('XDG_DATA_HOME') || GLib.get_user_data_dir(), 'widgetry', 'plugins']);
}

function grantsPath() {
    return GLib.build_filenamev([GLib.getenv('XDG_STATE_HOME') || GLib.get_user_state_dir(), 'widgetry', 'plugins.json']);
}

const sha256 = text => GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, text, -1);

function grantsFrom(text) {
    try {
        const plugins = JSON.parse(text)?.plugins;
        return isObject(plugins) ? plugins : {};
    } catch (_error) {
        return {};
    }
}

function check(id, manifestText, grantsText) {
    if (manifestText === null)
        return {manifest: null, error: 'no-plugin'};
    const grant = grantsFrom(grantsText ?? '{}')[id];
    if (!isObject(grant) || grant.sha256 !== sha256(manifestText))
        return {manifest: null, error: 'not-approved'};
    try {
        const manifest = parseManifest(manifestText);
        return manifest.id === id ? {manifest, error: null} : {manifest: null, error: 'bad-reply'};
    } catch (_error) {
        return {manifest: null, error: 'bad-reply'};
    }
}

// The CLI uses the same review check as loadPlugin.
export function checkPlugin(id, manifestText, grantsText) {
    return check(id, manifestText, grantsText);
}

// {manifest, error}: error is no-plugin, not-approved or bad-reply.
export async function loadPlugin(id, cancellable = null) {
    if (!ID_RE.test(id))
        return {manifest: null, error: 'no-plugin'};
    const path = GLib.build_filenamev([pluginsDir(), id, 'manifest.json']);
    const [manifestText, grantsText] = await Promise.all([
        readTextAsync(path, cancellable), readTextAsync(grantsPath(), cancellable)]);
    return check(id, manifestText, grantsText);
}

function readSync(path) {
    try {
        return new TextDecoder().decode(GLib.file_get_contents(path)[1]);
    } catch (_error) {
        return null;
    }
}

// Every reviewed plugin, for the preferences window (small local files).
export function listPluginsSync() {
    const result = [];
    const grantsText = readSync(grantsPath());
    let dir;
    try {
        dir = GLib.Dir.open(pluginsDir(), 0);
    } catch (_error) {
        return result;
    }
    for (let name = dir.read_name(); name !== null; name = dir.read_name()) {
        if (!ID_RE.test(name))
            continue;
        const {manifest} = check(name, readSync(GLib.build_filenamev([pluginsDir(), name, 'manifest.json'])), grantsText);
        if (manifest)
            result.push(manifest);
    }
    dir.close();
    return result.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}
