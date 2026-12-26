// Smoke test of the preferences through GNOME Shell's real prefs host code
// (PARITY_PLAN.md 5.4.7). Run by tests/prefs/host-env.sh, never directly.
//
// It loads the host's gresource, constructs the real ExtensionPrefsDialog
// (which imports and runs the extension's prefs.js), drives real widgets,
// checks every change on disk, and models the host's exit 2 s after close.
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

import {processesMatching} from '../js/helpers.js';

const env = name => GLib.getenv(name);
for (const name of ['WIDGETRY_PREFS_GRESOURCE', 'WIDGETRY_PREFS_EXTENSION', 'WIDGETRY_PREFS_WORK']) {
    if (!env(name)) {
        printerr(`run tests/prefs/host-env.sh, not this file (${name} is unset)`);
        System.exit(2);
    }
}

Gio.Resource.load(env('WIDGETRY_PREFS_GRESOURCE'))._register();
imports.package.initFormat();
Adw.init();

const {ExtensionPrefsDialog} = await import('resource:///org/gnome/Shell/Extensions/js/extensionPrefsDialog.js');

const UUID = 'widgetry@brent-holden.github.io';
const OUT = env('WIDGETRY_PREFS_OUT');
const extensionDir = Gio.File.new_for_path(env('WIDGETRY_PREFS_EXTENSION'));
const {CONFIGURATOR_PATH, CONFIGURATOR_INTERFACE, CONFIGURATOR_PREFS_NAME} =
    await import(extensionDir.get_child('lib/editorlink.js').get_uri());
const {cardOrigin} = await import(extensionDir.get_child('lib/scene.js').get_uri());
const {VERSION} = await import(extensionDir.get_child('lib/version.js').get_uri());
const [, metadataBytes] = extensionDir.get_child('metadata.json').load_contents(null);
const metadata = JSON.parse(new TextDecoder().decode(metadataBytes));
const configPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'widgetry', 'config.json']);
const failures = [];
const steps = [];
const measurements = {};
// Captured for the disposal checks: a late update to a closed editor would
// show up as a GJS/GTK warning. Keep writing them so failures stay visible.
const warnings = [];
const warningDecoder = new TextDecoder();
GLib.log_set_writer_func((level, fields) => {
    const raw = fields.MESSAGE;
    if (raw) {
        const text = typeof raw === 'string'
            ? raw : warningDecoder.decode(Uint8Array.from(Object.values(raw)));
        warnings.push(text);
        printerr(text);
    }
    return GLib.LogWriterOutput.HANDLED;
});

function check(condition, message) {
    if (!condition) {
        failures.push(message);
        printerr(`FAIL ${message}`);
    }
    return condition;
}

function sleep(ms) {
    return new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}

async function until(predicate, timeoutMs = 2000, stepMs = 10) {
    const start = GLib.get_monotonic_time();
    while ((GLib.get_monotonic_time() - start) / 1000 <= timeoutMs) {
        if (predicate())
            return true;
        await sleep(stepMs);
    }
    return predicate();
}

// Answers an AlertDialog the way a user would: once it is on screen and
// its open animation is over, by clicking the response's button. Then waits
// until it has gone.
async function respond(dialog, response) {
    check(await until(() => dialog.get_mapped()), `dialog "${dialog.get_heading()}" never appeared`);
    await sleep(600);
    const label = dialog.get_response_label(response);
    const button = descendants(dialog, child => child instanceof Gtk.Button && child.get_label?.() === label)[0];
    if (!check(button, `dialog "${dialog.get_heading()}" has no "${label}" button`))
        return;
    button.emit('clicked');
    check(await until(() => !dialog.get_mapped()), `dialog "${dialog.get_heading()}" did not close`);
}

function readText() {
    try {
        const [, bytes] = GLib.file_get_contents(configPath);
        return new TextDecoder().decode(bytes);
    } catch (_error) {
        return null;
    }
}

function readConfig() {
    const text = readText();
    try {
        return text === null ? null : JSON.parse(text);
    } catch (_error) {
        return null;
    }
}

function onDisk(id) {
    return readConfig()?.widgets?.find(widget => widget.id === id) ?? null;
}

// Shared CI runners are much slower than real hardware, so CI scales the
// latency limits (WIDGETRY_TIMING_SCALE=5); local runs keep the strict 200 ms.
// The measured maximum is always reported in measurements.opLatencyMaxMs.
const TIMING_SCALE = Math.max(1, Number(GLib.getenv('WIDGETRY_TIMING_SCALE')) || 1);

// Waits until predicate(config on disk) holds; each op must land within 200 ms
// (times TIMING_SCALE).
async function landed(label, predicate, limitMs = 200) {
    limitMs *= TIMING_SCALE;
    const start = GLib.get_monotonic_time();
    const ok = await until(() => {
        const config = readConfig();
        try {
            return config !== null && predicate(config);
        } catch (_error) {
            return false;
        }
    }, limitMs + 300, 5);
    const elapsed = (GLib.get_monotonic_time() - start) / 1000;
    measurements.opLatencyMaxMs = Math.max(measurements.opLatencyMaxMs ?? 0, Math.round(elapsed));
    check(ok, `${label}: not on disk`);
    check(!ok || elapsed <= limitMs, `${label}: took ${elapsed.toFixed(0)} ms to reach disk (limit ${limitMs})`);
    return ok;
}

function descendants(widget, predicate, found = []) {
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
        if (predicate(child))
            found.push(child);
        descendants(child, predicate, found);
    }
    return found;
}

function rowTitled(root, type, title) {
    return descendants(root, child => child instanceof type && child.get_title?.() === title)[0] ?? null;
}

// A PNG of a window's content (a WidgetPaintable cannot paint a toplevel).
async function screenshot(window, name) {
    const widget = window.get_first_child();
    await sleep(300); // let at least one frame draw
    const width = widget.get_width();
    const height = widget.get_height();
    if (!check(width > 0 && height > 0, `${name}: nothing to capture`))
        return;
    const paintable = new Gtk.WidgetPaintable({widget});
    const snapshot = new Gtk.Snapshot();
    paintable.snapshot(snapshot, width, height);
    const node = snapshot.to_node();
    if (!check(node !== null, `${name}: the window drew nothing`))
        return;
    window.get_renderer().render_texture(node, null).save_to_png(`${OUT}/${name}.png`);
}

function extensionObject() {
    return {
        uuid: UUID, dir: extensionDir, path: extensionDir.get_path(), metadata, hasPrefs: true,
        type: 2, state: 1, enabled: true,
    };
}

// Opens the real dialog; resolves {dialog, editor} once it has loaded.
async function openDialog() {
    const extension = extensionObject();
    const dialog = new ExtensionPrefsDialog(extension);
    await new Promise(resolve => dialog.connect('loaded', () => resolve()));
    dialog.present();
    const editor = extension.stateObj?._editor;
    check(editor, 'prefs.js did not build the editor');
    await editor.ready;
    await until(() => dialog.get_width() > 0);
    return {dialog, editor};
}

// -- A fake org.gnome.Shell on the private session bus (step 12) -------------
const SHELL_XML = `<node><interface name="org.gnome.Shell.Extensions">
  <method name="GetExtensionInfo"><arg type="s" direction="in"/><arg type="a{sv}" direction="out"/></method>
  <method name="EnableExtension"><arg type="s" direction="in"/><arg type="b" direction="out"/></method>
</interface></node>`;

class FakeShell {
    constructor() {
        this.enabled = false;
        this.calls = [];
        this._impl = Gio.DBusExportedObject.wrapJSObject(SHELL_XML, this);
        this._impl.export(Gio.DBus.session, '/org/gnome/Shell');
        this._owner = 0;
    }

    own() {
        return new Promise(resolve => {
            this._owner = Gio.bus_own_name_on_connection(Gio.DBus.session, 'org.gnome.Shell',
                Gio.BusNameOwnerFlags.NONE, () => resolve(), () => resolve());
        });
    }

    unown() {
        Gio.bus_unown_name(this._owner);
        this._impl.unexport();
    }

    GetExtensionInfo(uuid) {
        this.calls.push(['GetExtensionInfo', uuid]);
        return {
            uuid: new GLib.Variant('s', uuid),
            state: new GLib.Variant('d', this.enabled ? 1 : 2),
            enabled: new GLib.Variant('b', this.enabled),
        };
    }

