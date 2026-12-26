// D1b3: the `widgetry gui` launcher.
//
// A fake org.gnome.Shell on a private bus plus a keyfile GSettings backend
// exercises the M9 launcher decisions: known/disabled, hasPrefs:false,
// fresh-install queueing, "Already showing", no bus, and Flatpak pending.
// A subprocess test also proves the bundled extension is installed before
// prefs opens on a first run with an empty XDG_DATA_HOME.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    EXTENSION_UUID, copyTree, pathExists,
} from '../../cli/extension.js';
import {MESSAGES, runGui, runLauncher} from '../../cli/launcher.js';
import {assert, assertEqual, describe, it} from './harness.js';
import {withEnv} from './helpers.js';

const ROOT = GLib.canonicalize_filename(
    GLib.build_filenamev([
        GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]),
        '..', '..',
    ]), null);
const CLI = GLib.build_filenamev([ROOT, 'cli', 'cli.js']);

const SHELL_XML = `<node><interface name="org.gnome.Shell.Extensions">
  <method name="GetExtensionInfo">
    <arg type="s" direction="in"/><arg type="a{sv}" direction="out"/>
  </method>
  <method name="EnableExtension">
    <arg type="s" direction="in"/><arg type="b" direction="out"/>
  </method>
  <method name="OpenExtensionPrefs">
    <arg type="s" direction="in"/><arg type="s" direction="in"/>
    <arg type="a{sv}" direction="in"/>
  </method>
</interface></node>`;

function removeTree(path) {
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
            removeTree(`${path}/${info.get_name()}`);
        children.close(null);
    }
    try {
        file.delete(null);
    } catch (_error) {
        // already gone
    }
}

function tempDir(prefix = 'widgetry-launcher-test-') {
    return GLib.dir_make_tmp(`${prefix}XXXXXX`);
}

function write(path, text) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
    GLib.file_set_contents(path, text);
}

function read(path) {
    const [ok, bytes] = GLib.file_get_contents(path);
    assert(ok, `could not read ${path}`);
    return new TextDecoder().decode(bytes);
}

// -- Private bus -------------------------------------------------------------

function startBus(root) {
    const config = `${root}/bus.conf`;
    write(config, `<?xml version="1.0"?>
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:dir=${root}</listen>
  <auth>EXTERNAL</auth>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
`);
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
    });
    const child = launcher.spawnv([
        'dbus-daemon', `--config-file=${config}`, '--fork',
        '--print-address=1', '--print-pid=1',
    ]);
    const [, stdout, stderr] = child.communicate_utf8(null, null);
    assert(child.get_successful(), `dbus-daemon failed: ${stderr}`);
    const [address, pid] = stdout.trim().split('\n');
    return {address, pid: Number(pid)};
}

function stopBus(bus) {
    if (!bus?.pid)
        return;
    try {
        GLib.spawn_command_line_sync(`kill ${bus.pid}`);
    } catch (_error) {
        // already gone
    }
}

function connect(address) {
    return Gio.DBusConnection.new_for_address_sync(
        address,
        Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
            Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
        null, null);
}

class FakeShell {
    constructor(connection, behavior = {}) {
        this.connection = connection;
        this.behavior = behavior;
        this.calls = [];
        this.opened = null;
        this._impl = Gio.DBusExportedObject.wrapJSObject(SHELL_XML, {
            GetExtensionInfo: uuid => this.GetExtensionInfo(uuid),
            EnableExtension: uuid => this.EnableExtension(uuid),
            OpenExtensionPrefs: (uuid, parent, options) =>
                this.OpenExtensionPrefs(uuid, parent, options),
        });
        this._impl.export(connection, '/org/gnome/Shell');
        this._owner = 0;
    }

    own() {
        return new Promise(resolve => {
            this._owner = Gio.bus_own_name_on_connection(
                this.connection, 'org.gnome.Shell', Gio.BusNameOwnerFlags.NONE,
                () => resolve(true), () => resolve(false));
        });
    }

