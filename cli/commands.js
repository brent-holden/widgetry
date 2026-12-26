// The configuration commands of the GJS CLI (D1a).
//
// Every write goes through lib/store.js, exactly like prefs: an operation is
// validated against the current file under the shared lock and replayed on
// top of any concurrent edit. This module never imports the extension
// library itself; the caller passes the modules discovered by extension.js.

import Gio from 'gi://Gio';

export class CommandError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CommandError';
    }
}

export class ValidationError extends CommandError {
    constructor(message) {
        super(message);
        this.name = 'ValidationError';
    }
}

// The extension's shared Python-compatibility helpers (lib/python.js). The
// CLI injects them after loading the active extension; the fallback keeps
// direct unit use working when no extension is configured.
let PYTHON = null;

export function usePython(module) {
    PYTHON = module;
}

function fallbackRepr(value) {
    if (typeof value !== 'string')
        return String(value);
    const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
    let out = '';
    for (const character of value) {
        const code = character.codePointAt(0);
        if (character === '\\' || character === quote)
            out += `\\${character}`;
        else if (character === '\n')
            out += '\\n';
        else if (character === '\r')
            out += '\\r';
        else if (character === '\t')
            out += '\\t';
        else if (code < 0x20 || code === 0x7f)
            out += `\\x${code.toString(16).padStart(2, '0')}`;
        else
            out += character;
    }
    return `${quote}${out}${quote}`;
}

// Python's repr() for the strings that appear in CLI messages.
export function pyRepr(value) {
    return PYTHON?.pythonRepr ? PYTHON.pythonRepr(value) : fallbackRepr(value);
}

// Python's numeric grammar. `int()`/`float()` accept underscores between
// digits and surrounding whitespace, but not the 0x/0b/0o literals
// JavaScript's Number() would accept.
const DIGITS = String.raw`\d(?:_?\d)*`;
const INTEGER_RE = new RegExp(`^[+-]?${DIGITS}$`);
const FLOAT_BODY = String.raw`(?:${DIGITS}\.(?:${DIGITS})?|\.${DIGITS}|${DIGITS})`;
const FLOAT_RE = new RegExp(`^[+-]?${FLOAT_BODY}(?:[eE][+-]?${DIGITS})?$`);

function fallbackFloat(text) {
    const trimmed = text.trim();
    const lowered = trimmed.toLowerCase();
    if (['inf', '+inf', 'infinity', '+infinity'].includes(lowered))
        return Infinity;
    if (['-inf', '-infinity'].includes(lowered))
        return -Infinity;
    if (['nan', '+nan', '-nan'].includes(lowered))
        return NaN;
    if (!FLOAT_RE.test(trimmed))
        return null;
    return Number(trimmed.replaceAll('_', ''));
}

function fallbackInt(text) {
    const trimmed = text.trim();
    if (!INTEGER_RE.test(trimmed))
        return null;
    return Number.parseInt(trimmed.replaceAll('_', ''), 10);
}

function parseFloatText(text) {
    return PYTHON?.pythonFloat ? PYTHON.pythonFloat(text) : fallbackFloat(text);
}

function parseIntText(text) {
    return PYTHON?.pythonInt ? PYTHON.pythonInt(text) : fallbackInt(text);
}

// Port of cli.py's _parse_scalar. `kind` is explicit where JavaScript cannot
// tell an int from a float (the CLI passes it for set); tests may pass it too.
export function parseScalar(current, value, kind = null) {
    const text = String(value);
    const resolved = kind ?? (
        current === null ? 'nullable'
            : typeof current === 'boolean' ? 'boolean'
                : typeof current === 'number' ? (Number.isInteger(current) ? 'int' : 'float')
                    : 'string');
    if (resolved === 'nullable') {
        if (['', 'none', 'null'].includes(text.toLowerCase()))
            return null;
        const parsed = parseFloatText(text);
        if (parsed === null)
            throw new ValidationError(`expected a number or 'none', got ${pyRepr(text)}`);
        return parsed;
    }
    if (resolved === 'boolean') {
        const lowered = text.toLowerCase();
        if (['1', 'true', 'yes', 'on'].includes(lowered))
            return true;
        if (['0', 'false', 'no', 'off'].includes(lowered))
            return false;
        throw new ValidationError(`expected true or false, got ${pyRepr(text)}`);
    }
    if (resolved === 'int') {
        const parsed = parseIntText(text);
        if (parsed === null)
            throw new ValidationError(`expected an integer, got ${pyRepr(text)}`);
        return parsed;
    }
    if (resolved === 'float') {
        const parsed = parseFloatText(text);
        if (parsed === null)
            throw new ValidationError(`expected a number, got ${pyRepr(text)}`);
        return parsed;
    }
    return text;
}

// Config.resolve: exact id first, then a unique prefix.
export function resolveWidget(config, identifier) {
    const exact = config.widgets.find(widget => widget.id === identifier);
    if (exact)
        return exact;
    const matches = config.widgets.filter(widget => widget.id.startsWith(identifier));
    if (!matches.length)
        throw new ValidationError(`widget not found: ${identifier}`);
    if (matches.length > 1)
        throw new ValidationError(`widget id is ambiguous: ${identifier}`);
    return matches[0];
}

