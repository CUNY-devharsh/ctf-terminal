/*
 * CTF Terminal: numbers as text, the way C prints them.
 * SPDX-License-Identifier: GPL-2.0-or-later
 *
 * printf of awk needs %d %i %o %x %X %u %c %s %e %E %f %F %g %G with flags,
 * width and precision. The digits are exact: a double is taken apart into
 * its exact decimal value and rounded once, with ties going to the even
 * digit, so %.0f of 2.5 is 2 and %.2f of 0.125 is 0.12, as in C.
 */

const POW5 = [1n], POW10 = [1n];
const pow5 = (k) => { while (POW5.length <= k) POW5.push(POW5[POW5.length - 1] * 5n); return POW5[k]; };
const pow10 = (k) => { while (POW10.length <= k) POW10.push(POW10[POW10.length - 1] * 10n); return POW10[k]; };
const view = new DataView(new ArrayBuffer(8));

/** A finite double x >= 0 as n / 10^scale, exactly. */
function exact(x) {
    view.setFloat64(0, x);
    const hi = view.getUint32(0), lo = view.getUint32(4);
    const bits = (hi >>> 20) & 0x7ff;
    let mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
    let e2 = -1074;
    if (bits !== 0) { mant |= 1n << 52n; e2 = bits - 1075; }
    if (e2 >= 0) return { n: mant << BigInt(e2), scale: 0 };
    return { n: mant * pow5(-e2), scale: -e2 };
}

/** n / d rounded to the nearest whole number, ties to even. */
function divRound(n, d) {
    let q = n / d;
    const twice = (n % d) * 2n;
    if (twice > d || (twice === d && (q & 1n) === 1n)) q += 1n;
    return q;
}

/** The shortest digits that name x, and its decimal exponent: 1234.5 gives ["12345", 3]. */
function shortest(x) {
    const text = x.toExponential();
    const at = text.indexOf("e");
    return [text.slice(0, at).replace(".", ""), Number(text.slice(at + 1))];
}

/** x >= 0 with exactly f digits after the point. */
function fixed(x, f) {
    if (x < 1e21 && f <= 100) {
        const [digits, exp] = shortest(x);
        const keep = exp + 1 + f;
        if (keep <= 15 && !(digits.length === keep + 1 && digits.endsWith("5"))) return x.toFixed(f);
    }
    const { n, scale } = exact(x);
    const q = scale <= f ? n * pow10(f - scale) : divRound(n, pow10(scale - f));
    let s = q.toString();
    if (f === 0) return s;
    if (s.length <= f) s = "0".repeat(f - s.length + 1) + s;
    return s.slice(0, s.length - f) + "." + s.slice(s.length - f);
}

/** x >= 0 as `count` significant digits and a decimal exponent. */
function significant(x, count) {
    if (x === 0) return ["0".repeat(count), 0];
    if (count <= 15) {
        const [digits, exp] = shortest(x);
        /* The shortest digits are the exact digits when they fit, but not for the tiny numbers that have fewer bits. */
        if (digits.length <= count && x >= 2.2250738585072014e-308) return [digits + "0".repeat(count - digits.length), exp];
        if (digits.length > count && !(digits.length === count + 1 && digits.endsWith("5"))) {
            const text = x.toExponential(count - 1);
            const at = text.indexOf("e");
            return [text.slice(0, at).replace(".", ""), Number(text.slice(at + 1))];
        }
    }
    const { n, scale } = exact(x);
    let s = n.toString();
    let exp = s.length - 1 - scale;
    if (s.length > count) {
        s = divRound(n, pow10(s.length - count)).toString();
        if (s.length > count) { s = s.slice(0, count); exp++; }
    } else s += "0".repeat(count - s.length);
    return [s, exp];
}

const expText = (exp, letter) => letter + (exp < 0 ? "-" : "+") + (Math.abs(exp) < 10 ? "0" : "") + Math.abs(exp);

