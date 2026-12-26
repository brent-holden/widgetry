// Sharing layouts between computers (a port of widgetry/layouts.py).
//
// A *bundle* is a versioned JSON file ("widgetry-layout", version 1) with the
// appearance and the widgets of a layout. It never holds secrets (those live in
// credentials.json), and options that only make sense on one computer (local
// files and folders, approved commands) are left blank, so a shared file does
// not reveal home folder names or carry a command to run.
//
// `sync` keeps a bundle in a shared folder (Syncthing, Nextcloud, a USB
// stick...) in step with this computer's layout using a three-way merge against
// the last synced state, which is kept in ~/.local/state/widgetry. Where a
// widget sits (display, corner, position) and the local-only options stay per
// computer; everything else follows whichever side changed it.
//
// This module is pure lib/: no GTK or Shell imports. Validation needs the
// caller's zoneExists callback (the prefs pass store.js's), defaulting to the
// same GLib time-zone check.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {CONFIG_SCHEMA, MAX_WIDGETS, WIDGET_DEFAULTS, validateConfig} from './config.js';
import {VERSION as APP_VERSION} from './version.js';

export const FORMAT = 'widgetry-layout';
export const VERSION = 1;
export const MAX_BUNDLE_BYTES = 1024 * 1024;
export const SYNC_FILE = 'widgetry-layout.json';

// Options that point at this computer: blanked in bundles, kept per computer
// by sync.
export const LOCAL_OPTIONS = {
    command: ['argv'],
    tasks: ['file'],
    backup: ['file'],
    photo: ['directory'],
};
export const PLACEMENT = ['monitor', 'anchor', 'x', 'y'];
const LOCAL_APPEARANCE = ['scale']; // follows each computer's displays

export class ConfigError extends Error {}
export class ConfigUnavailable extends ConfigError {}
export class SchemaError extends ConfigError {}
export class ValidationError extends ConfigError {}

export class Bundle {
    constructor(appearance, widgets) {
        this.appearance = appearance;
        this.widgets = widgets;
    }
}

export class SyncReport {
    constructor() {
        this.added = [];      // from the shared file
        this.removed = [];    // removed elsewhere
        this.updated = [];    // changed elsewhere
        this.conflicts = [];  // changed on both sides
        this.skipped = [];    // over the widget limit
        this.sent = false;    // the shared file now has this computer's changes
    }

    get changed() {
        return Boolean(this.added.length || this.removed.length || this.updated.length);
    }

    lines() {
        const result = [];
        for (const [label, items] of [
            ['Added', this.added], ['Removed', this.removed],
            ['Updated', this.updated], ['Changed on both sides', this.conflicts],
            ['Skipped (widget limit)', this.skipped],
        ])
            result.push(...items.map(item => `${label}: ${item}`));
        if (this.sent)
            result.push("Shared this computer's changes");
        return result;
    }
}

const ABSENT = Symbol('absent');

function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function localKeys(widgetType) {
    return LOCAL_OPTIONS[widgetType] ?? [];
}

// Python's dict/list equality, used by the three-way merge.
function same(a, b) {
    if (Object.is(a, b))
        return true;
    if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object')
        return false;
    if (Array.isArray(a) !== Array.isArray(b))
        return false;
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length)
        return false;
    return aKeys.every(key => Object.hasOwn(b, key) && same(a[key], b[key]));
}

// Python repr() for the values that reach warning messages (alignment names).
function repr(value) {
    if (value === null)
        return 'None';
    if (typeof value === 'number')
        return Number.isFinite(value) ? String(value) : value === Infinity ? 'inf' : value === -Infinity ? '-inf' : 'nan';
    if (typeof value === 'boolean')
        return value ? 'True' : 'False';
    if (typeof value !== 'string')
        return String(value);
    let escaped = '';
    for (const char of value) {
        if (char === '\\')
            escaped += '\\\\';
        else if (char === "'")
            escaped += "\\'";
        else if (char === '\n')
            escaped += '\\n';
        else if (char === '\r')
            escaped += '\\r';
        else if (char === '\t')
            escaped += '\\t';
        else
            escaped += char;
    }
    return `'${escaped}'`;
}

