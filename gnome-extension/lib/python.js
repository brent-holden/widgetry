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