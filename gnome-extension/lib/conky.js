// Import a useful subset of a Conky configuration as a Template widget (a
// port of widgetry/conky.py).
//
// This is a text parser, not a Lua interpreter: no configuration is executed.
// Unsupported directives are reported so the user can replace them.

import GLib from 'gi://GLib';

import {pythonQuote} from './python.js';

export const ANCHOR_MAP = {
    top_left: 'top-left',
    top_right: 'top-right',
    bottom_left: 'bottom-left',
    bottom_right: 'bottom-right',
    top_middle: 'top-left',
    bottom_middle: 'bottom-left',
    middle_left: 'top-left',
    middle_right: 'top-right',
    middle_middle: 'top-left',
    none: 'top-left',
};

// Python has two whitespace sets. float() uses Unicode White_Space (it
// rejects U+001C-U+001F even though str.isspace() accepts them); re's \s and
// str.strip() also include U+001C-U+001F. Neither includes U+FEFF.
const FLOAT_WS = '\\p{White_Space}';
const RE_WS = '\\p{White_Space}\\x1c-\\x1f';
const PY_TRIM = new RegExp(`^[${FLOAT_WS}]+|[${FLOAT_WS}]+$`, 'gu');
const PY_STRIP = new RegExp(`^[${RE_WS}]+|[${RE_WS}]+$`, 'gu');

function floatStrip(text) {
    return text.replace(PY_TRIM, '');
}

function pyStrip(text) {
    return text.replace(PY_STRIP, '');
}

// Every Unicode decimal-digit block's zero code point. Python float() accepts
// all Nd characters; JavaScript Number() only understands ASCII digits.
const ND_ZERO = [
    0x0030, 0x0660, 0x06F0, 0x07C0, 0x0966, 0x09E6, 0x0A66, 0x0AE6,
    0x0B66, 0x0BE6, 0x0C66, 0x0CE6, 0x0D66, 0x0DE6, 0x0E50, 0x0ED0,
    0x0F20, 0x1040, 0x1090, 0x17E0, 0x1810, 0x1946, 0x19D0, 0x1A80,
    0x1A90, 0x1B50, 0x1BB0, 0x1C40, 0x1C50, 0xA620, 0xA8D0, 0xA900,
    0xA9D0, 0xA9F0, 0xAA50, 0xABF0, 0xFF10, 0x104A0, 0x10D30, 0x10D40,
    0x11066, 0x110F0, 0x11136, 0x111D0, 0x112F0, 0x11450, 0x114D0, 0x11650,
    0x116C0, 0x116D0, 0x116DA, 0x11730, 0x118E0, 0x11950, 0x11BF0, 0x11C50,
    0x11D50, 0x11DA0, 0x11DE0, 0x11F50, 0x16130, 0x16A60, 0x16AC0, 0x16B50,
    0x16D70, 0x1CCF0, 0x1D7CE, 0x1D7D8, 0x1D7E2, 0x1D7EC, 0x1D7F6, 0x1E140,
    0x1E2F0, 0x1E4F0, 0x1E5F1, 0x1E950, 0x1FBF0,
];

function asciiDigits(text) {
    return text.replace(/\p{Nd}/gu, char => {
        const code = char.codePointAt(0);
        for (const zero of ND_ZERO) {
            if (code >= zero && code <= zero + 9)
                return String(code - zero);
        }
        return char;
    });
}

const D = '\\p{Nd}';
const FLOAT_RE = new RegExp(
    `^[+-]?(?:${D}+(?:_${D}+)*(?:\\.(?:${D}+(?:_${D}+)*)?)?|` +
    `\\.${D}+(?:_${D}+)*)` +
    `(?:e[+-]?${D}+(?:_${D}+)*)?$`, 'iu');

// Python's float() syntax, including underscores between digits and the
// inf/nan spellings; null when the text is not a valid float.
function pythonFloat(text) {
    const trimmed = floatStrip(text);
    if (!trimmed)
        return null;
    const lower = trimmed.toLowerCase();
    if (/^[+-]?inf(?:inity)?$/.test(lower))
        return lower.startsWith('-') ? -Infinity : Infinity;
    if (/^[+-]?nan$/.test(lower))
        return NaN;
    if (!FLOAT_RE.test(trimmed))
        return null;
    return Number(asciiDigits(trimmed).replace(/_/g, ''));
}

function number(value, fallback) {
    const parsed = pythonFloat(value);
    return parsed === null ? fallback : parsed;
}

function splitlines(text) {
    return text.split(/\r\n|[\n\r\v\f\u001c-\u001e\u0085\u2028\u2029]/);
}

function stripNewlines(text) {
    return text.replace(/^\n+|\n+$/g, '');
}

const TEXT_ASSIGN = new RegExp(
    `conky\\.text[${RE_WS}]*=[${RE_WS}]*\\[(=*)\\[([\\s\\S]*?)\\]\\1\\]`, 'u');

function extractTemplate(text) {
    // Lua long-string forms used by Conky: [[...]] and [=[...]=].
    const match = TEXT_ASSIGN.exec(text);
    if (match)
        return stripNewlines(match[2]);
    const lines = splitlines(text);
    for (let index = 0; index < lines.length; index++) {
        if (pyStrip(lines[index]).toUpperCase() === 'TEXT')
            return stripNewlines(lines.slice(index + 1).join('\n'));
    }
    return '';
}