function defaultZoneExists(name) {
    return GLib.TimeZone.new_identifier(name) !== null;
}

function blankLocals(data) {
    const defaults = WIDGET_DEFAULTS[data.type]?.options;
    if (!defaults)
        throw new ValidationError(`unknown widget type: ${repr(data.type)}`);
    for (const key of localKeys(data.type))
        data.options[key] = clone(defaults[key]);
    return data;
}

// model.py Widget.to_dict(): fixed key order, optional fields only when set.
function widgetToDict(widget) {
    const result = {
        id: widget.id,
        type: widget.type,
        title: widget.title,
        monitor: widget.monitor,
        anchor: widget.anchor,
        x: widget.x,
        y: widget.y,
        width: widget.width,
        refresh: widget.refresh,
        enabled: widget.enabled,
        options: clone(widget.options ?? {}),
    };
    if (widget.accent !== null && widget.accent !== undefined)
        result.accent = widget.accent;
    if (widget.opacity !== null && widget.opacity !== undefined)
        result.opacity = widget.opacity;
    if (widget.stack !== null && widget.stack !== undefined)
        result.stack = widget.stack;
    if (widget.stack_rotate)
        result.stack_rotate = widget.stack_rotate;
    if (widget.size !== null && widget.size !== undefined)
        result.size = widget.size;
    if (widget.font_family !== null && widget.font_family !== undefined)
        result.font_family = widget.font_family;
    if (widget.font_scale !== null && widget.font_scale !== undefined)
        result.font_scale = widget.font_scale;
    return result;
}

function appearanceToDict(appearance) {
    return {
        theme: appearance.theme,
        accent: appearance.accent,
        scale: appearance.scale,
        opacity: appearance.opacity,
        blur: appearance.blur,
        power_saving: appearance.power_saving,
    };
}

// Validates one raw widget with model.py's rules (config.js mirrors them) and
// returns the normalized model.py-shaped dict.
function widgetFromDict(raw, zoneExists) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        throw new SchemaError('widget must be an object');
    if (typeof raw.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(raw.id))
        throw new SchemaError("widget id must be 1-64 letters, digits, '_' or '-'");
    if (typeof raw.type !== 'string' || !Object.hasOwn(WIDGET_DEFAULTS, raw.type))
        throw new SchemaError(`unknown widget type: ${repr(raw.type)}`);
    const checked = validateConfig({
        schema_version: CONFIG_SCHEMA,
        appearance: {},
        widgets: [raw],
    }, zoneExists);
    if (!checked.ok)
        throw new SchemaError(checked.error);
    return checked.config.widgets[0];
}

function appearanceFromDict(raw, zoneExists) {
    const checked = validateConfig({
        schema_version: CONFIG_SCHEMA,
        appearance: raw,
        widgets: [],
    }, zoneExists);
    if (!checked.ok)
        throw new SchemaError(checked.error);
    return checked.config.appearance;
}

function configFromDict(raw, zoneExists) {
    const checked = validateConfig(raw, zoneExists);
    if (!checked.ok)
        throw new SchemaError(checked.error);
    return checked.config;
}

export function exportBundle(config) {
    return {
        format: FORMAT,
        version: VERSION,
        generator: `Widgetry ${APP_VERSION}`,
        appearance: appearanceToDict(config.appearance),
        widgets: config.widgets.map(widget => blankLocals(widgetToDict(widget))),
    };
}

export function dumps(bundle) {
    return `${JSON.stringify(bundle, null, 2)}\n`;
}

const JSON_WS = ' \t\r\n';

