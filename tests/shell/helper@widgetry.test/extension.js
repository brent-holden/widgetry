// Test driver for tests/shell/run.sh. Runs inside a private, headless GNOME
// Shell only: it rewrites the (temporary) Widgetry configuration, disables
// and re-enables Widgetry, writes $HELPER_OUT/result.json and then ends the
// Shell.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const UUID = 'widgetry@brent-holden.github.io';
const ACTIVE = 1; // ExtensionState.ACTIVE (ENABLED before GNOME 45)
const MONITOR = {width: 1280, height: 800};
const TIMING_WINDOW_MS = 10000;
// Expected layouts per widget type. Some depend on the host's hardware
// (battery, thermal zones, GPU) or on how far loading has got.
const LAYOUTS = {
    clock: ['clock'], cpu: ['gauge'], memory: ['gauge'], disk: ['gauge'],
    network: ['network'], battery: ['gauge', 'big'], temperature: ['gauge', 'big'],
    uptime: ['big'], system: ['system'], note: ['text'], fact: ['text'],
    weather: ['weather'], netperf: ['latency'], now_playing: ['big'], calendar: ['calendar'],
    processes: ['list'], gpu: ['gauge', 'big'], world_clock: ['list'], cores: ['cores'],
    disk_io: ['network'], sky: ['sky'], devices: ['list'], updates: ['list'],
    wind: ['list'], template: ['text'], command: ['list'],
    stocks: ['list'], rss: ['list'], server_status: ['list'], air_quality: ['big', 'list'],
    sports: ['list'], iss: ['big', 'list'], stargazing: ['big', 'list'], transit: ['big', 'list'],
    next_meeting: ['system'], github: ['big', 'list'], home_assistant: ['big', 'list'],
    pihole: ['big', 'list'], syncthing: ['big', 'list'], email: ['big', 'list'],
    packages: ['big', 'list'], tasks: ['big', 'list'], backup: ['big', 'list'],
    pomodoro: ['timer'], clipboard: ['list'], photo: ['photo', 'big'], plugin: ['big', 'list'],
    radar: ['photo', 'big'],
};

const out = GLib.getenv('HELPER_OUT');
const configPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'widgetry', 'config.json']);
const CONFIGURATOR_PATH = '/io/github/brent_holden/Widgetry/Configurator';
const CONFIGURATOR_INTERFACE = 'io.github.brent_holden.Widgetry.Configurator';
const CONFIGURATOR_APP_ID = 'io.github.brent_holden.Widgetry';
const CONFIGURATOR_XML = `<node>
  <interface name="${CONFIGURATOR_INTERFACE}">
    <method name="PlaceWidget">
      <arg type="s" name="widget_id" direction="in"/>
      <arg type="i" name="monitor" direction="in"/>
      <arg type="s" name="anchor" direction="in"/>
      <arg type="i" name="x" direction="in"/>
      <arg type="i" name="y" direction="in"/>
      <arg type="b" name="saved" direction="out"/>
    </method>
  </interface>
</node>`;
const failures = [];
const steps = [];
let configStamp = null;

function log(message) {
    console.log(`HELPER ${message}`);
}

function check(condition, message) {
    if (!condition) {
        failures.push(message);
        log(`FAIL ${message}`);
    }
    return condition;
}

function sleep(ms) {
    return new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}

async function until(predicate, timeoutMs, stepMs = 100) {
    for (let waited = 0; waited <= timeoutMs; waited += stepMs) {
        if (predicate())
            return true;
        await sleep(stepMs);
    }
    return predicate();
}

function writeFile(path, text) {
    GLib.file_set_contents(path, text);
}

function readConfig() {
    const [, bytes] = GLib.file_get_contents(configPath);
    return JSON.parse(new TextDecoder().decode(bytes));
}

function desktop() {
    return Main.extensionManager.lookup(UUID)?.stateObj?._desktop ?? null;
}

function entries() {
    return [...(desktop()?._actors?.values() ?? [])];
}