    EnableExtension(uuid) {
        this.calls.push(['EnableExtension', uuid]);
        this.enabled = true;
        return true;
    }
}

// -- Steps -----------------------------------------------------------------------
async function n16() {
    // Pages exist as soon as fillPreferencesWindow returns, and it returns
    // undefined: GNOME 46 does not await it.
    const prefsModule = await import(extensionDir.get_child('prefs.js').get_uri());
    const prefs = new prefsModule.default({...metadata, dir: extensionDir, path: extensionDir.get_path()});
    const probe = new Adw.PreferencesWindow();
    const returned = prefs.fillPreferencesWindow(probe);
    check(returned === undefined, `fillPreferencesWindow returned ${returned}`);
    check(probe.visible_page !== null, 'no visible page right after fillPreferencesWindow');
    await prefs._editor.ready;
    prefs._editor.close();
    probe.close();
    steps.push('n16');
}

async function layout(dialog, editor) {
    const [minWidth] = dialog.measure(Gtk.Orientation.HORIZONTAL, -1);
    const [minHeight] = dialog.measure(Gtk.Orientation.VERTICAL, minWidth);
    measurements.window = [dialog.get_width(), dialog.get_height()];
    measurements.minimum = [minWidth, minHeight];
    check(minWidth <= 1024 && minHeight <= 640, `minimum size ${minWidth}x${minHeight} exceeds 1024x640`);
    measurements.defaultSize = [dialog.default_width, dialog.default_height];
    check(dialog.default_width === 1100 && dialog.default_height === 720,
        `default size ${measurements.defaultSize}, expected 1100x720`);
    await screenshot(dialog, 'prefs-list');
    editor.previewRow.activate();
    await until(() => editor.canvas.widget.get_mapped() && editor.canvas.widget.get_width() > 0);
    await sleep(100);
    measurements.canvas = [editor.canvas.widget.get_width(), editor.canvas.widget.get_height()];
    check(measurements.canvas[0] >= 1000, `canvas is ${measurements.canvas[0]} px wide at 1100 (needs 1000)`);
    await screenshot(dialog, 'prefs-canvas');
    steps.push('layout');
}

async function canvasDrag(dialog, editor) {
    // The canvas page is showing. Drag the CPU card far to the bottom-left:
    // it clamps on screen and re-anchors to that corner at (0, 0).
    const cpu = editor.store.config.widgets.find(widget => widget.type === 'cpu');
    const frame = editor.canvas.frame();
    const card = editor.canvas.cards().find(item => item.entry.widget.id === cpu.id);
    if (!check(card, 'the CPU card is not on the canvas'))
        return;
    const x = frame.ox + (card.x + card.width / 2) * frame.scale;
    const y = frame.oy + (card.y + card.height / 2) * frame.scale;
    check(editor.canvas.hitTest(x, y) === cpu.id, 'the hit test missed the CPU card');
    const gesture = editor.canvas.gesture;
    // A click (and a 1 px twitch) only selects: the file stays byte-identical.
    const before = readText();
    const writes = editor.store.stats.writes;
    gesture.emit('drag-begin', x, y);
    gesture.emit('drag-end', 0, 0);
    gesture.emit('drag-begin', x, y);
    gesture.emit('drag-update', 1, 0);
    gesture.emit('drag-end', 1, 0);
    await sleep(300);
    check(readText() === before && editor.store.stats.writes === writes, 'a click on a card changed the file');
    check(editor.canvas.selectedId === cpu.id, 'a click did not select the card');
    gesture.emit('drag-begin', x, y);
    check(editor.canvas.selectedId === cpu.id, 'dragging did not select the card');
    for (let step = 1; step <= 10; step++)
        gesture.emit('drag-update', -400 * step, 300 * step);
    await sleep(200);
    check(onDisk(cpu.id)?.anchor === 'top-right', 'the anchor changed before the release');
    gesture.emit('drag-end', -4000, 3000);
    await landed('drag to the bottom-left', config => {
        const widget = config.widgets.find(item => item.id === cpu.id);
        return widget.anchor === 'bottom-left' && widget.x === 0 && widget.y === 0;
    });
    dialog.pop_subpage();
    await sleep(50);
    steps.push('drag');
}

async function canvasResize(dialog, editor) {
    // Reopen the canvas page and drag the selected card's right handle, then
    // its left handle. The opposite edge stays fixed and size becomes Custom.
    editor.previewRow.activate();
    await until(() => editor.canvas.widget.get_mapped() && editor.canvas.widget.get_width() > 0);
    await sleep(100);
    const cpu = editor.store.config.widgets.find(widget => widget.type === 'cpu');
    const gesture = editor.canvas.gesture;
    const appScale = editor.store.config.appearance.scale;
    let frame = editor.canvas.frame();
    let card = editor.canvas.cards().find(item => item.entry.widget.id === cpu.id);
    if (!check(card, 'resize: the CPU card is not on the canvas'))
        return;
    const centreX = frame.ox + (card.x + card.width / 2) * frame.scale;
    const centreY = frame.oy + (card.y + card.height / 2) * frame.scale;
    gesture.emit('drag-begin', centreX, centreY);
    gesture.emit('drag-end', 0, 0);
    check(editor.canvas.selectedId === cpu.id, 'resize: a click did not select the card');

    const rightX = frame.ox + (card.x + card.entry.widget.width * appScale) * frame.scale;
    const rightY = frame.oy + (card.y + card.entry.height * appScale / 2) * frame.scale;
    check(editor.canvas.handleAt(rightX, rightY) === 'right', 'resize: the right handle was not hit');
    const startWidth = card.entry.widget.width;
    const rightDelta = 60 * appScale * frame.scale;
    gesture.emit('drag-begin', rightX, rightY);
    gesture.emit('drag-update', rightDelta, 0);
    gesture.emit('drag-end', rightDelta, 0);
    await landed('canvas resize right', config => {
        const widget = config.widgets.find(item => item.id === cpu.id);
        return widget.width === startWidth + 60 && !widget.size;
    });

    frame = editor.canvas.frame();
    card = editor.canvas.cards().find(item => item.entry.widget.id === cpu.id);
    const before = onDisk(cpu.id);
    const rightEdge = before.x + before.width;
    const leftX = frame.ox + card.x * frame.scale;
    const leftY = frame.oy + (card.y + card.entry.height * appScale / 2) * frame.scale;
    check(editor.canvas.handleAt(leftX, leftY) === 'left', 'resize: the left handle was not hit');
    const leftDelta = 30 * appScale * frame.scale;
    gesture.emit('drag-begin', leftX, leftY);
    gesture.emit('drag-update', leftDelta, 0);
    gesture.emit('drag-end', leftDelta, 0);
    await landed('canvas resize left', config => {
        const widget = config.widgets.find(item => item.id === cpu.id);
        return widget.width === before.width - 30 && widget.x + widget.width === rightEdge &&
            !widget.size;
    });

    // A vertical-only drag is not a resize: no write and the size preset stays.
    const {ops} = await import(extensionDir.get_child('lib/store.js').get_uri());
    check(editor.apply(ops.place(cpu.id, {size: 'medium'})), 'resize: could not set a size preset');
    await landed('resize size preset', config => {
        const widget = config.widgets.find(item => item.id === cpu.id);
        return widget.size === 'medium';
    });
    frame = editor.canvas.frame();
    card = editor.canvas.cards().find(item => item.entry.widget.id === cpu.id);
    const verticalX = frame.ox + (card.x + card.entry.widget.width * appScale) * frame.scale;
    const verticalY = frame.oy + (card.y + card.entry.height * appScale / 2) * frame.scale;
    const beforeVertical = readText();
    const writes = editor.store.stats.writes;
    gesture.emit('drag-begin', verticalX, verticalY);
    gesture.emit('drag-update', 0, 120);
    gesture.emit('drag-end', 0, 120);
    await sleep(300);
    check(readText() === beforeVertical && editor.store.stats.writes === writes,
        'a vertical-only handle drag wrote the config');
    check(onDisk(cpu.id)?.size === 'medium',
        'a vertical-only handle drag cleared the size preset');

    // Out and back restores the starting width and size.
    const beforeZero = readText();
    const zeroDelta = 40 * appScale * frame.scale;
    gesture.emit('drag-begin', verticalX, verticalY);
    gesture.emit('drag-update', zeroDelta, 0);
    gesture.emit('drag-update', 0, 0);
    gesture.emit('drag-end', 0, 0);
    await sleep(300);
    check(readText() === beforeZero, 'a zero-net handle drag changed the config');
    check(onDisk(cpu.id)?.size === 'medium', 'a zero-net handle drag cleared the size');

    // Handles live in the zoomed card space. At 200% font scale the physical
    // edge must still hit, and a point outside the logical hit radius miss.
    const {RESIZE_HANDLE_HIT_RADIUS, zoomFor} =
        await import(extensionDir.get_child('lib/render.js').get_uri());
    editor.apply(ops.setField(cpu.id, 'font_scale', 2));
    await landed('resize font zoom', config =>
        config.widgets.find(widget => widget.id === cpu.id)?.font_scale === 2);
    await until(() => editor.scene.entry(cpu.id)?.widget.font_scale === 2);
    frame = editor.canvas.frame();
    card = editor.canvas.cards().find(item => item.entry.widget.id === cpu.id);
    const zoom = zoomFor(card.entry.widget.width, 2);
    check(zoom > 1, 'resize: the font scale did not zoom the card');
    const zoomRightX = frame.ox + (card.x + card.entry.widget.width * appScale) * frame.scale;
    const zoomRightY = frame.oy + (card.y + card.entry.height * appScale / 2) * frame.scale;
    check(editor.canvas.handleAt(zoomRightX, zoomRightY) === 'right',
        'resize: the zoomed right handle was not hit');
    const zoomTopRightY = frame.oy + card.y * frame.scale;
    check(editor.canvas.handleAt(zoomRightX, zoomTopRightY) === 'top-right',
        'resize: the zoomed corner handle was not hit');
    const outsideX = zoomRightX +
        (RESIZE_HANDLE_HIT_RADIUS + 2) * zoom * appScale * frame.scale;
    check(editor.canvas.handleAt(outsideX, zoomRightY) === null,
        'resize: a point outside the zoomed hit radius hit a handle');
    editor.apply(ops.setField(cpu.id, 'font_scale', null));
    await landed('resize font zoom restored', config =>
        !('font_scale' in config.widgets.find(widget => widget.id === cpu.id)));
    await until(() => editor.scene.entry(cpu.id)?.widget.font_scale === undefined);
    dialog.pop_subpage();
    await sleep(50);
    steps.push('resize');
}

