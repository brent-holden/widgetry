// The command-line surface of the GJS CLI (D1a: the configuration commands).
//
// It follows argparse closely enough that scripts written against the Python
// CLI see the same exit codes: unknown options, missing values, bad choices
// and missing positionals are usage errors (exit 2). Numeric option values use
// the active extension's Python-compatible helpers when one is installed;
// --version, path and help still work without an extension.

import {loadPythonHelpers} from './extension.js';
import {SNAPSHOT_TYPES} from './snapshot.js';

let NUMERIC = null;
try {
    NUMERIC = await loadPythonHelpers();
} catch (_error) {
    NUMERIC = null;
}
if (!NUMERIC) {
    // Checkout fallback (the installed CLI finds the extension through the
    // XDG paths above). Keeps the parser's grammar testable in a bare tree.
    try {
        NUMERIC = await import('../gnome-extension/lib/python.js');
    } catch (_error) {
        NUMERIC = null;
    }
}

export class UsageError extends Error {
    constructor(prog, message) {
        super(message);
        this.name = 'UsageError';
        this.prog = prog;
    }
}

// model.py's WIDGET_TYPES order (the order argparse prints in `add --help`).
export const WIDGET_TYPES = [
    'clock', 'cpu', 'memory', 'disk', 'network', 'battery', 'temperature',
    'uptime', 'system', 'note', 'fact', 'weather', 'wind', 'template',
    'command', 'netperf', 'now_playing', 'calendar', 'processes', 'gpu',
    'world_clock', 'cores', 'disk_io', 'sky', 'devices', 'updates', 'stocks',
    'rss', 'server_status', 'air_quality', 'sports', 'iss', 'stargazing',
    'transit', 'next_meeting', 'github', 'home_assistant', 'pihole',
    'syncthing', 'email', 'packages', 'tasks', 'backup', 'pomodoro',
    'clipboard', 'photo', 'plugin', 'radar',
];
export const PRESETS = ['starter', 'minimal', 'system'];
export const ANCHORS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

const GLOBAL_OPTIONS = {
    '--config': {key: 'config', value: 'path', label: '--config'},
    '--json': {key: 'jsonGlobal', flag: true},
    '--version': {key: 'version', flag: true},
    '--help': {key: 'help', flag: true, action: 'help'},
    '-h': {key: 'help', flag: true, action: 'help'},
};