function skipString(text, index) {
    let i = index + 1;
    while (i < text.length) {
        if (text[i] === '\\') {
            i += 2;
            continue;
        }
        if (text[i] === '"')
            return i + 1;
        i++;
    }
    return i;
}

// JSON.parse collapses 1.0 and 1e0 to 1; Python's json keeps them as floats
// and parse_bundle rejects them. Find the raw top-level version literal.
function topLevelVersionLiteral(text) {
    let depth = 0;
    let index = 0;
    let found;
    while (index < text.length) {
        const char = text[index];
        if (char === '"') {
            const end = skipString(text, index);
            if (depth === 1) {
                let next = end;
                while (next < text.length && JSON_WS.includes(text[next]))
                    next++;
                if (text[next] === ':') {
                    let key = null;
                    try {
                        key = JSON.parse(text.slice(index, end));
                    } catch (_error) {
                        key = null;
                    }
                    if (key === 'version') {
                        let start = next + 1;
                        while (start < text.length && JSON_WS.includes(text[start]))
                            start++;
                        const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/
                            .exec(text.slice(start));
                        found = match ? match[0] : null;
                    }
                }
            }
            index = end;
            continue;
        }
        if (char === '{' || char === '[')
            depth++;
        else if (char === '}' || char === ']')
            depth--;
        index++;
    }
    return found;
}

// Parses bundle JSON text. The version must be written as an integer, as
// Python's json.loads/parse_bundle require; JSON.parse alone cannot tell
// 1.0 from 1.
export function parseBundleText(text, options = {}) {
    const {zoneExists = defaultZoneExists} = typeof options === 'function'
        ? {zoneExists: options} : options;
    const raw = JSON.parse(text);
    const literal = topLevelVersionLiteral(text);
    if (typeof literal === 'string' && !/^-?(?:0|[1-9]\d*)$/.test(literal))
        throw new SchemaError('layout version must be a positive integer');
    return parseBundle(raw, {zoneExists});
}

export function parseBundle(raw, options = {}) {
    const {zoneExists = defaultZoneExists} = typeof options === 'function'
        ? {zoneExists: options} : options;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.format !== FORMAT)
        throw new SchemaError('not a Widgetry layout file');
    const version = raw.version;
    if (!Number.isInteger(version) || version < 1)
        throw new SchemaError('layout version must be a positive integer');
    if (version > VERSION)
        throw new ConfigUnavailable(`layout version ${version} is newer than this Widgetry supports`);
    const rawAppearance = Object.hasOwn(raw, 'appearance') ? raw.appearance : {};
    const appearance = appearanceFromDict(rawAppearance, zoneExists);
    const items = Object.hasOwn(raw, 'widgets') ? raw.widgets : [];
    if (!Array.isArray(items))
        throw new SchemaError('widgets must be a list');
    if (items.length > MAX_WIDGETS)
        throw new SchemaError(`a layout holds at most ${MAX_WIDGETS} widgets`);
    const widgets = items.map(item => blankLocals(widgetFromDict(item, zoneExists)));
    const ids = widgets.map(widget => widget.id);
    if (new Set(ids).size !== ids.length)
        throw new SchemaError('widget ids must be unique');
    return new Bundle(appearance, widgets);
}

function readLimited(path, limit) {
    const file = Gio.File.new_for_path(path);
    let stream;
    try {
        stream = file.read(null);
    } catch (error) {
        error.widgetryPath ??= path;
        throw error;
    }
    const chunks = [];
    let total = 0;
    try {
        while (total <= limit) {
            const want = Math.min(65536, limit + 1 - total);
            const chunk = stream.read_bytes(want, null).toArray();
            if (!chunk.length)
                break;
            chunks.push(chunk);
            total += chunk.length;
        }
    } catch (error) {
        error.widgetryPath ??= path;
        throw error;
    } finally {
        try {
            stream.close(null);
        } catch (_error) {
            // Closing a read stream cannot lose data.
        }
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
    }
    return {bytes, tooLarge: total > limit};
}

