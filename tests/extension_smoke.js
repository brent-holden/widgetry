// Runtime smoke test for the extension's non-Shell statistics module.
import {
    SNAPSHOT_FIELDS,
    StatsProvider,
    formatBytes,
    formatDuration,
    formatRate,
    queryDisk,
} from '../gnome-extension/lib/stats.js';

const provider = new StatsProvider();
const snapshot = await provider.sample(new Set(SNAPSHOT_FIELDS));
if (!snapshot.memory || snapshot.memory.total <= 0)
    throw new Error('memory reader returned no data');
if (!snapshot.cpu || snapshot.cpu.cores < 1)
    throw new Error('CPU reader returned no cores');
if (!Array.isArray(snapshot.cpu.load) || snapshot.cpu.load.length !== 3)
    throw new Error('load average is malformed');
if (!snapshot.system || !snapshot.system.os)
    throw new Error('system information is missing');
const disk = await queryDisk('/');
if (!disk || disk.total <= 0)
    throw new Error('filesystem reader returned no data');
if (formatBytes(1500) !== '1.5 KB')
    throw new Error(`unexpected byte formatting: ${formatBytes(1500)}`);
if (formatRate(1500) !== '1.5 KB/s')
    throw new Error('unexpected rate formatting');
if (formatDuration(3660) !== '1h 1m')
    throw new Error('unexpected duration formatting');
print(`EXTENSION_STATS_OK cores=${snapshot.cpu.cores} os=${snapshot.system.os}`);