// command -> {options, positionals, help}. `value` is string|int|float|path;
// `append` collects repeated options; `choices` validates.
const COMMANDS = {
    gui: {
        help: 'open the visual editor (default)',
        options: {},
        positionals: [],
    },
    list: {
        help: 'list configured widgets',
        options: {
            '--json': {key: 'jsonLocal', flag: true},
        },
        positionals: [],
    },
    add: {
        help: 'add a widget',
        options: {
            '--title': {key: 'title', value: 'string', label: '--title'},
            '--monitor': {key: 'monitor', value: 'int', label: '--monitor'},
            '--anchor': {key: 'anchor', value: 'string', label: '--anchor', choices: ANCHORS},
            '--x': {key: 'x', value: 'int', label: '--x'},
            '--y': {key: 'y', value: 'int', label: '--y'},
            '--width': {key: 'width', value: 'int', label: '--width'},
            '--city': {key: 'city', value: 'string', label: '--city'},
            '--arg': {key: 'arg', value: 'string', label: '--arg', append: true},
        },
        positionals: [
            {key: 'type', choices: WIDGET_TYPES},
        ],
    },
    remove: {
        help: 'remove a widget by id',
        options: {},
        positionals: [{key: 'id'}],
    },
    set: {
        help: 'change title, placement, refresh, enabled, or option.NAME',
        options: {},
        positionals: [{key: 'id'}, {key: 'key'}, {key: 'value'}],
    },
    move: {
        help: 'move a widget in the list',
        options: {},
        positionals: [{key: 'id'}, {key: 'direction', choices: ['up', 'down']}],
    },
    preset: {
        help: 'apply a ready-made layout',
        options: {
            '--replace': {key: 'replace', flag: true},
        },
        positionals: [{key: 'name', choices: PRESETS}],
    },
    snapshot: {
        help: 'show live system statistics',
        options: {
            '--interval': {key: 'interval', value: 'float', label: '--interval'},
            '--json': {key: 'jsonLocal', flag: true},
        },
        positionals: [
            {key: 'types', choices: SNAPSHOT_TYPES, multiple: true},
        ],
    },
    weather: {
        help: 'weather lookups',
        options: {},
        positionals: [],
        subcommandKey: 'weatherCommand',
        subcommandMetavar: 'ACTION',
        subcommands: {
            search: {
                help: 'find a city',
                options: {
                    '--json': {key: 'jsonLocal', flag: true},
                },
                positionals: [{key: 'query'}],
            },
            show: {
                help: 'current weather for a widget',
                options: {
                    '--json': {key: 'jsonLocal', flag: true},
                },
                positionals: [{key: 'id'}],
            },
        },
    },
    approve: {
        help: "approve a Command widget's exact argument list",
        options: {},
        positionals: [{key: 'id'}],
    },
    validate: {
        help: 'validate the configuration',
        options: {},
        positionals: [],
    },
    path: {
        help: 'print the configuration path',
        options: {},
        positionals: [],
    },
    export: {
        help: 'write the layout to a shareable file (no secrets or local paths)',
        options: {},
        positionals: [{key: 'file', optional: true, fallback: '-'}],
    },
    import: {
        help: 'add the widgets from a layout file',
        options: {
            '--replace': {key: 'replace', flag: true},
        },
        positionals: [{key: 'file'}],
    },
    sync: {
        help: 'sync the layout through a shared folder (Syncthing, Nextcloud, ...)',
        options: {
            '--prefer': {key: 'prefer', value: 'string', label: '--prefer', choices: ['local', 'remote']},
            '--dry-run': {key: 'dryRun', flag: true},
        },
        positionals: [{key: 'folder'}],
    },
    plugin: {
        help: 'install and manage community widgets',
        options: {},
        positionals: [],
        subcommandKey: 'pluginCommand',
        subcommandMetavar: 'ACTION',
        subcommands: {
            list: {
                help: 'list installed plugins',
                options: {},
                positionals: [],
            },
            available: {
                help: 'list plugins in the community index',
                options: {
                    '--index': {key: 'index', value: 'string', label: '--index'},
                },
                positionals: [],
            },
            install: {
                help: 'install a plugin from the index, a manifest file or folder, or an address',
                options: {
                    '--yes': {key: 'yes', flag: true},
                    '--index': {key: 'index', value: 'string', label: '--index'},
                },
                positionals: [{key: 'source'}],
            },
            update: {
                help: 'update installed plugins from where they came from',
                options: {
                    '--yes': {key: 'yes', flag: true},
                    '--index': {key: 'index', value: 'string', label: '--index'},
                },
                positionals: [{key: 'ids', multiple: true}],
            },
            remove: {
                help: 'remove a plugin',
                options: {},
                positionals: [{key: 'id'}],
            },
            approve: {
                help: "approve an API 2 plugin's exact command",
                options: {},
                positionals: [{key: 'id'}],
            },
        },
    },
    'import-conky': {
        help: 'import a Conky configuration as a Template widget',
        options: {
            '--dry-run': {key: 'dryRun', flag: true},
        },
        positionals: [{key: 'file'}],
    },
};

export const COMMAND_NAMES = Object.keys(COMMANDS);

