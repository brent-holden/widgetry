// D1a: the GJS CLI's parser, scalar/prefix helpers and configuration
// commands. Commands run as real `gjs -m cli/cli.js` subprocesses with a
// private HOME/XDG environment, so no test touches the developer's config.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {parseArgs, jsonRequested, COMMAND_NAMES, UsageError} from '../../cli/args.js';
import {
    parseScalar, pyRepr, resolveWidget, runCommand, usePython,
} from '../../cli/commands.js';
import {
    buildSnapshot, pythonFloat, pythonJson, SNAPSHOT_SCHEMA, snapshotText,
} from '../../cli/snapshot.js';
import * as statsLib from '../../gnome-extension/lib/stats.js';
import * as configLib from '../../gnome-extension/lib/config.js';
import * as pythonLib from '../../gnome-extension/lib/python.js';
import * as layoutsLib from '../../gnome-extension/lib/layouts.js';
import {pluginApprovalId} from '../../gnome-extension/lib/approvals.js';
import {
    defaultConfig, emptyConfig,
} from '../../gnome-extension/lib/config.js';
import {
    ConfigStore, ops, serialize, startTime,
} from '../../gnome-extension/lib/store.js';
import {assert, assertEqual, assertThrows, describe, it} from './harness.js';
import {sleep} from './helpers.js';

// The CLI injects the extension's shared helpers; use them in direct tests
// of the exported scalar/repr helpers too.
usePython(pythonLib);

const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const ROOT = GLib.canonicalize_filename(GLib.build_filenamev([here, '..', '..']), null);
const CLI = GLib.build_filenamev([ROOT, 'cli', 'cli.js']);

function read(path) {
    const [ok, bytes] = GLib.file_get_contents(path);
    assert(ok, `could not read ${path}`);
    return new TextDecoder().decode(bytes);
}

function readJson(path) {
    return JSON.parse(read(path));
}

function exists(path) {
    return GLib.file_test(path, GLib.FileTest.EXISTS);
}

function remove(path) {
    const file = Gio.File.new_for_path(path);
    let type;
    try {
        type = file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    } catch (_error) {
        return;
    }
    if (type === Gio.FileType.DIRECTORY) {
        const children = file.enumerate_children(
            'standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        let info;
        while ((info = children.next_file(null)) !== null)
            remove(`${path}/${info.get_name()}`);
        children.close(null);
    }
    try {
        file.delete(null);
    } catch (_error) {
        // already gone
    }
}

const UNSET = [
    'WIDGETRY_CONFIG', 'WIDGETRY_CONFIG_DIR', 'WIDGETRY_EXTENSION_DIR',
    'WIDGETRY_TEST', 'DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS',
    'DBUS_SYSTEM_BUS_ADDRESS', 'AT_SPI_BUS_ADDRESS', 'XAUTHORITY',
];

function privateEnv() {
    const root = GLib.dir_make_tmp('widgetry-cli-test-XXXXXX');
    const paths = {
        root,
        home: `${root}/home`,
        config: `${root}/config`,
        data: `${root}/data`,
        cache: `${root}/cache`,
        state: `${root}/state`,
        runtime: `${root}/runtime`,
        dataDirs: `${root}/data-dirs`,
    };
    for (const directory of Object.values(paths))
        GLib.mkdir_with_parents(directory, 0o700);
    let env = GLib.get_environ();
    const values = {
        HOME: paths.home,
        XDG_CONFIG_HOME: paths.config,
        XDG_DATA_HOME: paths.data,
        XDG_CACHE_HOME: paths.cache,
        XDG_STATE_HOME: paths.state,
        XDG_RUNTIME_DIR: paths.runtime,
        XDG_DATA_DIRS: paths.dataDirs,
        WIDGETRY_NO_HOST_ACCESS: '1',
        WIDGETRY_WEATHER_OFFLINE: '1',
        LC_ALL: 'C.UTF-8',
        TZ: 'UTC',
    };
    for (const [name, value] of Object.entries(values))
        env = GLib.environ_setenv(env, name, value, true);
    for (const name of UNSET)
        env = GLib.environ_unsetenv(env, name);
    return {paths, env, configPath: `${paths.config}/widgetry/config.json`};
}

function withPrivateEnv(body) {
    return async () => {
        const priv = privateEnv();
        try {
            await body(priv);
        } finally {
            remove(priv.paths.root);
        }
    };
}

function spawnCli(priv, args, extraEnv = {}, entry = CLI) {
    let env = [...priv.env];
    for (const [name, value] of Object.entries(extraEnv)) {
        if (value === null)
            env = GLib.environ_unsetenv(env, name);
        else
            env = GLib.environ_setenv(env, name, value, true);
    }
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
    });
    launcher.set_environ(env);
    const child = launcher.spawnv(['gjs', '-m', entry, ...args]);
    const done = new Promise((resolve, reject) => {
        child.communicate_utf8_async(null, null, (self, result) => {
            try {
                const [, stdout, stderr] = self.communicate_utf8_finish(result);
                resolve({
                    code: self.get_exit_status(),
                    out: stdout ?? '',
                    err: stderr ?? '',
                });
            } catch (error) {
                reject(error);
            }
        });
    });
    return {child, done};
}

async function runCli(priv, args, extraEnv = {}, entry = CLI) {
    return spawnCli(priv, args, extraEnv, entry).done;
}

async function waitForFile(path, timeoutMs = 10000) {
    const deadline = GLib.get_monotonic_time() / 1000 + timeoutMs;
    while (!exists(path)) {
        if (GLib.get_monotonic_time() / 1000 > deadline)
            throw new Error(`timed out waiting for ${path}`);
        await sleep(5);
    }
}

// A loopback HTTP server for hermetic weather tests. Routes map a path to a
// JSON payload or a function of the raw query string.
function loopback(routes) {
    const server = new Soup.Server({});
    for (const [path, route] of Object.entries(routes)) {
        server.add_handler(path, (_server, message) => {
            const query = message.get_uri().get_query() ?? '';
            const payload = typeof route === 'function' ? route(query) : route;
            const body = new TextEncoder().encode(JSON.stringify(payload));
            message.set_status(Soup.Status.OK, null);
            message.set_response('application/json', Soup.MemoryUse.COPY, body);
        });
    }
    if (!server.listen_local(0, Soup.ServerListenOptions.IPV4_ONLY))
        throw new Error('could not start the loopback weather server');
    const uri = server.get_uris()[0];
    return {
        base: `http://127.0.0.1:${uri.get_port()}`,
        close() {
            server.disconnect();
        },
    };
}

const GEO_PLACES = {
    results: [{
        name: 'Testville', admin1: 'Test Region', country: 'Testland',
        latitude: 12.3456, longitude: -45.6789,
    }],
};

const FORECAST = {
    current: {
        temperature_2m: 12.4, apparent_temperature: 11.0, relative_humidity_2m: 55,
        weather_code: 3, is_day: 1, wind_speed_10m: 5.5, wind_direction_10m: 180,
        wind_gusts_10m: 9.0,
    },
    daily: {
        time: ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04'],
        weather_code: [3, 61, 0, 2],
        temperature_2m_max: [14.2, 10.0, 16.6, 12.0],
        temperature_2m_min: [4.4, 2.0, 6.0, 5.0],
    },
    hourly: {
        time: [], wind_speed_10m: [], wind_direction_10m: [], wind_gusts_10m: [],
    },
};

function weatherEnv(base) {
    return {
        WIDGETRY_TEST: '1',
        WIDGETRY_GEOCODING_URL: `${base}/geo`,
        WIDGETRY_FORECAST_URL: `${base}/forecast`,
        WIDGETRY_WEATHER_OFFLINE: null,
        // Soup's proxy resolver reads GSettings; a private XDG_DATA_DIRS
        // without the system schemas makes the child abort.
        XDG_DATA_DIRS: '/usr/share',
    };
}

function liveLock(path) {
    const pid = new Gio.Credentials().get_unix_pid();
    const boot = read('/proc/sys/kernel/random/boot_id').trim();
    const stat = read(`/proc/${pid}/stat`);
    GLib.file_set_contents(path, JSON.stringify({
        pid, boot_id: boot, start_time: startTime(stat), tool: 'test',
    }));
}

function seed(priv, config) {
    GLib.mkdir_with_parents(`${priv.paths.config}/widgetry`, 0o700);
    GLib.file_set_contents(priv.configPath, serialize(config));
}

// A minimal extension whose store wraps the real one, for fault-injection
// tests that must exercise the actual CLI subprocess and its exit/stdout.
function fakeExtension(priv, name, storeSource) {
    const dir = `${priv.paths.root}/${name}`;
    GLib.mkdir_with_parents(`${dir}/lib`, 0o700);
    const uri = path => Gio.File.new_for_path(path).get_uri();
    GLib.file_set_contents(`${dir}/lib/store.js`, storeSource);
    for (const module of ['config.js', 'python.js']) {
        GLib.file_set_contents(`${dir}/lib/${module}`,
            `export * from ${JSON.stringify(uri(`${ROOT}/gnome-extension/lib/${module}`))};\n`);
    }
    return dir;
}