// Stack members share the leader's geometry in prefs too: only the leader
// exposes handles, and resizing it must leave the member and stack layout
// intact.
async function canvasStackResize(dialog, editor) {
    const {ops} = await import(extensionDir.get_child('lib/store.js').get_uri());
    editor.previewRow.activate();
    await until(() => editor.canvas.widget.get_mapped() && editor.canvas.widget.get_width() > 0);
    await sleep(100);
    const leaderId = editor.addWidget('note');
    const memberId = editor.addWidget('note');
    if (!check(leaderId && memberId, 'stack resize: could not add the note cards'))
        return;
    await landed('stack resize notes added', config =>
        config.widgets.some(widget => widget.id === leaderId) &&
        config.widgets.some(widget => widget.id === memberId), 1000);
    editor.apply(ops.place(leaderId, {
        stack: 'canvas-resize-stack', anchor: 'top-left', monitor: 0,
        x: 32, y: 500, width: 220,
    }));
    editor.apply(ops.place(memberId, {
        stack: 'canvas-resize-stack', anchor: 'top-left', monitor: 0,
        x: 32, y: 500, width: 160,
    }));
    const stacked = () => {
        const cards = editor.canvas.cards();
        const leader = cards.find(card => card.entry.widget.id === leaderId);
        const member = cards.find(card => card.entry.widget.id === memberId);
        return leader?.leaderId === leaderId && member?.leaderId === leaderId ? {leader, member} : null;
    };
    check(await until(() => stacked() !== null), 'stack resize: the cards never formed a stack');
    let pair = stacked();
    if (!pair)
        return;
    const frame = editor.canvas.frame();
    const appScale = editor.store.config.appearance.scale;
    const gesture = editor.canvas.gesture;

    // The member has no handles, even though its card shares the leader's rect.
    editor.canvas.select(memberId);
    pair = stacked();
    const memberRightX = frame.ox + (pair.member.x + pair.member.width) * frame.scale;
    const memberRightY = frame.oy + (pair.member.y + pair.member.height / 2) * frame.scale;
    check(editor.canvas.handleAt(memberRightX, memberRightY) === null,
        'stack resize: a non-leader prefs card exposed a handle');

    editor.canvas.select(leaderId);
    pair = stacked();
    const rightX = frame.ox +
        (pair.leader.x + pair.leader.entry.widget.width * appScale) * frame.scale;
    const rightY = frame.oy +
        (pair.leader.y + pair.leader.entry.height * appScale / 2) * frame.scale;
    check(editor.canvas.handleAt(rightX, rightY) === 'right',
        'stack resize: the leader handle was not hit');
    const delta = 40 * appScale * frame.scale;
    gesture.emit('drag-begin', rightX, rightY);
    gesture.emit('drag-update', delta, 0);
    gesture.emit('drag-end', delta, 0);
    await landed('canvas stack resize', config => {
        const widget = config.widgets.find(item => item.id === leaderId);
        return widget.width === 260 && !widget.size;
    });
    check(onDisk(memberId)?.width === 160, 'stack resize: the member width changed');
    pair = stacked();
    check(pair && pair.member.x === pair.leader.x && pair.member.width === pair.leader.width &&
        pair.member.y > pair.leader.y, 'stack resize: the prefs stack layout collapsed');

    editor.apply(ops.place(leaderId, {stack: null}));
    editor.apply(ops.place(memberId, {stack: null}));
    editor.removeWidget(leaderId);
    editor.removeWidget(memberId);
    await landed('stack resize notes removed', config =>
        !config.widgets.some(widget => widget.id === leaderId || widget.id === memberId), 1000);
    dialog.pop_subpage();
    await sleep(50);
    steps.push('stack-resize');
}

// The extension sends desktop drops to the open Settings window over D-Bus.
async function desktopPlacement(editor) {
    const clock = editor.store.config.widgets.find(widget => widget.type === 'clock');
    const saved = await new Promise(resolve => {
        Gio.DBus.session.call(
            CONFIGURATOR_PREFS_NAME, CONFIGURATOR_PATH, CONFIGURATOR_INTERFACE, 'PlaceWidget',
            new GLib.Variant('(sisii)', [clock.id, 0, 'bottom-right', 17, 19]),
            new GLib.VariantType('(b)'), Gio.DBusCallFlags.NONE, 2000, null,
            (connection, result) => {
                try {
                    const [answer] = connection.call_finish(result).recursiveUnpack();
                    resolve(answer);
                } catch (error) {
                    check(false, `desktop placement D-Bus call failed: ${error}`);
                    resolve(false);
                }
            });
    });
    check(saved, 'the Settings window refused a desktop placement');
    await landed('desktop placement', config => {
        const widget = config.widgets.find(item => item.id === clock.id);
        return widget.anchor === 'bottom-right' && widget.x === 17 && widget.y === 19;
    });

    const resized = await new Promise(resolve => {
        Gio.DBus.session.call(
            CONFIGURATOR_PREFS_NAME, CONFIGURATOR_PATH, CONFIGURATOR_INTERFACE, 'ResizeWidget',
            new GLib.Variant('(siii)', [clock.id, 333, 21, 22]),
            new GLib.VariantType('(b)'), Gio.DBusCallFlags.NONE, 2000, null,
            (connection, result) => {
                try {
                    const [answer] = connection.call_finish(result).recursiveUnpack();
                    resolve(answer);
                } catch (error) {
                    check(false, `desktop resize D-Bus call failed: ${error}`);
                    resolve(false);
                }
            });
    });
    check(resized, 'the Settings window refused a desktop resize');
    await landed('desktop resize', config => {
        const widget = config.widgets.find(item => item.id === clock.id);
        return widget.width === 333 && widget.x === 21 && widget.y === 22 && !widget.size;
    });
    steps.push('desktop-placement');
}