function defaults() {
    return {
        command: null,
        config: null,
        jsonGlobal: false,
        jsonLocal: false,
        version: false,
        help: false,
        helpCommand: null,
        // add defaults (argparse defaults)
        type: null,
        title: null,
        monitor: 0,
        anchor: 'top-right',
        x: 32,
        y: 32,
        width: 250,
        city: null,
        arg: [],
        // remove/set/move/preset/approve
        id: null,
        key: null,
        value: null,
        direction: null,
        name: null,
        replace: false,
        // snapshot
        types: [],
        interval: 0.25,
        // weather
        weatherCommand: null,
        query: null,
        // export/import/sync
        file: null,
        folder: null,
        prefer: 'local',
        dryRun: false,
        // plugin
        pluginCommand: null,
        index: null,
        yes: false,
        source: null,
        ids: [],
    };
}

function optionNamed(spec, name, includeGlobal) {
    const tables = includeGlobal ? [spec.options, GLOBAL_OPTIONS] : [spec.options];
    for (const table of tables) {
        if (Object.hasOwn(table, name))
            return table[name];
    }
    // argparse's unique-prefix abbreviation for long options.
    if (name.startsWith('--') && name.length > 2) {
        const matches = [];
        for (const table of tables) {
            for (const [candidate, definition] of Object.entries(table)) {
                if (candidate.startsWith(name))
                    matches.push([candidate, definition]);
            }
        }
        if (matches.length === 1)
            return matches[0][1];
        if (matches.length > 1) {
            throw new UsageError('widgetry',
                `ambiguous option: ${name} could match ${matches.map(([candidate]) => candidate).join(', ')}`);
        }
    }
    return null;
}

// argparse's "is this an option or a value?" rule. A token is option-like
// only when it starts with '-', is not exactly '-', does not look like a
// negative number (Unicode Nd digits included), and has no literal space.
// So `-1`, `-.5`, `-١٢`, `- 1` and `-foo bar` are values, while `-.`,
// `-.foo` and `-..1` are (unknown) options.
function isOptionLike(token) {
    return token.startsWith('-') &&
        token !== '-' &&
        !/^-?\.?\p{Nd}/u.test(token) &&
        !token.includes(' ');
}

// argparse treats a single-dash token beginning with -h as the help option,
// even with attached letters (-help, -hfoo). `-h=value` is an explicit
// argument and is rejected.
function shortHelp(token, prog) {
    if (!token.startsWith('-h') || token.startsWith('--'))
        return null;
    if (token === '-h')
        return 'help';
    if (token[2] === '=') {
        throw new UsageError(prog,
            `argument -h/--help: ignored explicit argument '${token.slice(3)}'`);
    }
    return 'help';
}

function fallbackInt(raw) {
    const text = String(raw).trim();
    if (!/^[+-]?\d+$/.test(text))
        return null;
    return Number.parseInt(text, 10);
}

function fallbackFloat(raw) {
    const text = String(raw).trim();
    if (text === '' || !Number.isFinite(Number(text)))
        return null;
    return Number(text);
}

function argRepr(raw) {
    const text = String(raw);
    return NUMERIC?.pythonRepr ? NUMERIC.pythonRepr(text) : `'${text}'`;
}

function parseValue(raw, definition, prog) {
    if (definition.value === 'int') {
        const parsed = NUMERIC?.pythonInt ? NUMERIC.pythonInt(raw) : fallbackInt(raw);
        if (parsed === null) {
            throw new UsageError(prog,
                `argument ${definition.label}: invalid int value: ${argRepr(raw)}`);
        }
        return parsed;
    }
    if (definition.value === 'float') {
        const parsed = NUMERIC?.pythonFloat ? NUMERIC.pythonFloat(raw) : fallbackFloat(raw);
        if (parsed === null) {
            throw new UsageError(prog,
                `argument ${definition.label}: invalid float value: ${argRepr(raw)}`);
        }
        return parsed;
    }
    return raw;
}

function assignPositional(state, definition, raw, prog) {
    let value = raw;
    if (definition.choices && !definition.choices.includes(value)) {
        const choices = definition.choices.map(choice => `'${choice}'`).join(', ');
        throw new UsageError(prog,
            `argument ${definition.key}: invalid choice: '${raw}' (choose from ${choices})`);
    }
    state[definition.key] = value;
}