function copyTree(source, destination) {
    const file = Gio.File.new_for_path(source);
    const type = file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    if (type === Gio.FileType.DIRECTORY) {
        GLib.mkdir_with_parents(destination, 0o700);
        const children = file.enumerate_children(
            'standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        let info;
        while ((info = children.next_file(null)) !== null) {
            const name = info.get_name();
            copyTree(`${source}/${name}`, `${destination}/${name}`);
        }
        children.close(null);
        return;
    }
    GLib.mkdir_with_parents(GLib.path_get_dirname(destination), 0o700);
    file.copy(Gio.File.new_for_path(destination), Gio.FileCopyFlags.NONE, null, null);
}

describe('cli argument parser', () => {
    it('parses global and local --json, --config and repeated --arg', () => {
        const global = parseArgs(['--json', '--config', '/tmp/x.json', 'list']);
        assertEqual([global.command, global.jsonGlobal, global.config], ['list', true, '/tmp/x.json']);
        const local = parseArgs(['list', '--json']);
        assertEqual([local.command, local.jsonLocal, jsonRequested(local)], ['list', true, true]);
        const add = parseArgs(['add', 'command', '--arg', 'printf', '--arg', 'hello']);
        assertEqual(add.arg, ['printf', 'hello']);
        assertEqual(add.type, 'command');
        assertEqual(parseArgs(['--version']).version, true);
    });

    it('defaults to the gui command when no command is given', () => {
        const bare = parseArgs([]);
        assertEqual(bare.command, 'gui');
        const globalOnly = parseArgs(['--json']);
        assertEqual(globalOnly.command, 'gui');
        assertEqual(jsonRequested(globalOnly), true);
        const explicit = parseArgs(['gui']);
        assertEqual(explicit.command, 'gui');
        assertThrowsSync(() => parseArgs(['gui', 'extra']),
            /unrecognized arguments: extra/);
    });

    it('rejects unknown options, missing values and missing positionals like argparse', async () => {
        await assertThrows(() => parseArgs(['add', 'clock', '--bogus']), /unrecognized arguments/);
        await assertThrows(() => parseArgs(['--config']), /expected one argument/);
        await assertThrows(() => parseArgs(['set', 'id']), /required: key, value/);
        await assertThrows(() => parseArgs(['add', 'bogus']), /invalid choice/);
        await assertThrows(() => parseArgs(['move', 'id', 'sideways']), /invalid choice/);
        await assertThrows(() => parseArgs(['frobnicate']), /invalid choice/);
        await assertThrows(() => parseArgs(['add', 'clock', 'extra']), /unrecognized arguments: extra/);
    });

    it('parses add integer options with Python int() grammar', () => {
        const NEL = String.fromCharCode(0x85);
        const FEFF = String.fromCharCode(0xfeff);
        const FS = String.fromCharCode(0x1c);
        const valid = [
            ['--monitor', '١٢', 'monitor', 12],
            ['--x', '1_0', 'x', 10],
            ['--y', `${NEL}12${NEL}`, 'y', 12],
            ['--width', '２５０', 'width', 250],
            ['--x', ' 12 ', 'x', 12],
        ];
        const failures = [];
        for (const [option, text, key, expected] of valid) {
            try {
                const parsed = parseArgs(['add', 'clock', option, text]);
                if (parsed[key] !== expected)
                    failures.push(`${option} ${JSON.stringify(text)}: expected ${expected}, got ${parsed[key]}`);
            } catch (error) {
                failures.push(`${option} ${JSON.stringify(text)}: expected ${expected}, threw ${error.message}`);
            }
        }
        // Python int() rejects U+FEFF, U+001C-U+001F, non-decimal literals
        // and repeated/leading/trailing underscores.
        for (const text of [`${FEFF}12${FEFF}`, `${FS}12${FS}`, '0x10', '1__0']) {
            try {
                parseArgs(['add', 'clock', '--x', text]);
                failures.push(`--x ${JSON.stringify(text)}: expected a usage error`);
            } catch (error) {
                if (!(error instanceof UsageError))
                    failures.push(`--x ${JSON.stringify(text)}: wrong error ${error}`);
            }
        }
        assertEqual(failures, []);
    });

    it('classifies negative numbers, dashes and spaced values like argparse', () => {
        const values = ['-', '-1', '-.5', '-١٢', '-1_0', '- 1', '-foo bar'];
        for (const value of values) {
            const parsed = parseArgs(['add', 'clock', '--title', value]);
            assertEqual(parsed.title, value);
        }
        for (const value of ['-.foo', '-.', '-..1']) {
            assertThrowsSync(() => parseArgs(['add', 'clock', '--title', value]),
                /expected one argument/);
        }
        const monitor = parseArgs(['add', 'clock', '--monitor', '-١٢']);
        assertEqual(monitor.monitor, -12);
        const set = parseArgs(['set', 'alpha', 'x', '-١٢']);
        assertEqual(set.value, '-١٢');
    });

    it('accepts -h/--help for every command without enabling other globals', () => {
        for (const command of COMMAND_NAMES) {
            for (const flag of ['-h', '--help', '-help', '-hfoo']) {
                const parsed = parseArgs([command, flag]);
                assertEqual([parsed.help, parsed.helpCommand], [true, command]);
            }
        }
        // argparse only gives subcommands -h; --config/--json/--version stay
        // global and are rejected after the command word.
        assertThrowsSync(() => parseArgs(['list', '--config', 'x']), /unrecognized arguments/);
        assertThrowsSync(() => parseArgs(['list', '--version']), /unrecognized arguments/);
        assertThrowsSync(() => parseArgs(['add', 'clock', '--json']), /unrecognized arguments/);
        assertThrowsSync(() => parseArgs(['list', '--help=x']), /ignored explicit argument/);
        assertThrowsSync(() => parseArgs(['--version=x']), /ignored explicit argument/);
    });
});

describe('cli scalar parsing', () => {
    it('parses booleans, integers, floats, optional numbers and strings', () => {
        assertEqual(parseScalar(true, 'yes'), true);
        assertEqual(parseScalar(true, 'off'), false);
        assertEqual(parseScalar(1, '42', 'int'), 42);
        assertEqual(parseScalar(1, '1_0', 'int'), 10);
        assertEqual(parseScalar(1.5, '2.5', 'float'), 2.5);
        assertEqual(parseScalar(1.5, '1_000', 'float'), 1000);
        assertEqual(parseScalar(1.5, '1.', 'float'), 1);
        assertEqual(parseScalar(1.5, '.5', 'float'), 0.5);
        assertEqual(parseScalar(1.5, '1.5e2', 'float'), 150);
        assertEqual(parseScalar(1.5, 'inf', 'float'), Infinity);
        assert(Number.isNaN(parseScalar(1.5, 'nan', 'float')));
        assertEqual(parseScalar(null, 'none'), null);
        assertEqual(parseScalar(null, ''), null);
        assertEqual(parseScalar(null, '59.9'), 59.9);
        assertEqual(parseScalar('old', 'new'), 'new');
    });

    it('rejects bad scalars with the Python messages', async () => {
        await assertThrows(() => parseScalar(true, 'perhaps'), /expected true or false, got 'perhaps'/);
        await assertThrows(() => parseScalar(1, '2.5', 'int'), /expected an integer, got '2.5'/);
        await assertThrows(() => parseScalar(1.5, 'abc', 'float'), /expected a number, got 'abc'/);
        await assertThrows(() => parseScalar(null, 'abc'), /expected a number or 'none', got 'abc'/);
        // Python rejects JavaScript's non-decimal numeric literals.
        await assertThrows(() => parseScalar(1, '0x10', 'int'), /expected an integer, got '0x10'/);
        await assertThrows(() => parseScalar(1.5, '0x10', 'float'), /expected a number, got '0x10'/);
        await assertThrows(() => parseScalar(1.5, '0b10', 'float'), /expected a number, got '0b10'/);
        await assertThrows(() => parseScalar(1, '1__0', 'int'), /expected an integer/);
    });

    it('matches Python Unicode digits and whitespace', () => {
        const NEL = String.fromCharCode(0x85);
        const FEFF = String.fromCharCode(0xfeff);
        const FS = String.fromCharCode(0x1c);
        // Every Nd block is accepted by int()/float(); Number() only knows
        // ASCII, so the shared helper maps them.
        assertEqual(parseScalar(1, '١٢', 'int'), 12);          // Arabic-Indic
        assertEqual(parseScalar(1, '１２', 'int'), 12);         // fullwidth
        assertEqual(parseScalar(1, '१२', 'int'), 12);          // Devanagari
        assertEqual(parseScalar(1, '١_٠', 'int'), 10);
        assertEqual(parseScalar(1.5, '١.٥', 'float'), 1.5);
        assertEqual(parseScalar(1.5, '１.５', 'float'), 1.5);
        // U+0085 (NEL) is Python whitespace; U+FEFF is not.
        assertEqual(parseScalar(1, `${NEL}1${NEL}`, 'int'), 1);
        assertEqual(parseScalar(1.5, `${NEL}1.5${NEL}`, 'float'), 1.5);
        assertEqual(parseScalar(null, `${NEL}59.9${NEL}`), 59.9);
        assertThrowsSync(() => parseScalar(1, `${FEFF}1`, 'int'), /expected an integer/);
        assertThrowsSync(() => parseScalar(1.5, `${FEFF}1.5`, 'float'), /expected a number/);
        // U+001C-U+001F are str.isspace() but not float()/int() whitespace.
        assertThrowsSync(() => parseScalar(1, `${FS}1`, 'int'), /expected an integer/);
        assertThrowsSync(() => parseScalar(1.5, `${FS}1.0`, 'float'), /expected a number/);
    });

    it('uses Python repr for control and format characters', () => {
        const NEL = String.fromCharCode(0x85);
        const FEFF = String.fromCharCode(0xfeff);
        assertEqual(pyRepr(`a${NEL}b`), "'a\\x85b'");
        assertEqual(pyRepr(FEFF), "'\\ufeff'");
        assertEqual(pyRepr(NEL), "'\\x85'");
    });
});

describe('cli prefix ids', () => {
    it('resolves exact ids first, then unique prefixes', () => {
        const config = defaultConfig();
        config.widgets = [
            {...config.widgets[0], id: 'alpha'},
            {...config.widgets[1], id: 'alpine'},
            {...config.widgets[2], id: 'beta'},
        ];
        assertEqual(resolveWidget(config, 'alpha').id, 'alpha');
        assertEqual(resolveWidget(config, 'beta').id, 'beta');
        assertEqual(resolveWidget(config, 'bet').id, 'beta');
        assertThrowsSync(() => resolveWidget(config, 'alp'), /ambiguous/);
        assertThrowsSync(() => resolveWidget(config, 'zzz'), /widget not found: zzz/);
    });
});

function assertThrowsSync(body, pattern) {
    let thrown = null;
    try {
        body();
    } catch (error) {
        thrown = error;
    }
    assert(thrown, 'expected an exception');
    assert(pattern.test(String(thrown)), `${thrown} does not match ${pattern}`);
}

describe('cli config commands', () => {
    it('adds, lists, sets, moves and removes widgets', withPrivateEnv(async priv => {
        let result = await runCli(priv, ['add', 'clock', '--title', 'Desk clock']);
        assertEqual(result.code, 0, result.err);
        const id = result.out.trim().split(/\s+/).pop();
        assertEqual(id.length, 12);
        assert(exists(priv.configPath), 'add did not write the config');

        result = await runCli(priv, ['list', '--json']);
        assertEqual(result.code, 0, result.err);
        let payload = JSON.parse(result.out);
        assertEqual(payload.widgets.length, 1);
        assertEqual(payload.widgets[0].title, 'Desk clock');

        result = await runCli(priv, ['set', id, 'option.show_seconds', 'true']);
        assertEqual(result.code, 0, result.err);
        assertEqual(readJson(priv.configPath).widgets[0].options.show_seconds, true);
        result = await runCli(priv, ['set', id, 'enabled', 'false']);
        assertEqual(result.code, 0, result.err);
        assertEqual(readJson(priv.configPath).widgets[0].enabled, false);
        result = await runCli(priv, ['set', id, 'refresh', '2.5']);
        assertEqual(result.code, 0, result.err);
        assertEqual(readJson(priv.configPath).widgets[0].refresh, 2.5);
        result = await runCli(priv, ['set', id, 'title', 'Renamed']);
        assertEqual(result.code, 0, result.err);
        assertEqual(readJson(priv.configPath).widgets[0].title, 'Renamed');

        result = await runCli(priv, ['add', 'cpu']);
        assertEqual(result.code, 0, result.err);
        result = await runCli(priv, ['move', id, 'down']);
        assertEqual(result.code, 0, result.err);
        payload = JSON.parse((await runCli(priv, ['list', '--json'])).out);
        assertEqual(payload.widgets.map(widget => widget.type), ['cpu', 'clock']);

        result = await runCli(priv, ['remove', id]);
        assertEqual(result.code, 0, result.err);
        assert(result.out.includes(`Removed Renamed (${id})`), result.out);
        assertEqual(JSON.parse((await runCli(priv, ['list', '--json'])).out).widgets.length, 1);
        result = await runCli(priv, ['validate']);
        assertEqual(result.code, 0, result.err);
        assert(result.out.includes('1 widget(s), schema 1'), result.out);
    }));

    it('adds command widgets with repeated --arg and rejects a missing argv', withPrivateEnv(async priv => {
        let result = await runCli(priv, ['add', 'command', '--arg', 'printf', '--arg', 'hello']);
        assertEqual(result.code, 0, result.err);
        assertEqual(readJson(priv.configPath).widgets[0].options.argv, ['printf', 'hello']);
        result = await runCli(priv, ['add', 'command']);
        assertEqual(result.code, 1);
        assert(result.err.includes('at least one --arg'), result.err);
    }));

    it('starts scripts from an empty layout, not the starter preset', withPrivateEnv(async priv => {
        let result = await runCli(priv, ['list']);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out.trim(), 'No widgets configured. Run: widgetry preset starter');
        assert(!exists(priv.configPath), 'list created a config file');
        result = await runCli(priv, ['validate']);
        assertEqual(result.code, 0, result.err);
        assert(result.out.includes('0 widget(s)'), result.out);
        result = await runCli(priv, ['add', 'clock']);
        assertEqual(result.code, 0, result.err);
        assertEqual(readJson(priv.configPath).widgets.length, 1);
        assert(!exists(`${priv.configPath}.lock`), 'a successful write left its lock behind');
    }));

    it('accepts Python integer spellings in add geometry options', withPrivateEnv(async priv => {
        const NEL = String.fromCharCode(0x85);
        const config = `${priv.paths.root}/numeric.json`;
        const result = await runCli(priv, [
            '--config', config, 'add', 'clock',
            '--monitor', '١٢', '--x', '1_0', '--y', `${NEL}12${NEL}`,
            '--width', '２５０',
        ]);
        assertEqual(result.code, 0, result.err);
        const widget = readJson(config).widgets[0];
        assertEqual([widget.monitor, widget.x, widget.y, widget.width], [12, 10, 12, 250]);
    }));

    it('treats dash-leading values as values, not options', withPrivateEnv(async priv => {
        const accepted = [
            ['-١٢', '-١٢'],
            ['- 1', '- 1'],
            ['-foo bar', '-foo bar'],
            ['-1_0', '-1_0'],
        ];
        for (const [index, [value, expected]] of accepted.entries()) {
            const config = `${priv.paths.root}/title-${index}.json`;
            const result = await runCli(priv, ['--config', config, 'add', 'clock', '--title', value]);
            assertEqual(result.code, 0, `${value}: ${result.err}`);
            assertEqual(readJson(config).widgets[0].title, expected);
        }
        for (const value of ['-.foo', '-.', '-..1']) {
            const config = `${priv.paths.root}/bad-${value.length}.json`;
            const result = await runCli(priv, ['--config', config, 'add', 'clock', '--title', value]);
            assertEqual(result.code, 2, `${value}: ${result.err}`);
            assert(!exists(config), `${value} created a config`);
        }
    }));

    it('parses a Unicode negative monitor as a value, then rejects its range', withPrivateEnv(async priv => {
        const config = `${priv.paths.root}/negative.json`;
        const result = await runCli(priv, [
            '--config', config, 'add', 'clock', '--monitor', '-١٢',
        ]);
        assertEqual(result.code, 1);
        assert(!exists(config), 'an invalid monitor created a config');
    }));

    it('parses a Unicode negative set value, then rejects its range', withPrivateEnv(async priv => {
        const config = defaultConfig();
        config.widgets = [{...config.widgets[0], id: 'alpha'}];
        const originalX = config.widgets[0].x;
        seed(priv, config);
        const result = await runCli(priv, ['set', 'alpha', 'x', '-١٢']);
        assertEqual(result.code, 1);
        assert(result.err.includes('between'), result.err);
        assertEqual(readJson(priv.configPath).widgets[0].x, originalX);
    }));

    it('rejects code points Python int() does not trim or accept', withPrivateEnv(async priv => {
        const FEFF = String.fromCharCode(0xfeff);
        const config = `${priv.paths.root}/numeric-invalid.json`;
        const result = await runCli(priv, [
            '--config', config, 'add', 'clock', '--x', `${FEFF}12${FEFF}`,
        ]);
        assertEqual(result.code, 2);
        assert(!exists(config), 'a rejected numeric option created a config');
    }));

    it('keeps prefs starter defaults while CLI stores start empty', withPrivateEnv(async priv => {
        const path = `${priv.paths.root}/direct/config.json`;
        const prefs = new ConfigStore({path});
        await prefs.load();
        assertEqual(prefs.config.widgets.length, defaultConfig().widgets.length);
        assertEqual(prefs.loadedFromDisk, false);

        const cli = new ConfigStore({path, useStarter: false});
        await cli.load();
        assertEqual(cli.config.widgets, []);
        assertEqual(cli.loadedFromDisk, false);
        const widget = {...defaultConfig().widgets[0], id: 'alpha'};
        assert(cli.apply(ops.addWidget(widget)), 'the empty CLI store rejected an add');
        await cli.flush({retry: false});
        assertEqual(cli.lastError, null);
        assertEqual(cli.loadedFromDisk, true);

        const reread = new ConfigStore({path, useStarter: false});
        await reread.load();
        assertEqual(reread.loadedFromDisk, true);
        assertEqual(reread.config.widgets.map(item => item.id), ['alpha']);
    }));

    it('reports bad fields, options and prefixes as errors', withPrivateEnv(async priv => {
        seed(priv, defaultConfig());
        const id = readJson(priv.configPath).widgets[0].id;
        let result = await runCli(priv, ['set', id, 'sparkline', 'yes']);
        assertEqual(result.code, 1);
        assert(result.err.includes('settable fields'), result.err);
        result = await runCli(priv, ['set', id, 'enabled', 'perhaps']);
        assertEqual(result.code, 1);
        assert(result.err.includes('true or false'), result.err);
        const NEL = String.fromCharCode(0x85);
        const FEFF = String.fromCharCode(0xfeff);
        result = await runCli(priv, ['set', id, 'enabled', NEL]);
        assertEqual(result.code, 1);
        assert(result.err.includes("got '\\x85'"), result.err);
        result = await runCli(priv, ['set', id, 'enabled', FEFF]);
        assertEqual(result.code, 1);
        assert(result.err.includes("got '\\ufeff'"), result.err);
        result = await runCli(priv, ['set', id, 'option.nope', '1']);
        assertEqual(result.code, 1);
        assert(result.err.includes('unknown option'), result.err);
        result = await runCli(priv, ['set', id, 'option.time_format', 'bogus']);
        assertEqual(result.code, 1);
        assert(result.err.includes('time_format'), result.err);
        result = await runCli(priv, ['set', id.slice(0, 4), 'title', 'X']);
        assertEqual(result.code, 1);
        assert(result.err.includes('ambiguous'), result.err);
        result = await runCli(priv, ['remove', 'missing']);
        assertEqual(result.code, 1);
        assert(result.err.includes('widget not found'), result.err);
    }));

    it('never replaces a malformed config', withPrivateEnv(async priv => {
        GLib.mkdir_with_parents(`${priv.paths.config}/widgetry`, 0o700);
        GLib.file_set_contents(priv.configPath, 'not json');
        let result = await runCli(priv, ['add', 'clock']);
        assertEqual(result.code, 1);
        assert(result.err.includes('read-only'), result.err);
        assertEqual(read(priv.configPath), 'not json');
        result = await runCli(priv, ['list']);
        assertEqual(result.code, 1);
        result = await runCli(priv, ['validate']);
        assertEqual(result.code, 1);
        assertEqual(read(priv.configPath), 'not json');
    }));

    it('reads valid configs from read-only files and folders', withPrivateEnv(async priv => {
        seed(priv, defaultConfig());
        const directory = `${priv.paths.config}/widgetry`;
        const id = readJson(priv.configPath).widgets[0].id;
        GLib.chmod(priv.configPath, 0o444);
        try {
            let result = await runCli(priv, ['list']);
            assertEqual(result.code, 0, result.err);
            assert(result.out.includes(id), result.out);
            result = await runCli(priv, ['validate']);
            assertEqual(result.code, 0, result.err);
            assert(result.out.includes('3 widget(s)'), result.out);
            // Writes still fail on a read-only file.
            result = await runCli(priv, ['set', id, 'title', 'X']);
            assertEqual(result.code, 1);
            assert(result.err.includes('read-only'), result.err);
        } finally {
            GLib.chmod(priv.configPath, 0o644);
        }

        GLib.chmod(directory, 0o555);
        try {
            let result = await runCli(priv, ['list']);
            assertEqual(result.code, 0, result.err);
            result = await runCli(priv, ['validate']);
            assertEqual(result.code, 0, result.err);
            result = await runCli(priv, ['add', 'clock']);
            assertEqual(result.code, 1);
            assert(result.err.includes('read-only'), result.err);
        } finally {
            GLib.chmod(directory, 0o755);
        }
    }));

    it('reads a missing config in a read-only config directory', withPrivateEnv(async priv => {
        const directory = `${priv.paths.config}/widgetry`;
        GLib.mkdir_with_parents(directory, 0o700);
        GLib.chmod(directory, 0o555);
        try {
            let result = await runCli(priv, ['list']);
            assertEqual(result.code, 0, result.err);
            assertEqual(result.out.trim(), 'No widgets configured. Run: widgetry preset starter');
            result = await runCli(priv, ['validate']);
            assertEqual(result.code, 0, result.err);
            assert(result.out.includes('0 widget(s)'), result.out);
        } finally {
            GLib.chmod(directory, 0o755);
        }
    }));

    it('requires --replace for a preset only when the file existed with widgets', withPrivateEnv(async priv => {
        let result = await runCli(priv, ['preset', 'minimal']);
        assertEqual(result.code, 0, result.err);
        assertEqual(readJson(priv.configPath).widgets.length, 1);

        result = await runCli(priv, ['preset', 'system']);
        assertEqual(result.code, 1);
        assert(result.err.includes('--replace'), result.err);
        assertEqual(readJson(priv.configPath).widgets.length, 1);
        result = await runCli(priv, ['preset', 'system', '--replace']);
        assertEqual(result.code, 0, result.err);
        assertEqual(readJson(priv.configPath).widgets.length, 7);
        assert(result.out.includes('Applied the system preset (7 widgets)'), result.out);

        // An existing but empty file is not a layout worth protecting.
        seed(priv, emptyConfig());
        result = await runCli(priv, ['preset', 'minimal']);
        assertEqual(result.code, 0, result.err);
        assertEqual(readJson(priv.configPath).widgets.length, 1);
    }));

    it('waits for a live lock, exits 75, then succeeds when it is gone', withPrivateEnv(async priv => {
        seed(priv, defaultConfig());
        const id = readJson(priv.configPath).widgets[0].id;
        liveLock(`${priv.configPath}.lock`);
        const started = GLib.get_monotonic_time() / 1000;
        let result = await runCli(priv, ['set', id, 'title', 'X']);
        const elapsed = GLib.get_monotonic_time() / 1000 - started;
        assertEqual(result.code, 75, result.err);
        assert(result.err.includes('busy'), result.err);
        assert(elapsed >= 1800, `returned after only ${elapsed} ms`);
        GLib.unlink(`${priv.configPath}.lock`);
        result = await runCli(priv, ['set', id, 'title', 'X']);
        assertEqual(result.code, 0, result.err);
        assertEqual(readJson(priv.configPath).widgets[0].title, 'X');
        assert(!exists(`${priv.configPath}.lock`), 'a successful write left its lock behind');
    }));

    it('honours WIDGETRY_CONFIG unconditionally and names the desktop path', withPrivateEnv(async priv => {
        const custom = `${priv.paths.root}/custom/config.json`;
        let result = await runCli(priv, ['path'], {WIDGETRY_CONFIG: custom});
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out.trim(), custom);
        assert(result.err.includes(`the desktop reads ${priv.configPath}`), result.err);

        result = await runCli(priv, ['add', 'clock'], {WIDGETRY_CONFIG: custom});
        assertEqual(result.code, 0, result.err);
        assert(exists(custom), 'WIDGETRY_CONFIG was not honoured');
        assert(!exists(priv.configPath), 'the desktop default was written instead');

        result = await runCli(priv, ['path'], {WIDGETRY_CONFIG_DIR: `${priv.paths.root}/other`});
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out.trim(), `${priv.paths.root}/other/config.json`);
        assert(result.err.includes('the desktop reads'), result.err);

        // --config wins over the environment, and a path equal to the
        // desktop default needs no warning.
        result = await runCli(priv, ['--config', custom, 'path'], {WIDGETRY_CONFIG: `${priv.paths.root}/ignored`});
        assertEqual(result.out.trim(), custom);
        result = await runCli(priv, ['path'], {WIDGETRY_CONFIG: priv.configPath});
        assertEqual(result.err.includes('the desktop reads'), false);

        // Python's `path` uses `args.config or config_path()`; an empty
        // --config falls back to the desktop path and needs no notice.
        result = await runCli(priv, ['--config', '', 'path']);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out.trim(), priv.configPath);
        assertEqual(result.err.includes('the desktop reads'), false);
        // Config-consuming commands keep the raw empty path and fail, as
        // Python's ConfigStore('') does.
        result = await runCli(priv, ['--config', '', 'list']);
        assertEqual(result.code, 1);
    }));

    it('keeps the desktop path notice off JSON stdout', withPrivateEnv(async priv => {
        const custom = `${priv.paths.root}/json/custom.json`;
        const result = await runCli(priv, ['list', '--json'], {WIDGETRY_CONFIG: custom});
        assertEqual(result.code, 0, result.err);
        assertEqual(result.err.trim(), `the desktop reads ${priv.configPath}`);
        const payload = JSON.parse(result.out);
        assertEqual(payload.widgets, []);
        assert(!result.out.includes('the desktop reads'), result.out);
    }));

    it('runs --version and path without any extension', withPrivateEnv(async priv => {
        const empty = `${priv.paths.root}/empty-extension`;
        GLib.mkdir_with_parents(empty, 0o700);
        let result = await runCli(priv, ['--version'], {WIDGETRY_EXTENSION_DIR: empty});
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out.trim(), 'Widgetry 0.9.0');
        result = await runCli(priv, ['path'], {WIDGETRY_EXTENSION_DIR: empty});
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out.trim(), priv.configPath);
    }));

    it('reads VERSION from a checkout and from installed layouts', withPrivateEnv(async priv => {
        const version = read(`${ROOT}/VERSION`).trim();
        let result = await runCli(priv, ['--version']);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out.trim(), `Widgetry ${version}`);

        // install root: <prefix>/cli/cli.js and <prefix>/VERSION
        const prefix = `${priv.paths.root}/installed`;
        copyTree(`${ROOT}/cli`, `${prefix}/cli`);
        GLib.file_set_contents(`${prefix}/VERSION`, `${version}\n`);
        result = await runCli(priv, ['--version'], {}, `${prefix}/cli/cli.js`);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out.trim(), `Widgetry ${version}`);

        // flat layout: cli.js and VERSION in the same directory
        const flat = `${priv.paths.root}/flat`;
        copyTree(`${ROOT}/cli`, flat);
        GLib.file_set_contents(`${flat}/VERSION`, `${version}\n`);
        result = await runCli(priv, ['--version'], {}, `${flat}/cli.js`);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out.trim(), `Widgetry ${version}`);
    }));

    it('prefers the closest non-empty VERSION file', withPrivateEnv(async priv => {
        const prefix = `${priv.paths.root}/version-order`;
        copyTree(`${ROOT}/cli`, `${prefix}/cli`);
        GLib.file_set_contents(`${prefix}/VERSION`, '9.9.9\n');
        GLib.file_set_contents(`${prefix}/cli/VERSION`, '1.2.3\n');
        let result = await runCli(priv, ['--version'], {}, `${prefix}/cli/cli.js`);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out.trim(), 'Widgetry 1.2.3');

        // Empty files are not a version source; discovery continues outward.
        GLib.file_set_contents(`${prefix}/cli/VERSION`, '\n');
        result = await runCli(priv, ['--version'], {}, `${prefix}/cli/cli.js`);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out.trim(), 'Widgetry 9.9.9');
    }));

    it('exits 2 with a clear message on LIB_API mismatch or a missing extension', withPrivateEnv(async priv => {
        const fake = `${priv.paths.root}/fake-extension`;
        GLib.mkdir_with_parents(`${fake}/lib`, 0o700);
        GLib.file_set_contents(`${fake}/lib/store.js`, 'export const LIB_API = 2;\n');
        let result = await runCli(priv, ['list'], {WIDGETRY_EXTENSION_DIR: fake});
        assertEqual(result.code, 2);
        assert(result.err.includes('LIB_API 2'), result.err);
        assert(result.err.includes('requires LIB_API 1'), result.err);

        const empty = `${priv.paths.root}/empty-extension`;
        GLib.mkdir_with_parents(empty, 0o700);
        result = await runCli(priv, ['list'], {WIDGETRY_EXTENSION_DIR: empty});
        assertEqual(result.code, 2);
        assert(result.err.includes('could not find'), result.err);
    }));

    it('uses exit 2 for usage errors', withPrivateEnv(async priv => {
        let result = await runCli(priv, ['add', 'clock', '--bogus']);
        assertEqual(result.code, 2);
        assert(result.err.includes('unrecognized arguments'), result.err);
        result = await runCli(priv, ['set', 'only-id']);
        assertEqual(result.code, 2);
        assert(result.err.includes('required'), result.err);
        result = await runCli(priv, ['--help']);
        assertEqual(result.code, 0);
        assert(result.out.includes('Friendly desktop widgets'), result.out);
    }));

    it('prints subcommand help and exits 0 for every command', withPrivateEnv(async priv => {
        for (const command of COMMAND_NAMES) {
            const result = await runCli(priv, [command, '--help']);
            assertEqual(result.code, 0, `${command}: ${result.err}`);
            assert(result.out.startsWith(`usage: widgetry ${command}`), result.out);
        }
        const short = await runCli(priv, ['set', 'some-id', '-h']);
        assertEqual(short.code, 0, short.err);
        assert(short.out.startsWith('usage: widgetry set'), short.out);
        // argparse treats -help and -hfoo as the -h action too.
        for (const flag of ['-help', '-hfoo']) {
            const attached = await runCli(priv, ['list', flag]);
            assertEqual(attached.code, 0, attached.err);
            assert(attached.out.startsWith('usage: widgetry list'), attached.out);
        }
    }));
});

