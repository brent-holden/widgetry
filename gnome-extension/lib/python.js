// Python-compatible text representations for values that cross the two
// runtimes (plugin indexes and Conky import warnings). Kept in one place so
// the two implementations cannot drift.

export function pythonPrintable(char) {
    if (char === ' ')
        return true;
    return !/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u.test(char);
}

export function pythonEscape(char) {
    const code = char.codePointAt(0);
    if (char === '\n')
        return '\\n';
    if (char === '\r')
        return '\\r';
    if (char === '\t')
        return '\\t';
    if (pythonPrintable(char))
        return char;
    if (code <= 0xff)
        return `\\x${code.toString(16).padStart(2, '0')}`;
    if (code <= 0xffff)
        return `\\u${code.toString(16).padStart(4, '0')}`;
    return `\\U${code.toString(16).padStart(8, '0')}`;
}

export function pythonQuote(text) {
    const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
    let out = quote;
    for (const char of text) {
        if (char === '\\')
            out += '\\\\';
        else if (char === quote)
            out += `\\${char}`;
        else
            out += pythonEscape(char);
    }
    return `${out}${quote}`;
}

export function normalizeExponent(text) {
    return text.replace(/e([+-])(\d)$/, 'e$10$2');
}

export function pythonNumber(value) {
    if (!Number.isFinite(value))
        return String(value);
    if (Number.isInteger(value)) {
        // BigInt gives the exact integer a Python float converts to, even for
        // 1e20 and beyond; String() would use exponent notation instead.
        try {
            return BigInt(value).toString();
        } catch (_error) {
            return String(value);
        }
    }
    const magnitude = Math.abs(value);
    if (magnitude !== 0 && magnitude < 1e-4)
        return normalizeExponent(value.toExponential());
    return normalizeExponent(String(value));
}

export function pythonRepr(value) {
    if (typeof value === 'string')
        return pythonQuote(value);
    if (value === null)
        return 'None';
    if (value === true)
        return 'True';
    if (value === false)
        return 'False';
    if (typeof value === 'number')
        return pythonNumber(value);
    if (Array.isArray(value))
        return `[${value.map(pythonRepr).join(', ')}]`;
    if (typeof value === 'object') {
        return `{${Object.entries(value).map(([key, item]) =>
            `${pythonQuote(key)}: ${pythonRepr(item)}`).join(', ')}}`;
    }
    return String(value);
}

export function pythonStr(value) {
    return typeof value === 'string' ? value : pythonRepr(value);
}
// Python has two whitespace sets. float() and int() use Unicode White_Space
// (they reject U+001C-U+001F even though str.isspace() accepts them); re's \s
// and str.strip() also include U+001C-U+001F. Neither includes U+FEFF.
export const FLOAT_WS = '\\p{White_Space}';
export const RE_WS = '\\p{White_Space}\\x1c-\\x1f';
const PY_TRIM = new RegExp(`^[${FLOAT_WS}]+|[${FLOAT_WS}]+$`, 'gu');
const PY_STRIP = new RegExp(`^[${RE_WS}]+|[${RE_WS}]+$`, 'gu');

export function floatStrip(text) {
    return text.replace(PY_TRIM, '');
}

export function pyStrip(text) {
    return text.replace(PY_STRIP, '');
}

// Every Unicode decimal-digit block's zero code point. Python float() and
// int() accept all Nd characters; JavaScript Number() only understands ASCII
// digits.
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

export function asciiDigits(text) {
    return text.replace(/\p{Nd}/gu, char => {
        const code = char.codePointAt(0);
        for (const zero of ND_ZERO) {
            if (code >= zero && code <= zero + 9)
                return String(code - zero);
        }
        return char;
    });
}

const ND = '\\p{Nd}';
const FLOAT_RE = new RegExp(
    `^[+-]?(?:${ND}+(?:_${ND}+)*(?:\\.(?:${ND}+(?:_${ND}+)*)?)?|` +
    `\\.${ND}+(?:_${ND}+)*)` +
    `(?:e[+-]?${ND}+(?:_${ND}+)*)?$`, 'iu');
const INT_RE = new RegExp(`^[+-]?${ND}+(?:_${ND}+)*$`, 'u');

// Python's float() syntax, including underscores between digits and the
// inf/nan spellings; null when the text is not a valid float.
export function pythonFloat(text) {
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

// Python's int() syntax: an optional sign and Unicode decimal digits with
// optional single underscores between them. Null when invalid.
export function pythonInt(text) {
    const trimmed = floatStrip(text);
    if (!trimmed || !INT_RE.test(trimmed))
        return null;
    return Number(asciiDigits(trimmed).replace(/_/g, ''));
}
