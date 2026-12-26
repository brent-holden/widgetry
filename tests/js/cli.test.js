// D1a: the GJS CLI's parser, scalar/prefix helpers and configuration
// commands. Commands run as real `gjs -m cli/cli.js` subprocesses with a
// private HOME/XDG environment, so no test touches the developer's config.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {parseArgs, jsonRequested, COMMAND_NAMES, UsageError} from '../../cli/args.js';
import {
    parseScalar, pyRepr, resolveWidget, runCommand, usePython,
} from '../../cli/commands.js';
import * as configLib from '../../gnome-extension/lib/config.js';
import * as pythonLib from '../../gnome-extension/lib/python.js';
import {
    defaultConfig, emptyConfig,
} from '../../gnome-extension/lib/config.js';
import {
    ConfigStore, ops, serialize, startTime,
} from '../../gnome-extension/lib/store.js';
import {assert, assertEqual, assertThrows, describe, it} from './harness.js';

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

async function runCli(priv, args, extraEnv = {}, entry = CLI) {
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
    return new Promise((resolve, reject) => {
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

describe('cli module boundaries', () => {
    it('keeps GTK, GDK and libadwaita out of the CLI core', () => {
        for (const name of ['cli.js', 'args.js', 'commands.js', 'extension.js', 'version.js']) {
            const source = read(`${ROOT}/cli/${name}`);
            assert(!/gi:\/\/(Gtk|Gdk|Adw)['?]/.test(source), `${name} imports a GUI toolkit`);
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