export function printWidget(widget) {
    const state = widget.enabled ? 'on' : 'off';
    print(`${widget.id}\t${widget.type}\t${state}\t${widget.anchor}\t+${widget.x}+${widget.y}\t${widget.title}`);
}

function isBusy(error, storeLib) {
    return error?.name === 'ConfigBusy' ||
        (typeof storeLib.ConfigBusy === 'function' && error instanceof storeLib.ConfigBusy);
}

function openStore(ctx) {
    const statuses = [];
    const store = new ctx.store.ConfigStore({
        path: ctx.path,
        tool: 'gjs-cli',
        useStarter: false,
        lockTimeoutMs: 2000,
        onStatus: status => statuses.push(status),
    });
    return {store, statuses};
}

async function loadStore(ctx, {forWrite = false} = {}) {
    const opened = openStore(ctx);
    await opened.store.load();
    if (forWrite) {
        // Writes need a writable file and folder. Reads only care that the
        // config could be parsed; a 0444 file or 0555 folder is still
        // readable, exactly as Python's ConfigStore treats it.
        if (opened.store.readOnly) {
            const reason = opened.store.readOnlyReason ?? 'the configuration could not be loaded';
            throw new CommandError(`configuration is read-only: ${reason}`);
        }
    } else if (opened.store.loadError) {
        throw new CommandError(opened.store.loadError);
    }
    return opened;
}

function applyChange({store, statuses}, operation) {
    if (store.apply(operation))
        return;
    if (store.readOnly)
        throw new CommandError(`configuration is read-only: ${store.readOnlyReason}`);
    const last = statuses[statuses.length - 1];
    throw new CommandError(last?.message ?? 'the change is invalid');
}

async function saveStore({store, statuses}, storeLib) {
    // apply() already started the flush. Join it without scheduling
    // another pass, so a failed lock is not retried for a second timeout.
    if (typeof store.flush === 'function')
        await store.flush({retry: false});
    else if (typeof store.idle === 'function')
        await store.idle();
    if (store.readOnly)
        throw new CommandError(`configuration is read-only: ${store.readOnlyReason}`);
    if (store.lastError) {
        if (isBusy(store.lastError, storeLib))
            throw store.lastError;
        throw new CommandError(store.lastError.message);
    }
    // A resolved flush is not proof that the edit reached disk. `changing`
    // means the store gave up this pass and scheduled a retry the CLI would
    // exit before; `dropped` means the widget disappeared externally, so the
    // replay could not apply the operation. Both must be failures, never a
    // success line (Python exits 1 with ConfigConflict instead).
    const failure = statuses.find(status =>
        ['error', 'invalid', 'readonly', 'lost', 'changing', 'dropped'].includes(status.kind));
    if (failure) {
        if (failure.kind === 'changing')
            throw new CommandError('the configuration kept changing on disk; the change was not saved');
        throw new CommandError(failure.message);
    }
    if (store.pending > 0)
        throw new CommandError('the change was not saved');
}

function jsonRequested(args) {
    return Boolean(args.jsonGlobal || args.jsonLocal);
}

function round4(value) {
    return Math.round(Number(value) * 10000) / 10000;
}

async function resolveCity(ctx, city) {
    let weather;
    try {
        const uri = Gio.File.new_for_path(`${ctx.extensionDir}/lib/weather.js`).get_uri();
        weather = await import(uri);
    } catch (error) {
        throw new ValidationError(`could not look up ${pyRepr(city)}: ${error.message}`);
    }
    const search = new weather.PlaceSearch();
    try {
        let places;
        try {
            places = await search.search(city);
        } catch (error) {
            throw new ValidationError(`could not look up ${pyRepr(city)}: ${error.message}`);
        }
        if (!places.length)
            throw new ValidationError(`no place called ${pyRepr(city)} was found`);
        return places[0];
    } finally {
        search.destroy();
    }
}

async function commandList(ctx) {
    const {store} = await loadStore(ctx);
    if (jsonRequested(ctx.args)) {
        print(JSON.stringify(store.config, null, 2));
    } else if (!store.config.widgets.length) {
        print('No widgets configured. Run: widgetry preset starter');
    } else {
        for (const widget of store.config.widgets)
            printWidget(widget);
    }
    return 0;
}