    unown() {
        if (this._owner)
            Gio.bus_unown_name(this._owner);
        this._owner = 0;
        this._impl.unexport();
    }

    GetExtensionInfo(uuid) {
        this.calls.push(['GetExtensionInfo', uuid]);
        return this.behavior.info ? this.behavior.info(uuid) : {};
    }

    EnableExtension(uuid) {
        this.calls.push(['EnableExtension', uuid]);
        return this.behavior.enable ? this.behavior.enable(uuid) : true;
    }

    OpenExtensionPrefs(uuid, parent, options) {
        this.calls.push(['OpenExtensionPrefs', uuid, parent, options]);
        this.opened = {uuid, parent, options};
        if (this.behavior.open)
            return this.behavior.open(uuid, parent, options);
        return undefined;
    }
}

function shellInfo({uuid = EXTENSION_UUID, enabled = true, state = 1,
    hasPrefs = true, path = ''} = {}) {
    return {
        uuid: new GLib.Variant('s', uuid),
        enabled: new GLib.Variant('b', enabled),
        state: new GLib.Variant('d', state),
        hasPrefs: new GLib.Variant('b', hasPrefs),
        path: new GLib.Variant('s', path),
    };
}

function keyfileSettings(root) {
    const backend = Gio.keyfile_settings_backend_new(`${root}/keyfile`, '/', 'root');
    return Gio.Settings.new_with_backend('org.gnome.shell', backend);
}

function fixture(root, version = 1) {
    const dir = `${root}/bundled`;
    write(`${dir}/metadata.json`, JSON.stringify({version, name: 'Widgetry'}));
    write(`${dir}/extension.js`, `// bundled v${version}\n`);
    write(`${dir}/prefs.js`, '// prefs\n');
    write(`${dir}/lib/store.js`, `export const LIB_API = ${version};\n`);
    return dir;
}

// -- CLI subprocess environment ---------------------------------------------

function privateEnv(root) {
    const paths = {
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
        GSETTINGS_BACKEND: 'keyfile',
        WIDGETRY_NO_HOST_ACCESS: '1',
        WIDGETRY_WEATHER_OFFLINE: '1',
        WIDGETRY_TEST: '1',
        LC_ALL: 'C.UTF-8',
        TZ: 'UTC',
    };
    for (const [name, value] of Object.entries(values))
        env = GLib.environ_setenv(env, name, value, true);
    for (const name of [
        'DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS',
        'DBUS_SYSTEM_BUS_ADDRESS', 'AT_SPI_BUS_ADDRESS', 'XAUTHORITY',
        'WIDGETRY_CONFIG', 'WIDGETRY_CONFIG_DIR', 'WIDGETRY_EXTENSION_DIR',
        'WIDGETRY_BUNDLED_EXTENSION', 'WIDGETRY_FLATPAK',
    ])
        env = GLib.environ_unsetenv(env, name);
    return {paths, env};
}

