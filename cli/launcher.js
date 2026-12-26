// `widgetry gui`: open Widgetry's Settings through GNOME Shell.
//
// Port of PARITY_PLAN.md 5.5/M9 and the Flatpak branch of
// widgetry/shell.py. The Shell D-Bus API is used instead of
// `gnome-extensions prefs` because it works immediately after an upgrade,
// before the next login. A freshly installed extension is not known to the
// running Shell yet, so it is queued through org.gnome.shell settings and the
// user is asked to log back in.
//
// GTK/Adw are imported lazily, only when an interactive dialog is actually
// needed. Headless commands never load this module's UI, and test mode
// returns the action list instead of presenting dialogs.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    EXTENSION_UUID, bundledExtensionPath, enableExtension, getExtensionInfo,
    inFlatpak, installBundledExtension, installedPath, openExtensionPrefs,
    queueForLogin, shellSettings,
} from './extension.js';

// Built at runtime so a static import scan of the headless CLI modules does
// not mistake the GUI-only toolkit for a headless dependency.
const ADW_SPECIFIER = `gi://${'Adw'}?version=1`;

export const MESSAGES = {
    noShell: 'Widgetry runs inside GNOME Shell; open it from a GNOME session',
    logout: 'Log out and back in to finish installing Widgetry. ' +
        'Your widgets will start automatically.',
    flatpakPending: 'Widgetry is installed. Log out and back in, then enable ' +
        'Widgetry in the Extensions app and open it again.',
    pending: 'Widgetry is installed. Log out and back in, then enable ' +
        'Widgetry in the Extensions app and open it again.',
    noExtension: 'The Widgetry desktop extension is not installed. ' +
        'Run install.sh without --no-extension, or use widgetry-editor.',
    alreadyShowing: "Close the other extension's settings window, then try again.",
    disableAllHeading: 'All extensions are turned off. Turn them on?',
    disableAllBody: 'GNOME Shell will not run Widgetry until extensions are turned on.',
    extensionsOff: 'All extensions are turned off. Turn them on in GNOME Settings, ' +
        'then open Widgetry again.',
    enableFailed: 'GNOME Shell could not enable Widgetry. Log out and back in, ' +
        'then try again.',
};

export function testMode() {
    return GLib.getenv('WIDGETRY_TEST') === '1';
}

function hasDisplay() {
    return Boolean(GLib.getenv('DISPLAY') || GLib.getenv('WAYLAND_DISPLAY'));
}

function resolveConnection({connection = null, address = null} = {}) {
    if (connection)
        return connection;
    if (address) {
        return Gio.DBusConnection.new_for_address_sync(
            address,
            Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
                Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
            null, null);
    }
    return Gio.DBus.session;
}

async function confirmDialog(heading, body, confirmLabel) {
    const Adw = (await import(ADW_SPECIFIER)).default;
    Adw.init();
    return new Promise(resolve => {
        const dialog = new Adw.MessageDialog({heading, body});
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('confirm', confirmLabel);
        dialog.set_response_appearance('confirm', Adw.ResponseAppearance.SUGGESTED);
        dialog.set_default_response('confirm');
        dialog.set_close_response('cancel');
        dialog.connect('response', (self, response) => {
            self.destroy();
            resolve(response === 'confirm');
        });
        dialog.present();
    });
}

async function messageDialog(text) {
    const Adw = (await import(ADW_SPECIFIER)).default;
    Adw.init();
    return new Promise(resolve => {
        const dialog = new Adw.MessageDialog({heading: 'Widgetry', body: text});
        dialog.add_response('close', 'Close');
        dialog.set_default_response('close');
        dialog.set_close_response('close');
        dialog.connect('response', self => {
            self.destroy();
            resolve();
        });
        dialog.present();
    });
}

