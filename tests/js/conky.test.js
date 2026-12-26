// Conky configuration import (ports tests/test_template.py and test_cli.py).
import GLib from 'gi://GLib';

import {ANCHOR_MAP, decodeUtf8, parseConky, parseFile} from '../../gnome-extension/lib/conky.js';
import {assert, assertEqual, assertThrows, describe, it} from './harness.js';

describe('Conky parser', () => {
    it('reads Lua text and placement', () => {
        const parsed = parseConky(`
        conky.config = {
            alignment = 'bottom_right',
            gap_x = 24,
            gap_y = 48,
            minimum_width = 300,
            update_interval = 3,
        };
        conky.text = [[
        \${color white}$time
        CPU $cpu%
        \${exec echo no}
        ]];
    `);
        assertEqual(parsed.anchor, 'bottom-right');
        assertEqual([parsed.x, parsed.y, parsed.width], [24, 48, 300]);
        assertEqual(parsed.refresh, 3);
        assert(parsed.template.includes('${color white}$time'));
        assert(parsed.template.includes('?exec'));
        assert(parsed.warnings.some(warning => warning.includes('Command')));
    });

    it('reads the legacy TEXT section', () => {
        const parsed = parseConky('alignment top_left\nTEXT\nhello $cpu\n');
        assertEqual(parsed.template, 'hello $cpu');
        assertEqual(parsed.anchor, 'top-left');
        assertEqual(parsed.warnings, []);
    });

    it('parses the CLI fixture', () => {
        const parsed = parseConky(
            'conky.config = { alignment = \'top_left\', gap_x = 12 };\n' +
            'conky.text = [[\nCPU ${cpu}%\n]];\n');
        assertEqual(parsed.template, 'CPU ${cpu}%');
        assertEqual(parsed.anchor, 'top-left');
        assertEqual([parsed.x, parsed.y], [12, 32]);
        assertEqual(parsed.warnings, []);
    });

    it('warns when there is no TEXT section', () => {
        const parsed = parseConky("conky.config = { alignment = 'top_right' };");
        assertEqual(parsed.template, '');
        assertEqual(parsed.warnings, ['No Conky TEXT section was found']);
    });

    it('warns about an unknown alignment and uses top-left', () => {
        const parsed = parseConky("alignment = 'somewhere_odd'\nTEXT\nx");
        assertEqual(parsed.anchor, 'top-left');
        assertEqual(parsed.warnings, ["Unknown alignment 'somewhere_odd'; using top-left"]);
    });

    it('replaces the exec and Lua family but never executes it', () => {
        const parsed = parseConky(`TEXT
\${exec echo one}
\${execi 5 echo two}
\${execpi 5 echo three}
\${texeci 5 echo four}
\${lua foo}
\${lua_parse bar}
`);
        assertEqual(parsed.template, '?exec\n?exec\n?exec\n?exec\n?exec\n?exec');
        assertEqual(parsed.warnings, [
            'Command and Lua directives were replaced with ?exec; ' +
            'use an approved Command widget instead',
        ]);
    });

    it('supports the [=[ long string form and clamps numbers', () => {
        const parsed = parseConky(`
alignment = 'middle_right'
gap_x = -5
gap_y = 12.9
minimum_width = 9999
update_interval = 0.01
conky.text = [=[
hello
]=]
`);
        assertEqual(parsed.anchor, 'top-right');
        assertEqual([parsed.x, parsed.y, parsed.width], [0, 12, 640]);
        assertEqual(parsed.refresh, 0.25);
        assertEqual(parsed.template, 'hello');
    });

    it('reads a file with replacement for invalid UTF-8', () => {
        const root = GLib.dir_make_tmp('widgetry-conky-XXXXXX');
        try {
            const path = `${root}/demo.conkyrc`;
            GLib.file_set_contents(path, 'alignment = \'bottom_left\'\nTEXT\nCPU $cpu\n');
            let parsed = parseFile(path);
            assertEqual(parsed.anchor, 'bottom-left');
            assertEqual(parsed.template, 'CPU $cpu');
            GLib.file_set_contents(path, Uint8Array.from([
                0x54, 0x45, 0x58, 0x54, 0x0A, 0xCB, 0xF5, 0xA7, 0x0A,
            ]));
            parsed = parseFile(path);
            assertEqual(parsed.template, '���');
            GLib.unlink(path);
        } finally {
            GLib.rmdir(root);
        }
    });

    it('never resolves inherited object keys as anchors', () => {
        for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
            const parsed = parseConky(`alignment = '${name}'
TEXT
x`);
            assertEqual(parsed.anchor, 'top-left');
            assertEqual(parsed.warnings, [`Unknown alignment '${name}'; using top-left`]);
        }
    });

    it('matches Python float syntax and whitespace', () => {
        const x = value => parseConky(`gap_x = '${value}'\nTEXT\nx`).x;
        assertEqual(x('1._0'), 32);
        assertEqual(x('1._0_1'), 32);
        assertEqual(x('١٢'), 12);
        assertEqual(x('1_0.5'), 10);
        assertEqual(x('1.5_5'), 1);
        assertEqual(x('1.'), 1);
        assertEqual(x('.5'), 0);
        assertEqual(x('  +1_0.5_0  '), 10);
        const nel = String.fromCharCode(0x85);
        const bom = String.fromCharCode(0xFEFF);
        assertEqual(parseConky(`gap_x${nel}=${nel}5\nTEXT\nx`).x, 5);
        assertEqual(parseConky(`gap_x${bom}=${bom}5\nTEXT\nx`).x, 32);
        assertEqual(x('\x1c1'), 32);
        assertEqual(x('\x1cinf'), 32);
        assertEqual(x('\x1c5\x1c'), 32);
        assertEqual(x('\x1d5\x1d'), 32);
        assertEqual(x('\x1e5\x1e'), 32);
        assertEqual(x('\x1f5\x1f'), 32);
        assertEqual(x('\v5\v'), 5);
        assertEqual(x('\f5\f'), 5);
        assertEqual(x('\u20285\u2028'), 5);
        assertEqual(x('\u20295\u2029'), 5);
        assertEqual(parseConky('gap_x\x1c=\x1c5\nTEXT\nx').x, 5);
        assertEqual(parseConky('\x1cTEXT\x1c\nhello\n').template, 'hello');
        assertEqual(x('\x85'), 32);
        assertEqual(x('\xa0'), 32);
        assertEqual(x('\u2000'), 32);
        assertEqual(x('\u3000'), 32);
        assertEqual(x('\x855\x85'), 5);
        assertEqual(x('\xa05\xa0'), 5);
        assertEqual(x('\u20005\u2000'), 5);
        assertEqual(x('\u30005\u3000'), 5);
    });

    it('raises on non-finite geometry and clamps non-finite intervals', async () => {
        for (const value of ['nan', 'inf', '-inf', 'Infinity', '1e999'])
            await assertThrows(() => parseConky(`gap_x = '${value}'\nTEXT\nx`), /non-finite/);
        assertEqual(parseConky('update_interval = nan\nTEXT\nx').refresh, 86400);
        assertEqual(parseConky('update_interval = inf\nTEXT\nx').refresh, 86400);
    });

    it('formats alignment warnings like Python repr', () => {
        const warning = value => parseConky(`alignment = '${value}'\nTEXT\nx`).warnings[0];
        assertEqual(warning(String.fromCharCode(0)), "Unknown alignment '\\x00'; using top-left");
        assertEqual(warning(String.fromCharCode(0xAD)), "Unknown alignment '\\xad'; using top-left");
        assertEqual(warning(String.fromCharCode(0x2028)), "Unknown alignment '\\u2028'; using top-left");
        assertEqual(warning('é'), "Unknown alignment 'é'; using top-left");
        assertEqual(warning('中'), "Unknown alignment '中'; using top-left");
        assertEqual(warning('a"b'), "Unknown alignment 'a\"b'; using top-left");
        assertEqual(warning('a\tb'), "Unknown alignment 'a\\tb'; using top-left");
        assertEqual(warning('a\nb'), "Unknown alignment 'a\\nb'; using top-left");
        assertEqual(warning('a\\b'), "Unknown alignment 'a\\\\b'; using top-left");
        assertEqual(parseConky('alignment = "a\'b"\nTEXT\nx').warnings[0],
            'Unknown alignment "a\'b"; using top-left');
        assertEqual(warning('\x7f'), "Unknown alignment '\\x7f'; using top-left");
        assertEqual(warning('\x85'), "Unknown alignment '\\x85'; using top-left");
        assertEqual(warning('\xa0'), "Unknown alignment '\\xa0'; using top-left");
        assertEqual(warning('\ufeff'), "Unknown alignment '\\ufeff'; using top-left");
        assertEqual(warning('😀'), "Unknown alignment '😀'; using top-left");
    });

    it('replaces malformed UTF-8 like Python', () => {
        assertEqual(decodeUtf8(Uint8Array.from([0xCB, 0xF5, 0xA7])), '���');
        assertEqual(decodeUtf8(Uint8Array.from([0xE2, 0x82])), '�');
        assertEqual(decodeUtf8(Uint8Array.from([0xE2, 0x82, 0x41])), '�A');
        assertEqual(decodeUtf8(Uint8Array.from([0xED, 0xA0, 0x80])), '���');
        assertEqual(decodeUtf8(Uint8Array.from([0xF4, 0x90, 0x80, 0x80])), '����');
        assertEqual(decodeUtf8(Uint8Array.from([0xE2, 0x82, 0xAC])), '€');
        assertEqual(decodeUtf8(Uint8Array.from([0xC0, 0xAF])), '��');
        assertEqual(decodeUtf8(Uint8Array.from([0xE0, 0x80, 0xAF])), '���');
        assertEqual(decodeUtf8(Uint8Array.from([0xF0, 0x80, 0x80, 0xAF])), '����');
        assertEqual(decodeUtf8(Uint8Array.from([0xF5, 0x80, 0x80, 0x80])), '����');
        assertEqual(decodeUtf8(Uint8Array.from([0x80])), '�');
        assertEqual(decodeUtf8(Uint8Array.from([0xE2, 0x82, 0xAC, 0x41])), '€A');
        assertEqual(decodeUtf8(Uint8Array.from([0xF0, 0x9F, 0x98, 0x80])), '😀');
        assertEqual(decodeUtf8(Uint8Array.from([0xE0, 0xA0])), '�');
        assertEqual(decodeUtf8(Uint8Array.from([0xF0, 0x9F, 0x98])), '�');
        assertEqual(decodeUtf8(Uint8Array.from([0xC2, 0x41])), '�A');
        assertEqual(decodeUtf8(Uint8Array.from([0xDF, 0xBF])), '߿');
        assertEqual(decodeUtf8(Uint8Array.from([0xE1, 0x80, 0x41])), '�A');
        assertEqual(decodeUtf8(Uint8Array.from([0xF4, 0x8F, 0xBF, 0xBF])), '\u{10FFFF}');
        assertEqual(decodeUtf8(Uint8Array.from([0xFE])), '�');
        assertEqual(decodeUtf8(Uint8Array.from([0xFF])), '�');
    });

    it('maps every documented alignment', () => {
        assertEqual(ANCHOR_MAP.top_left, 'top-left');
        assertEqual(ANCHOR_MAP.top_middle, 'top-left');
        assertEqual(ANCHOR_MAP.bottom_middle, 'bottom-left');
        assertEqual(ANCHOR_MAP.middle_right, 'top-right');
        assertEqual(ANCHOR_MAP.none, 'top-left');
        assertEqual(Object.keys(ANCHOR_MAP).length, 10);
    });
});