describe('cli write durability', () => {
    function context(priv, store, args) {
        return {
            args,
            path: priv.configPath,
            extensionDir: `${ROOT}/gnome-extension`,
            config: configLib,
            store,
        };
    }

    it('exits 1 without a success line when the CLI drops a write', withPrivateEnv(async priv => {
        const config = defaultConfig();
        config.widgets = [{...config.widgets[0], id: 'alpha', title: 'Original'}];
        seed(priv, config);
        const realStore = Gio.File.new_for_path(`${ROOT}/gnome-extension/lib/store.js`).get_uri();
        const fake = fakeExtension(priv, 'dropping-extension', `
import * as real from ${JSON.stringify(realStore)};
export const LIB_API = real.LIB_API;
export const ConfigBusy = real.ConfigBusy;
let calls = 0;
export const ops = {...real.ops, setField: (id, key, value) => config => {
    calls++;
    if (calls > 1)
        return false;
    const widget = config.widgets.find(item => item.id === id);
    if (!widget)
        return false;
    widget[key] = value;
    return true;
}};
export class ConfigStore extends real.ConfigStore {}
`);
        const result = await runCli(priv, ['set', 'alpha', 'title', 'X'],
            {WIDGETRY_EXTENSION_DIR: fake});
        assertEqual(result.code, 1);
        assertEqual(result.out, '');
        assert(result.err.includes('removed widgets'), result.err);
        assertEqual(readJson(priv.configPath).widgets[0].title, 'Original');
    }));

    it('exits 1 without a success line when a concurrent writer keeps changing the file', withPrivateEnv(async priv => {
        const config = defaultConfig();
        config.widgets = [{...config.widgets[0], id: 'alpha', title: 'Original'}];
        seed(priv, config);
        const realStore = Gio.File.new_for_path(`${ROOT}/gnome-extension/lib/store.js`).get_uri();
        const fake = fakeExtension(priv, 'changing-extension', `
import GLib from 'gi://GLib';
import * as real from ${JSON.stringify(realStore)};
export const LIB_API = real.LIB_API;
export const ConfigBusy = real.ConfigBusy;
export const ops = real.ops;
let counter = 0;
export class ConfigStore extends real.ConfigStore {
    constructor(options) {
        super({...options, hooks: {beforeWrite(store) {
            const [ok, bytes] = GLib.file_get_contents(store.path);
            if (!ok)
                return;
            const config = JSON.parse(new TextDecoder().decode(bytes));
            if (config.widgets[0])
                config.widgets[0].title = 'external ' + counter++;
            GLib.file_set_contents(store.path, JSON.stringify(config, null, 2) + '\\n');
        }}});
    }
}
`);
        const result = await runCli(priv, ['set', 'alpha', 'title', 'X'],
            {WIDGETRY_EXTENSION_DIR: fake});
        assertEqual(result.code, 1);
        assertEqual(result.out, '');
        assert(result.err.includes('kept changing'), result.err);
        assert(readJson(priv.configPath).widgets[0].title.startsWith('external '), 'the edit reached disk');
    }));

    it('does not report success when a replayed operation is dropped', withPrivateEnv(async priv => {
        const config = defaultConfig();
        const original = config.widgets[0].title;
        config.widgets = [{...config.widgets[0], id: 'alpha'}];
        seed(priv, config);
        let calls = 0;
        const droppingOps = {
            ...ops,
            setField: (id, key, value) => cfg => {
                calls++;
                // The preview succeeds; the replay (after an external
                // removal) finds no widget and drops the edit.
                if (calls > 1)
                    return false;
                const widget = cfg.widgets.find(item => item.id === id);
                if (!widget)
                    return false;
                widget[key] = value;
                return true;
            },
        };
        const ctx = context(priv, {ConfigStore, ops: droppingOps},
            {id: 'alpha', key: 'title', value: 'X'});
        const error = await assertThrows(() => runCommand('set', ctx), /not saved/);
        assert(error.message.includes('removed widgets'), error.message);
        assertEqual(readJson(priv.configPath).widgets[0].title, original);
    }));

    it('does not report success while a concurrent writer keeps changing the file', withPrivateEnv(async priv => {
        const config = defaultConfig();
        config.widgets = [{...config.widgets[0], id: 'alpha'}];
        seed(priv, config);
        let counter = 0;
        class ChangingStore extends ConfigStore {
            constructor(options) {
                super({
                    ...options,
                    hooks: {
                        beforeWrite(store) {
                            const external = defaultConfig();
                            external.widgets = [{
                                ...external.widgets[0],
                                id: 'alpha',
                                title: `external ${counter} ${'x'.repeat(counter * 8)}`,
                            }];
                            GLib.file_set_contents(store.path, serialize(external));
                            counter++;
                        },
                    },
                });
                ChangingStore.last = this;
            }
        }
        const ctx = context(priv, {ConfigStore: ChangingStore, ops},
            {id: 'alpha', key: 'title', value: 'X'});
        await assertThrows(() => runCommand('set', ctx), /kept changing/);
        // Stop the retry the store scheduled; the CLI has already exited.
        ChangingStore.last._destroyed = true;
        const onDisk = readJson(priv.configPath);
        assert(onDisk.widgets.every(widget => widget.title !== 'X'), JSON.stringify(onDisk));
    }));
});