function helpCommandFor(prog) {
    return prog.startsWith('widgetry ') ? prog.slice(9) : null;
}

// A command with subcommands (weather). The parent parser only has -h, so
// the first non-option token must name a subcommand; the rest is parsed by
// that subcommand's own spec.
function parseSubcommand(state, tokens, spec, prog) {
    let index = 0;
    while (index < tokens.length) {
        const token = tokens[index];
        if (token === '--') {
            index++;
            break;
        }
        if (!isOptionLike(token))
            break;
        if (shortHelp(token, prog) === 'help') {
            state.help = true;
            state.helpCommand = helpCommandFor(prog);
            return;
        }
        let name = token;
        let inline = null;
        if (token.startsWith('--')) {
            const equals = token.indexOf('=');
            if (equals >= 0) {
                name = token.slice(0, equals);
                inline = token.slice(equals + 1);
            }
        }
        const help = optionNamed({options: {
            '--help': GLOBAL_OPTIONS['--help'],
            '-h': GLOBAL_OPTIONS['-h'],
        }}, name, false);
        if (help) {
            if (inline !== null) {
                throw new UsageError(prog,
                    `argument -h/--help: ignored explicit argument '${inline}'`);
            }
            state.help = true;
            state.helpCommand = helpCommandFor(prog);
            return;
        }
        throw new UsageError(prog, `unrecognized arguments: ${token}`);
    }
    const metavar = spec.subcommandMetavar ?? 'ACTION';
    if (index >= tokens.length)
        throw new UsageError(prog, `the following arguments are required: ${metavar}`);
    const name = tokens[index];
    if (!Object.hasOwn(spec.subcommands, name)) {
        const choices = Object.keys(spec.subcommands).map(choice => `'${choice}'`).join(', ');
        throw new UsageError(prog,
            `argument ${metavar}: invalid choice: '${name}' (choose from ${choices})`);
    }
    state[spec.subcommandKey] = name;
    parseCommandTokens(state, tokens.slice(index + 1), spec.subcommands[name], `${prog} ${name}`);
}