/** The text of a finite x >= 0 for %e, %f or %g (conv is the lower-case letter). */
export function floatBody(x, conv, precision, alt, upper) {
    if (conv === "f") {
        const s = fixed(x, precision);
        return alt && precision === 0 ? s + "." : s;
    }
    if (conv === "e") {
        const [digits, exp] = significant(x, precision + 1);
        return digits[0] + (precision > 0 || alt ? "." : "") + digits.slice(1) + expText(exp, upper ? "E" : "e");
    }
    const count = precision === 0 ? 1 : precision;
    const [digits, exp] = significant(x, count);
    /* The C library of Linux, and so gawk, prints 1.e+06 for %#g of 999999.5: rounding carried the number over the edge of the plain form. */
    if (alt && exp === count && x !== 0 && shortest(x)[1] === count - 1) return "1." + expText(exp, upper ? "E" : "e");
    let s;
    if (exp < -4 || exp >= count) {
        let frac = digits.slice(1);
        if (!alt) frac = frac.replace(/0+$/, "");
        s = digits[0] + (frac || alt ? "." : "") + frac + expText(exp, upper ? "E" : "e");
    } else if (exp >= 0) {
        let frac = digits.slice(exp + 1);
        if (!alt) frac = frac.replace(/0+$/, "");
        s = digits.slice(0, exp + 1) + (frac || alt ? "." : "") + frac;
    } else {
        let frac = "0".repeat(-exp - 1) + digits;
        if (!alt) frac = frac.replace(/0+$/, "");
        s = "0" + (frac || alt ? "." : "") + frac;
    }
    return s;
}

/** A number as awk turns it into text: whole numbers as they are, others by the format (CONVFMT or OFMT). */
export function numberText(v, format, values) {
    if (Number.isInteger(v)) return Math.abs(v) < 9007199254740992 ? String(v) : BigInt(v).toString();
    if (v !== v) return "-nan";
    if (v === Infinity) return "+inf";
    if (v === -Infinity) return "-inf";
    if (format === "%.6g") return (v < 0 ? "-" : "") + floatBody(Math.abs(v), "g", 6, false, false);
    return sprintf(format, [v], values);
}

const parsed = new Map();