describe('cli snapshot', () => {
    const sampled = {
        cpu: {percent: 12.5, cores: 4, load: [0.5, 0.25, 0.1]},
        memory: {total: 1000, available: 400, used: 600, percent: 60},
        network: {
            received: 10, transmitted: 20,
            received_per_second: 1.5, transmitted_per_second: 2.5,
        },
        battery: {name: 'BAT0', percent: 77, status: 'Charging', charging: true, full: false},
        temperature: {
            sensor: 'x86_pkg_temp', celsius: 61.5,
            all: {x86_pkg_temp: 61.5, acpitz: 45},
        },
        uptime: 3661.9,
        cores: [1.5, 2.5],
        disk_io: {read_per_second: 1, write_per_second: 2, busy: 0.5, disks: 1},
        system: {hostname: 'host', os: 'Test OS', kernel: '6.0'},
    };

    function fakeStats() {
        const state = {samples: 0, destroyed: false};
        return {
            state,
            StatsProvider: class {
                async sample() {
                    state.samples++;
                    return sampled;
                }
                destroy() {
                    state.destroyed = true;
                }
            },
            needsFor: types => new Set(types),
            queryDisk: async path => ({path, total: 100, used: 40, free: 60, percent: 40}),
            formatFixed: statsLib.formatFixed,
            formatBytes: statsLib.formatBytes,
            formatRate: statsLib.formatRate,
            formatDuration: statsLib.formatDuration,
        };
    }

    it('builds the Python-shaped payload from two samples', async () => {
        const stats = fakeStats();
        const waits = [];
        const payload = await buildSnapshot(stats, {
            interval: 0.05, wait: async seconds => waits.push(seconds),
        });
        assertEqual(stats.state.samples, 2);
        assertEqual(stats.state.destroyed, true);
        assertEqual(waits, [0.05]);
        assertEqual(Object.keys(payload), [
            'timestamp', 'cpu', 'memory', 'disk', 'network', 'battery',
            'temperature', 'uptime', 'cores', 'disk_io', 'system',
        ]);
        assertEqual(payload.disk, {path: '/', total: 100, used: 40, free: 60, percent: 40});
        assertEqual(payload.temperature, sampled.temperature);
        assertEqual(payload.disk_io, sampled.disk_io);
        assertEqual(payload.system, sampled.system);
        assert(typeof payload.timestamp === 'number');
    });

    it('requests every snapshot field and the detailed temperature map', async () => {
    const calls = [];
    const stats = {
        StatsProvider: class {
            constructor(options) {
                calls.push(['construct', options]);
            }
            async sample(needs) {
                calls.push(['sample', [...needs].sort()]);
                return sampled;
            }
            destroy() {
                calls.push(['destroy']);
            }
        },
        needsFor: statsLib.needsFor,
        queryDisk: async path => {
            calls.push(['disk', path]);
            return {path, total: 1, used: 0, free: 1, percent: 0};
        },
        formatFixed: statsLib.formatFixed,
        formatBytes: statsLib.formatBytes,
        formatRate: statsLib.formatRate,
        formatDuration: statsLib.formatDuration,
    };
    const payload = await buildSnapshot(stats, {
        interval: 0.05, wait: async () => {},
    });
    const needs = [...statsLib.needsFor([
        'cpu', 'memory', 'network', 'battery', 'temperature', 'uptime', 'system',
        'cores', 'disk_io',
    ])].sort();
    assertEqual(calls, [
        ['construct', {temperatureDetails: true}],
        ['sample', needs],
        ['sample', needs],
        ['disk', '/'],
        ['destroy'],
    ]);
    assertEqual(payload.temperature, sampled.temperature);
});

it('ports snapshot_text() and Python-style compact JSON', () => {
        const payload = {
            ...sampled,
            timestamp: 1,
            disk: {path: '/', total: 100, used: 40, free: 60, percent: 40},
        };
        assertEqual(snapshotText(payload, statsLib).split('\n'), [
            'CPU: 12.5% (load 0.50, 4 cores)',
            'Memory: 60.0% (600 B / 1.0 KB)',
            'Disk /: 40.0% (60 B free)',
            'Network: down 1 B/s, up 2 B/s',
            'Uptime: 1h 1m',
            'Battery: 77% (Charging)',
            'Temperature: 61.5°C (x86_pkg_temp)',
        ]);
        assertEqual(pythonJson({a: 1, b: [true, null, 'x']}),
            '{"a": 1, "b": [true, null, "x"]}');
    });

    it('encodes every snapshot section with Python float spelling', () => {
        const fixture = {
            timestamp: 123.0,
            cpu: {percent: 5.0, cores: 4, load: [0.0, 12.5, 1.0]},
            memory: {total: 1000, available: 400, used: 600, percent: 60.0},
            disk: {path: '/', total: 100, used: 40, free: 60, percent: 40.0},
            network: {
                received: 10, transmitted: 20,
                received_per_second: 0.0, transmitted_per_second: 12.5,
            },
            battery: {
                name: 'BAT0', percent: 77, status: 'Charging',
                charging: true, full: false,
            },
            temperature: {
                sensor: 'x86_pkg_temp', celsius: 50.0,
                all: {acpitz: 40.0, x86_pkg_temp: 50.0},
            },
            uptime: 100.0,
            cores: [0.0, 12.5],
            disk_io: {
                read_per_second: 0.0, write_per_second: 1.0, busy: 0.5, disks: 1,
            },
            system: {hostname: 'host', os: 'Test OS', kernel: '6.0'},
        };
        const expected = {
            timestamp: '123.0',
            cpu: '{"percent": 5.0, "cores": 4, "load": [0.0, 12.5, 1.0]}',
            memory: '{"total": 1000, "available": 400, "used": 600, "percent": 60.0}',
            disk: '{"path": "/", "total": 100, "used": 40, "free": 60, "percent": 40.0}',
            network: '{"received": 10, "transmitted": 20, ' +
                '"received_per_second": 0.0, "transmitted_per_second": 12.5}',
            battery: '{"name": "BAT0", "percent": 77, "status": "Charging", ' +
                '"charging": true, "full": false}',
            temperature: '{"sensor": "x86_pkg_temp", "celsius": 50.0, ' +
                '"all": {"acpitz": 40.0, "x86_pkg_temp": 50.0}}',
            uptime: '100.0',
            cores: '[0.0, 12.5]',
            disk_io: '{"read_per_second": 0.0, "write_per_second": 1.0, ' +
                '"busy": 0.5, "disks": 1}',
            system: '{"hostname": "host", "os": "Test OS", "kernel": "6.0"}',
        };
        for (const [type, text] of Object.entries(expected)) {
            assertEqual(pythonJson(fixture[type], SNAPSHOT_SCHEMA[type]), text, type);
        }
        assertEqual(pythonJson(null, SNAPSHOT_SCHEMA.battery), 'null');
        assertEqual(pythonJson(null, SNAPSHOT_SCHEMA.temperature), 'null');
    });

    it('keeps non-ASCII text like ensure_ascii=False', () => {
    assertEqual(
        pythonJson({hostname: 'café', os: '東京', kernel: '6.0'}, SNAPSHOT_SCHEMA.system),
        '{"hostname": "café", "os": "東京", "kernel": "6.0"}');
});

it('matches Python float repr thresholds', () => {
        const cases = [
            [0, '0.0'], [-0, '-0.0'], [5, '5.0'], [100.5, '100.5'],
            [0.0001, '0.0001'], [0.00001, '1e-05'], [1.5e-5, '1.5e-05'],
            [1e-7, '1e-07'], [1.5e-7, '1.5e-07'], [1e15, '1000000000000000.0'],
            [1e16, '1e+16'], [1.2e20, '1.2e+20'], [1e21, '1e+21'],
            [1.2345678901234567, '1.2345678901234567'],
        ];
        for (const [value, expected] of cases)
            assertEqual(pythonFloat(value), expected, String(value));
    });

    it('parses snapshot types, interval and local --json', () => {
        const parsed = parseArgs(['snapshot', '--interval', '0.05', '--json', 'cpu', 'memory']);
        assertEqual([parsed.command, parsed.interval, parsed.jsonLocal], ['snapshot', 0.05, true]);
        assertEqual(parsed.types, ['cpu', 'memory']);
        assertEqual(parseArgs(['snapshot']).types, []);
        assertThrowsSync(() => parseArgs(['snapshot', 'bogus']), /invalid choice/);
        assertThrowsSync(() => parseArgs(['snapshot', '--interval']), /expected one argument/);
    });

    it('emits every live section and filters selected types', withPrivateEnv(async priv => {
        const all = await runCli(priv, ['snapshot', '--json', '--interval', '0.05']);
        assertEqual(all.code, 0, all.err);
        const payload = JSON.parse(all.out);
        for (const key of [
            'timestamp', 'cpu', 'memory', 'disk', 'network', 'battery',
            'temperature', 'uptime', 'cores', 'disk_io', 'system',
        ])
            assert(Object.hasOwn(payload, key), `missing ${key}`);
        assert(payload.memory.total > 0);
        assertEqual(payload.disk.path, '/');
        assert(Array.isArray(payload.cores));
        assert(Array.isArray(payload.cpu.load));
        if (payload.temperature)
            assert(Object.hasOwn(payload.temperature, 'all'), 'temperature has the Python all map');

        const selected = await runCli(priv,
            ['snapshot', '--json', '--interval', '0.05', 'cpu', 'memory']);
        assertEqual(selected.code, 0, selected.err);
        assertEqual(Object.keys(JSON.parse(selected.out)).sort(), ['cpu', 'memory']);

        const human = await runCli(priv, ['snapshot', '--interval', '0.05']);
        assertEqual(human.code, 0, human.err);
        assert(human.out.startsWith('CPU: '), human.out);
        for (const label of ['Memory: ', 'Disk /: ', 'Network: down ', 'Uptime: '])
            assert(human.out.includes(label), human.out);
    }));

    it('rejects out-of-range intervals like the Python CLI', withPrivateEnv(async priv => {
        for (const interval of ['0.01', '31', 'nan']) {
            const result = await runCli(priv, ['snapshot', '--interval', interval]);
            assertEqual(result.code, 1);
            assertEqual(result.err,
                'widgetry: snapshot interval must be between 0.05 and 30 seconds\n');
        }
        const bad = await runCli(priv, ['snapshot', 'bogus']);
        assertEqual(bad.code, 2);
    }));
});

