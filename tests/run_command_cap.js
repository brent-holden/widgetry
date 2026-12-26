// Prints [status, byte length] for a command that writes past 1 MiB, so the
// Python test can compare the GJS runner's cap behavior with run_command.
import GLib from 'gi://GLib';

import {runCommand} from '../gnome-extension/lib/providers.js';

const loop = new GLib.MainLoop(null, false);
runCommand(['python3', '-c', ARGV[0]], 20).then(([status, stdout]) => {
    print(JSON.stringify([status, stdout.length]));
    loop.quit();
});
loop.run();