export function readBundle(path, options = {}) {
    const {zoneExists = defaultZoneExists} = typeof options === 'function'
        ? {zoneExists: options} : options;
    const {bytes, tooLarge} = readLimited(path, MAX_BUNDLE_BYTES);
    if (tooLarge)
        throw new SchemaError('layout file is too large');
    let text;
    try {
        text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: false}).decode(bytes);
    } catch (error) {
        throw new SchemaError(`layout file is not valid JSON: ${error.message}`);
    }
    try {
        return parseBundleText(text, {zoneExists});
    } catch (error) {
        if (error instanceof ConfigError)
            throw error;
        throw new SchemaError(`layout file is not valid JSON: ${error.message}`);
    }
}

function freshId(taken) {
    for (;;) {
        const candidate = GLib.uuid_string_random().replaceAll('-', '').slice(0, 12);
        if (!taken.has(candidate))
            return candidate;
    }
}

function addToConfig(config, widget) {
    if (config.widgets.length >= MAX_WIDGETS)
        throw new ValidationError(`cannot add more than ${MAX_WIDGETS} widgets`);
    if (config.widgets.some(existing => existing.id === widget.id))
        throw new ValidationError(`duplicate widget id: ${widget.id}`);
    config.widgets.push(widget);
    return widget;
}

function isMissing(value) {
    // Python's `not value`: empty strings, lists and objects are missing.
    if (value === null || value === undefined || value === false)
        return true;
    if (typeof value === 'number')
        return value === 0;
    if (typeof value === 'string')
        return value.length === 0;
    if (Array.isArray(value))
        return value.length === 0;
    if (typeof value === 'object')
        return Object.keys(value).length === 0;
    return false;
}

function needsLocal(widget) {
    return localKeys(widget.type).some(key => isMissing(widget.options[key]));
}

export function importBundle(config, bundle, options = {}) {
    if (typeof options === 'boolean')
        options = {replace: options};
    else if (typeof options === 'function')
        options = {zoneExists: options};
    const {replace = false, zoneExists = defaultZoneExists} = options;
    const notes = [];
    let imported = [];
    if (replace) {
        const previous = new Map(config.widgets.map(widget => [widget.id, widget]));
        const widgets = [];
        for (const data of bundle.widgets) {
            const copy = clone(data);
            const old = previous.get(copy.id);
            if (old !== undefined && old.type === copy.type) {
                for (const key of localKeys(copy.type))
                    copy.options[key] = clone(old.options[key]);
            }
            widgets.push(widgetFromDict(copy, zoneExists));
        }
        const scale = config.appearance.scale;
        config.appearance = appearanceFromDict({...bundle.appearance, scale}, zoneExists);
        config.widgets = widgets;
    } else {
        if (config.widgets.length + bundle.widgets.length > MAX_WIDGETS) {
            throw new ValidationError(
                `importing ${bundle.widgets.length} widget(s) would pass the limit of ${MAX_WIDGETS}`);
        }
        const taken = new Set(config.widgets.map(widget => widget.id));
        for (const data of bundle.widgets) {
            const copy = clone(data);
            if (taken.has(copy.id))
                copy.id = freshId(taken);
            taken.add(copy.id);
            imported.push(addToConfig(config, widgetFromDict(copy, zoneExists)));
        }
    }
    for (const widget of replace ? config.widgets : imported) {
        if (needsLocal(widget))
            notes.push(`${widget.title} (${widget.id}) needs a local setting in Widgetry`);
    }
    return notes;
}

// -- Sync ------------------------------------------------------------------

function shared(data) {
    const result = {};
    for (const [key, value] of Object.entries(data)) {
        if (!PLACEMENT.includes(key) && key !== 'options')
            result[key] = clone(value);
    }
    result.options = {};
    for (const [key, value] of Object.entries(data.options)) {
        if (!localKeys(data.type).includes(key))
            result.options[key] = clone(value);
    }
    return result;
}