describe('cli weather', () => {
    it('parses weather search/show and approve', () => {
        const search = parseArgs(['weather', 'search', 'Testville', '--json']);
        assertEqual([search.command, search.weatherCommand, search.query, search.jsonLocal],
            ['weather', 'search', 'Testville', true]);
        const show = parseArgs(['weather', 'show', 'weather1']);
        assertEqual([show.command, show.weatherCommand, show.id], ['weather', 'show', 'weather1']);
        assertEqual(parseArgs(['approve', 'cmd1']).id, 'cmd1');
        assertThrowsSync(() => parseArgs(['weather']), /required: ACTION/);
        assertThrowsSync(() => parseArgs(['weather', 'frobnicate']), /invalid choice/);
        assertThrowsSync(() => parseArgs(['weather', 'search']), /required: query/);
        assertThrowsSync(() => parseArgs(['weather', 'show']), /required: id/);
        assertThrowsSync(() => parseArgs(['approve']), /required: id/);
    });

    it('searches with the injected geocoding URL', withPrivateEnv(async priv => {
        const server = loopback({'/geo': GEO_PLACES});
        try {
            const env = weatherEnv(server.base);
            const human = await runCli(priv, ['weather', 'search', 'Testville'], env);
            assertEqual(human.code, 0, human.err);
            assertEqual(human.out, '12.3456\t-45.6789\tTestville, Test Region, Testland\n');
            const json = await runCli(priv, ['weather', 'search', 'Testville', '--json'], env);
            assertEqual(json.code, 0, json.err);
            assertEqual(JSON.parse(json.out), [{
                name: 'Testville', region: 'Test Region, Testland',
                label: 'Testville, Test Region, Testland',
                latitude: 12.3456, longitude: -45.6789,
            }]);
        } finally {
            server.close();
        }
    }));

    it('adds a weather widget from the first city result', withPrivateEnv(async priv => {
        const server = loopback({'/geo': GEO_PLACES});
        try {
            const result = await runCli(priv,
                ['add', 'weather', '--city', 'Testville'], weatherEnv(server.base));
            assertEqual(result.code, 0, result.err);
            assert(result.out.startsWith('Using Testville, Test Region, Testland\n'), result.out);
            const widget = readJson(priv.configPath).widgets[0];
            assertEqual(widget.type, 'weather');
            assertEqual(widget.options.location, 'Testville');
            assertEqual(widget.options.latitude, 12.3456);
            assertEqual(widget.options.longitude, -45.6789);
        } finally {
            server.close();
        }
    }));

    it('looks up --city before creating the config lock', withPrivateEnv(async priv => {
    seed(priv, emptyConfig());
    const seen = [];
    const server = loopback({
        '/geo': () => {
            seen.push(exists(`${priv.configPath}.lock`));
            return GEO_PLACES;
        },
    });
    try {
        const result = await runCli(priv,
            ['add', 'weather', '--city', 'Testville'], weatherEnv(server.base));
        assertEqual(result.code, 0, result.err);
        assertEqual(seen, [false]); // the lock did not exist during the lookup
        const widget = readJson(priv.configPath).widgets
            .find(item => item.type === 'weather');
        assert(widget, 'the weather widget was added after the lookup');
        assertEqual(widget.options.location, 'Testville');
    } finally {
        server.close();
    }
}));

it('does not load or lock the store when the city lookup fails', withPrivateEnv(async priv => {
    const server = loopback({'/geo': {results: []}});
    try {
        const result = await runCli(priv,
            ['add', 'weather', '--city', 'Nowhere'], weatherEnv(server.base));
        assertEqual(result.code, 1);
        assertEqual(result.err, "widgetry: no place called 'Nowhere' was found\n");
        assert(!exists(priv.configPath), 'a failed lookup created a config');
        assert(!exists(`${priv.configPath}.lock`), 'a failed lookup left a lock');
    } finally {
        server.close();
    }
}));

it('shows weather through WeatherService.current and reuses the cache', withPrivateEnv(async priv => {
        const config = emptyConfig();
        config.widgets = [configLib.newWidget('weather', {
            id: 'weather1',
            options: {
                ...configLib.WIDGET_DEFAULTS.weather.options,
                location: 'Testville', latitude: 12.3456, longitude: -45.6789,
                units: 'celsius',
            },
        })];
        seed(priv, config);
        const server = loopback({'/forecast': FORECAST});
        const env = weatherEnv(server.base);
        const expected =
            'Testville: 12°C, Overcast\n' +
            '  2026-01-02: Light rain, 10°C / 2°C\n' +
            '  2026-01-03: Clear, 17°C / 6°C\n' +
            '  2026-01-04: Partly cloudy, 12°C / 5°C\n';
        const first = await runCli(priv, ['weather', 'show', 'weather1'], env);
        assertEqual(first.code, 0, first.err);
        assertEqual(first.out, expected);
        const cache = `${priv.paths.cache}/widgetry/weather/12.346_m45.679_celsius.json`;
        assert(exists(cache), 'the CLI wrote the shared weather cache');
        server.close();
        // Fresh cache: no request is made even though the endpoint is gone.
        const second = await runCli(priv, ['weather', 'show', 'weather1'], env);
        assertEqual(second.code, 0, second.err);
        assertEqual(second.out, expected);
    }));

    it('rejects weather show for other widgets and missing coordinates', withPrivateEnv(async priv => {
        const config = emptyConfig();
        config.widgets = [
            configLib.newWidget('clock', {id: 'clock1'}),
            configLib.newWidget('weather', {id: 'weather1'}),
        ];
        seed(priv, config);
        const clock = await runCli(priv, ['weather', 'show', 'clock1']);
        assertEqual(clock.code, 1);
        assertEqual(clock.err, 'widgetry: clock1 is a clock widget, not weather\n');
        const missing = await runCli(priv, ['weather', 'show', 'weather1']);
        assertEqual(missing.code, 1);
        assertEqual(missing.err, 'widgetry: this weather widget has no city yet\n');
    }));

    it('reports unreachable weather like Python without console warnings', withPrivateEnv(async priv => {
        const env = weatherEnv('http://127.0.0.1:1');
        const search = await runCli(priv, ['weather', 'search', 'Testville'], env);
        assertEqual(search.code, 1);
        assertEqual(search.err, 'widgetry: could not reach the weather service\n');
        assert(!search.err.includes('Gjs-Console'), search.err);

        const add = await runCli(priv, ['add', 'weather', '--city', 'Testville'], env);
        assertEqual(add.code, 1);
        assertEqual(add.err,
            "widgetry: could not look up 'Testville': could not reach the weather service\n");
        assert(!add.err.includes('Gjs-Console'), add.err);

        const config = emptyConfig();
        config.widgets = [configLib.newWidget('weather', {
            id: 'weather1',
            options: {
                ...configLib.WIDGET_DEFAULTS.weather.options,
                location: 'Testville', latitude: 12.3456, longitude: -45.6789,
                units: 'celsius',
            },
        })];
        seed(priv, config);
        const show = await runCli(priv, ['weather', 'show', 'weather1'], env);
        assertEqual(show.code, 1);
        assertEqual(show.err, 'widgetry: could not reach the weather service\n');
        assert(!show.err.includes('Gjs-Console'), show.err);
    }));

    it('reports offline weather without console warnings', withPrivateEnv(async priv => {
    const config = emptyConfig();
    config.widgets = [configLib.newWidget('weather', {
        id: 'weather1',
        options: {
            ...configLib.WIDGET_DEFAULTS.weather.options,
            location: 'Testville', latitude: 12.3456, longitude: -45.6789,
            units: 'celsius',
        },
    })];
    seed(priv, config);
    // privateEnv sets WIDGETRY_WEATHER_OFFLINE=1.
    const search = await runCli(priv, ['weather', 'search', 'Testville']);
    assertEqual(search.code, 1);
    assertEqual(search.err, 'widgetry: weather lookups are disabled (offline mode)\n');
    assert(!search.err.includes('Gjs-Console'), search.err);
    const show = await runCli(priv, ['weather', 'show', 'weather1']);
    assertEqual(show.code, 1);
    assertEqual(show.err, 'widgetry: weather lookups are disabled (offline mode)\n');
    assert(!show.err.includes('Gjs-Console'), show.err);
}));

it('prints the stale line without stderr when the refresh fails', withPrivateEnv(async priv => {
        const config = emptyConfig();
        config.widgets = [configLib.newWidget('weather', {
            id: 'weather1',
            options: {
                ...configLib.WIDGET_DEFAULTS.weather.options,
                location: 'Testville', latitude: 12.3456, longitude: -45.6789,
                units: 'celsius',
            },
        })];
        seed(priv, config);
        const directory = `${priv.paths.cache}/widgetry/weather`;
        GLib.mkdir_with_parents(directory, 0o700);
        GLib.file_set_contents(`${directory}/12.346_m45.679_celsius.json`, `${JSON.stringify({
            temperature: 7, code: 0, daily: [], fetched_at: 1, units: 'celsius',
        })}\n`);
        const result = await runCli(priv,
            ['weather', 'show', 'weather1'], weatherEnv('http://127.0.0.1:1'));
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out,
            'Testville: 7°C, Clear\n  (offline: showing the last saved reading)\n');
        assertEqual(result.err, '');
    }));

    it('looks up --city before loading a locked store', async () => {
        const priv = privateEnv();
        try {
            const fakeDir = `${priv.paths.root}/fake-weather-ext`;
            GLib.mkdir_with_parents(`${fakeDir}/lib`, 0o700);
            const marker = `${priv.paths.root}/searched`;
            GLib.file_set_contents(`${fakeDir}/lib/weather.js`, `
import GLib from 'gi://GLib';
export class PlaceSearch {
    async search(name) {
        GLib.file_set_contents(${JSON.stringify(marker)}, name);
        return [{name: 'X', region: '', label: 'X', latitude: 1, longitude: 2}];
    }
    destroy() {}
}
`);
            class LockedStore {
                constructor() {
                    this.config = emptyConfig();
                    this.readOnly = false;
                }
                async load() {
                    const error = new Error('locked');
                    error.name = 'ConfigBusy';
                    throw error;
                }
            }
            const args = parseArgs(['add', 'weather', '--city', 'Testville']);
            const error = await assertThrows(() => runCommand('add', {
                args,
                path: priv.configPath,
                extensionDir: fakeDir,
                config: configLib,
                store: {ConfigStore: LockedStore},
                python: pythonLib,
            }), /locked/);
            assertEqual(error.name, 'ConfigBusy');
            assertEqual(read(marker), 'Testville');
        } finally {
            remove(priv.paths.root);
        }
    });
});