function parseCommandTokens(state, tokens, spec, prog) {
    if (spec.subcommands) {
        parseSubcommand(state, tokens, spec, prog);
        return;
    }
    const positionals = [];
    let positionalOnly = false;
    for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index];
        if (!positionalOnly && token === '--') {
            positionalOnly = true;
            continue;
        }
        if (positionalOnly || !isOptionLike(token)) {
            positionals.push(token);
            continue;
        }
        if (shortHelp(token, prog) === 'help') {
            state.help = true;
            state.helpCommand = helpCommandFor(prog) ?? state.command;
            return;
        }
        let name = token;
        let inline = null;
        if (token.startsWith('--')) {
            const equals = token.indexOf('=');
            if (equals >= 0) {
                name = token.slice(0, equals);
                inline = token.slice(equals + 1);
            }
        }
        // argparse gives every subparser -h/--help, but the other global
        // options (--config/--json/--version) are not accepted after the
        // command word. Recognise help on its own first.
        const help = optionNamed({options: {
            '--help': GLOBAL_OPTIONS['--help'],
            '-h': GLOBAL_OPTIONS['-h'],
        }}, name, false);
        if (help) {
            if (inline !== null) {
                throw new UsageError(prog,
                    `argument -h/--help: ignored explicit argument '${inline}'`);
            }
            state.help = true;
            state.helpCommand = helpCommandFor(prog) ?? state.command;
            return;
        }
        const definition = optionNamed(spec, name, false);
        if (!definition)
            throw new UsageError(prog, `unrecognized arguments: ${token}`);
        if (definition.action === 'help') {
            state.help = true;
            state.helpCommand = helpCommandFor(prog) ?? state.command;
            return;
        }
        if (definition.flag) {
            if (inline !== null)
                throw new UsageError(prog, `argument ${name}: ignored explicit argument '${inline}'`);
            state[definition.key] = true;
            continue;
        }
        let raw = inline;
        if (raw === null) {
            index++;
            if (index >= tokens.length || isOptionLike(tokens[index]))
                throw new UsageError(prog, `argument ${name}: expected one argument`);
            raw = tokens[index];
        }
        const value = parseValue(raw, definition, prog);
        if (definition.choices && !definition.choices.includes(value)) {
            const choices = definition.choices.map(choice => `'${choice}'`).join(', ');
            throw new UsageError(prog,
                `argument ${name}: invalid choice: '${raw}' (choose from ${choices})`);
        }
        if (definition.append)
            state[definition.key].push(value);
        else
            state[definition.key] = value;
    }
    for (let index = 0; index < spec.positionals.length; index++) {
        const definition = spec.positionals[index];
        if (definition.multiple) {
            state[definition.key] = positionals.slice(index).map(raw => {
                if (definition.choices && !definition.choices.includes(raw)) {
                    const choices = definition.choices.map(choice => `'${choice}'`).join(', ');
                    throw new UsageError(prog,
                        `argument ${definition.key}: invalid choice: '${raw}' (choose from ${choices})`);
                }
                return raw;
            });
            return;
        }
        if (index >= positionals.length) {
            const remaining = spec.positionals.slice(index);
            if (remaining.some(item => !item.optional)) {
                const missing = remaining.map(item => item.key);
                throw new UsageError(prog, `the following arguments are required: ${missing.join(', ')}`);
            }
            for (const item of remaining)
                state[item.key] = item.fallback ?? null;
            break;
        }
        assignPositional(state, definition, positionals[index], prog);
    }
    if (positionals.length > spec.positionals.length)
        throw new UsageError(prog, `unrecognized arguments: ${positionals.slice(spec.positionals.length).join(' ')}`);
}

export function parseArgs(argv) {
    const state = defaults();
    const tokens = [...argv];
    let index = 0;
    // Global options, up to the command word.
    for (; index < tokens.length; index++) {
        const token = tokens[index];
        if (token === '--') {
            index++;
            break;
        }
        if (!isOptionLike(token))
            break;
        if (shortHelp(token, 'widgetry') === 'help') {
            state.help = true;
            return state;
        }
        let name = token;
        let inline = null;
        if (token.startsWith('--')) {
            const equals = token.indexOf('=');
            if (equals >= 0) {
                name = token.slice(0, equals);
                inline = token.slice(equals + 1);
            }
        }
        const definition = optionNamed({options: {}}, name, true);
        if (!definition)
            throw new UsageError('widgetry', `unrecognized arguments: ${token}`);
        if (definition.action === 'help') {
            if (inline !== null) {
                throw new UsageError('widgetry',
                    `argument -h/--help: ignored explicit argument '${inline}'`);
            }
            state.help = true;
            return state;
        }
        if (definition.key === 'version') {
            if (inline !== null) {
                throw new UsageError('widgetry',
                    `argument --version: ignored explicit argument '${inline}'`);
            }
            state.version = true;
            return state;
        }
        if (definition.flag) {
            if (inline !== null)
                throw new UsageError('widgetry', `argument ${name}: ignored explicit argument '${inline}'`);
            state[definition.key] = true;
            continue;
        }
        let raw = inline;
        if (raw === null) {
            index++;
            if (index >= tokens.length || isOptionLike(tokens[index]))
                throw new UsageError('widgetry', `argument ${name}: expected one argument`);
            raw = tokens[index];
        }
        state[definition.key] = parseValue(raw, definition, 'widgetry');
    }

    if (index >= tokens.length) {
        state.command = 'gui';
        return state;
    }
    const command = tokens[index];
    if (!Object.hasOwn(COMMANDS, command)) {
        const choices = COMMAND_NAMES.map(name => `'${name}'`).join(', ');
        throw new UsageError('widgetry',
            `argument COMMAND: invalid choice: '${command}' (choose from ${choices})`);
    }
    state.command = command;
    const spec = COMMANDS[command];
    parseCommandTokens(state, tokens.slice(index + 1), spec, `widgetry ${command}`);
    return state;
}

