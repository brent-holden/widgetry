// Interop writer: 50 store operations setting widget wa's title to A<n>.
//   gjs -m tests/interop/gjs_writer.js CONFIG
import GLib from 'gi://GLib';
import System from 'system';

import {ConfigStore, ops} from '../../gnome-extension/lib/store.js';

const loop = new GLib.MainLoop(null, false);
const sleep = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));
let status = 1;
(async () => {
    const store = new ConfigStore({path: ARGV[0], tool: 'interop-gjs'});
    await store.load();
    for (let n = 0; n < 50; n++) {
        store.apply(ops.setField('wa', 'title', `A${n}`));
        await store.flush();
        await sleep(Math.floor(Math.random() * 21));
    }
    print(JSON.stringify(store.stats));
    status = store.pending ? 1 : 0;
})().catch(error => print(`gjs writer failed: ${error}`)).finally(() => loop.quit());
loop.run();
System.exit(status);