async function editorForms(dialog, editor) {
    const clock = editor.store.config.widgets.find(widget => widget.type === 'clock');
    editor.rows.get(clock.id).activate();
    await until(() => editor.editing?.page.get_mapped());
    check(editor.editing?.id === clock.id, 'activating the row did not open its editor');
    await sleep(100);
    const reduced = editor.editing.canvas.widget;
    measurements.reducedCanvasHeight = reduced.get_height();
    check(reduced.get_height() >= 180, `reduced canvas is ${reduced.get_height()} px tall (needs 180)`);
    check(editor.editing.clamp instanceof Adw.Clamp, 'editor groups are not clamped');
    await screenshot(dialog, 'prefs-editor');

    const groups = editor.editing.groups;
    const title = rowTitled(groups, Adw.EntryRow, 'Title');
    title.set_text('Studio');
    title.emit('apply');
    await landed('title', () => onDisk(clock.id)?.title === 'Studio');
    // Typing saves after a short pause, without Enter (like the Python editor).
    title.set_text('Studio typed');
    await landed('title typed without Enter', () => onDisk(clock.id)?.title === 'Studio typed', 600);
    title.set_text('Studio');
    title.emit('apply');
    await landed('title applied', () => onDisk(clock.id)?.title === 'Studio');
    // The editor's switch and the list's switch stay in step.
    rowTitled(groups, Adw.SwitchRow, 'Show on desktop').set_active(false);
    await landed('hidden from the editor', () => onDisk(clock.id)?.enabled === false);
    check(editor.rows.get(clock.id).toggle.get_active() === false, 'the list switch did not follow the editor');
    editor.rows.get(clock.id).toggle.set_active(true);
    await landed('shown from the list', () => onDisk(clock.id)?.enabled === true);
    check(rowTitled(groups, Adw.SwitchRow, 'Show on desktop').get_active(), 'the editor switch did not follow the list');
    const seconds = rowTitled(groups, Adw.SwitchRow, 'Show seconds');
    seconds.set_active(true);
    await landed('show_seconds', () => onDisk(clock.id)?.options.show_seconds === true);
    const width = rowTitled(groups, Adw.SpinRow, 'Width');
    width.set_value(310);
    await landed('width', () => onDisk(clock.id)?.width === 310);
    const corner = rowTitled(groups, Adw.ComboRow, 'Corner');
    corner.set_selected(0);
    await landed('corner', () => onDisk(clock.id)?.anchor === 'top-left');

    // Per-widget appearance: custom yellow at 50%, globals untouched.
    rowTitled(editor.editing.groups, Adw.SwitchRow, 'Custom appearance').set_active(true);
    await sleep(100);
    rowTitled(editor.editing.groups, Adw.ComboRow, 'Accent').set_selected(4);
    rowTitled(editor.editing.groups, Adw.SpinRow, 'Opacity').set_value(0.5);
    await landed('widget appearance', config => {
        const widget = config.widgets.find(item => item.id === clock.id);
        return widget.accent === 'yellow' && widget.opacity === 0.5;
    });
    check(readConfig().appearance.accent !== 'yellow', 'the widget accent changed the global accent');
    dialog.pop_subpage();
    await sleep(50);

    const theme = editor.appearanceRows.theme;
    theme.set_selected(2);
    await landed('theme', config => config.appearance.theme === 'dark');
    editor.appearanceRows.accent.set_selected(6);
    await landed('accent', config => config.appearance.accent === 'purple');
    editor.appearanceRows.blur.set_active(false);
    await landed('frosted glass', config => config.appearance.blur === false);
    steps.push('forms');
}

async function fontOverrides(dialog, editor) {
    const {ops} = await import(extensionDir.get_child('lib/store.js').get_uri());
    const id = editor.addWidget('clock');
    await landed('font clock added', config => config.widgets.some(widget => widget.id === id));
    // A family from another machine must survive opening the editor.
    editor.apply(ops.setField(id, 'font_family', 'NoSuchFamily'));
    await landed('uninstalled family', config =>
        config.widgets.find(widget => widget.id === id)?.font_family === 'NoSuchFamily');
    editor.apply(ops.setField(id, 'font_scale', 1.25));
    await landed('font scale preset', config =>
        config.widgets.find(widget => widget.id === id)?.font_scale === 1.25);
    const page = editor.openEditor(id);
    await until(() => page.get_mapped());
    const family = rowTitled(editor.editing.groups, Adw.ComboRow, 'Font family');
    check(family, 'the Font group has no family row');
    const model = family.get_model();
    const labels = [];
    for (let index = 0; index < model.get_n_items(); index++)
        labels.push(model.get_string(index));
    check(labels[1] === 'NoSuchFamily (not installed)',
        `font family entries: ${JSON.stringify(labels.slice(0, 3))}`);
    check(family.get_selected() === 1, 'the uninstalled family is not selected');
    const before = readText();
    await sleep(200);
    check(readText() === before, 'opening the font editor rewrote the configuration');
    check(onDisk(id)?.font_family === 'NoSuchFamily',
        'merely opening the editor replaced the uninstalled family');

    const size = rowTitled(editor.editing.groups, Adw.SpinRow, 'Font size');
    check(size, 'the Font group has no size row');
    check(Math.round(size.get_value()) === 125,
        `the Font size row did not preserve 125% (shows ${size.get_value()})`);
    size.set_value(150);
    await landed('font scale', config =>
        config.widgets.find(widget => widget.id === id)?.font_scale === 1.5);
    size.set_value(100);
    await landed('font scale inherited', config =>
        !('font_scale' in config.widgets.find(widget => widget.id === id)));
    family.set_selected(0);
    await landed('font family inherited', config =>
        !('font_family' in config.widgets.find(widget => widget.id === id)));
    dialog.pop_subpage();
    await until(() => !page.get_mapped());
    editor.removeWidget(id);
    await landed('font clock removed', config =>
        !config.widgets.some(widget => widget.id === id), 1000);
    steps.push('fonts');
}

// Waits until the registry stops changing (a previous config write can leave
// a short-lived reload timer), so leak checks compare like with like.
async function settledRegistrySize(editor) {
    let previous = -1;
    let stable = 0;
    for (let attempt = 0; attempt < 40; attempt++) {
        const size = editor.registry.size;
        stable = size === previous ? stable + 1 : 0;
        // Longer than the editor's 150 ms reload and 300 ms text-save timers.
        if (stable >= 8)
            return size;
        previous = size;
        await sleep(50);
    }
    return previous;
}

async function galleryPreview(editor) {
    const {WIDGET_TYPES} = await import(extensionDir.get_child('lib/optionspec.js').get_uri());
    const types = Object.keys(WIDGET_TYPES);
    const registrySize = await settledRegistrySize(editor);
    const configIds = () => new Set(editor.store.config.widgets.map(widget => widget.id));
    const beforeIds = configIds();

    const addDialog = editor.showAddDialog();
    check(await until(() => addDialog.get_mapped()), 'the gallery never appeared');
    await sleep(600); // a user picks after the dialog has opened
    await screenshot(editor.window, 'prefs-gallery');
    check(editor.registry.size === registrySize + 1,
        `the open gallery did not track one refresh source (${registrySize} -> ${editor.registry.size})`);
    // Rows and their + buttons survive search; activation only previews.
    check(types.every(type => addDialog.rows[type] instanceof Adw.ActionRow),
        'the gallery lost catalog rows');
    check(types.every(type => addDialog.rows[type].addButton instanceof Gtk.Button),
        'gallery rows lost their add buttons');
    const all = addDialog.search('');
    check(all.length === types.length, `empty search returned ${all.length} types`);
    check(types.every(type => addDialog.rows[type].visible), 'empty search hid rows');
    check(JSON.stringify(addDialog.search('music')) === '["now_playing"]', 'gallery search failed');
    check(!addDialog.rows.disk.visible && addDialog.rows.now_playing.visible,
        'search did not filter rows');
    addDialog.search('');
    check(addDialog.rows.disk.visible, 'clearing search did not restore rows');

    const diskCount = editor.store.config.widgets.filter(widget => widget.type === 'disk').length;
    addDialog.rows.disk.activate();
    check(addDialog.get_mapped(), 'activating a row closed the gallery');
    check(addDialog.currentType === 'disk', 'activating a row did not select the type');
    check(addDialog.previewModel, 'activating a row did not draw a preview');
    check(editor.store.config.widgets.filter(widget => widget.type === 'disk').length === diskCount,
        'activating a row added a widget');

    // The + suffix button adds immediately.
    addDialog.rows.disk.addButton.emit('clicked');
    check(await until(() => !addDialog.get_mapped()), 'the + button did not close the gallery');
    check(await until(() => editor.store.config.widgets.some(widget => widget.type === 'disk')),
        'the + button did not add a widget');
    const afterAdd = await settledRegistrySize(editor);
    check(afterAdd === registrySize,
        `the + button leaked registry items ${registrySize} -> ${afterAdd}`);
    const disk = editor.store.config.widgets.find(widget => widget.type === 'disk');
    editor.removeWidget(disk.id);
    await landed('gallery + cleanup', config => !config.widgets.some(widget => widget.id === disk.id));
    const secondBase = await settledRegistrySize(editor);
    check(secondBase === registrySize,
        `the gallery did not return to its baseline ${registrySize} -> ${secondBase}`);

    // Closing without adding must also release the refresh source.
    const second = editor.showAddDialog();
    check(await until(() => second.get_mapped()), 'the second gallery never appeared');
    await sleep(600);
    check(editor.registry.size === secondBase + 1,
        `the reopened gallery did not track one refresh source (${secondBase} -> ${editor.registry.size})`);
    second.close();
    check(await until(() => !second.get_mapped()), 'closing the gallery did not unmap it');
    const afterClose = await settledRegistrySize(editor);
    check(afterClose === secondBase,
        `closing the gallery leaked registry items ${secondBase} -> ${afterClose}`);
    const afterIds = configIds();
    check(afterIds.size === beforeIds.size && [...beforeIds].every(id => afterIds.has(id)),
        'closing the gallery changed the configured widgets');
    steps.push('gallery-preview');
}