function mergeValue(base, local, remote, prefer) {
    if (same(local, remote))
        return [local, false, false];
    if (base !== ABSENT && same(local, base))
        return [remote, true, false];
    if (base !== ABSENT && same(remote, base))
        return [local, false, false];
    return prefer === 'remote' ? [remote, true, true] : [local, false, true];
}

function mergeDict(base, local, remote, prefer) {
    const keys = [...Object.keys(local), ...Object.keys(remote).filter(key => !Object.hasOwn(local, key))];
    const result = {};
    let changed = false;
    let conflict = false;
    for (const key of keys) {
        const [value, fromRemote, clash] = mergeValue(
            base !== null && base !== undefined && Object.hasOwn(base, key) ? base[key] : ABSENT,
            Object.hasOwn(local, key) ? local[key] : ABSENT,
            Object.hasOwn(remote, key) ? remote[key] : ABSENT, prefer);
        changed ||= fromRemote;
        conflict ||= clash;
        if (value !== ABSENT)
            result[key] = value;
    }
    return [result, changed, conflict];
}

function mergeWidget(base, local, remote, prefer) {
    const topBase = base ? Object.fromEntries(Object.entries(base).filter(([key]) => key !== 'options')) : null;
    const [top, changed, conflict] = mergeDict(
        topBase,
        Object.fromEntries(Object.entries(local).filter(([key]) => key !== 'options')),
        Object.fromEntries(Object.entries(remote).filter(([key]) => key !== 'options')), prefer);
    const [options, optionsChanged, optionsConflict] = mergeDict(
        base ? base.options : null, local.options, remote.options, prefer);
    top.options = options;
    return [top, changed || optionsChanged, conflict || optionsConflict];
}

function normalizeMergeArgs(prefer, options) {
    if (typeof prefer === 'object' && prefer !== null)
        return {prefer: 'local', ...prefer};
    return {prefer, ...options};
}