describe('cli approvals', () => {
    function commandConfig(id, argv) {
        const config = emptyConfig();
        config.widgets = [configLib.newWidget('command', {
            id,
            options: {...configLib.WIDGET_DEFAULTS.command.options, argv},
        })];
        return config;
    }

    it('approves the exact command argv in the shared state directory', withPrivateEnv(async priv => {
        seed(priv, commandConfig('cmd1', ['printf', 'hello']));
        const result = await runCli(priv, ['approve', 'cmd1']);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out, 'Approved cmd1: printf hello\n');
        const data = readJson(`${priv.paths.state}/widgetry/approvals.json`);
        const entries = Object.values(data.approvals);
        assertEqual(entries.length, 1);
        assertEqual(entries[0].id, 'cmd1');
        assertEqual(entries[0].argv, ['printf', 'hello']);
        assert(Number.isInteger(entries[0].approved_at));
    }));

    it('stores exact argv without shell splitting', withPrivateEnv(async priv => {
    const argv = ['printf', '[%s]', 'hello world', 'a  b'];
    seed(priv, commandConfig('cmd1', argv));
    const result = await runCli(priv, ['approve', 'cmd1']);
    assertEqual(result.code, 0, result.err);
    assertEqual(result.out, 'Approved cmd1: printf [%s] hello world a  b\n');
    const entries = Object.values(
        readJson(`${priv.paths.state}/widgetry/approvals.json`).approvals);
    assertEqual(entries.length, 1);
    assertEqual(entries[0].argv, argv);
}));

it('rejects a command with no argv', withPrivateEnv(async priv => {
    seed(priv, commandConfig('cmd1', []));
    const result = await runCli(priv, ['approve', 'cmd1']);
    assertEqual(result.code, 1);
    assertEqual(result.err, 'widgetry: the command has no arguments\n');
    assert(!exists(`${priv.paths.state}/widgetry/approvals.json`),
        'an empty argv wrote an approval');
}));

it('rejects non-command widgets', withPrivateEnv(async priv => {
        const config = emptyConfig();
        config.widgets = [configLib.newWidget('clock', {id: 'clock1'})];
        seed(priv, config);
        const result = await runCli(priv, ['approve', 'clock1']);
        assertEqual(result.code, 1);
        assertEqual(result.err, 'widgetry: clock1 is a clock widget, not a command\n');
    }));

    it('approves a valid config on a read-only file like Python', withPrivateEnv(async priv => {
        seed(priv, commandConfig('cmd1', ['printf', 'hello']));
        GLib.chmod(priv.configPath, 0o444);
        const result = await runCli(priv, ['approve', 'cmd1']);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out, 'Approved cmd1: printf hello\n');
        const data = readJson(`${priv.paths.state}/widgetry/approvals.json`);
        assertEqual(Object.values(data.approvals)[0].id, 'cmd1');
    }));

    it('reports a read-only configuration folder like Python', withPrivateEnv(async priv => {
    seed(priv, commandConfig('cmd1', ['printf', 'hello']));
    const directory = `${priv.paths.config}/widgetry`;
    GLib.chmod(directory, 0o555);
    try {
        // Root/CAP_DAC_OVERRIDE can still write; only assert the mapped-user
        // behaviour when the permission bits actually block this process.
        let writable = true;
        try {
            GLib.file_set_contents(`${directory}/.write-probe`, 'x');
            GLib.unlink(`${directory}/.write-probe`);
        } catch (_error) {
            writable = false;
        }
        const result = await runCli(priv, ['approve', 'cmd1']);
        if (writable) {
            assertEqual(result.code, 0, result.err);
        } else {
            assertEqual(result.code, 1);
            assertEqual(result.err,
                'widgetry: the configuration folder is read-only\n');
            assert(!exists(`${priv.paths.state}/widgetry/approvals.json`),
                'a read-only config folder wrote an approval');
        }
    } finally {
        GLib.chmod(directory, 0o700);
    }
}));

it('waits for the config lock and exits 75 like Python', withPrivateEnv(async priv => {
        seed(priv, commandConfig('cmd1', ['printf', 'hello']));
        liveLock(`${priv.configPath}.lock`);
        try {
            const started = GLib.get_monotonic_time() / 1000;
            const result = await runCli(priv, ['approve', 'cmd1']);
            const elapsed = GLib.get_monotonic_time() / 1000 - started;
            assertEqual(result.code, 75, result.err);
            assertEqual(result.err,
                'widgetry: configuration is busy; another Widgetry window is saving, try again\n');
            assert(elapsed >= 1800, `returned after only ${elapsed} ms`);
            assert(!exists(`${priv.paths.state}/widgetry/approvals.json`),
                'a locked approve wrote an approval');
        } finally {
            GLib.unlink(`${priv.configPath}.lock`);
        }
    }));
});