async function listOps(dialog, editor) {
    // Opening/showing the gallery must not start commands, online fetches or
    // reader work. Patch every live source the preview could reach.
    const liveCalls = [];
    const restore = [];
    const watch = (object, names) => {
        for (const name of names) {
            const hadOwn = Object.hasOwn(object, name);
            const original = object[name];
            object[name] = (...args) => {
                liveCalls.push(name);
                return original.apply(object, args);
            };
            restore.push(() => {
                if (hadOwn)
                    object[name] = original;
                else
                    delete object[name];
            });
        }
    };
    watch(editor.providers, ['command', 'netperf', 'nowPlaying', 'devices', 'updates', 'nvidia']);
    watch(editor.online, ['data']);
    watch(editor.weather, ['get']);
    watch(editor.photos, ['data']);
    watch(editor.timers, ['state']);
    watch(editor.disks, ['read']);
    watch(editor.gpu, ['read']);

    check(editor.previewStats && editor.previewStats !== editor.stats,
        'the gallery does not have an isolated stats provider');
    check(!('sampleForPreview' in editor.scene),
        'Scene still exposes the shared-provider preview sampler');
    const registrySize = editor.registry.size;
    const addDialog = editor.showAddDialog();
    check(await until(() => addDialog.get_mapped()), 'the Add dialog never appeared');
    await sleep(600); // a user picks after the dialog has opened
    check(JSON.stringify(addDialog.search('music')) === '["now_playing"]', 'gallery search failed');
    check(!addDialog.rows.disk.visible && addDialog.rows.now_playing.visible, 'search did not filter rows');
    addDialog.search('');
    check(addDialog.rows.disk.visible, 'clearing the search did not show every row');
    // Row activation only selects/previews now; the + button or add() adds.
    addDialog.rows.disk.activate();
    check(addDialog.get_mapped(), 'activating a row closed the Add dialog');
    check(addDialog.previewModel, 'activating a row did not draw a preview');
    check(!editor.store.config.widgets.some(widget => widget.type === 'disk'),
        'activating a row added a widget');
    const preview = addDialog.show('disk');
    check(preview?.model, 'the disk preview has no model');
    check(Number.isFinite(preview?.height) && preview.height > 0, 'the disk preview has no height');
    // A type that is not on the desktop must still show real local values:
    // the dialog samples /proc,/sys through its isolated previewStats, not
    // Scene.preview or the scene's stats provider.
    const {formatDuration} = await import(extensionDir.get_child('lib/stats.js').get_uri());
    const uptime = addDialog.show('uptime');
    check(uptime?.model, 'the uptime preview has no model');
    check(await until(() => editor.previewStats.snapshot.uptime > 0 &&
        addDialog.previewModel?.value === formatDuration(editor.previewStats.snapshot.uptime)),
    'the uptime preview did not use the isolated stats sample');
    check(liveCalls.length === 0, `the gallery touched live sources: ${liveCalls.join(', ')}`);
    for (const undo of restore)
        undo();
    addDialog.add('disk');
    check(await until(() => !addDialog.get_mapped()), 'the Add dialog did not close');
    check(await until(() => editor.registry.size === registrySize),
        `the gallery leaked registry items ${registrySize} -> ${editor.registry.size}`);
    await landed('add disk', config => config.widgets.some(widget => widget.type === 'disk'));
    const disk = editor.store.config.widgets.find(widget => widget.type === 'disk');
    // The new card occupies a free rectangle, not an overlapping one.
    const area = editor.canvas.frame().area;
    const scale = editor.store.config.appearance.scale;
    const rect = entry => {
        const width = entry.widget.width * scale;
        const height = entry.height * scale;
        const [x, y] = cardOrigin(entry.widget, width, height, area);
        return {x, y, width, height};
    };
    const placed = rect(editor.scene.entry(disk.id));
    const overlaps = editor.scene.entries().some(entry => {
        if (entry.widget.id === disk.id)
            return false;
        const other = rect(entry);
        return placed.x < other.x + other.width && placed.x + placed.width > other.x &&
            placed.y < other.y + other.height && placed.y + placed.height > other.y;
    });
    check(!overlaps, 'the new widget overlaps an existing card');
    editor.openEditor(disk.id);
    await until(() => editor.editing?.page.get_mapped());
    const path = rowTitled(editor.editing.groups, Adw.EntryRow, 'Folder or mount point');
    path.set_text('relative/path');
    path.emit('apply');
    await sleep(100);
    check(onDisk(disk.id)?.options.path === '/', 'a relative disk path was saved');
    path.set_text('/tmp');
    path.emit('apply');
    await landed('disk path', () => onDisk(disk.id)?.options.path === '/tmp');
    dialog.pop_subpage();
    editor.rows.get(disk.id).upButton.emit('clicked');
    await landed('move up', config => config.widgets.at(-2).id === disk.id);
    await respond(editor.showRemoveDialog(disk.id), 'remove');
    await landed('remove', config => !config.widgets.some(widget => widget.id === disk.id));
    const memory = editor.store.config.widgets.find(widget => widget.type === 'memory');
    editor.rows.get(memory.id).toggle.set_active(false);
    await landed('enable switch', () => onDisk(memory.id)?.enabled === false);
    editor.rows.get(memory.id).toggle.set_active(true);
    await landed('enable switch back', () => onDisk(memory.id)?.enabled === true);
    steps.push('list');
}