export function merge(config, remote, base, prefer = 'local', options = {}) {
    if (typeof prefer === 'function') {
        options = {zoneExists: prefer};
        prefer = 'local';
    } else if (typeof options === 'function') {
        options = {zoneExists: options};
    }
    const opts = normalizeMergeArgs(prefer, options);
    const zoneExists = opts.zoneExists ?? defaultZoneExists;
    const report = new SyncReport();
    if (remote === null || remote === undefined)
        return [configFromDict(clone(config), zoneExists), report];
    const localFull = Object.fromEntries(config.widgets.map(widget => [widget.id, widgetToDict(widget)]));
    const local = Object.fromEntries(Object.entries(localFull).map(([id, data]) => [id, shared(data)]));
    const theirsFull = Object.fromEntries(remote.widgets.map(data => [data.id, clone(data)]));
    const theirs = Object.fromEntries(Object.entries(theirsFull).map(([id, data]) => [id, shared(data)]));
    const known = base
        ? Object.fromEntries(base.widgets.map(data => [data.id, shared(data)])) : {};
    const label = data => `${data.title} (${data.id})`;
    const merged = [];
    for (const [widgetId, mine] of Object.entries(local)) {
        const full = localFull[widgetId];
        if (!Object.hasOwn(theirs, widgetId)) {
            if (Object.hasOwn(known, widgetId) && same(mine, known[widgetId])) {
                report.removed.push(label(full));
                continue;
            }
            merged.push(full); // new here, or changed here after a removal elsewhere
            continue;
        }
        const [sharedWidget, changed, conflict] = mergeWidget(
            known[widgetId], mine, theirs[widgetId], opts.prefer);
        if (sharedWidget.type !== full.type) {
            // A widget id reused for another type: keep both.
            merged.push(full);
            continue;
        }
        const result = {...sharedWidget};
        for (const key of PLACEMENT) {
            if (Object.hasOwn(full, key))
                result[key] = clone(full[key]);
        }
        result.options = {...sharedWidget.options};
        for (const key of localKeys(full.type))
            result.options[key] = clone(full.options[key]);
        merged.push(result);
        if (conflict)
            report.conflicts.push(label(result));
        if (changed)
            report.updated.push(label(result));
    }
    for (const [widgetId, data] of Object.entries(theirsFull)) {
        if (Object.hasOwn(local, widgetId))
            continue;
        if (Object.hasOwn(known, widgetId) && same(theirs[widgetId], known[widgetId]))
            continue; // removed here; stays removed
        if (merged.length >= MAX_WIDGETS) {
            report.skipped.push(label(data));
            continue;
        }
        merged.push(clone(data));
        report.added.push(label(data));
    }

    const mineAppearance = appearanceToDict(config.appearance);
    const sharedKeys = Object.keys(mineAppearance).filter(key => !LOCAL_APPEARANCE.includes(key));
    const baseAppearance = base
        ? Object.fromEntries(sharedKeys.map(key => [key, base.appearance[key]])) : null;
    const [appearance, appearanceChanged, appearanceConflict] = mergeDict(
        baseAppearance,
        Object.fromEntries(sharedKeys.map(key => [key, mineAppearance[key]])),
        Object.fromEntries(sharedKeys.map(key => [key, remote.appearance[key]])), opts.prefer);
    for (const key of LOCAL_APPEARANCE)
        appearance[key] = mineAppearance[key];
    if (appearanceChanged)
        report.updated.push('Appearance');
    if (appearanceConflict)
        report.conflicts.push('Appearance');

    const result = configFromDict({
        schema_version: config.schema_version ?? CONFIG_SCHEMA,
        appearance,
        widgets: merged,
    }, zoneExists);
    return [result, report];
}

function sharedState(bundle) {
    const appearance = Object.fromEntries(
        Object.entries(bundle.appearance).filter(([key]) => !LOCAL_APPEARANCE.includes(key)));
    return [appearance, bundle.widgets.map(widget => shared(widget))];
}

function accountHome(line, user) {
    const fields = line.split(':');
    return fields[0] === user && fields.length >= 6 ? fields[5] || null : null;
}

function userHome(user) {
    // Like pwd/getpwnam, not $HOME (which may belong to a test or a
    // different account). getent also works when the sandbox's /etc/passwd
    // does not list this user.
    try {
        const [ok, stdout, , status] = GLib.spawn_command_line_sync(
            `getent passwd ${GLib.shell_quote(user)}`);
        if (ok && status === 0) {
            const home = accountHome(new TextDecoder().decode(stdout).split('\n')[0], user);
            if (home !== null)
                return home;
        }
    } catch (_error) {
        // Fall back to the account file below.
    }
    try {
        const [ok, bytes] = GLib.file_get_contents('/etc/passwd');
        if (ok) {
            for (const line of new TextDecoder().decode(bytes).split('\n')) {
                const home = accountHome(line, user);
                if (home !== null)
                    return home;
            }
        }
    } catch (_error) {
        // No readable account database.
    }
    return null;
}

export function expandUser(path) {
    if (path === '~')
        return GLib.get_home_dir();
    if (path.startsWith('~/'))
        return GLib.build_filenamev([GLib.get_home_dir(), path.slice(2)]);
    if (path.startsWith('~')) {
        const slash = path.indexOf('/');
        const user = path.slice(1, slash < 0 ? undefined : slash);
        const rest = slash < 0 ? '' : path.slice(slash + 1);
        const home = userHome(user);
        if (home === null)
            throw new Error(`could not resolve home directory for ${user}`);
        return rest ? GLib.build_filenamev([home, rest]) : home;
    }
    return path;
}

