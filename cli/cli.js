// Widgetry's command line, run with:  gjs -m cli/cli.js [args]
//
// The CLI lives outside the extension (the EGO zip ships no CLI). Commands
// that need the configuration load lib/ from the active extension and check
// its LIB_API; --version, path and the future gui launcher work without it.

import GLib from 'gi://GLib';
import System from 'system';

import {commandHelp, helpText, parseArgs, usage, UsageError} from './args.js';
import {runCommand, CommandError} from './commands.js';
import {ExtensionError, loadLibrary} from './extension.js';
import {VERSION_STRING} from './version.js';

const EX_OK = 0;
const EX_ERROR = 1;
const EX_USAGE = 2;
const EX_TEMPFAIL = 75;

export function desktopConfigPath() {
    return GLib.build_filenamev([GLib.get_user_config_dir(), 'widgetry', 'config.json']);
}

// CLI-specific resolution (PARITY_PLAN.md Minor 6): --config, then
// WIDGETRY_CONFIG unconditionally, then WIDGETRY_CONFIG_DIR, then the XDG
// default. The extension's store only honours WIDGETRY_CONFIG under
// WIDGETRY_TEST, so the CLI also tells the user where the desktop really
// reads when the two differ.
export function resolveConfigPath(configOption) {
    const desktop = desktopConfigPath();
    const given = configOption; // null/undefined when --config was absent
    let effective = desktop;
    if (given) {
        effective = given;
    } else {
        const envConfig = GLib.getenv('WIDGETRY_CONFIG');
        const envDir = GLib.getenv('WIDGETRY_CONFIG_DIR');
        if (envConfig)
            effective = envConfig;
        else if (envDir)
            effective = GLib.build_filenamev([envDir, 'config.json']);
    }
    // Python's ConfigStore receives the raw --config value, so `--config ''`
    // fails for config commands, while `path` uses `args.config or
    // config_path()`. Keep both views: the raw path for the store, and the
    // effective path for messages and the path command.
    const path = given !== null && given !== undefined ? given : effective;
    return {path, effectivePath: effective, desktop, overridden: effective !== desktop};
}

function errorLine(error) {
    printerr(`widgetry: ${error?.message ?? error}`);
}

async function main(argv) {
    let args;
    try {
        args = parseArgs(argv);
    } catch (error) {
        if (!(error instanceof UsageError))
            throw error;
        const command = error.prog.startsWith('widgetry ') ? error.prog.slice(9) : null;
        printerr(usage(command));
        printerr(`${error.prog}: error: ${error.message}`);
        return EX_USAGE;
    }

    if (args.help) {
        print(args.helpCommand ? commandHelp(args.helpCommand) : helpText());
        return EX_OK;
    }
    if (args.version) {
        print(VERSION_STRING);
        return EX_OK;
    }

    const {path, effectivePath, desktop, overridden} = resolveConfigPath(args.config);
    if (overridden)
        printerr(`the desktop reads ${desktop}`);

    // The launcher (D1b3) installs the bundled extension before loading lib/
    // or opening prefs. It is deliberately exempt from the extension
    // requirement, so a fresh Flatpak/install.sh --no-extension first run
    // works. GTK/Adw are imported only inside this path.
    if (args.command === 'gui') {
        const {runGui} = await import('./launcher.js');
        const result = await runGui();
        if (result.message)
            print(result.message);
        return result.code;
    }
    // `path` only needs the resolver, so it also works without the extension.
    if (args.command === 'path') {
        print(effectivePath);
        return EX_OK;
    }

    let library;
    try {
        library = await loadLibrary();
    } catch (error) {
        if (!(error instanceof ExtensionError))
            throw error;
        errorLine(error);
        return EX_USAGE;
    }

    try {
        return await runCommand(args.command, {
            args,
            path,
            effectivePath,
            extensionDir: library.dir,
            config: library.config,
            store: library.store,
            python: library.python,
        });
    } catch (error) {
        if (error?.name === 'ConfigBusy') {
            printerr(`widgetry: ${error.message}; another Widgetry window is saving, try again`);
            return EX_TEMPFAIL;
        }
        errorLine(error);
        return EX_ERROR;
    }
}

const status = await main(ARGV);
System.exit(status);