async function networkInterfaces(dialog, editor) {
    const id = editor.addWidget('network');
    check(id, 'could not add network');
    const {parseNetworkInterfaces} = await import(extensionDir.get_child('lib/stats.js').get_uri());
    let expectedHint = 'No interfaces detected';
    try {
        const [, bytes] = GLib.file_get_contents('/proc/net/dev');
        const names = parseNetworkInterfaces(new TextDecoder().decode(bytes));
        if (names.length)
            expectedHint = `Detected: ${names.join(', ')}`;
    } catch (_error) {
        // The row reports that no names were detected.
    }

    // Open and close before the asynchronous /proc/net/dev hint can land.
    const firstWarning = warnings.length;
    const firstPage = editor.openEditor(id);
    dialog.pop_subpage();
    await until(() => !firstPage.get_mapped());
    await sleep(200);
    const late = warnings.slice(firstWarning).filter(text => /interface|disposed/i.test(text));
    check(late.length === 0, `a closed network editor was updated: ${late.join('; ')}`);

    const page = editor.openEditor(id);
    await until(() => page.get_mapped());
    const view = descendants(editor.editing.groups, child => child instanceof Gtk.TextView)[0];
    check(view, 'the network editor has no interfaces list');
    view.get_buffer().set_text('eth0\nwg0\nbad name\n', -1);
    await landed('network interfaces', () => JSON.stringify(onDisk(id)?.options.interfaces) ===
        JSON.stringify(['eth0', 'wg0']), 1000);
    const hints = () => descendants(editor.editing.groups,
        child => child instanceof Gtk.Label && child.get_css_classes().includes('dim-label'));
    check(await until(() => hints().some(label => label.get_text() === expectedHint)),
        `the interfaces hint is ${JSON.stringify(hints().map(label => label.get_text()))}, ` +
        `expected ${JSON.stringify(expectedHint)}`);
    const hint = hints().find(label => label.get_text() === expectedHint);
    const atClose = hint?.get_text();
    dialog.pop_subpage();
    await until(() => !page.get_mapped());
    await sleep(200);
    check(hint !== undefined && hint.get_text() === atClose,
        'the interface hint changed after its editor closed');
    check(warnings.slice(firstWarning).filter(text => /interface|disposed/i.test(text)).length === 0,
        'closing the network editor produced a late-update warning');

    editor.removeWidget(id);
    await landed('network removed', config => !config.widgets.some(widget => widget.id === id), 1000);
    steps.push('network-interfaces');
}

async function zonesAndHosts(dialog, editor) {
    await until(() => editor.zones.length > 0);
    const id = editor.addWidget('world_clock');
    editor.openEditor(id);
    await until(() => editor.editing?.page.get_mapped());
    const zones = rowTitled(editor.editing.groups, Adw.EntryRow, 'Cities or time zones, separated by commas');
    zones.set_text('tokyo, New York, Europe/Berlin');
    zones.emit('apply');
    await landed('zones', () => JSON.stringify(onDisk(id)?.options.zones) ===
        JSON.stringify(['Asia/Tokyo', 'America/New_York', 'Europe/Berlin']));
    const before = readText();
    zones.set_text('Atlantis');
    zones.emit('apply');
    await sleep(150);
    check(readText() === before, 'an unknown city was saved');
    check(editor.toasts.at(-1) === 'Unknown city or time zone: Atlantis', `toast: ${editor.toasts.at(-1)}`);
    dialog.pop_subpage();

    const net = editor.addWidget('netperf');
    await landed('add netperf', config => config.widgets.some(widget => widget.id === net));
    editor.openEditor(net);
    await until(() => editor.editing?.page.get_mapped());
    const host = rowTitled(editor.editing.groups, Adw.EntryRow, 'Host name or IP address');
    const unchanged = readText();
    host.set_text('-oBadOption');
    host.emit('apply');
    await sleep(150);
    check(readText() === unchanged, 'an option-like host was saved');
    check(editor.toasts.at(-1) === 'Enter a host name or IP address', `toast: ${editor.toasts.at(-1)}`);
    host.set_text('example.org');
    host.emit('apply');
    await landed('netperf host', () => onDisk(net)?.options.target === 'custom' &&
        onDisk(net)?.options.host === 'example.org');
    dialog.pop_subpage();
    steps.push('zones-hosts');
}

// Records every atomic file replacement while body runs. Config writes must
// come from the store; exports and secret cleanup are the other allowed paths.
async function recordWrites(body) {
    const original = Gio.File.prototype.replace_contents_bytes_async;
    const paths = [];
    Gio.File.prototype.replace_contents_bytes_async = function (...args) {
        paths.push(this.get_path());
        return original.apply(this, args);
    };
    try {
        await body();
    } finally {
        Gio.File.prototype.replace_contents_bytes_async = original;
    }
    return paths;
}

// Item 1a: layout export/import, Conky import and About, with no registry
// growth (the operations add no sources or signal handlers).
async function layoutSharing(dialog, editor) {
    const root = GLib.dir_make_tmp('widgetry-layout-XXXXXX');
    try {
        const baseline = await settledRegistrySize(editor);
        const exported = `${root}/layout.json`;
        const beforeExportText = readText();
        const beforeExportWrites = editor.store.stats.writes;
        const exportPaths = await recordWrites(() => editor.exportLayoutTo(exported));
        check(exportPaths.includes(exported), 'the export did not write the chosen file');
        check(!exportPaths.includes(configPath), 'the export wrote the configuration file');
        check(readText() === beforeExportText, 'exporting changed the configuration');
        check(editor.store.stats.writes === beforeExportWrites,
            'exporting went through the store');
        check(GLib.file_test(exported, GLib.FileTest.EXISTS), 'the exported layout is missing');
        const [ok, bytes] = GLib.file_get_contents(exported);
        check(ok, 'the exported layout could not be read');
        const bundle = JSON.parse(new TextDecoder().decode(bytes));
        check(bundle.format === 'widgetry-layout' && bundle.version === 1,
            'the export is not a versioned layout bundle');
        check(bundle.widgets.length === editor.store.config.widgets.length,
            'the export lost widgets');
        check(!JSON.stringify(bundle).includes('/home/'), 'the export leaked a local path');
        const mode = Gio.File.new_for_path(exported)
            .query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null)
            .get_attribute_uint32('unix::mode') & 0o777;
        check(mode === 0o644, `the export mode is ${mode.toString(8)}, expected 644`);

        // Import the same file back over a changed layout (replace), and prove
        // the removed widget's secrets are forgotten.
        const extra = editor.addWidget('note');
        check(extra, 'could not add a note for the import test');
        await landed('layout import note added', config =>
            config.widgets.some(widget => widget.id === extra), 1000);
        const {putSecret, hasSecret} = await import(extensionDir.get_child('lib/credentials.js').get_uri());
        putSecret(extra, 'token', 'secret');
        check(hasSecret(extra, 'token'), 'could not seed the note secret');
        const survivor = editor.store.config.widgets.find(widget => widget.type === 'clock');
        putSecret(survivor.id, 'token', 'keep');
        check(hasSecret(survivor.id, 'token'), 'could not seed the surviving secret');
        const beforeImportWrites = editor.store.stats.writes;
        const credentialsPath = GLib.build_filenamev([
            GLib.get_user_state_dir(), 'widgetry', 'credentials.json']);
        const importPaths = await recordWrites(async () => {
            check(await editor.importLayoutFrom(exported, {replace: true}),
                'importing the layout failed');
            await landed('layout import replaced', config =>
                !config.widgets.some(widget => widget.id === extra), 1000);
        });
        check(importPaths.includes(configPath), 'the import did not write the config file');
        check(editor.store.stats.writes > beforeImportWrites,
            'the import did not go through the store');
        check(importPaths.every(path => path === configPath || path === credentialsPath),
            `the import wrote unexpected files: ${JSON.stringify(importPaths)}`);
        check(!hasSecret(extra, 'token'), 'importing left the removed widget secret behind');
        check(hasSecret(survivor.id, 'token'),
            'importing removed the secret of a widget that stayed');
        check(editor.toasts.at(-1).startsWith(`Imported ${bundle.widgets.length} widget(s)`),
            `import toast: ${editor.toasts.at(-1)}`);

        // A bundle whose version is not written as an integer is refused
        // before anything is written, exactly like Python's json/parse_bundle.
        const bad = `${root}/bad-version.json`;
        GLib.file_set_contents(bad,
            '{"format":"widgetry-layout","version":1.0,"widgets":[]}');
        const beforeBad = readText();
        const beforeBadWrites = editor.store.stats.writes;
        let badBundle;
        const badPaths = await recordWrites(async () => {
            badBundle = await editor.readLayoutBundle(bad);
        });
        check(badBundle === null, 'a 1.0 bundle version was accepted');
        check(editor.toasts.at(-1).includes('positive integer'),
            `bad version toast: ${editor.toasts.at(-1)}`);
        check(readText() === beforeBad && editor.store.stats.writes === beforeBadWrites,
            'a rejected bundle touched the configuration');
        check(badPaths.length === 0, `reading a rejected bundle wrote ${badPaths}`);

        // Add mode keeps the existing layout and gives colliding ids a fresh
        // id; the imported copy keeps the bundle's blank local options.
        const added = await editor.importLayoutFrom(exported, {replace: false});
        check(added, 'adding the layout failed');
        await landed('layout import added', config =>
            config.widgets.length === bundle.widgets.length * 2, 1000);
        const ids = editor.store.config.widgets.map(widget => widget.id);
        check(new Set(ids).size === ids.length, 'added layout duplicated widget ids');

        const conky = `${root}/demo.conkyrc`;
        GLib.file_set_contents(conky,
            'conky.config = { alignment = \'bottom_right\', gap_x = 24 };\n' +
            'conky.text = [[\nCPU ${cpu}%\n${exec echo no}\n]];\n');
        const beforeConkyWrites = editor.store.stats.writes;
        let conkyId;
        const conkyPaths = await recordWrites(async () => {
            conkyId = await editor.importConkyFrom(conky);
            check(conkyId, 'the Conky import failed');
            await landed('conky widget saved', config =>
                config.widgets.some(widget => widget.id === conkyId), 1000);
        });
        check(conkyPaths.includes(configPath), 'the Conky import did not write the config');
        check(editor.store.stats.writes > beforeConkyWrites,
            'the Conky import did not go through the store');
        check(conkyPaths.every(path => path === configPath),
            `the Conky import wrote unexpected files: ${JSON.stringify(conkyPaths)}`);
        const imported = editor.store.config.widgets.find(widget => widget.id === conkyId);
        check(imported?.type === 'template', 'the Conky import is not a template widget');
        check(imported?.title === 'demo', `Conky title: ${imported?.title}`);
        check(imported?.anchor === 'bottom-right' && imported?.x === 24,
            'the Conky placement was not imported');
        check(imported?.options.template.includes('?exec'), 'the Conky command was not replaced');
        check(editor.toasts.at(-1).includes('warning'), `Conky toast: ${editor.toasts.at(-1)}`);
        editor.removeWidget(conkyId);
        await landed('conky widget removed', config =>
            !config.widgets.some(widget => widget.id === conkyId), 1000);

        // pathlib.Path('..foo').stem is '..foo'; malformed UTF-8 is replaced
        // byte-for-byte like Python's errors='replace'.
        const dotfile = `${root}/..foo`;
        GLib.file_set_contents(dotfile, Uint8Array.from([
            0x54, 0x45, 0x58, 0x54, 0x0A, 0xCB, 0xF5, 0xA7, 0x0A,
        ]));
        const dotId = await editor.importConkyFrom(dotfile);
        const dotWidget = editor.store.config.widgets.find(widget => widget.id === dotId);
        check(dotWidget?.title === '..foo', `dotfile Conky title: ${dotWidget?.title}`);
        check(dotWidget?.options.template === '���',
            `dotfile Conky template: ${JSON.stringify(dotWidget?.options.template)}`);
        editor.removeWidget(dotId);
        await landed('dotfile conky removed', config =>
            !config.widgets.some(widget => widget.id === dotId), 1000);

        // pathlib.Path.stem for the other dotfile shapes.
        for (const [name, title] of [
            ['.a.b', '.a'], ['a.', 'a'], ['...x', '...x'], ['.conkyrc', '.conkyrc'],
        ]) {
            const path = `${root}/${name}`;
            GLib.file_set_contents(path, 'TEXT\nx\n');
            const id = await editor.importConkyFrom(path);
            const widget = editor.store.config.widgets.find(item => item.id === id);
            check(widget?.title === title, `${name} title: ${widget?.title}, expected ${title}`);
            editor.removeWidget(id);
            await landed(`${name} conky removed`, config =>
                !config.widgets.some(item => item.id === id), 1000);
        }

        const beforeAboutText = readText();
        const beforeAboutWrites = editor.store.stats.writes;
        let about;
        const aboutPaths = await recordWrites(async () => {
            about = editor.showAbout();
            check(about instanceof Adw.AboutWindow, 'About is not an Adw.AboutWindow');
            check(about.get_version() === VERSION, `About version: ${about.get_version()}`);
            about.close();
            await until(() => !about.get_mapped());
        });
        check(aboutPaths.length === 0, `About wrote files: ${JSON.stringify(aboutPaths)}`);
        check(readText() === beforeAboutText &&
            editor.store.stats.writes === beforeAboutWrites,
        'About changed the configuration');

        const after = await settledRegistrySize(editor);
        check(after === baseline, `layout/about actions grew the registry ${baseline} -> ${after}`);
        steps.push('layout-sharing');
    } finally {
        const file = Gio.File.new_for_path(root);
        const children = file.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        let info;
        while ((info = children.next_file(null)) !== null)
            GLib.unlink(`${root}/${info.get_name()}`);
        GLib.rmdir(root);
    }
}