export function jsonRequested(args) {
    return Boolean(args.jsonGlobal || args.jsonLocal);
}

function choiceText(choices) {
    return `{${choices.join(',')}}`;
}

function optionUsage(name, definition) {
    if (definition.flag)
        return `[${name}]`;
    let metavar;
    if (definition.choices)
        metavar = choiceText(definition.choices);
    else if (definition.value === 'path')
        metavar = 'PATH';
    else
        metavar = (definition.label ?? name).replace(/^--/, '').toUpperCase();
    return `[${name} ${metavar}]`;
}

function positionalUsage(item) {
    const base = item.choices ? choiceText(item.choices) : item.key;
    if (item.multiple)
        return `[${base} ...]`;
    return item.optional ? `[${base}]` : base;
}

function commandUsage(prefix, spec) {
    const options = Object.entries(spec.options)
        .map(([name, definition]) => optionUsage(name, definition));
    const positionals = spec.positionals.map(positionalUsage);
    return `usage: ${prefix} [-h] ${[...options, ...positionals].join(' ')}`.trimEnd();
}

export function usage(command = null) {
    if (command) {
        const [head, sub] = command.split(' ');
        const spec = COMMANDS[head];
        if (spec) {
            if (sub && spec.subcommands?.[sub])
                return commandUsage(`widgetry ${head} ${sub}`, spec.subcommands[sub]);
            if (spec.subcommands) {
                const action = spec.subcommandMetavar ??
                    `{${Object.keys(spec.subcommands).join(',')}}`;
                return `usage: widgetry ${head} [-h] ${action} ...`;
            }
            return commandUsage(`widgetry ${head}`, spec);
        }
    }
    return 'usage: widgetry [-h] [--config PATH] [--json] [--version] COMMAND ...';
}

export function helpText() {
    const lines = [
        usage(),
        '',
        'Friendly desktop widgets for Fedora and GNOME.',
        '',
        'positional arguments:',
        '  COMMAND',
    ];
    for (const name of COMMAND_NAMES)
        lines.push(`    ${name.padEnd(12)} ${COMMANDS[name].help}`);
    lines.push(
        '',
        'options:',
        '  -h, --help     show this help message and exit',
        '  --config PATH  use a specific config file',
        '  --json         emit JSON',
        "  --version      show program's version number and exit",
    );
    return lines.join('\n');
}

export function commandHelp(command) {
    const [head, sub] = command.split(' ');
    let spec = COMMANDS[head];
    if (!spec)
        return helpText();
    if (sub) {
        spec = spec.subcommands?.[sub];
        if (!spec)
            return helpText();
    }
    const lines = [usage(command), '', spec.help, '', 'options:',
        '  -h, --help  show this help message and exit'];
    for (const [name, definition] of Object.entries(spec.options)) {
        if (definition.flag) {
            lines.push(`  ${name}`);
            continue;
        }
        let metavar;
        if (definition.choices)
            metavar = choiceText(definition.choices);
        else if (definition.value === 'path')
            metavar = 'PATH';
        else
            metavar = (definition.label ?? name).replace(/^--/, '').toUpperCase();
        lines.push(`  ${name} ${metavar}`);
    }
    if (spec.subcommands) {
        lines.push('', 'positional arguments:', `  ${spec.subcommandMetavar ?? 'ACTION'}`);
        for (const [name, subSpec] of Object.entries(spec.subcommands))
            lines.push(`    ${name.padEnd(12)} ${subSpec.help}`);
    }
    for (const positional of spec.positionals)
        lines.push(`  ${positionalUsage(positional)}`);
    return lines.join('\n');
}