describe('cli module boundaries', () => {
    it('keeps GTK, GDK and libadwaita out of the CLI core', () => {
        for (const name of [
            'cli.js', 'args.js', 'commands.js', 'extension.js', 'version.js',
            'snapshot.js', 'plugins.js', 'stdio.js', 'errno.js',
        ]) {
            const source = read(`${ROOT}/cli/${name}`);
            assert(!/gi:\/\/(Gtk|Gdk|Adw)['?]/.test(source), `${name} imports a GUI toolkit`);
        }
    });

    it('keeps GTK, GDK and libadwaita out of the extension modules the CLI loads', () => {
    for (const name of [
        'approvals.js', 'config.js', 'io.js', 'optionspec.js', 'python.js',
        'sources.js', 'stats.js', 'store.js', 'version.js', 'weather.js',
        'weatherproviders.js',
    ]) {
        const source = read(`${ROOT}/gnome-extension/lib/${name}`);
        assert(!/gi:\/\/(Gtk|Gdk|Adw)['?]/.test(source),
            `${name} imports a GUI toolkit`);
    }
});

it('agrees with lib/config.js on widget types and presets', async () => {
        const args = await import('../../cli/args.js');
        const config = await import('../../gnome-extension/lib/config.js');
        assertEqual(args.WIDGET_TYPES, config.WIDGET_TYPES);
        assertEqual(args.PRESETS, config.PRESETS);
        assertEqual(args.ANCHORS, config.ANCHORS);
    });
});
// A loopback server whose handler controls status, headers and body.
function rawLoopback(handler) {
    const server = new Soup.Server({});
    server.add_handler(null, (_server, message) => handler(message));
    if (!server.listen_local(0, Soup.ServerListenOptions.IPV4_ONLY))
        throw new Error('could not start the loopback server');
    const uri = server.get_uris()[0];
    return {
        base: `http://127.0.0.1:${uri.get_port()}`,
        port: uri.get_port(),
        close() {
            server.disconnect();
        },
    };
}

function reply(message, status, payload = null, headers = {}) {
    message.set_status(status, null);
    for (const [name, value] of Object.entries(headers))
        message.get_response_headers().append(name, value);
    if (payload !== null) {
        const body = new TextEncoder().encode(
            typeof payload === 'string' ? payload : JSON.stringify(payload));
        message.set_response('application/json', Soup.MemoryUse.COPY, body);
    }
}

const networkEnv = {
    WIDGETRY_NO_HOST_ACCESS: null,
    WIDGETRY_WEATHER_OFFLINE: null,
    // Soup's proxy resolver reads the system GSettings schemas.
    XDG_DATA_DIRS: '/usr/share',
};

function demoManifest() {
    return {
        api: 1,
        id: 'demo',
        name: 'Demo',
        description: 'A demo',
        version: '1.0.0',
        author: '',
        homepage: '',
        icon: 'application-x-addon-symbolic',
        refresh: 600,
        permissions: {hosts: [], files: ['~/.cache/demo.txt']},
        settings: [],
        source: {type: 'file', path: '~/.cache/demo.txt', format: 'text'},
        view: {layout: 'list', items: 'data.lines', row: {label: '{item}'}, empty: 'Nothing'},
    };
}

function commandManifest() {
    const argv = ['my-script', '--json'];
    return {
        api: 2,
        id: 'command-demo',
        name: 'Command Demo',
        description: '',
        version: '1.0.0',
        author: '',
        homepage: '',
        icon: 'application-x-addon-symbolic',
        refresh: 600,
        permissions: {hosts: [], files: [], commands: [argv]},
        settings: [],
        source: {type: 'command', argv, format: 'json'},
        view: {layout: 'big', value: '{data.value}'},
    };
}

function seedCredentials(priv, widgets) {
    const dir = `${priv.paths.state}/widgetry`;
    GLib.mkdir_with_parents(dir, 0o700);
    GLib.file_set_contents(`${dir}/credentials.json`, JSON.stringify({version: 1, widgets}));
}

function approvedEntries(priv) {
    const path = `${priv.paths.state}/widgetry/approvals.json`;
    if (!exists(path))
        return [];
    return Object.values(readJson(path).approvals);
}

function hasApproval(priv, id, argv) {
    return approvedEntries(priv).some(entry => entry.id === id &&
        JSON.stringify(entry.argv) === JSON.stringify(argv));
}

describe('cli layouts and Conky', () => {
    it('exports a bundle to a file and standard output', withPrivateEnv(async priv => {
        const config = emptyConfig();
        const command = configLib.newWidget('command', {id: 'command1'});
        command.options.argv = ['/bin/echo', 'secret'];
        config.widgets = [configLib.newWidget('clock', {id: 'clock1'}), command];
        seed(priv, config);
        const out = `${priv.paths.root}/layout.json`;
        let result = await runCli(priv,
            ['--config', priv.configPath, 'export', out]);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out, `Exported 2 widget(s) to ${out}\n`);
        const bundle = readJson(out);
        assertEqual(bundle.format, 'widgetry-layout');
        assertEqual(bundle.widgets.map(widget => widget.id), ['clock1', 'command1']);
        assertEqual(bundle.widgets[1].options.argv, []);
        assert(!read(out).includes('/bin/echo'));

        result = await runCli(priv, ['--config', priv.configPath, 'export']);
        assertEqual(result.code, 0, result.err);
        assert(result.out.endsWith('\n'));
        assertEqual(JSON.parse(result.out).widgets.length, 2);
    }));

    it('imports add/replace with notes and forgets removed secrets', withPrivateEnv(async priv => {
        const source = emptyConfig();
        const tasks = configLib.newWidget('tasks', {id: 'tasks1'});
        tasks.options.file = '/elsewhere/todo.txt';
        source.widgets = [tasks, configLib.newWidget('clock', {id: 'clock1'})];
        const bundlePath = `${priv.paths.root}/bundle.json`;
        GLib.file_set_contents(bundlePath, layoutsLib.dumps(layoutsLib.exportBundle(source)));

        const target = emptyConfig();
        const mine = configLib.newWidget('tasks', {id: 'tasks1'});
        mine.options.file = '/mine/todo.txt';
        target.widgets = [mine, configLib.newWidget('weather', {id: 'weather1'})];
        seed(priv, target);
        seedCredentials(priv, {
            tasks1: {token: {value: 'keep', bound: ''}},
            weather1: {token: {value: 'drop', bound: ''}},
        });

        // Add: a colliding id gets a fresh id and a local-setting note.
        let result = await runCli(priv, ['--config', priv.configPath, 'import', bundlePath]);
        assertEqual(result.code, 0, result.err);
        assert(result.out.startsWith('Imported 2 widget(s)\n'));
        assert(result.out.includes('needs a local setting in Widgetry'));
        let config = readJson(priv.configPath);
        assertEqual(config.widgets.length, 4);
        assertEqual(config.widgets[0].options.file, '/mine/todo.txt');

        // Replace: local options survive for matching types, removed secrets go.
        result = await runCli(priv,
            ['--config', priv.configPath, 'import', bundlePath, '--replace']);
        assertEqual(result.code, 0, result.err);
        assert(result.out.startsWith('Replaced the layout with 2 widget(s)\n'));
        config = readJson(priv.configPath);
        assertEqual(config.widgets.map(widget => widget.id), ['tasks1', 'clock1']);
        assertEqual(config.widgets[0].options.file, '/mine/todo.txt');
        const credentials = readJson(`${priv.paths.state}/widgetry/credentials.json`);
        assertEqual(Object.keys(credentials.widgets), ['tasks1']);
    }));

    it('syncs a shared folder, reports and honours dry runs', withPrivateEnv(async priv => {
        const config = emptyConfig();
        config.widgets = [configLib.newWidget('clock', {id: 'clock1'})];
        seed(priv, config);
        const shared = `${priv.paths.root}/shared`;
        GLib.mkdir_with_parents(shared, 0o700);

        let result = await runCli(priv,
            ['--config', priv.configPath, 'sync', shared, '--dry-run']);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out,
            "Shared this computer's changes\n(dry run: nothing was changed)\n");
        assert(!exists(`${shared}/${layoutsLib.SYNC_FILE}`));

        result = await runCli(priv, ['--config', priv.configPath, 'sync', shared]);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out, "Shared this computer's changes\n");
        assert(exists(`${shared}/${layoutsLib.SYNC_FILE}`));

        result = await runCli(priv, ['--config', priv.configPath, 'sync', shared]);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out, 'Already in sync\n');

        result = await runCli(priv,
            ['--config', priv.configPath, 'sync', `${priv.paths.root}/missing`]);
        assertEqual(result.code, 1);
        assert(result.err.includes('not a folder'));
    }));

    it('forgets secrets for widgets removed by sync', withPrivateEnv(async priv => {
        const config = emptyConfig();
        config.widgets = [
            configLib.newWidget('clock', {id: 'keep', title: 'Keep'}),
            configLib.newWidget('weather', {id: 'gone', title: 'Gone'}),
        ];
        seed(priv, config);
        const shared = `${priv.paths.root}/shared`;
        GLib.mkdir_with_parents(shared, 0o700);
        let result = await runCli(priv, ['--config', priv.configPath, 'sync', shared]);
        assertEqual(result.code, 0, result.err);

        // Another computer removed the weather widget from the shared file;
        // our local copy still matches the recorded sync base.
        const keepOnly = emptyConfig();
        keepOnly.widgets = [configLib.newWidget('clock', {id: 'keep', title: 'Keep'})];
        GLib.file_set_contents(`${shared}/${layoutsLib.SYNC_FILE}`,
            layoutsLib.dumps(layoutsLib.exportBundle(keepOnly)));
        seedCredentials(priv, {
            keep: {token: {value: 'a', bound: ''}},
            gone: {token: {value: 'b', bound: ''}},
        });
        result = await runCli(priv, ['--config', priv.configPath, 'sync', shared]);
        assertEqual(result.code, 0, result.err);
        assert(result.out.includes('Removed: Gone (gone)'), result.out);
        assertEqual(readJson(priv.configPath).widgets.map(widget => widget.id), ['keep']);
        assertEqual(Object.keys(readJson(
            `${priv.paths.state}/widgetry/credentials.json`).widgets), ['keep']);
    }));

    it('honours sync conflict preference', withPrivateEnv(async priv => {
        const writeConfig = (path, title) => {
            const config = emptyConfig();
            config.widgets = [configLib.newWidget('clock', {id: 'clock1', title})];
            GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700);
            GLib.file_set_contents(path, serialize(config));
        };
        const shared = `${priv.paths.root}/shared`;
        GLib.mkdir_with_parents(shared, 0o700);
        writeConfig(priv.configPath, 'Base');
        let result = await runCli(priv, ['--config', priv.configPath, 'sync', shared]);
        assertEqual(result.code, 0, result.err);

        // Both sides changed the same field: local wins by default.
        writeConfig(priv.configPath, 'Mine');
        const bundle = JSON.parse(read(`${shared}/${layoutsLib.SYNC_FILE}`));
        bundle.widgets[0].title = 'Theirs';
        GLib.file_set_contents(`${shared}/${layoutsLib.SYNC_FILE}`, JSON.stringify(bundle));
        result = await runCli(priv, ['--config', priv.configPath, 'sync', shared]);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out,
            "Changed on both sides: Mine (clock1)\nShared this computer's changes\n");
        assertEqual(readJson(priv.configPath).widgets[0].title, 'Mine');

        // A separate config/shared pair for the remote preference.
        const otherConfig = `${priv.paths.root}/other/config.json`;
        const otherShared = `${priv.paths.root}/other-shared`;
        GLib.mkdir_with_parents(otherShared, 0o700);
        writeConfig(otherConfig, 'Base');
        result = await runCli(priv, ['--config', otherConfig, 'sync', otherShared]);
        assertEqual(result.code, 0, result.err);
        writeConfig(otherConfig, 'Mine');
        const otherBundle = JSON.parse(read(`${otherShared}/${layoutsLib.SYNC_FILE}`));
        otherBundle.widgets[0].title = 'Theirs';
        GLib.file_set_contents(
            `${otherShared}/${layoutsLib.SYNC_FILE}`, JSON.stringify(otherBundle));
        result = await runCli(priv,
            ['--config', otherConfig, 'sync', otherShared, '--prefer', 'remote']);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out,
            'Updated: Theirs (clock1)\nChanged on both sides: Theirs (clock1)\n');
        assertEqual(readJson(otherConfig).widgets[0].title, 'Theirs');
    }));

    it('treats an empty sync folder as the current directory', withPrivateEnv(async priv => {
        const work = `${priv.paths.root}/work`;
        GLib.mkdir_with_parents(work, 0o700);
        const config = emptyConfig();
        config.widgets = [configLib.newWidget('clock', {id: 'clock1'})];
        const path = `${work}/config.json`;
        GLib.file_set_contents(path, serialize(config));
        const previous = GLib.get_current_dir();
        GLib.chdir(work);
        try {
            let result = await runCli(priv, ['--config', path, 'sync', '']);
            assertEqual(result.code, 0, result.err);
            assertEqual(result.out, "Shared this computer's changes\n");
            assert(exists(`${work}/${layoutsLib.SYNC_FILE}`));
            result = await runCli(priv, ['--config', path, 'sync', '']);
            assertEqual(result.code, 0, result.err);
            assertEqual(result.out, 'Already in sync\n');
        } finally {
            GLib.chdir(previous);
        }
    }));

    it('imports a Conky file as a Template widget with warnings', withPrivateEnv(async priv => {
        const source = `${priv.paths.root}/demo.conkyrc`;
        GLib.file_set_contents(source,
            "conky.config = { alignment = 'top_left', gap_x = 12 };\n" +
            'conky.text = [[\nCPU ${cpu}% ${exec echo hi}\n]];\n');
        let result = await runCli(priv,
            ['--config', priv.configPath, 'import-conky', source, '--dry-run']);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out, 'CPU ${cpu}% ?exec\n');
        assert(result.err.includes('warning: Command and Lua directives were replaced'));
        assert(!exists(priv.configPath));

        result = await runCli(priv, ['--config', priv.configPath, 'import-conky', source]);
        assertEqual(result.code, 0, result.err);
        assert(/^Imported [0-9a-f]{12} \(demo\)\n$/.test(result.out), result.out);
        assert(result.err.includes('warning: Command and Lua directives were replaced'));
        const config = readJson(priv.configPath);
        assertEqual(config.widgets.length, 1);
        assertEqual(config.widgets[0].type, 'template');
        assertEqual(config.widgets[0].title, 'demo');
        assertEqual(config.widgets[0].anchor, 'top-left');
        assertEqual(config.widgets[0].x, 12);
        assertEqual(config.widgets[0].options.template, 'CPU ${cpu}% ?exec');
        assertEqual(config.widgets[0].options.align, 'left');
    }));

    it('prints every Conky warning in parser order', withPrivateEnv(async priv => {
        const source = `${priv.paths.root}/warn.conkyrc`;
        GLib.file_set_contents(source,
            "conky.config = { alignment = 'somewhere_odd' };\n" +
            'conky.text = [[\n${exec echo hi}\n${lua foo}\n]];\n');
        let result = await runCli(priv,
            ['--config', priv.configPath, 'import-conky', source, '--dry-run']);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out, '?exec\n?exec\n');
        assertEqual(result.err,
            'warning: Command and Lua directives were replaced with ?exec; ' +
            'use an approved Command widget instead\n' +
            "warning: Unknown alignment 'somewhere_odd'; using top-left\n");

        const empty = `${priv.paths.root}/empty.conkyrc`;
        GLib.file_set_contents(empty, "conky.config = { alignment = 'nowhere' };\n");
        result = await runCli(priv,
            ['--config', priv.configPath, 'import-conky', empty, '--dry-run']);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out, '\n');
        assertEqual(result.err,
            'warning: No Conky TEXT section was found\n' +
            "warning: Unknown alignment 'nowhere'; using top-left\n");
    }));
});