async function everyType(dialog, editor) {
    const {WIDGET_TYPES} = await import(extensionDir.get_child('lib/optionspec.js').get_uri());
    const registrySize = editor.registry.size;
    // One type at a time: every type at once would pass the 40-widget limit.
    for (const type of Object.keys(WIDGET_TYPES)) {
        const id = editor.addWidget(type);
        check(id, `could not add ${type}`);
        const page = editor.openEditor(id);
        await until(() => page.get_mapped());
        const entry = editor.scene.entry(id);
        check(entry?.model?.layout, `${type}: no model layout`);
        check(editor.editing.groups.get_first_child() !== null, `${type}: empty form`);
        dialog.pop_subpage();
        await until(() => !page.get_mapped());
        // eslint-disable-next-line no-await-in-loop
        await landed(`${type} saved`, config => config.widgets.some(widget => widget.id === id), 1000);
        editor.removeWidget(id);
        // eslint-disable-next-line no-await-in-loop
        await landed(`${type} removed`, config => !config.widgets.some(widget => widget.id === id), 1000);
    }
    await sleep(500); // the last page's 'hidden' runs after its transition
    check(editor.registry.size <= registrySize,
        `opening and closing every editor page grew the registry ${registrySize} -> ${editor.registry.size}`);
    steps.push('all-types');
}

async function presetsAndExternal(dialog, editor) {
    await respond(editor.showPresetDialog('starter'), 'apply');
    await landed('preset', config => config.widgets.length === 3 && config.appearance.theme === 'dark');

    // An outside writer (the Python editor, the CLI) changes a title.
    const external = readConfig();
    external.widgets[0].title = 'Changed outside';
    GLib.file_set_contents(configPath, `${JSON.stringify(external, null, 2)}\n`);
    check(await until(() => editor.rows.get(external.widgets[0].id)?.get_title() === 'Changed outside', 2000),
        'the outside change was not reloaded');
    check(editor.toasts.includes('Configuration reloaded after an external change'), 'no reload toast');

    // An invalid file: read-only banner, nothing written.
    const invalid = '{"schema_version": 2, "widgets": []}\n';
    GLib.file_set_contents(configPath, invalid);
    check(await until(() => editor.readOnlyBanner.get_revealed(), 2000), 'no read-only banner');
    editor.apply(config => {
        config.appearance.accent = 'red';
        return true;
    });
    await sleep(200);
    check(readText() === invalid, 'the read-only file was written');
    GLib.file_set_contents(configPath, `${JSON.stringify(external, null, 2)}\n`);
    check(await until(() => !editor.readOnlyBanner.get_revealed(), 2000), 'the banner stayed after a fix');
    steps.push('presets-external');
}

async function banner(editor) {
    const shell = new FakeShell();
    await shell.own();
    await editor.checkExtension();
    check(editor.offBanner.get_revealed() && editor.offBanner.get_title() === 'Desktop widgets are off',
        'no "widgets are off" banner while disabled');
    editor.offBanner.emit('button-clicked');
    check(await until(() => !editor.offBanner.get_revealed(), 2000), 'the banner stayed after Enable');
    check(shell.calls.some(([method, uuid]) => method === 'EnableExtension' && uuid === UUID),
        'EnableExtension was not called');

    const settings = new Gio.Settings({schema_id: 'org.gnome.shell'});
    settings.set_boolean('disable-user-extensions', true);
    check(await until(() => editor.offBanner.get_revealed() &&
        editor.offBanner.get_title() === 'All extensions are turned off', 2000), 'no "all off" banner');
    editor.offBanner.emit('button-clicked');
    await respond(editor.dialog, 'enable');
    Gio.Settings.sync();
    check(await until(() => !settings.get_boolean('disable-user-extensions'), 2000),
        'disable-user-extensions is still true');
    const keyfile = GLib.build_filenamev([GLib.get_user_config_dir(), 'glib-2.0', 'settings', 'keyfile']);
    const [, keyBytes] = GLib.file_get_contents(keyfile);
    check(new TextDecoder().decode(keyBytes).includes('disable-user-extensions=false'),
        'the keyfile backend did not record the change');

    shell.unown();
    await sleep(100);
    editor.offBanner.set_revealed(true);
    await editor.checkExtension();
    check(!editor.offBanner.get_revealed(), 'the banner shows without a GNOME Shell to ask');
    steps.push('banner');
}