function badStrings(value, path = 'model') {
    if (typeof value === 'string')
        return /undefined|NaN|\[object/.test(value) ? [`${path}=${JSON.stringify(value)}`] : [];
    if (value instanceof Set)
        return badStrings([...value], path);
    if (Array.isArray(value))
        return value.flatMap((item, index) => badStrings(item, `${path}[${index}]`));
    if (value && typeof value === 'object' && !(value.constructor?.name ?? '').startsWith('Cairo')) {
        return Object.entries(value).filter(([key]) => key !== 'artSurface')
            .flatMap(([key, item]) => badStrings(item, `${path}.${key}`));
    }
    return [];
}

function screenshot(path) {
    return new Promise(resolve => {
        const file = Gio.File.new_for_path(path);
        const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
        new Shell.Screenshot().screenshot(false, stream, (shooter, result) => {
            try {
                shooter.screenshot_finish(result);
                stream.close(null);
                resolve(true);
            } catch (error) {
                log(`screenshot failed: ${error}`);
                resolve(false);
            }
        });
    });
}

function once(object, signal) {
    return new Promise(resolve => {
        const id = object.connect(signal, () => {
            object.disconnect(id);
            resolve();
        });
    });
}

async function waitForStartup() {
    if (Main.layoutManager._startingUp)
        await once(Main.layoutManager, 'startup-complete');
    log('startup-complete');
    if (Main.overview.visible) {
        const hidden = once(Main.overview, 'hidden');
        Main.overview.hide();
        await hidden;
    }
    log('overview hidden');
}

// Waits (up to 5 s) for cards still showing a loading state.
function settled() {
    return until(() => entries().every(entry =>
        !/Checking|waiting|Reading/.test(`${entry.model?.value} ${entry.model?.primary}`)), 5000);
}

// Stands in for the open configurator: the extension sees the application
// name and sends drops here. Writes the file the way the real app does.
class FakeConfigurator {
    constructor() {
        this._impl = Gio.DBusExportedObject.wrapJSObject(CONFIGURATOR_XML, this);
        this._impl.export(Gio.DBus.session, CONFIGURATOR_PATH);
        this._owner = Gio.bus_own_name_on_connection(
            Gio.DBus.session, CONFIGURATOR_APP_ID, Gio.BusNameOwnerFlags.NONE, null, null);
    }

    PlaceWidget(id, monitor, anchor, x, y) {
        const config = readConfig();
        const widget = config?.widgets?.find(item => item.id === id);
        if (!widget)
            return false;
        Object.assign(widget, {monitor, anchor, x, y});
        writeFile(configPath, JSON.stringify(config));
        return true;
    }

    destroy() {
        if (this._owner) {
            Gio.bus_unown_name(this._owner);
            this._owner = 0;
        }
        this._impl.unexport();
    }
}

function checkEntries(stage) {
    const background = Main.layoutManager._backgroundGroup;
    for (const entry of entries()) {
        const {actor, widget, model} = entry;
        const name = `${stage} ${widget.id} (${widget.type})`;
        if (!check(model, `${name}: no model`))
            continue;
        check(LAYOUTS[widget.type].includes(model.layout), `${name}: layout ${model.layout}`);
        check(typeof model.title === 'string' && model.title.length > 0, `${name}: empty title`);
        for (const bad of badStrings(model))
            check(false, `${name}: ${bad}`);
        check(actor.get_parent() === background, `${name}: not in the background group`);
        const [x, y] = actor.get_position();
        const [width, height] = actor.get_size();
        check(width > 0 && height > 0, `${name}: size ${width}x${height}`);
        check(x >= 0 && y >= 0 && x + width <= MONITOR.width && y + height <= MONITOR.height,
            `${name}: ${width}x${height}+${x}+${y} is outside the monitor`);
    }
}

async function run() {
    await waitForStartup();
    const extension = Main.extensionManager.lookup(UUID);
    check(extension?.state === ACTIVE, `Widgetry state is ${extension?.state}, error ${extension?.error}`);
    const config = readConfig();
    const enabled = config.widgets.filter(widget => widget.enabled !== false);

    // Models for every widget; data-dependent ones (disk, weather) settle.
    check(await until(() => entries().length === enabled.length && entries().every(entry => entry.model), 10000),
        `expected ${enabled.length} widgets with models, have ${entries().length}`);
    await settled();
    checkEntries('initial');
    steps.push('models');

    // Steady state for the timing table (run.sh reads the log between marks).
    log('timing-start');
    await sleep(TIMING_WINDOW_MS);
    log('timing-end');
    checkEntries('steady');

    check(await screenshot(GLib.build_filenamev([out, 'desktop.png'])), 'screenshot');
    steps.push('screenshot');

    // Reposition without rebuild: move one widget, keep its actor.
    const target = entries().find(entry => entry.widget.id === 'h-note');
    target.actor._probe = 1;
    const [beforeX] = target.actor.get_position();
    const moved = readConfig();
    moved.widgets.find(widget => widget.id === 'h-note').x += 40;
    writeFile(configPath, JSON.stringify(moved));
    await sleep(1000);
    const after = entries().find(entry => entry.widget.id === 'h-note');
    check(after?.actor === target.actor && after.actor._probe === 1, 'the moved widget was rebuilt');
    check(after && after.actor.get_position()[0] - beforeX === 40, // offsets are not scaled
        `moved widget x ${after?.actor.get_position()[0]} (was ${beforeX}, expected +40)`);
    check(entries().length === enabled.length, 'reposition changed the widget count');
    steps.push('reposition');

    // A new widget means a rebuild with one more actor.
    const added = readConfig();
    added.widgets.push({id: 'h-added', type: 'clock', title: 'Added', anchor: 'bottom-right', x: 24, y: 24});
    writeFile(configPath, JSON.stringify(added));
    check(await until(() => entries().length === enabled.length + 1, 3000),
        `after adding: ${entries().length} widgets, expected ${enabled.length + 1}`);
    check(!entries().some(entry => entry.actor._probe), 'adding a widget did not rebuild');
    steps.push('add');
    configStamp = fileStamp(configPath); // the helper's last write

    // disable() removes every actor and the Desktop object.
    const actors = entries().map(entry => entry.actor);
    Main.extensionManager.disableExtension(UUID);
    await sleep(1000);
    const background = Main.layoutManager._backgroundGroup;
    check(actors.every(actor => actor.get_parent() !== background), 'actors left in the background group');
    check(!background.get_children().some(child => child instanceof St.DrawingArea),
        'drawing areas left in the background group');
    check(!Main.extensionManager.lookup(UUID)?.stateObj?._desktop, 'Desktop object survived disable()');
    steps.push('disable');

    Main.extensionManager.enableExtension(UUID);
    check(await until(() => entries().length === enabled.length + 1 && entries().every(entry => entry.model), 5000),
        `after re-enabling: ${entries().length} widgets`);
    await settled();
    checkEntries('re-enabled');
    steps.push('re-enable');

    await desktopDrag();
    configStamp = fileStamp(configPath); // the fake configurator's drop

    if (GLib.getenv('HELPER_PREFS') === '1')
        await preferences();
    check(sameFile(configStamp, fileStamp(configPath)),
        'config.json changed after the helper\'s last write (the extension or prefs wrote it)');
    steps.push('config-unchanged');
}

// Bytes, inode and mtime of a file (Minor 7: nothing but the helper writes
// the configuration during the run).
function fileStamp(path) {
    const file = Gio.File.new_for_path(path);
    const info = file.query_info('unix::inode,time::modified,time::modified-usec,standard::size',
        Gio.FileQueryInfoFlags.NONE, null);
    const [, bytes] = file.load_contents(null);
    return {
        inode: info.get_attribute_uint64('unix::inode'),
        mtime: `${info.get_attribute_uint64('time::modified')}.${info.get_attribute_uint32('time::modified-usec')}`,
        text: new TextDecoder().decode(bytes),
    };
}

function sameFile(a, b) {
    return a && b && a.inode === b.inode && a.mtime === b.mtime && a.text === b.text;
}

function prefsWindows() {
    return global.get_window_actors().map(actor => actor.meta_window)
        .filter(window => window.get_wm_class() === 'org.gnome.Shell.Extensions' ||
            window.get_gtk_application_id?.() === 'org.gnome.Shell.Extensions');
}

// Opens Widgetry's Settings through GNOME Shell (the private session bus
// activates the real prefs host), checks its window, and closes it.
async function preferences() {
    Main.extensionManager.openExtensionPrefs(UUID, '', {});
    const opened = await until(() => prefsWindows().some(window => window.get_frame_rect().width >= 1000), 20000);
    const widths = prefsWindows().map(window => window.get_frame_rect().width);
    check(opened, `no Settings window at least 1000 px wide (windows: ${JSON.stringify(widths)})`);
    log(`prefs windows ${JSON.stringify(widths)}`);
    const loaded = () => {
        try {
            return JSON.parse(new TextDecoder().decode(GLib.file_get_contents(`${out}/prefs-probe.json`)[1])).loaded;
        } catch (_error) {
            return false;
        }
    };
    check(await until(loaded, 10000), 'Settings did not finish loading (no loaded probe)');
    for (const window of prefsWindows())
        window.delete(global.get_current_time());
    check(await until(() => prefsWindows().length === 0, 5000), 'the Settings window did not close');
    await sleep(2500); // the host exits 2 s after its last window closes
    steps.push('prefs');
}

async function desktopDrag() {
    const fake = new FakeConfigurator();
    try {
        check(await until(() => desktop()?._editMode === true, 3000),
            'the configurator name did not enable desktop dragging');
        const target = entries().find(entry => entry.widget.id === 'h-note');
        check(target?.actor.reactive === true, 'desktop widgets are not reactive in edit mode');

        const shell = desktop();
        check(shell._beginDrag(target, 100, 100), 'could not start a desktop drag');
        shell._moveDrag(10000, 10000);
        shell._finishDrag(10000, 10000);

        const landed = await until(() => {
            const widget = readConfig()?.widgets?.find(item => item.id === 'h-note');
            return widget?.anchor === 'bottom-right' && widget.x === 0 && widget.y === 0;
        }, 3000);
        check(landed, 'the desktop drop did not reach the configurator');
        await sleep(300);
        const after = entries().find(entry => entry.widget.id === 'h-note');
        check(after?.widget.anchor === 'bottom-right' && after.widget.x === 0 && after.widget.y === 0,
            'the desktop actor did not follow the saved drop');
        steps.push('desktop-drag');
    } finally {
        fake.destroy();
    }
    check(await until(() => desktop()?._editMode === false, 3000),
        'closing the configurator did not leave edit mode');
    // Outside edit mode only cards with links or buttons take clicks.
    check(entries().every(entry => entry.actor.reactive === desktop()._interactive(entry)),
        'desktop widgets stayed reactive after the configurator closed');
    check(entries().some(entry => entry.actor.reactive === false),
        'cards without links or buttons took clicks');
    // Screen readers get a name for every card; the keyboard reaches clickable ones.
    check(entries().every(entry => !entry.model || entry.actor.accessible_name),
        'a card had no accessible name');
    const before = new Map(entries().map(entry => [entry, entry.actor.accessible_name]));
    check(desktop()._moveFocus(1, true), 'no card took keyboard focus');
    const focused = entries().find(entry => entry.actor.has_key_focus());
    check(focused && desktop()._focusedTarget(focused), 'the focused card had no focused target');
    const name = focused?.actor.accessible_name ?? '';
    check(name.length > before.get(focused).length && name.endsWith(before.get(focused)),
        'the focused card named no control');
    global.stage.set_key_focus(null);
    check(desktop()._focus === null, 'focus stayed on a card after leaving it');
}

let started = false;

export default class Helper {
    enable() {
        if (started) // re-enabled by the Shell while it disables Widgetry
            return;
        started = true;
        log('loaded'); // run.sh: the Shell can load extensions here
        run().catch(error => {
            failures.push(`helper crashed: ${error}\n${error.stack}`);
        }).finally(() => {
            writeFile(GLib.build_filenamev([out, 'result.json']),
                JSON.stringify({ok: failures.length === 0, steps, failures}, null, 1));
            log(`done ok=${failures.length === 0}`);
            global.context.terminate();
        });
    }

    disable() {
    }
}