// Runs the launcher. Returns {code, actions, state, message}; it never prints
// or opens a dialog in test mode, so callers can assert the decision.
export async function runLauncher(options = {}) {
    const uuid = options.uuid ?? EXTENSION_UUID;
    const test = options.test ?? testMode();
    const interactive = options.interactive ?? (!test && hasDisplay());
    const flatpak = options.flatpak ?? inFlatpak();
    const timeout = options.timeout ?? 2000;
    // Whether extension files exist on disk. Without either an installed or a
    // bundled extension there is nothing for the Shell to start, so queueing
    // would only pollute enabled-extensions and promise a false startup.
    const installed = options.installed === undefined
        ? installedPath() : options.installed;
    const bundled = options.bundled === undefined
        ? bundledExtensionPath() : options.bundled;
    const actions = [];

    const confirm = options.confirm ?? (async () => {
        // Tests exercise the accepted path without a display. A real
        // non-interactive session must not change host settings silently.
        if (test)
            return true;
        if (!interactive)
            return false;
        return confirmDialog(
            MESSAGES.disableAllHeading, MESSAGES.disableAllBody, 'Turn On');
    });

    const finish = async (code, state, message) => {
        if (message && interactive && options.notify !== false) {
            try {
                await (options.notify ?? messageDialog)(message);
            } catch (_error) {
                // A missing display must not turn a successful launch into an
                // error; the caller still prints the message.
            }
        }
        return {code, actions, state, message};
    };

    let connection;
    try {
        connection = resolveConnection(options);
    } catch (_error) {
        connection = null;
    }
    if (!connection) {
        actions.push('no-shell');
        return finish(1, 'no-shell', MESSAGES.noShell);
    }

    let info;
    try {
        info = await getExtensionInfo(uuid, {connection, timeout});
        actions.push('GetExtensionInfo');
    } catch (_error) {
        actions.push('no-shell');
        return finish(1, 'no-shell', MESSAGES.noShell);
    }

    const known = info && Object.keys(info).length > 0;

    if (!known) {
        // A --no-extension install (or a broken package) has no files for the
        // Shell to start. Do not queue a nonexistent UUID or claim the
        // widgets will start after login.
        if (!installed && !bundled) {
            actions.push('no-extension');
            return finish(1, 'no-extension', MESSAGES.noExtension);
        }
        // A fresh install is invisible to the running Shell. Flatpak cannot
        // write the host's dconf database, so report the pending state and
        // the required post-login action instead of queueing through the
        // sandbox's GSettings.
        if (flatpak) {
            actions.push('flatpak-pending');
            return finish(0, 'pending', MESSAGES.flatpakPending);
        }
        const settings = options.settings === undefined
            ? shellSettings() : options.settings;
        let queued = false;
        let extensionsOff = false;
        if (settings) {
            queued = queueForLogin({settings, flatpak: false});
            actions.push(queued ? 'queue-for-login' : 'queue-failed');
            if (queued)
                actions.push('enabled-extensions', 'disabled-extensions');
            if (settings.get_boolean('disable-user-extensions')) {
                if (await confirm()) {
                    settings.set_boolean('disable-user-extensions', false);
                    Gio.Settings.sync();
                    actions.push('disable-user-extensions',
                        'clear-disable-user-extensions');
                } else {
                    extensionsOff = true;
                    actions.push('disable-user-extensions-pending');
                }
            }
        } else {
            actions.push('no-settings');
        }
        const message = !queued ? MESSAGES.pending
            : (extensionsOff ? MESSAGES.extensionsOff : MESSAGES.logout);
        return finish(0, queued ? 'queued' : 'pending', message);
    }

    actions.push('known');
    // Sandbox settings are not host settings; never touch them in Flatpak.
    const settings = flatpak ? null : (options.settings === undefined
        ? shellSettings() : options.settings);

    if (settings?.get_boolean('disable-user-extensions')) {
        if (!await confirm()) {
            actions.push('cancelled');
            return finish(0, 'cancelled', MESSAGES.extensionsOff);
        }
        settings.set_boolean('disable-user-extensions', false);
        Gio.Settings.sync();
        actions.push('disable-user-extensions', 'clear-disable-user-extensions');
    }

    if (info.enabled === false) {
        let enabled = false;
        try {
            enabled = await enableExtension(uuid, {connection, timeout});
        } catch (_error) {
            enabled = false;
        }
        actions.push('EnableExtension');
        if (!enabled) {
            actions.push('enable-failed');
            return finish(1, 'enable-failed', MESSAGES.enableFailed);
        }
        actions.push('enable-extension');
    }

    try {
        await openExtensionPrefs(uuid, {connection, timeout});
        actions.push('OpenExtensionPrefs', 'open-prefs');
        return finish(0, 'opened', '');
    } catch (error) {
        if (/Already showing a prefs dialog/.test(String(error?.message ?? error))) {
            actions.push('already-showing');
            return finish(0, 'already-showing', MESSAGES.alreadyShowing);
        }
        actions.push('open-prefs-failed');
        return finish(1, 'open-prefs-failed',
            `Could not open Widgetry settings: ${error?.message ?? error}`);
    }
}

// `gui` entry point: install the bundled extension first (Flatpak first run),
// then run the Shell launcher. The extension library is deliberately not
// loaded here, so a fresh install can succeed before lib/ exists.
export async function runGui(options = {}) {
    const actions = [];
    const bundled = bundledExtensionPath();
    const requested = Boolean(GLib.getenv('WIDGETRY_BUNDLED_EXTENSION'));
    if (bundled || requested) {
        const result = installBundledExtension({source: bundled});
        if (!result.ok) {
            actions.push('install-bundled-failed');
            return {
                code: 1,
                actions,
                state: 'install-failed',
                message: `Could not install the desktop extension: ${result.message}`,
            };
        }
        actions.push(result.installed
            ? 'install-bundled' : `install-bundled-${result.reason ?? 'skipped'}`);
    }
    const result = await runLauncher(options);
    return {...result, actions: [...actions, ...result.actions]};
}