// Path.resolve(strict=False): process components left to right, so a
// symlink is followed before a following ".." is applied.
export function resolvePath(path) {
    let current = expandUser(path);
    if (!current.startsWith('/'))
        current = GLib.build_filenamev([GLib.get_current_dir(), current]);
    const pending = current.split('/');
    const stack = [];
    let hops = 0;
    while (pending.length) {
        const part = pending.shift();
        if (!part || part === '.')
            continue;
        if (part === '..') {
            stack.pop();
            continue;
        }
        const candidate = `/${[...stack, part].join('/')}`;
        let target = null;
        try {
            const info = Gio.File.new_for_path(candidate).query_info(
                'standard::type,standard::symlink-target',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
            if (info.get_file_type() === Gio.FileType.SYMBOLIC_LINK)
                target = info.get_symlink_target();
        } catch (_error) {
            target = null; // missing component: nothing below it can be a link
        }
        if (target === null) {
            stack.push(part);
            continue;
        }
        if (++hops > 40)
            throw new Error('too many symbolic links');
        if (target.startsWith('/'))
            stack.length = 0;
        pending.unshift(...target.split('/'));
    }
    return `/${stack.join('/')}`;
}

export function basePath(directory, configFile = null) {
    let key = resolvePath(String(directory));
    if (configFile !== null && configFile !== undefined)
        key += `\u0000${resolvePath(String(configFile))}`;
    const digest = GLib.compute_checksum_for_data(
        GLib.ChecksumType.SHA256, new TextEncoder().encode(key)).slice(0, 16);
    return GLib.build_filenamev([GLib.get_user_state_dir(), 'widgetry', `sync-base-${digest}.json`]);
}

function readOptional(path, zoneExists) {
    try {
        return readBundle(path, {zoneExists});
    } catch (error) {
        if (error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return null;
        throw error;
    }
}

function atomicWrite(path, text, mode) {
    try {
        const file = Gio.File.new_for_path(path);
        GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700);
        const flags = Gio.FileCreateFlags.REPLACE_DESTINATION |
            (mode === 0o600 ? Gio.FileCreateFlags.PRIVATE : 0);
        file.replace_contents(new TextEncoder().encode(text), null, false, flags, null);
        const info = new Gio.FileInfo();
        info.set_attribute_uint32('unix::mode', mode);
        file.set_attributes_from_info(info, Gio.FileQueryInfoFlags.NONE, null);
    } catch (error) {
        error.widgetryPath ??= path;
        throw error;
    }
}

export function sync(config, directory, options = {}) {
    if (typeof options === 'function')
        options = {zoneExists: options};
    else if (typeof options === 'string')
        options = {prefer: options};
    const {prefer = 'local', dryRun = false, dry_run: dryRunSnake, configFile = null,
        config_file: configFileSnake, zoneExists = defaultZoneExists} = options;
    const dry = dryRun || dryRunSnake === true;
    const configPath = configFile ?? configFileSnake ?? null;
    // Python's Path('') is '.', the current folder.
    const folder = expandUser(String(directory)) || '.';
    if (!GLib.file_test(folder, GLib.FileTest.IS_DIR))
        throw new ValidationError(`not a folder: ${folder}`);
    const sharedPath = GLib.build_filenamev([folder, SYNC_FILE]);
    const remote = readOptional(sharedPath, zoneExists);
    const baseFile = basePath(folder, configPath);
    const base = readOptional(baseFile, zoneExists);
    const [merged, report] = merge(config, remote, base, {prefer, zoneExists});
    const sharedBundle = exportBundle(merged);
    report.sent = remote === null || !same(sharedState(sharedBundle),
        sharedState({appearance: remote.appearance, widgets: remote.widgets}));
    if (!dry) {
        const payload = dumps(sharedBundle);
        atomicWrite(sharedPath, payload, 0o644);
        atomicWrite(baseFile, payload, 0o600);
    }
    return [merged, report];
}