const WORD = '\\p{L}\\p{N}_';
const SETTINGS_RE = new RegExp(
    `([${WORD}]+)[${RE_WS}]*=[${RE_WS}]*` +
    `(?:'([^']*)'|"([^"]*)"|([${WORD}.-]+))`, 'gu');

function settings(text) {
    const values = {};
    for (const match of text.matchAll(SETTINGS_RE)) {
        const key = match[1];
        const value = [match[2], match[3], match[4]].find(group => group !== undefined);
        values[key] = value;
    }
    return values;
}

// Python int() truncates toward zero and refuses nan/infinity.
function int(value) {
    if (!Number.isFinite(value))
        throw new Error('cannot convert non-finite number to int');
    return Math.trunc(value);
}

const COMMAND_PATTERN = '\\$\\{?(?:exec|execi|execpi|lua|lua_parse|texeci)' +
    '(?![\\p{L}\\p{N}_])';
const COMMAND_TEST = new RegExp(COMMAND_PATTERN, 'u');
const COMMAND_REPLACE = new RegExp(`${COMMAND_PATTERN}[^}]*\\}?`, 'gu');

export function parseConky(text) {
    const found = settings(text);
    let template = extractTemplate(text);
    const warnings = [];
    if (!template)
        warnings.push('No Conky TEXT section was found');
    if (COMMAND_TEST.test(template)) {
        warnings.push('Command and Lua directives were replaced with ?exec; ' +
            'use an approved Command widget instead');
        template = template.replace(COMMAND_REPLACE, '?exec');
    }
    const alignment = found.alignment ?? 'top_left';
    const known = Object.hasOwn(ANCHOR_MAP, alignment);
    const anchor = known ? ANCHOR_MAP[alignment] : 'top-left';
    if (!known)
        warnings.push(`Unknown alignment ${pythonQuote(alignment)}; using top-left`);
    const x = Math.max(0, int(number(found.gap_x ?? '32', 32)));
    const y = Math.max(0, int(number(found.gap_y ?? '32', 32)));
    const width = Math.max(140, Math.min(640, int(number(found.minimum_width ?? '250', 250))));
    const interval = number(found.update_interval ?? '2', 2.0);
    // Python: max(0.25, min(86400.0, value)); NaN compares false, so the
    // first min() returns 86400.0 for it.
    const refresh = Math.max(0.25, interval < 86400.0 ? interval : 86400.0);
    return {
        template,
        anchor,
        x,
        y,
        width,
        refresh,
        warnings,
    };
}

// CPython's UTF-8 decoder with errors='replace'. WHATWG TextDecoder groups
// some malformed sequences differently, which changes the imported text.
export function decodeUtf8(bytes) {
    let out = '';
    let i = 0;
    while (i < bytes.length) {
        const b0 = bytes[i];
        if (b0 <= 0x7F) {
            out += String.fromCharCode(b0);
            i++;
            continue;
        }
        let needed;
        let min1 = 0x80;
        let max1 = 0xBF;
        if (b0 >= 0xC2 && b0 <= 0xDF) {
            needed = 2;
        } else if (b0 >= 0xE0 && b0 <= 0xEF) {
            needed = 3;
            if (b0 === 0xE0)
                min1 = 0xA0;
            else if (b0 === 0xED)
                max1 = 0x9F;
        } else if (b0 >= 0xF0 && b0 <= 0xF4) {
            needed = 4;
            if (b0 === 0xF0)
                min1 = 0x90;
            else if (b0 === 0xF4)
                max1 = 0x8F;
        } else {
            out += '�';
            i++;
            continue;
        }
        if (i + 1 >= bytes.length) {
            out += '�';
            i++;
            continue;
        }
        const b1 = bytes[i + 1];
        if (b1 < min1 || b1 > max1) {
            out += '�';
            i++;
            continue;
        }
        if (needed === 2) {
            out += String.fromCodePoint(((b0 & 0x1F) << 6) | (b1 & 0x3F));
            i += 2;
            continue;
        }
        if (i + 2 >= bytes.length) {
            out += '�';
            i += 2;
            continue;
        }
        const b2 = bytes[i + 2];
        if (b2 < 0x80 || b2 > 0xBF) {
            out += '�';
            i += 2;
            continue;
        }
        if (needed === 3) {
            out += String.fromCodePoint(
                ((b0 & 0x0F) << 12) | ((b1 & 0x3F) << 6) | (b2 & 0x3F));
            i += 3;
            continue;
        }
        if (i + 3 >= bytes.length) {
            out += '�';
            i += 3;
            continue;
        }
        const b3 = bytes[i + 3];
        if (b3 < 0x80 || b3 > 0xBF) {
            out += '�';
            i += 3;
            continue;
        }
        out += String.fromCodePoint(
            ((b0 & 0x07) << 18) | ((b1 & 0x3F) << 12) |
            ((b2 & 0x3F) << 6) | (b3 & 0x3F));
        i += 4;
    }
    return out;
}

export function parseFile(path) {
    const [ok, contents] = GLib.file_get_contents(path);
    if (!ok)
        throw new Error(`could not read ${path}`);
    return parseConky(decodeUtf8(contents));
}