async function commandAdd(ctx) {
    const args = ctx.args;
    // Network first: the configuration lock must never be held during a city
    // lookup (M8), so this runs before the store is even loaded.
    let place = null;
    if (args.city) {
        if (args.type !== 'weather')
            throw new ValidationError('--city only applies to weather widgets');
        place = await resolveCity(ctx, args.city);
    }
    const opened = await loadStore(ctx, {forWrite: true});
    const changes = {
        monitor: args.monitor,
        anchor: args.anchor,
        x: args.x,
        y: args.y,
        width: args.width,
    };
    if (args.title)
        changes.title = args.title;
    if (place) {
        const options = {...ctx.config.WIDGET_DEFAULTS.weather.options};
        options.location = place.name;
        options.latitude = round4(place.latitude);
        options.longitude = round4(place.longitude);
        changes.options = options;
        print(`Using ${place.label}`);
    }
    if (args.type === 'command') {
        if (!args.arg.length)
            throw new ValidationError('command widgets need at least one --arg');
        const options = {...ctx.config.WIDGET_DEFAULTS.command.options};
        options.argv = [...args.arg];
        changes.options = options;
    }
    const widget = ctx.config.newWidget(args.type, changes);
    applyChange(opened, ctx.store.ops.addWidget(widget));
    await saveStore(opened, ctx.store);
    print(`Added ${widget.type} widget ${widget.id}`);
    return 0;
}

async function commandRemove(ctx) {
    const opened = await loadStore(ctx, {forWrite: true});
    const widget = resolveWidget(opened.store.config, ctx.args.id);
    applyChange(opened, ctx.store.ops.removeWidget(widget.id));
    await saveStore(opened, ctx.store);
    print(`Removed ${widget.title} (${widget.id})`);
    return 0;
}

async function commandSet(ctx) {
    const opened = await loadStore(ctx, {forWrite: true});
    const widget = resolveWidget(opened.store.config, ctx.args.id);
    const key = ctx.args.key;
    let operation;
    if (key.startsWith('option.')) {
        const option = key.slice('option.'.length);
        if (!Object.hasOwn(widget.options, option))
            throw new ValidationError(`unknown option for ${widget.type}: ${option}`);
        // Coordinates are optional numbers: `none` clears them.
        const current = ['latitude', 'longitude'].includes(option) ? null : widget.options[option];
        const kind = current === null ? 'nullable' : typeof current === 'boolean' ? 'boolean'
            : typeof current === 'number' ? (Number.isInteger(current) ? 'int' : 'float') : 'string';
        const value = parseScalar(current, ctx.args.value, kind);
        operation = ctx.store.ops.setOption(widget.id, option, value);
    } else if (key === 'title' || key === 'anchor') {
        operation = ctx.store.ops.setField(widget.id, key, ctx.args.value);
    } else if (['monitor', 'x', 'y', 'width'].includes(key)) {
        operation = ctx.store.ops.setField(widget.id, key,
            parseScalar(1, ctx.args.value, 'int'));
    } else if (key === 'refresh') {
        operation = ctx.store.ops.setField(widget.id, key,
            parseScalar(1.5, ctx.args.value, 'float'));
    } else if (key === 'enabled') {
        operation = ctx.store.ops.setField(widget.id, key,
            parseScalar(true, ctx.args.value, 'boolean'));
    } else {
        throw new ValidationError(
            'settable fields: title, monitor, anchor, x, y, width, refresh, enabled, option.NAME');
    }
    applyChange(opened, operation);
    await saveStore(opened, ctx.store);
    print(`Updated ${widget.id}: ${key} = ${ctx.args.value}`);
    return 0;
}

async function commandMove(ctx) {
    const opened = await loadStore(ctx, {forWrite: true});
    const widget = resolveWidget(opened.store.config, ctx.args.id);
    applyChange(opened, ctx.store.ops.move(widget.id, ctx.args.direction === 'up' ? -1 : 1));
    await saveStore(opened, ctx.store);
    print(`Moved ${widget.title} ${ctx.args.direction}`);
    return 0;
}

async function commandPreset(ctx) {
    const opened = await loadStore(ctx, {forWrite: true});
    const {store} = opened;
    if (store.config.widgets.length && store.loadedFromDisk && !ctx.args.replace) {
        throw new ValidationError(
            'this replaces the current layout; rerun with --replace to confirm');
    }
    const widgets = ctx.config.presetWidgets(ctx.args.name);
    applyChange(opened, ctx.store.ops.applyPreset(widgets));
    await saveStore(opened, ctx.store);
    print(`Applied the ${ctx.args.name} preset (${store.config.widgets.length} widgets)`);
    return 0;
}

async function commandValidate(ctx) {
    const {store} = await loadStore(ctx);
    print(`Valid configuration: ${store.config.widgets.length} widget(s), ` +
        `schema ${store.config.schema_version}`);
    return 0;
}

export async function runCommand(name, ctx) {
    // The CLI loads the active extension's helpers; tests may inject them
    // once with usePython(). Keep the configured module when ctx omits it.
    PYTHON = ctx.python ?? PYTHON;
    switch (name) {
        case 'list': return commandList(ctx);
        case 'add': return commandAdd(ctx);
        case 'remove': return commandRemove(ctx);
        case 'set': return commandSet(ctx);
        case 'move': return commandMove(ctx);
        case 'preset': return commandPreset(ctx);
        case 'validate': return commandValidate(ctx);
        default: throw new CommandError(`unknown command: ${name}`);
    }
}