describe('cli plugin management', () => {
    it('installs, lists, updates, approves and removes a local plugin', withPrivateEnv(async priv => {
        const folder = `${priv.paths.root}/command-demo`;
        GLib.mkdir_with_parents(folder, 0o700);
        const manifest = commandManifest();
        GLib.file_set_contents(`${folder}/manifest.json`, JSON.stringify(manifest));
        const argv = manifest.source.argv;

        // Non-tty install without --yes refuses before writing anything.
        let result = await runCli(priv, ['plugin', 'install', folder]);
        assertEqual(result.code, 1);
        assert(result.out.includes('Install command-demo?'));
        assert(result.out.includes('Runs: ["my-script","--json"]'));
        assertEqual(result.err, 'widgetry: rerun with --yes to accept these permissions\n');
        assert(!exists(`${priv.paths.data}/widgetry/plugins/command-demo`));

        result = await runCli(priv, ['plugin', 'install', folder, '--yes']);
        assertEqual(result.code, 0, result.err);
        assert(result.out.includes(
            'Installed Command Demo. Add it in Widgetry: Add Widget → Community Widget'));
        assert(!hasApproval(priv, pluginApprovalId('command-demo'), argv));
        assertEqual(readJson(`${priv.paths.state}/widgetry/plugins.json`)
            .plugins['command-demo'].source, `${folder}/manifest.json`);

        result = await runCli(priv, ['plugin', 'list']);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out, 'command-demo\t1.0.0\tCommand Demo\n');

        result = await runCli(priv, ['plugin', 'approve', 'command-demo']);
        assertEqual(result.code, 0, result.err);
        assert(result.out.includes('Approved command-demo: ["my-script","--json"]'));
        assert(hasApproval(priv, pluginApprovalId('command-demo'), argv));

        // Metadata-only update keeps the exact-argv approval.
        manifest.name = 'Command Demo 2';
        manifest.version = '1.1.0';
        GLib.file_set_contents(`${folder}/manifest.json`, JSON.stringify(manifest));
        result = await runCli(priv, ['plugin', 'update', 'command-demo']);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out, 'command-demo: updated to 1.1.0\n');
        assert(hasApproval(priv, pluginApprovalId('command-demo'), argv));

        // A changed command needs a fresh review; installing it never grants
        // the new argv, and the old grant stays bound to the old argv.
        const changed = commandManifest();
        changed.version = '1.2.0';
        changed.permissions.commands = [argv, ['other']];
        changed.source.argv = ['other'];
        GLib.file_set_contents(`${folder}/manifest.json`, JSON.stringify(changed));
        result = await runCli(priv, ['plugin', 'update', 'command-demo']);
        assertEqual(result.code, 1);
        assert(result.out.includes('command-demo asks for different access:'));
        assertEqual(result.err, 'widgetry: rerun with --yes to accept these permissions\n');
        // The refused review must not have changed the installed manifest.
        const installedBeforeYes = readJson(
            `${priv.paths.data}/widgetry/plugins/command-demo/manifest.json`);
        assertEqual(installedBeforeYes.version, '1.1.0');
        assertEqual(installedBeforeYes.source.argv, argv);
        result = await runCli(priv, ['plugin', 'update', 'command-demo', '--yes']);
        assertEqual(result.code, 0, result.err);
        assert(result.out.includes('command-demo asks for different access:'));
        assert(result.out.endsWith('command-demo: updated to 1.2.0\n'));
        assert(hasApproval(priv, pluginApprovalId('command-demo'), argv));
        assert(!hasApproval(priv, pluginApprovalId('command-demo'), ['other']));

        result = await runCli(priv, ['plugin', 'remove', 'command-demo']);
        assertEqual(result.code, 0, result.err);
        assertEqual(result.out,
            "Removed command-demo. Widgets that used it show 'Plugin not installed'.\n");
        assert(!hasApproval(priv, pluginApprovalId('command-demo'), argv));
        assert(!exists(`${priv.paths.data}/widgetry/plugins/command-demo`));
        result = await runCli(priv, ['plugin', 'list']);
        assertEqual(result.out, 'No plugins installed. See: widgetry plugin available\n');

        // Reinstalling must not inherit the removed installation's approval.
        result = await runCli(priv, ['plugin', 'install', folder, '--yes']);
        assertEqual(result.code, 0, result.err);
        assert(!hasApproval(priv, pluginApprovalId('command-demo'), argv));
        assert(!hasApproval(priv, pluginApprovalId('command-demo'), ['other']));
        result = await runCli(priv, ['plugin', 'approve', 'command-demo']);
        assertEqual(result.code, 0, result.err);
        assert(hasApproval(priv, pluginApprovalId('command-demo'), ['other']));
    }));

    it('reads a local index and installs by id with sha256 verification', withPrivateEnv(async priv => {
        let manifest = demoManifest();
        let base = '';
        let sha = GLib.compute_checksum_for_string(
            GLib.ChecksumType.SHA256, JSON.stringify(manifest), -1);
        const server = loopback({
            '/index.json': () => ({
                format: 'widgetry-plugin-index',
                version: 1,
                plugins: [{
                    id: 'demo', name: 'Demo', description: 'A demo',
                    manifest: `${base}/manifest.json`, sha256: sha,
                }],
            }),
            '/manifest.json': () => manifest,
        });
        base = server.base;
        try {
            let result = await runCli(priv,
                ['plugin', 'available', '--index', `${base}/index.json`], networkEnv);
            assertEqual(result.code, 0, result.err);
            assertEqual(result.out, 'demo\tDemo\tA demo\n');

            result = await runCli(priv,
                ['plugin', 'install', 'demo', '--yes', '--index', `${base}/index.json`],
                networkEnv);
            assertEqual(result.code, 0, result.err);
            assertEqual(readJson(
                `${priv.paths.data}/widgetry/plugins/demo/manifest.json`).id, 'demo');
            assertEqual(readJson(`${priv.paths.state}/widgetry/plugins.json`)
                .plugins.demo.source, 'index:demo');

            // A changed manifest with the same index hash is refused.
            manifest = {...manifest, version: '2.0.0'};
            result = await runCli(priv,
                ['plugin', 'install', 'demo', '--yes', '--index', `${base}/index.json`],
                networkEnv);
            assertEqual(result.code, 1);
            assertEqual(result.err,
                'widgetry: demo does not match the index; try again later\n');

            // Updating the index hash makes the update succeed.
            sha = GLib.compute_checksum_for_string(
                GLib.ChecksumType.SHA256, JSON.stringify(manifest), -1);
            result = await runCli(priv,
                ['plugin', 'update', 'demo', '--index', `${base}/index.json`], networkEnv);
            assertEqual(result.code, 0, result.err);
            assertEqual(result.out, 'demo: updated to 2.0.0\n');
        } finally {
            server.close();
        }
    }));

    it('installs from a direct URL and updates from the recorded source', withPrivateEnv(async priv => {
        let manifest = demoManifest();
        const server = rawLoopback(message => {
            if (message.get_uri().get_path() === '/manifest.json')
                reply(message, 200, manifest);
            else
                reply(message, 404, 'not found');
        });
        try {
            const url = `${server.base}/manifest.json`;
            let result = await runCli(priv,
                ['plugin', 'install', url, '--yes'], networkEnv);
            assertEqual(result.code, 0, result.err);
            assertEqual(readJson(`${priv.paths.state}/widgetry/plugins.json`)
                .plugins.demo.source, url);

            manifest = {...manifest, version: '1.1.0'};
            result = await runCli(priv, ['plugin', 'update', 'demo'], networkEnv);
            assertEqual(result.code, 0, result.err);
            assertEqual(result.out, 'demo: updated to 1.1.0\n');
            assertEqual(readJson(
                `${priv.paths.data}/widgetry/plugins/demo/manifest.json`).version, '1.1.0');
        } finally {
            server.close();
        }
    }));

    it('refuses approve for missing, non-command and changed plugins', withPrivateEnv(async priv => {
        let result = await runCli(priv, ['plugin', 'approve', 'missing']);
        assertEqual(result.code, 1);
        assertEqual(result.err, 'widgetry: missing: not installed\n');

        const folder = `${priv.paths.root}/demo-plugin`;
        GLib.mkdir_with_parents(folder, 0o700);
        GLib.file_set_contents(`${folder}/manifest.json`, JSON.stringify(demoManifest()));
        result = await runCli(priv, ['plugin', 'install', folder, '--yes']);
        assertEqual(result.code, 0, result.err);
        result = await runCli(priv, ['plugin', 'approve', 'demo']);
        assertEqual(result.code, 1);
        assertEqual(result.err, 'widgetry: demo does not use a command source\n');

        const commandFolder = `${priv.paths.root}/command-plugin`;
        GLib.mkdir_with_parents(commandFolder, 0o700);
        GLib.file_set_contents(
            `${commandFolder}/manifest.json`, JSON.stringify(commandManifest()));
        result = await runCli(priv, ['plugin', 'install', commandFolder, '--yes']);
        assertEqual(result.code, 0, result.err);
        const installed = `${priv.paths.data}/widgetry/plugins/command-demo/manifest.json`;
        GLib.file_set_contents(installed,
            JSON.stringify({...commandManifest(), name: 'Edited'}));
        result = await runCli(priv, ['plugin', 'approve', 'command-demo']);
        assertEqual(result.code, 1);
        assertEqual(result.err,
            'widgetry: command-demo: changed since it was reviewed; ' +
            'run widgetry plugin update\n');
    }));

    it('pins index and manifest redirects to the declared host', withPrivateEnv(async priv => {
        const manifest = demoManifest();
        let index = null;
        let port = 0;
        const server = rawLoopback(message => {
            const path = message.get_uri().get_path();
            if (path === '/index.json') {
                reply(message, 200, index);
            } else if (path === '/same-index') {
                reply(message, 302, null, {Location: '/index.json'});
            } else if (path === '/cross-index') {
                reply(message, 302, null,
                    {Location: `http://localhost:${port}/index.json`});
            } else if (path === '/manifest.json') {
                reply(message, 200, manifest);
            } else if (path === '/same-manifest') {
                reply(message, 302, null, {Location: '/manifest.json'});
            } else if (path === '/cross-manifest') {
                reply(message, 302, null,
                    {Location: `http://localhost:${port}/manifest.json`});
            } else {
                reply(message, 404, 'not found');
            }
        });
        port = server.port;
        index = {
            format: 'widgetry-plugin-index',
            version: 1,
            plugins: [{
                id: 'demo', name: 'Demo', description: 'A demo',
                manifest: `${server.base}/manifest.json`, sha256: '',
            }],
        };
        try {
            let result = await runCli(priv,
                ['plugin', 'available', '--index', `${server.base}/same-index`], networkEnv);
            assertEqual(result.code, 0, result.err);
            assertEqual(result.out, 'demo\tDemo\tA demo\n');

            result = await runCli(priv,
                ['plugin', 'available', '--index', `${server.base}/cross-index`], networkEnv);
            assertEqual(result.code, 1);
            assertEqual(result.err, 'widgetry: redirected to an undeclared host\n');

            result = await runCli(priv,
                ['plugin', 'install', `${server.base}/same-manifest`, '--yes'], networkEnv);
            assertEqual(result.code, 0, result.err);

            result = await runCli(priv,
                ['plugin', 'install', `${server.base}/cross-manifest`], networkEnv);
            assertEqual(result.code, 1);
            assertEqual(result.err, 'widgetry: redirected to an undeclared host\n');
        } finally {
            server.close();
        }
    }));
});

describe('cli review regressions', () => {
    it('rejects BOM-prefixed manifests and indexes like Python', withPrivateEnv(async priv => {
        const folder = `${priv.paths.root}/bom-plugin`;
        GLib.mkdir_with_parents(folder, 0o700);
        GLib.file_set_contents(`${folder}/manifest.json`,
            `﻿${JSON.stringify(commandManifest())}`);
        let result = await runCli(priv, ['plugin', 'install', folder, '--yes']);
        assertEqual(result.code, 1);
        assertEqual(result.err,
            'widgetry: the manifest is not valid JSON: Unexpected UTF-8 BOM ' +
            '(decode using utf-8-sig): line 1 column 1 (char 0)\n');
        assert(!exists(`${priv.paths.data}/widgetry/plugins/command-demo`));

        const index = `${priv.paths.root}/index.json`;
        GLib.file_set_contents(index, `﻿${JSON.stringify({
            format: 'widgetry-plugin-index', version: 1, plugins: [],
        })}`);
        result = await runCli(priv, ['plugin', 'available', '--index', index]);
        assertEqual(result.code, 1);
        assertEqual(result.err, 'widgetry: the plugin index is not valid JSON\n');
    }));

    it('does not treat Object.prototype names as installed plugins', withPrivateEnv(async priv => {
        const cases = [
            ['constructor', 'constructor is not installed'],
            ['toString', "not a plugin id: 'toString'"],
            ['hasOwnProperty', "not a plugin id: 'hasOwnProperty'"],
            ['valueOf', "not a plugin id: 'valueOf'"],
            ['__proto__', "not a plugin id: '__proto__'"],
        ];
        for (const [id, message] of cases) {
            const result = await runCli(priv, ['plugin', 'remove', id]);
            assertEqual(result.code, 1, id);
            assertEqual(result.err, `widgetry: ${message}\n`, id);
        }
    }));

    it('keeps a concurrent add while sync holds the config lock', withPrivateEnv(async priv => {
        for (let iteration = 0; iteration < 10; iteration++) {
            const config = emptyConfig();
            config.widgets = Array.from({length: 39}, (_unused, index) =>
                configLib.newWidget('clock', {id: `clock${index}`, title: `Clock ${index}`}));
            seed(priv, config);
            const shared = `${priv.paths.root}/shared-${iteration}`;
            GLib.mkdir_with_parents(shared, 0o700);
            const syncing = spawnCli(priv, ['--config', priv.configPath, 'sync', shared]);
            await waitForFile(`${shared}/${layoutsLib.SYNC_FILE}`);
            const added = await runCli(priv,
                ['--config', priv.configPath, 'add', 'note', '--title', 'Concurrent']);
            assertEqual(added.code, 0, added.err);
            const synced = await syncing.done;
            assertEqual(synced.code, 0, synced.err);
            const titles = readJson(priv.configPath).widgets.map(widget => widget.title);
            assert(titles.includes('Concurrent'), `iteration ${iteration}: note was lost`);
        }
    }));

    it('maps layout and plugin file errors to Python errno text', withPrivateEnv(async priv => {
        let result = await runCli(priv,
            ['--config', priv.configPath, 'import', `${priv.paths.root}/missing.json`]);
        assertEqual(result.code, 1);
        assertEqual(result.err,
            `widgetry: [Errno 2] No such file or directory: '${priv.paths.root}/missing.json'\n`);

        result = await runCli(priv,
            ['--config', priv.configPath, 'export', '/proc/x/y.json']);
        assertEqual(result.code, 1);
        assertEqual(result.err, "widgetry: [Errno 2] No such file or directory: '/proc/x'\n");

        const manifest = `${priv.paths.root}/unreadable.json`;
        GLib.file_set_contents(manifest, JSON.stringify(demoManifest()));
        const info = new Gio.FileInfo();
        info.set_attribute_uint32('unix::mode', 0);
        Gio.File.new_for_path(manifest).set_attributes_from_info(
            info, Gio.FileQueryInfoFlags.NONE, null);
        result = await runCli(priv, ['plugin', 'install', manifest, '--yes']);
        assertEqual(result.code, 1);
        assertEqual(result.err,
            `widgetry: [Errno 13] Permission denied: '${manifest}'\n`);
    }));
});

describe('cli review round 2', () => {
    it('maps directory and non-directory import errors to Python errnos', withPrivateEnv(async priv => {
        const directory = `${priv.paths.root}/adir`;
        GLib.mkdir_with_parents(directory, 0o700);
        let result = await runCli(priv,
            ['--config', priv.configPath, 'import', directory]);
        assertEqual(result.code, 1);
        assertEqual(result.err,
            `widgetry: [Errno 21] Is a directory: '${directory}'\n`);

        const file = `${priv.paths.root}/afile`;
        GLib.file_set_contents(file, 'x');
        result = await runCli(priv,
            ['--config', priv.configPath, 'import', `${file}/child`]);
        assertEqual(result.code, 1);
        assertEqual(result.err,
            `widgetry: [Errno 20] Not a directory: '${file}/child'\n`);
    }));

    it('reports shared-folder sync errors with the shared path', withPrivateEnv(async priv => {
        seed(priv, emptyConfig());
        const shared = `${priv.paths.root}/shared`;
        GLib.mkdir_with_parents(shared, 0o700);
        const info = new Gio.FileInfo();
        info.set_attribute_uint32('unix::mode', 0o555);
        Gio.File.new_for_path(shared).set_attributes_from_info(
            info, Gio.FileQueryInfoFlags.NONE, null);
        try {
            const result = await runCli(priv,
                ['--config', priv.configPath, 'sync', shared]);
            assertEqual(result.code, 1);
            assert(result.err.startsWith(
                `widgetry: [Errno 13] Permission denied: '${shared}/`), result.err);
            assert(!result.err.includes('configuration folder is read-only'), result.err);
        } finally {
            info.set_attribute_uint32('unix::mode', 0o700);
            Gio.File.new_for_path(shared).set_attributes_from_info(
                info, Gio.FileQueryInfoFlags.NONE, null);
        }
    }));
});