const ROOT = GLib.path_get_dirname(GLib.path_get_dirname(GLib.path_get_dirname(
    GLib.filename_from_uri(import.meta.url)[0])));
const portland = GLib.file_get_contents(`${ROOT}/tests/fixtures/geocoding/portland.json`)[1];

// Port of gtk_smoke.py's weather and sky steps (0b-1b b2), with a fake
// geocoding fetch: nothing reaches the network.
async function citySearch(dialog, editor) {
    // WIDGETRY_WEATHER_OFFLINE stays set (the weather service must never
    // fetch); only this search is told it may use its fake fetch.
    check(GLib.getenv('WIDGETRY_WEATHER_OFFLINE') === '1', 'weather must stay offline in tests');
    const requests = [];
    editor.places._offline = () => false;
    editor.places._fetch = url => {
        requests.push(url);
        return Promise.resolve(portland);
    };
    {
        const id = editor.addWidget('weather');
        editor.openEditor(id);
        await until(() => editor.editing?.page.get_mapped());
        check(editor.scene.entry(id)?.model?.value === 'Pick a city', 'a new weather card should ask for a city');
        rowTitled(editor.editing.groups, Adw.ComboRow, 'Units').set_selected(1);
        await landed('units', () => onDisk(id)?.options.units === 'celsius');
        // A cached forecast for Portland, Maine, seeded first like gtk_smoke.py
        // (the Python editor's cache), so the card renders without a network.
        const {cacheKey} = await import(extensionDir.get_child('lib/weather.js').get_uri());
        const directory = GLib.build_filenamev([GLib.get_user_cache_dir(), 'widgetry', 'weather']);
        GLib.mkdir_with_parents(directory, 0o700);
        GLib.file_set_contents(`${directory}/${cacheKey(43.6615, -70.2553, 'celsius')}.json`, JSON.stringify({
            temperature: 5, code: 2, is_day: true, units: 'celsius', daily: [],
            fetched_at: GLib.get_real_time() / 1e6,
        }));
        const search = rowTitled(editor.editing.groups, Adw.EntryRow, 'Search for a city');
        search.set_text('Portland');
        search.emit('apply');
        check(await until(() => editor.dialog instanceof Adw.AlertDialog &&
            editor.dialog.get_heading() === 'Choose a place'), 'no place chooser');
        await respond(editor.dialog, 'place-1'); // Portland, Maine
        await landed('city', () => onDisk(id)?.options.location === 'Portland' &&
            onDisk(id)?.options.latitude === 43.6615 && onDisk(id)?.options.longitude === -70.2553);
        check(requests.length === 1 && requests[0].includes('name=Portland'), `requests: ${requests}`);
        check(await until(() => {
            const model = editor.scene.entry(id)?.model;
            return model?.value === '5°' && model?.primary === 'Partly cloudy';
        }, 3000), `weather model ${JSON.stringify(editor.scene.entry(id)?.model?.value)}`);
        dialog.pop_subpage();

        const sky = editor.addWidget('sky');
        editor.openEditor(sky);
        await until(() => editor.editing?.page.get_mapped());
        const skySearch = rowTitled(editor.editing.groups, Adw.EntryRow, 'Search for a city');
        const previous = editor.dialog;
        skySearch.set_text('Portland');
        skySearch.emit('apply');
        check(await until(() => editor.dialog !== previous && editor.dialog?.get_heading?.() === 'Choose a place'),
            'no place chooser for the sky');
        await respond(editor.dialog, 'place-0');
        await landed('sky city', () => onDisk(sky)?.options.latitude === 45.5234); // Python's round()
        check(await until(() => editor.scene.entry(sky)?.model?.layout === 'sky'), 'the sky card has no sky layout');
        dialog.pop_subpage();
    }
    steps.push('city-search');
}

// A search still running when the window closes: its result is ignored.
async function pendingSearch(editor) {
    let release = null;
    editor.places._offline = () => false;
    editor.places._fetch = () => new Promise(resolve => {
        release = resolve;
    });
    const id = editor.addWidget('weather');
    editor.openEditor(id);
    await until(() => editor.editing?.page.get_mapped());
    const search = rowTitled(editor.editing.groups, Adw.EntryRow, 'Search for a city');
    search.set_text('Portland');
    search.emit('apply');
    check(await until(() => release !== null), 'the search did not start');
    // Text typed just before the window closes is saved on close.
    rowTitled(editor.editing.groups, Adw.EntryRow, 'Title').set_text('Typed at close');
    return () => release?.(portland);
}

async function teardown(dialog, editor) {
    const marker = editor.testChild;
    check(marker && processesMatching(marker).length === 1, 'the test provider child is not running');
    // A drag that has not been flushed yet when the window closes.
    const clock = editor.store.config.widgets.find(widget => widget.type === 'clock');
    editor.store.drag(clock.id, {anchor: 'top-left', x: 123, y: 45});
    check(!dialog.get_visible_dialog?.(), 'a dialog is still open when the window closes');
    dialog.close();
    await sleep(2000); // the host quits 2 s after its last window closes
    check(processesMatching(marker).length === 0, 'the child process survived close');
    check(!GLib.file_test(`${configPath}.lock`, GLib.FileTest.EXISTS), 'a lock file was left behind');
    const widget = onDisk(clock.id);
    check(widget?.x === 123 && widget?.y === 45, 'the last drag was lost on close');
    check(editor.registry.size === 0, `${editor.registry.size} registry items left after close`);
    measurements.registryAfterClose = editor.registry.size;
}

async function main() {
    await n16();
    for (let round = 1; round <= 2; round++) {
        const {dialog, editor} = await openDialog();
        check(dialog.visible_page === editor.widgetsPage, 'the Widgets page is not shown');
        if (round === 1) {
            check(editor.rows.size === 3, `expected the 3 starter widgets, have ${editor.rows.size}`);
            await layout(dialog, editor);
            await canvasDrag(dialog, editor);
            await canvasResize(dialog, editor);
            await canvasStackResize(dialog, editor);
            await desktopPlacement(editor);
            await editorForms(dialog, editor);
            await fontOverrides(dialog, editor);
            await galleryPreview(editor);
            await listOps(dialog, editor);
            await networkInterfaces(dialog, editor);
            await zonesAndHosts(dialog, editor);
            await layoutSharing(dialog, editor);
            await everyType(dialog, editor);
            await citySearch(dialog, editor);
            await presetsAndExternal(dialog, editor);
            await banner(editor);
            await teardown(dialog, editor);
        } else {
            check(editor.rows.size === 3, `the second window shows ${editor.rows.size} widgets`);
            const finish = await pendingSearch(editor);
            const dialogs = editor.dialog;
            const toasts = editor.toasts.length;
            await teardown(dialog, editor);
            finish(); // the network answers after the window has gone
            await sleep(200);
            check(editor.dialog === dialogs && editor.toasts.length === toasts,
                'a search finished after close still opened a dialog or toast');
            check(editor.places.cancelled, 'closing did not cancel the city search');
            check(readConfig()?.widgets.some(widget => widget.title === 'Typed at close'),
                'a title typed just before close was lost');
            steps.push('search-cancelled');
        }
        steps.push(`teardown-${round}`);
    }
    GLib.file_set_contents(`${OUT}/prefs-measurements.json`, `${JSON.stringify(measurements, null, 1)}\n`);
}

// Top-level await keeps GLib's main context running (an explicit MainLoop
// here would block module evaluation and with it the dynamic imports).
let status = 1;
try {
    await main();
    status = failures.length ? 1 : 0;
} catch (error) {
    printerr(`FAIL smoke test crashed: ${error}\n${error.stack}`);
}
print(`steps: ${steps.join(', ')}`);
print(`measurements: ${JSON.stringify(measurements)}`);
print(status === 0 ? 'PREFS_HOST_SMOKE_OK' : 'PREFS_HOST_SMOKE_FAILED');
System.exit(status);
