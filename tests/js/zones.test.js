import {loadZones, parseTzdata, resolveZone} from '../../gnome-extension/lib/zones.js';
import {assertEqual, describe, it} from './harness.js';

describe('zones', () => {
    it('parses zones and links in code-point order', () => {
        const names = parseTzdata('# c\nZ America/Indiana/Indianapolis -5\nL America/Indiana/Indianapolis America/Indianapolis\nR US 1\nZ Asia/Tokyo 9\n');
        assertEqual(names, ['America/Indiana/Indianapolis', 'America/Indianapolis', 'Asia/Tokyo']);
    });

    it('resolves names and cities like model.py', async () => {
        const zones = await loadZones();
        assertEqual(resolveZone('Asia/Tokyo', zones), 'Asia/Tokyo');
        assertEqual(resolveZone(' tokyo ', zones), 'Asia/Tokyo');
        assertEqual(resolveZone('New York', zones), 'America/New_York');
        assertEqual(resolveZone('indianapolis', zones), 'America/Indiana/Indianapolis');
        assertEqual(resolveZone('UTC', zones), 'UTC');
        assertEqual(resolveZone('Atlantis', zones), null);
        assertEqual(resolveZone('', zones), null);
        assertEqual(resolveZone('/etc/localtime', zones), null);
    });
});