function spawn(env, args, entry) {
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

function installedCli(root) {
    const prefix = `${root}/prefix`;
    copyTree(GLib.build_filenamev([ROOT, 'cli']), `${prefix}/cli`);
    write(`${prefix}/VERSION`, `${read(`${ROOT}/VERSION`).trim()}\n`);
    return `${prefix}/cli/cli.js`;
}

describe('gui launcher decisions', () => {
    it('enables a known disabled extension, then opens prefs', async () => {
        const root = tempDir();
        const bus = startBus(root);
        try {
            const connection = connect(bus.address);
            const fake = new FakeShell(connection, {
                info: () => shellInfo({enabled: false, state: 2}),
            });
            assert(await fake.own(), 'could not own org.gnome.Shell');
            const settings = keyfileSettings(root);
            const result = await runLauncher({
                connection, settings, interactive: false, test: true, flatpak: false,
            });
            assertEqual(result.code, 0, result.message);
            assertEqual(result.state, 'opened');
            assert(result.actions.includes('EnableExtension'), result.actions.join());
            assert(result.actions.includes('OpenExtensionPrefs'), result.actions.join());
            assertEqual(fake.calls.map(([method]) => method), [
                'GetExtensionInfo', 'EnableExtension', 'OpenExtensionPrefs',
            ]);
            const open = fake.calls.find(([method]) => method === 'OpenExtensionPrefs');
            assertEqual(open[1], EXTENSION_UUID);
            assertEqual(open[2], '');
            assertEqual(open[3], {});
            fake.unown();
            connection.close(null, null);
        } finally {
            stopBus(bus);
            removeTree(root);
        }
    });

    it('does not treat an INACTIVE (state 2) enabled extension as disabled', async () => {
        const root = tempDir();
        const bus = startBus(root);
        try {
            const connection = connect(bus.address);
            const fake = new FakeShell(connection, {
                info: () => shellInfo({enabled: true, state: 2}),
            });
            assert(await fake.own(), 'could not own org.gnome.Shell');
            const result = await runLauncher({
                connection, settings: keyfileSettings(root),
                interactive: false, test: true, flatpak: false,
            });
            assertEqual(result.code, 0, result.message);
            assertEqual(fake.calls.map(([method]) => method),
                ['GetExtensionInfo', 'OpenExtensionPrefs']);
            fake.unown();
            connection.close(null, null);
        } finally {
            stopBus(bus);
            removeTree(root);
        }
    });

    it('turns extensions back on for a known extension before opening prefs', async () => {
        const root = tempDir();
        const bus = startBus(root);
        try {
            const connection = connect(bus.address);
            const fake = new FakeShell(connection, {
                info: () => shellInfo({enabled: true}),
            });
            assert(await fake.own(), 'could not own org.gnome.Shell');
            const settings = keyfileSettings(root);
            settings.set_boolean('disable-user-extensions', true);
            const result = await runLauncher({
                connection, settings, interactive: false, test: true, flatpak: false,
            });
            assertEqual(result.code, 0, result.message);
            assertEqual(settings.get_boolean('disable-user-extensions'), false);
            assert(result.actions.includes('clear-disable-user-extensions'),
                result.actions.join());
            assertEqual(fake.calls.map(([method]) => method),
                ['GetExtensionInfo', 'OpenExtensionPrefs']);
            fake.unown();
            connection.close(null, null);
        } finally {
            stopBus(bus);
            removeTree(root);
        }
    });

    it('opens prefs for a known extension with hasPrefs false but prefs.js present', async () => {
        const root = tempDir();
        const bus = startBus(root);
        try {
            const connection = connect(bus.address);
            const extensionDir = `${root}/installed-extension`;
            write(`${extensionDir}/prefs.js`, '// prefs\n');
            const fake = new FakeShell(connection, {
                info: () => shellInfo({enabled: true, hasPrefs: false, path: extensionDir}),
            });
            assert(await fake.own(), 'could not own org.gnome.Shell');
            const result = await runLauncher({
                connection, settings: keyfileSettings(root),
                interactive: false, test: true, flatpak: false,
            });
            assertEqual(result.code, 0, result.message);
            assert(result.actions.includes('OpenExtensionPrefs'), result.actions.join());
            assertEqual(fake.calls.map(([method]) => method),
                ['GetExtensionInfo', 'OpenExtensionPrefs']);
            fake.unown();
            connection.close(null, null);
        } finally {
            stopBus(bus);
            removeTree(root);
        }
    });

    it('queues an unknown extension and clears disable-user-extensions', async () => {
        const root = tempDir();
        const bus = startBus(root);
        try {
            const connection = connect(bus.address);
            const fake = new FakeShell(connection, {info: () => ({})});
            assert(await fake.own(), 'could not own org.gnome.Shell');
            const settings = keyfileSettings(root);
            settings.set_strv('enabled-extensions', ['other@example']);
            settings.set_strv('disabled-extensions', [EXTENSION_UUID, 'other@example']);
            settings.set_boolean('disable-user-extensions', true);
            const result = await runLauncher({
                connection, settings, installed: `${root}/extension`,
                interactive: false, test: true, flatpak: false,
            });
            assertEqual(result.code, 0, result.message);
            assertEqual(result.state, 'queued');
            assert(result.message.includes('Log out and back in'), result.message);
            assert(settings.get_strv('enabled-extensions').includes(EXTENSION_UUID));
            assertEqual(settings.get_strv('disabled-extensions'), ['other@example']);
            assertEqual(settings.get_boolean('disable-user-extensions'), false);
            assert(result.actions.includes('queue-for-login'), result.actions.join());
            assert(result.actions.includes('clear-disable-user-extensions'),
                result.actions.join());
            assertEqual(fake.calls.map(([method]) => method), ['GetExtensionInfo']);
            fake.unown();
            connection.close(null, null);
        } finally {
            stopBus(bus);
            removeTree(root);
        }
    });

    it('maps "Already showing a prefs dialog" to the documented message', async () => {
        const root = tempDir();
        const bus = startBus(root);
        try {
            const connection = connect(bus.address);
            const fake = new FakeShell(connection, {
                info: () => shellInfo({enabled: true}),
                open: () => {
                    throw new Error('Already showing a prefs dialog');
                },
            });
            assert(await fake.own(), 'could not own org.gnome.Shell');
            const result = await runLauncher({
                connection, settings: keyfileSettings(root),
                interactive: false, test: true, flatpak: false,
            });
            assertEqual(result.code, 0);
            assertEqual(result.state, 'already-showing');
            assertEqual(result.message, MESSAGES.alreadyShowing);
            assert(result.actions.includes('already-showing'), result.actions.join());
            fake.unown();
            connection.close(null, null);
        } finally {
            stopBus(bus);
            removeTree(root);
        }
    });

    it('reports enable-failed when the Shell refuses to enable Widgetry', async () => {
        const root = tempDir();
        const bus = startBus(root);
        try {
            const connection = connect(bus.address);
            const fake = new FakeShell(connection, {
                info: () => shellInfo({enabled: false, state: 2}),
                enable: () => false,
            });
            assert(await fake.own(), 'could not own org.gnome.Shell');
            const result = await runLauncher({
                connection, settings: keyfileSettings(root),
                interactive: false, test: true, flatpak: false,
            });
            assertEqual(result.code, 1);
            assertEqual(result.state, 'enable-failed');
            assertEqual(result.message, MESSAGES.enableFailed);
            assert(result.actions.includes('EnableExtension'), result.actions.join());
            assert(result.actions.includes('enable-failed'), result.actions.join());
            assert(!result.actions.includes('OpenExtensionPrefs'), result.actions.join());
            assertEqual(fake.calls.map(([method]) => method),
                ['GetExtensionInfo', 'EnableExtension']);
            fake.unown();
            connection.close(null, null);
        } finally {
            stopBus(bus);
            removeTree(root);
        }
    });

    it('reports an unexpected prefs-opening failure', async () => {
        const root = tempDir();
        const bus = startBus(root);
        try {
            const connection = connect(bus.address);
            const fake = new FakeShell(connection, {
                info: () => shellInfo({enabled: true}),
                open: () => {
                    throw new Error('simulated prefs failure');
                },
            });
            assert(await fake.own(), 'could not own org.gnome.Shell');
            const result = await runLauncher({
                connection, settings: keyfileSettings(root),
                interactive: false, test: true, flatpak: false,
            });
            assertEqual(result.code, 1);
            assertEqual(result.state, 'open-prefs-failed');
            assert(result.message.includes('simulated prefs failure'), result.message);
            assert(result.message.includes('Could not open Widgetry settings'),
                result.message);
            assert(result.actions.includes('open-prefs-failed'), result.actions.join());
            fake.unown();
            connection.close(null, null);
        } finally {
            stopBus(bus);
            removeTree(root);
        }
    });

    it('reports pending for an unknown extension when settings are unavailable', async () => {
        const root = tempDir();
        const bus = startBus(root);
        try {
            const connection = connect(bus.address);
            const fake = new FakeShell(connection, {info: () => ({})});
            assert(await fake.own(), 'could not own org.gnome.Shell');
            const result = await runLauncher({
                connection, settings: null, installed: `${root}/extension`,
                interactive: false, test: true, flatpak: false,
            });
            assertEqual(result.code, 0, result.message);
            assertEqual(result.state, 'pending');
            assertEqual(result.message, MESSAGES.pending);
            assert(result.actions.includes('no-settings'), result.actions.join());
            assert(!result.actions.includes('queue-for-login'), result.actions.join());
            assertEqual(fake.calls.map(([method]) => method), ['GetExtensionInfo']);
            fake.unown();
            connection.close(null, null);
        } finally {
            stopBus(bus);
            removeTree(root);
        }
    });

    it('refuses to queue when no extension is installed or bundled', async () => {
        const root = tempDir();
        const bus = startBus(root);
        try {
            const connection = connect(bus.address);
            const fake = new FakeShell(connection, {info: () => ({})});
            assert(await fake.own(), 'could not own org.gnome.Shell');
            const settings = keyfileSettings(root);
            settings.set_strv('enabled-extensions', ['other@example']);
            const result = await runLauncher({
                connection, settings, installed: null, bundled: null,
                interactive: false, test: true, flatpak: false,
            });
            assertEqual(result.code, 1);
            assertEqual(result.state, 'no-extension');
            assertEqual(result.message, MESSAGES.noExtension);
            assert(result.actions.includes('no-extension'), result.actions.join());
            assert(!result.actions.includes('queue-for-login'), result.actions.join());
            assertEqual(settings.get_strv('enabled-extensions'), ['other@example']);
            assertEqual(fake.calls.map(([method]) => method), ['GetExtensionInfo']);
            fake.unown();
            connection.close(null, null);
        } finally {
            stopBus(bus);
            removeTree(root);
        }
    });

    it('leaves extensions off when the disable-user-extensions prompt is declined', async () => {
        const root = tempDir();
        const bus = startBus(root);
        try {
            const connection = connect(bus.address);
            const fake = new FakeShell(connection, {
                info: () => shellInfo({enabled: true}),
            });
            assert(await fake.own(), 'could not own org.gnome.Shell');
            const settings = keyfileSettings(root);
            settings.set_boolean('disable-user-extensions', true);
            const result = await runLauncher({
                connection, settings, confirm: async () => false,
                interactive: false, test: true, flatpak: false,
            });
            assertEqual(result.code, 0, result.message);
            assertEqual(result.state, 'cancelled');
            assertEqual(result.message, MESSAGES.extensionsOff);
            assertEqual(settings.get_boolean('disable-user-extensions'), true);
            assert(result.actions.includes('cancelled'), result.actions.join());
            assert(!result.actions.includes('OpenExtensionPrefs'), result.actions.join());
            assertEqual(fake.calls.map(([method]) => method), ['GetExtensionInfo']);
            fake.unown();
            connection.close(null, null);
        } finally {
            stopBus(bus);
            removeTree(root);
        }
    });

    it('queues an unknown extension but reports extensions off when the prompt is declined', async () => {
        const root = tempDir();
        const bus = startBus(root);
        try {
            const connection = connect(bus.address);
            const fake = new FakeShell(connection, {info: () => ({})});
            assert(await fake.own(), 'could not own org.gnome.Shell');
            const settings = keyfileSettings(root);
            settings.set_strv('enabled-extensions', ['other@example']);
            settings.set_strv('disabled-extensions', [EXTENSION_UUID]);
            settings.set_boolean('disable-user-extensions', true);
            const result = await runLauncher({
                connection, settings, confirm: async () => false,
                installed: `${root}/extension`,
                interactive: false, test: true, flatpak: false,
            });
            assertEqual(result.code, 0, result.message);
            assertEqual(result.state, 'queued');
            assertEqual(result.message, MESSAGES.extensionsOff);
            assert(result.actions.includes('queue-for-login'), result.actions.join());
            assert(result.actions.includes('disable-user-extensions-pending'),
                result.actions.join());
            assert(settings.get_strv('enabled-extensions').includes(EXTENSION_UUID));
            assertEqual(settings.get_strv('disabled-extensions'), []);
            assertEqual(settings.get_boolean('disable-user-extensions'), true);
            fake.unown();
            connection.close(null, null);
        } finally {
            stopBus(bus);
            removeTree(root);
        }
    });

    it('reports no Shell when the bus has no org.gnome.Shell', async () => {
        const root = tempDir();
        const bus = startBus(root);
        try {
            const connection = connect(bus.address);
            const result = await runLauncher({
                connection, settings: keyfileSettings(root),
                interactive: false, test: true, flatpak: false, timeout: 500,
            });
            assertEqual(result.code, 1);
            assertEqual(result.state, 'no-shell');
            assertEqual(result.message, MESSAGES.noShell);
            connection.close(null, null);
        } finally {
            stopBus(bus);
            removeTree(root);
        }
    });

    it('reports no Shell when there is no session bus at all', async () => {
        const result = await runLauncher({
            address: 'unix:path=/nonexistent/widgetry-test-bus',
            interactive: false, test: true, flatpak: false, timeout: 200,
        });
        assertEqual(result.code, 1);
        assertEqual(result.state, 'no-shell');
        assertEqual(result.message, MESSAGES.noShell);
    });

    it('reports pending in Flatpak without writing sandbox settings', async () => {
        const root = tempDir();
        const bus = startBus(root);
        try {
            const connection = connect(bus.address);
            const fake = new FakeShell(connection, {info: () => ({})});
            assert(await fake.own(), 'could not own org.gnome.Shell');
            const settings = keyfileSettings(root);
            settings.set_strv('enabled-extensions', ['other@example']);
            settings.set_strv('disabled-extensions', [EXTENSION_UUID]);
            settings.set_boolean('disable-user-extensions', true);
            await withEnv('WIDGETRY_FLATPAK', '1', async () => {
                const result = await runLauncher({
                    connection, settings, installed: `${root}/extension`,
                    interactive: false, test: true,
                });
                assertEqual(result.code, 0, result.message);
                assertEqual(result.state, 'pending');
                assert(result.message.includes('Log out and back in'), result.message);
                assert(!result.message.includes('will start automatically'), result.message);
                assert(result.actions.includes('flatpak-pending'), result.actions.join());
            });
            assertEqual(settings.get_strv('enabled-extensions'), ['other@example']);
            assertEqual(settings.get_strv('disabled-extensions'), [EXTENSION_UUID]);
            assertEqual(settings.get_boolean('disable-user-extensions'), true);
            assertEqual(fake.calls.map(([method]) => method), ['GetExtensionInfo']);
            fake.unown();
            connection.close(null, null);
        } finally {
            stopBus(bus);
            removeTree(root);
        }
    });

    it('does not touch org.gnome.shell settings for a known Flatpak extension', async () => {
        const root = tempDir();
        const bus = startBus(root);
        try {
            const connection = connect(bus.address);
            const fake = new FakeShell(connection, {
                info: () => shellInfo({enabled: false, state: 2}),
            });
            assert(await fake.own(), 'could not own org.gnome.Shell');
            const settings = keyfileSettings(root);
            settings.set_boolean('disable-user-extensions', true);
            await withEnv('WIDGETRY_FLATPAK', '1', async () => {
                const result = await runLauncher({connection, settings, interactive: false, test: true});
                assertEqual(result.code, 0, result.message);
                assert(result.actions.includes('EnableExtension'), result.actions.join());
                assert(result.actions.includes('OpenExtensionPrefs'), result.actions.join());
            });
            assertEqual(settings.get_boolean('disable-user-extensions'), true);
            fake.unown();
            connection.close(null, null);
        } finally {
            stopBus(bus);
            removeTree(root);
        }
    });
});

describe('gui first run', () => {
    it('installs the bundled extension before prefs with an empty XDG_DATA_HOME', async () => {
        const root = tempDir();
        const bus = startBus(root);
        try {
            const connection = connect(bus.address);
            const target = `${root}/data/gnome-shell/extensions/${EXTENSION_UUID}`;
            const bundled = fixture(root, 3);
            let installedAtOpen = null;
            const fake = new FakeShell(connection, {
                info: () => shellInfo({enabled: true, path: target}),
                open: () => {
                    installedAtOpen = {
                        extension: pathExists(`${target}/extension.js`),
                        store: pathExists(`${target}/lib/store.js`),
                    };
                },
            });
            assert(await fake.own(), 'could not own org.gnome.Shell');

            const priv = privateEnv(root);
            let env = GLib.environ_setenv(priv.env, 'DBUS_SESSION_BUS_ADDRESS', bus.address, true);
            env = GLib.environ_setenv(env, 'WIDGETRY_BUNDLED_EXTENSION', bundled, true);
            env = GLib.environ_setenv(env, 'WIDGETRY_FLATPAK', '0', true);
            // No command at all: gui is the default.
            const result = await spawn(env, [], installedCli(root));
            assertEqual(result.code, 0, `out=${result.out} err=${result.err}`);
            assertEqual(result.err, '');
            assertEqual(read(`${target}/extension.js`), '// bundled v3\n');
            assertEqual(installedAtOpen, {extension: true, store: true});
            assertEqual(fake.calls.map(([method]) => method),
                ['GetExtensionInfo', 'OpenExtensionPrefs']);
            fake.unown();
            connection.close(null, null);
        } finally {
            stopBus(bus);
            removeTree(root);
        }
    });

    it('installs the bundled extension and reports pending in Flatpak', async () => {
        const root = tempDir();
        const bus = startBus(root);
        try {
            const connection = connect(bus.address);
            const target = `${root}/data/gnome-shell/extensions/${EXTENSION_UUID}`;
            const bundled = fixture(root, 2);
            const fake = new FakeShell(connection, {info: () => ({})});
            assert(await fake.own(), 'could not own org.gnome.Shell');

            const priv = privateEnv(root);
            let env = GLib.environ_setenv(priv.env, 'DBUS_SESSION_BUS_ADDRESS', bus.address, true);
            env = GLib.environ_setenv(env, 'WIDGETRY_BUNDLED_EXTENSION', bundled, true);
            env = GLib.environ_setenv(env, 'WIDGETRY_FLATPAK', '1', true);
            const result = await spawn(env, ['gui'], installedCli(root));
            assertEqual(result.code, 0, `out=${result.out} err=${result.err}`);
            assert(result.out.includes('Log out and back in'), result.out);
            assert(!result.out.includes('will start automatically'), result.out);
            assertEqual(read(`${target}/extension.js`), '// bundled v2\n');
            const keyfile = `${priv.paths.config}/glib-2.0/settings/keyfile`;
            assert(!pathExists(keyfile), 'Flatpak wrote sandbox GSettings');
            assertEqual(fake.calls.map(([method]) => method), ['GetExtensionInfo']);
            fake.unown();
            connection.close(null, null);
        } finally {
            stopBus(bus);
            removeTree(root);
        }
    });

    it('reports an honest error instead of queueing a missing extension', async () => {
        const root = tempDir();
        const bus = startBus(root);
        try {
            const connection = connect(bus.address);
            const fake = new FakeShell(connection, {info: () => ({})});
            assert(await fake.own(), 'could not own org.gnome.Shell');
            const priv = privateEnv(root);
            const settings = keyfileSettings(root);
            settings.set_strv('enabled-extensions', ['other@example']);
            await withEnv('XDG_DATA_HOME', priv.paths.data, async () => {
                await withEnv('XDG_DATA_DIRS', priv.paths.dataDirs, async () => {
                    await withEnv('WIDGETRY_BUNDLED_EXTENSION', '', async () => {
                        const result = await runGui({
                            connection, settings,
                            interactive: false, test: true, flatpak: false,
                        });
                        assertEqual(result.code, 1);
                        assertEqual(result.state, 'no-extension');
                        assertEqual(result.message, MESSAGES.noExtension);
                        assert(result.actions.includes('no-extension'),
                            result.actions.join());
                        assert(!result.actions.includes('queue-for-login'),
                            result.actions.join());
                    });
                });
            });
            assertEqual(settings.get_strv('enabled-extensions'), ['other@example']);
            assertEqual(fake.calls.map(([method]) => method), ['GetExtensionInfo']);
            fake.unown();
            connection.close(null, null);
        } finally {
            stopBus(bus);
            removeTree(root);
        }
    });

    it('reports no-extension from an installed CLI with no extension files', async () => {
        const root = tempDir();
        const bus = startBus(root);
        try {
            const connection = connect(bus.address);
            const fake = new FakeShell(connection, {info: () => ({})});
            assert(await fake.own(), 'could not own org.gnome.Shell');
            const priv = privateEnv(root);
            const entry = installedCli(root);
            const env = GLib.environ_setenv(
                priv.env, 'DBUS_SESSION_BUS_ADDRESS', bus.address, true);
            const result = await spawn(env, ['gui'], entry);
            assertEqual(result.code, 1, `out=${result.out} err=${result.err}`);
            assert(result.out.includes(MESSAGES.noExtension), result.out);
            assert(!result.out.includes('will start automatically'), result.out);
            assertEqual(fake.calls.map(([method]) => method), ['GetExtensionInfo']);
            fake.unown();
            connection.close(null, null);
        } finally {
            stopBus(bus);
            removeTree(root);
        }
    });

    it('fails gui cleanly when the bundled extension cannot be installed', async () => {
        const root = tempDir();
        try {
            await withEnv('WIDGETRY_BUNDLED_EXTENSION', `${root}/missing`, async () => {
                await withEnv('XDG_DATA_HOME', `${root}/data`, async () => {
                    const result = await runGui({
                        interactive: false, test: true, flatpak: false,
                        address: 'unix:path=/nonexistent/widgetry-test-bus',
                    });
                    assertEqual(result.code, 1);
                    assertEqual(result.state, 'install-failed');
                    assertEqual(result.actions, ['install-bundled-failed']);
                    assert(result.message.includes('Could not install the desktop extension'),
                        result.message);
                    assert(result.message.includes('does not bundle'), result.message);
                });
            });
        } finally {
            removeTree(root);
        }
    });
});

describe('gui module boundaries', () => {
    it('keeps GTK/Adw out of every headless CLI module', () => {
        for (const name of [
            'cli.js', 'args.js', 'commands.js', 'extension.js', 'version.js',
            'snapshot.js', 'plugins.js', 'stdio.js', 'errno.js',
        ]) {
            const source = read(`${ROOT}/cli/${name}`);
            assert(!/gi:\/\/(Gtk|Gdk|Adw)['?]/.test(source),
                `${name} imports a GUI toolkit`);
        }
    });

    it('loads GTK/Adw only lazily in launcher.js', () => {
        const source = read(`${ROOT}/cli/launcher.js`);
        const staticImports = [...source.matchAll(/^\s*import\s[^;]*?from\s+'([^']+)'/gms)]
            .map(match => match[1]);
        assert(!staticImports.some(specifier => /gi:\/\/(Gtk|Gdk|Adw)/.test(specifier)),
            `launcher statically imports ${staticImports.join(', ')}`);
        assert(source.includes('import(ADW_SPECIFIER)'),
            'the launcher no longer loads Adw lazily');
        assert(!/gi:\/\/(Gtk|Gdk|Adw)['?]/.test(source),
            'launcher.js contains a literal GUI toolkit import');
    });
});