/** A format as a list of plain texts and conversions. */
function parseFormat(format) {
    let list = parsed.get(format);
    if (list) return list;
    list = [];
    const re = /%([-+ #0]*)(\*|\d+)?(?:\.(\*|\d+)?)?(?:hh|h|ll|l|L|q|j|z|t)?([a-zA-Z%])/g;
    let last = 0, m;
    while ((m = re.exec(format)) !== null) {
        if (m.index > last) list.push(format.slice(last, m.index));
        const precisionGiven = m[0].slice(0, -1).includes(".");
        list.push({ flags: m[1], width: m[2], precision: precisionGiven ? (m[3] === undefined ? "0" : m[3]) : undefined, conv: m[4], text: m[0] });
        last = re.lastIndex;
    }
    if (last < format.length) list.push(format.slice(last));
    if (parsed.size > 300) parsed.clear();
    parsed.set(format, list);
    return list;
}

export class FormatError extends Error {}

function pad(body, width, left, zero, signLength = 0) {
    if (width === undefined || body.length >= width) return body;
    if (left) return body + " ".repeat(width - body.length);
    if (zero) return body.slice(0, signLength) + "0".repeat(width - body.length) + body.slice(signLength);
    return " ".repeat(width - body.length) + body;
}

/** The first character of a byte string: one byte, or all the bytes of one UTF-8 character. */
function firstChar(s) {
    if (s === "") return "";
    const c = s.charCodeAt(0);
    const need = c >= 0xf0 && c < 0xf8 ? 4 : c >= 0xe0 ? 3 : c >= 0xc2 ? 2 : 1;
    if (need === 1 || c >= 0xf8 || s.length < need) return s[0];
    for (let k = 1; k < need; k++) if ((s.charCodeAt(k) & 0xc0) !== 0x80) return s[0];
    return s.slice(0, need);
}

/** A character number as bytes: below 256 the byte itself, above that the UTF-8 form. */
function charOf(code) {
    if (!(code >= 0)) code = 0;
    if (code < 256) return String.fromCharCode(code);
    if (code > 0x10ffff) return String.fromCharCode(code & 255);
    let out = "";
    for (const byte of new TextEncoder().encode(String.fromCodePoint(code))) out += String.fromCharCode(byte);
    return out;
}

/**
 * printf: the format with the given values.
 * values = { num(v), str(v), isString(v) } turn awk values into numbers and byte strings.
 */
export function sprintf(format, args, values) {
    const list = parseFormat(format);
    let out = "", next = 0;
    const take = () => {
        if (next >= args.length) throw new FormatError("not enough values for the format " + format.replace(/\n/g, "\\n"));
        return args[next++];
    };
    for (const part of list) {
        if (typeof part === "string") { out += part; continue; }
        const { flags, conv } = part;
        if (conv === "%") { out += "%"; continue; }
        let left = flags.includes("-");
        let width = part.width === undefined ? undefined : part.width === "*" ? Math.trunc(values.num(take())) : Number(part.width);
        if (width !== undefined && width < 0) { left = true; width = -width; }
        let precision = part.precision === undefined ? undefined : part.precision === "*" ? Math.trunc(values.num(take())) : Number(part.precision);
        if (precision !== undefined && precision < 0) precision = undefined;
        const plus = flags.includes("+"), space = flags.includes(" "), alt = flags.includes("#"), zero = flags.includes("0") && !left;
        const lower = conv.toLowerCase();
        if (conv === "c") {
            const v = take();
            out += pad(values.isString(v) ? firstChar(values.str(v)) : charOf(Math.trunc(values.num(v))), width, left, false);
            continue;
        }
        if (conv === "s") {
            let s = values.str(take());
            if (precision !== undefined && s.length > precision) s = s.slice(0, precision);
            out += pad(s, width, left, false);
            continue;
        }
        if (conv === "d" || conv === "i" || conv === "u" || lower === "o" || lower === "x" || lower === "e" || lower === "f" || lower === "g") {
            const x = values.num(take());
            const upper = conv !== lower;
            /* gawk prints these bare, whatever the width and the flags say */
            if (!Number.isFinite(x)) { const word = x !== x ? "-nan" : x > 0 ? "+inf" : "-inf"; out += upper ? word.toUpperCase() : word; continue; }
            let float = lower === "e" || lower === "f" || lower === "g" ? lower : "";
            let capitals = upper;
            /* a number too large for %o, %x or %u is printed as %g would print it */
            if (!float && conv !== "d" && conv !== "i" && (x >= 18446744073709551616 || x < -9223372036854775808)) { float = "g"; capitals = false; }
            if (float) {
                const sign = x < 0 || Object.is(x, -0) ? "-" : plus ? "+" : space ? " " : "";
                const body = sign + floatBody(Math.abs(x), float, precision === undefined ? 6 : precision, alt, capitals);
                out += pad(body, width, left, zero, sign.length);
                continue;
            }
            const t = Math.trunc(x);
            let sign = "", prefix = "", digits;
            if (conv === "d" || conv === "i") {
                if (precision === 0 && t === 0) { out += pad("", width, left, false); continue; }
                sign = t < 0 ? "-" : plus ? "+" : space ? " " : "";
                const a = Math.abs(t);
                digits = a < 9007199254740992 ? String(a) : BigInt(a).toString();
            } else {
                if (!alt && precision === 0 && x === 0) { out += pad("", width, left, false); continue; }
                let big = BigInt(t);
                if (big < 0n) big = BigInt.asUintN(64, big);
                digits = conv === "u" ? big.toString() : lower === "o" ? big.toString(8) : big.toString(16);
                if (conv === "X") digits = digits.toUpperCase();
            }
            if (precision !== undefined && digits.length < precision) digits = "0".repeat(precision - digits.length) + digits;
            /* # puts 0 before an octal number and 0x before a hex one, unless the number is 0 */
            if (alt && x !== 0 && lower === "o") digits = "0" + digits;
            if (alt && x !== 0 && lower === "x") prefix = conv === "X" ? "0X" : "0x";
            out += pad(sign + prefix + digits, width, left, zero && precision === undefined, sign.length + prefix.length);
            continue;
        }
        /* An unknown letter: the text stays as it is. */
        out += part.text;
    }
    return out;
}
