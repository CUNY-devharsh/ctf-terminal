/*
 * CTF Terminal: more everyday commands, as GNU coreutils has them.
 * SPDX-License-Identifier: GPL-2.0-or-later
 *
 * od comm join expand unexpand tsort expr numfmt basenc, and further down the
 * commands for files and for the system. They are written from the manuals of
 * the commands, and what they print is compared with the real programs
 * (tools/gnu-compare.mjs, group more2). No code of coreutils is in here.
 *
 * cmds-core.js calls registerMoreCommands and hands over its helpers, so that
 * the two files do not import each other in a circle.
 */

import { bin, unbin, lit, dec, concat } from "./bytes.js";
import { UsageError, Failure, Interrupt, Stream, Sink } from "./shell.js";
import { FsError } from "./vfs.js";
import { floatBody } from "./awk-format.js";

const gcd = (a, b) => (b ? gcd(b, a % b) : a);
const lcm = (a, b) => (a / gcd(a, b)) * b;
const abs = (n) => (n < 0n ? -n : n);

/** Division of whole numbers, rounded the way numfmt names it. */
function roundDiv(n, d, mode) {
    const q = n / d, r = n % d;
    if (r === 0n) return q;
    const away = n < 0n ? q - 1n : q + 1n;
    switch (mode) {
        case "towards-zero": return q;
        case "up": return n < 0n ? q : q + 1n;
        case "down": return n < 0n ? q - 1n : q;
        case "nearest": return 2n * abs(r) >= d ? away : q;
        case "even": return 2n * abs(r) > d || (2n * abs(r) === d && q % 2n !== 0n) ? away : q;
        default: return away;   /* from-zero */
    }
}

/** A whole number that stands for VALUE times ten to the P, as text with P digits after the point.
    A value below zero that rounds to zero keeps its minus sign, as printf prints it. */
function fixedText(scaled, p, negative = false) {
    const digits = String(abs(scaled)).padStart(p + 1, "0");
    return (scaled < 0n || (negative && scaled === 0n) ? "-" : "") + (p ? digits.slice(0, -p) + "." + digits.slice(-p) : digits);
}

/** A number of bytes as the GNU tools take it: 512, 0x200, 010, 1K, 2M, 1kB, 3b. */
function byteCount(text, what) {
    const m = /^(0[xX][0-9a-fA-F]+|\d+)(b|kB|KB|K|KiB|MB|M|MiB|GB|G|GiB|TB|T|TiB)?$/.exec(text);
    if (!m) throw new Failure(`invalid ${what}: '${text}'`);
    const n = /^0[0-7]+$/.test(m[1]) ? parseInt(m[1], 8) : Number(m[1]);
    return n * ({ b: 512, kB: 1e3, KB: 1e3, K: 1024, KiB: 1024, MB: 1e6, M: 1048576, MiB: 1048576, GB: 1e9, G: 1073741824, GiB: 1073741824, TB: 1e12, T: 1099511627776, TiB: 1099511627776 }[m[2]] || 1);
}

/** Records of a byte string that end in SEP, without the last empty piece. */
function records(text, sep) {
    if (text === "") return [];
    const list = text.split(sep);
    if (list[list.length - 1] === "") list.pop();
    return list;
}

/** Tab stops as expand and unexpand take them: 8, or 4,10,20, or 4,/8 (then every 8), or 4,+8 (then 8 further each time). */
function tabStops(spec) {
    const list = [];
    let every = 0, plus = 0;
    const items = spec === undefined ? [] : spec.split(/[, \t]+/).filter((item) => item !== "");
    items.forEach((item, k) => {
        const m = /^([/+]?)(\d+)$/.exec(item);
        if (!m) throw new Failure(`tab size contains invalid character(s): '${item}'`);
        const n = Number(m[2]);
        if (m[1] && k !== items.length - 1) throw new Failure(`'${m[1]}' specifier only allowed with the last value`);
        if (n === 0) throw new Failure("tab size cannot be 0");
        if (m[1] === "/") every = n;
        else if (m[1] === "+") plus = n;
        else { if (list.length && n <= list[list.length - 1]) throw new Failure("tab sizes must be ascending"); list.push(n); }
    });
    if (!items.length) every = 8;
    else if (list.length === 1 && !every && !plus) { every = list[0]; list.length = 0; }
    const last = list.length ? list[list.length - 1] : 0;
    /** The first tab stop after this column, or null when there is none. */
    return (col) => {
        for (const stop of list) if (stop > col) return stop;
        if (every) return col + every - (col % every);
        if (plus) return last + plus * (Math.floor((col - last) / plus) + 1);
        return null;
    };
}

/* The names od -a gives to the bytes below a space, and to 127. */
const OD_NAMES = "nul soh stx etx eot enq ack bel bs ht nl vt ff cr so si dle dc1 dc2 dc3 dc4 nak syn etb can em sub esc fs gs rs us sp".split(" ");
const OD_ESCAPES = { 0: "\\0", 7: "\\a", 8: "\\b", 9: "\\t", 10: "\\n", 11: "\\v", 12: "\\f", 13: "\\r" };
const OD_DIGITS = { o: { 1: 3, 2: 6, 4: 11, 8: 22 }, x: { 1: 2, 2: 4, 4: 8, 8: 16 }, u: { 1: 3, 2: 5, 4: 10, 8: 20 }, d: { 1: 4, 2: 6, 4: 11, 8: 20 }, f: { 4: 15, 8: 24 } };
const OD_OLD = { a: "a", b: "o1", c: "c", d: "u2", f: "fF", i: "dI", l: "dL", o: "o2", s: "d2", x: "x2" };

/** A decimal number as od prints it: as few digits as give the same number back. */
function shortFloat(x, size, negative) {
    if (x !== x) return negative ? "-nan" : "nan";
    if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
    const a = Math.abs(x), sign = x < 0 || Object.is(x, -0) ? "-" : "";
    const tiny = size === 4 ? 1.17549435e-38 : 2.2250738585072014e-308, most = size === 4 ? 9 : 17;
    for (let p = a !== 0 && a < tiny ? 1 : size === 4 ? 6 : 15; ; p++) {
        const text = floatBody(a, "g", p, false, false);
        if (p >= most || (size === 4 ? Math.fround(Number(text)) : Number(text)) === a) return sign + text;
    }
}

/* BLAKE2b (RFC 7693). The 64-bit words are kept as two halves of 32 bits: low, high. */
const B2_IV = Uint32Array.of(0xf3bcc908, 0x6a09e667, 0x84caa73b, 0xbb67ae85, 0xfe94f82b, 0x3c6ef372, 0x5f1d36f1, 0xa54ff53a, 0xade682d1, 0x510e527f, 0x2b3e6c1f, 0x9b05688c, 0xfb41bd6b, 0x1f83d9ab, 0x137e2179, 0x5be0cd19);
const B2_SIGMA = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3], [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
    [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8], [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13], [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
    [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11], [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10], [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
    [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
];

/** The BLAKE2b digest of the bytes, SIZE bytes long (1 to 64). */
export function blake2b(data, size = 64) {
    const h = new Uint32Array(16), v = new Uint32Array(32), m = new Uint32Array(32), block = new Uint8Array(128);
    h.set(B2_IV);
    h[0] ^= 0x01010000 ^ size;
    const add = (a, b) => { const low = v[a] + v[b]; v[a + 1] = v[a + 1] + v[b + 1] + (low >= 4294967296 ? 1 : 0); v[a] = low; };
    const addWord = (a, x) => { const low = v[a] + m[x]; v[a + 1] = v[a + 1] + m[x + 1] + (low >= 4294967296 ? 1 : 0); v[a] = low; };
    const mix = (a, b, c, d, x, y) => {
        add(a, b); addWord(a, x);
        let low = v[d] ^ v[a], high = v[d + 1] ^ v[a + 1];
        v[d] = high; v[d + 1] = low;                                                    /* turned by 32 bits */
        add(c, d);
        low = v[b] ^ v[c]; high = v[b + 1] ^ v[c + 1];
        v[b] = (low >>> 24) | (high << 8); v[b + 1] = (high >>> 24) | (low << 8);       /* by 24 */
        add(a, b); addWord(a, y);
        low = v[d] ^ v[a]; high = v[d + 1] ^ v[a + 1];
        v[d] = (low >>> 16) | (high << 16); v[d + 1] = (high >>> 16) | (low << 16);     /* by 16 */
        add(c, d);
        low = v[b] ^ v[c]; high = v[b + 1] ^ v[c + 1];
        v[b] = (high >>> 31) | (low << 1); v[b + 1] = (low >>> 31) | (high << 1);       /* by 63 */
    };
    const squeeze = (from, count, total, last) => {
        block.fill(0);
        block.set(data.subarray(from, from + count));
        for (let i = 0; i < 32; i++) m[i] = block[4 * i] | (block[4 * i + 1] << 8) | (block[4 * i + 2] << 16) | (block[4 * i + 3] << 24);
        for (let i = 0; i < 16; i++) { v[i] = h[i]; v[i + 16] = B2_IV[i]; }
        v[24] ^= total >>> 0;
        v[25] ^= Math.floor(total / 4294967296);
        if (last) { v[28] = ~v[28]; v[29] = ~v[29]; }
        for (let round = 0; round < 12; round++) {
            const s = B2_SIGMA[round % 10];
            mix(0, 8, 16, 24, 2 * s[0], 2 * s[1]); mix(2, 10, 18, 26, 2 * s[2], 2 * s[3]); mix(4, 12, 20, 28, 2 * s[4], 2 * s[5]); mix(6, 14, 22, 30, 2 * s[6], 2 * s[7]);
            mix(0, 10, 20, 30, 2 * s[8], 2 * s[9]); mix(2, 12, 22, 24, 2 * s[10], 2 * s[11]); mix(4, 14, 16, 26, 2 * s[12], 2 * s[13]); mix(6, 8, 18, 28, 2 * s[14], 2 * s[15]);
        }
        for (let i = 0; i < 16; i++) h[i] ^= v[i] ^ v[i + 16];
    };
    let at = 0;
    for (; data.length - at > 128; at += 128) squeeze(at, 128, at + 128, false);
    squeeze(at, data.length - at, data.length, true);
    const out = new Uint8Array(size);
    for (let i = 0; i < size; i++) out[i] = (h[i >> 2] >>> (8 * (i & 3))) & 255;
    return out;
}

const BASES = {
    base64: { alphabet: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/", bits: 6, group: 4 },
    base64url: { alphabet: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_", bits: 6, group: 4 },
    base32: { alphabet: "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", bits: 5, group: 8 },
    base32hex: { alphabet: "0123456789ABCDEFGHIJKLMNOPQRSTUV", bits: 5, group: 8 },
    base16: { alphabet: "0123456789ABCDEF", bits: 4, group: 2 },
    base2msbf: { alphabet: "01", bits: 1, group: 8 },
    base2lsbf: { alphabet: "01", bits: 1, group: 8, lsb: true },
};
const Z85 = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-:+=^!/*?&<>()[]{}@%$#";

/** Bytes as text in one of the bases of basenc. */
function baseEncode(data, kind) {
    if (kind === "z85") {
        let out = "";
        for (let at = 0; at < data.length; at += 4) {
            let n = ((data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3]) >>> 0, five = "";
            for (let k = 0; k < 5; k++) { five = Z85[n % 85] + five; n = Math.floor(n / 85); }
            out += five;
        }
        return out;
    }
    const { alphabet, bits, group, lsb } = BASES[kind];
    let out = "", buffer = 0, have = 0;
    for (const byte of data) {
        if (bits === 1) { for (let k = 0; k < 8; k++) out += (byte >> (lsb ? k : 7 - k)) & 1; continue; }
        buffer = (buffer << 8) | byte;
        have += 8;
        while (have >= bits) { have -= bits; out += alphabet[(buffer >> have) & ((1 << bits) - 1)]; }
        buffer &= (1 << have) - 1;
    }
    if (have) out += alphabet[(buffer << (bits - have)) & ((1 << bits) - 1)];
    if (bits > 4) while (out.length % group) out += "=";
    return out;
}

/** The text of basenc back to bytes: what could be read, and whether all of it was right. */
function baseDecode(text, kind) {
    const out = [];
    if (kind === "z85") {
        let at = 0;
        for (; at + 5 <= text.length; at += 5) {
            let n = 0;
            for (let k = 0; k < 5; k++) { const v = Z85.indexOf(text[at + k]); if (v < 0) return { bytes: Uint8Array.from(out), ok: false }; n = n * 85 + v; }
            if (n > 0xffffffff) return { bytes: Uint8Array.from(out), ok: false };
            out.push(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
        }
        return { bytes: Uint8Array.from(out), ok: at === text.length };
    }
    const { alphabet, bits, group, lsb } = BASES[kind];
    const padded = bits > 4, sizes = bits === 6 ? [2, 3, 4] : [2, 4, 5, 7, 8];
    for (let at = 0; at < text.length; at += group) {
        const piece = text.slice(at, at + group);
        const body = padded ? piece.replace(/=+$/, "") : piece;
        let buffer = 0, have = 0;
        const bytes = [];
        for (const ch of body) {
            const v = alphabet.indexOf(ch);
            if (v < 0) return { bytes: Uint8Array.from(out), ok: false };   /* a wrong character: nothing of its group counts */
            if (bits === 1) { buffer = lsb ? buffer | (v << have) : (buffer << 1) | v; have++; if (have === 8) { bytes.push(buffer); buffer = 0; have = 0; } continue; }
            buffer = (buffer << bits) | v;
            have += bits;
            if (have >= 8) { have -= 8; bytes.push((buffer >> have) & 255); buffer &= (1 << have) - 1; }
        }
        const short = piece.length < group;   /* the = signs at the end are missing */
        if ((padded ? !sizes.includes(body.length) : short) || (short && bits !== 6)) return { bytes: Uint8Array.from(out), ok: false };
        out.push(...bytes);
        if (short) return { bytes: Uint8Array.from(out), ok: false };
    }
    return { bytes: Uint8Array.from(out), ok: true };
}

export function registerMoreCommands(sh, helpers) {
    const { add, getopt, inputs, makeRegex, ranges, strftime, ownerOf, groupOf } = helpers;
    const fs = sh.fs;
    const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    const whole = (text, what) => { if (!/^\d+$/.test(text)) throw new Failure(`invalid ${what}: '${text}'`); return Number(text); };

    /* ----------------------------------------------------------------- od */

    add("od", "bytes", "show the bytes of a file as numbers and characters: od -c FILE, od -A x -t x1z FILE", async (c) => {
        const args = c.args.map((arg) => (/^-w\d*$/.test(arg) ? (arg === "-w" ? "--width" : "--width=" + arg.slice(2)) : arg));
        const { o, rest, order: typed } = getopt(args, "abcdfilosxv", "AjNtS", {
            "address-radix": "A", "skip-bytes": "j", "read-bytes": "N", format: "t", "output-duplicates": "v", strings: "strings?", width: "width?", endian: "endian=", traditional: "traditional",
        });
        if (o.traditional) throw new Failure("the old form with an offset after the file is not part of this od. Skip bytes with -j");
        const radix = o.A === undefined ? "o" : o.A[0];
        if (!"doxn".includes(radix)) throw new Failure(`invalid output address radix '${o.A[0]}'; it must be one character from [doxn]`);
        if (o.endian !== undefined && !["big", "little"].includes(o.endian)) throw new Failure(`invalid argument '${o.endian}' for '--endian'. Use big or little`);
        const little = o.endian !== "big";
        const address = (n) => (radix === "n" ? "" : radix === "x" ? n.toString(16).padStart(6, "0") : radix === "d" ? String(n).padStart(7, "0") : n.toString(8).padStart(7, "0"));

        const types = [];
        const addTypes = (spec) => {
            const re = /([acdfoux])([CSILFD]|\d+)?(z)?/y;
            let at = 0;
            while (at < spec.length) {
                re.lastIndex = at;
                const m = re.exec(spec);
                if (!m) throw new Failure(`invalid type string '${spec}'`);
                at = re.lastIndex;
                const kind = m[1];
                let size = 1;
                if (kind === "f") {
                    size = m[2] === undefined ? 8 : { F: 4, D: 8, L: 16 }[m[2]] || Number(m[2]);
                    if (size !== 4 && size !== 8) throw new Failure(`invalid type string '${spec}': this od prints decimal numbers of 4 and 8 bytes`);
                } else if (kind !== "a" && kind !== "c") {
                    size = m[2] === undefined ? 4 : { C: 1, S: 2, I: 4, L: 8 }[m[2]] || Number(m[2]);
                    if (![1, 2, 4, 8].includes(size)) throw new Failure(`invalid type string '${spec}': this od prints whole numbers of 1, 2, 4 and 8 bytes`);
                } else if (m[2] !== undefined) throw new Failure(`invalid type string '${spec}'`);
                types.push({ kind, size, z: !!m[3], width: (kind === "a" || kind === "c" ? 3 : OD_DIGITS[kind][size]) + 1 });
            }
        };
        for (const [key, value] of typed) { if (key === "t") addTypes(value); else if (OD_OLD[key]) addTypes(OD_OLD[key]); }
        if (!types.length) addTypes("o2");

        let data = concat((await inputs(c, rest)).map((file) => file.data));
        const skip = o.j === undefined ? 0 : byteCount(o.j, "skip count");
        if (skip > data.length) throw new Failure("cannot skip past end of combined input");
        data = data.subarray(skip, o.N === undefined ? data.length : skip + byteCount(o.N, "read limit"));

        if (o.S !== undefined || o.strings !== undefined) {
            /* Runs of printable characters that end in a zero byte. */
            const least = o.S !== undefined ? whole(o.S, "minimum string length") : o.strings === true ? 3 : whole(o.strings, "minimum string length");
            let out = "";
            for (let i = 0; i < data.length;) {
                let j = i;
                while (j < data.length && data[j] >= 0x20 && data[j] <= 0x7e) j++;
                if (j - i >= least && j < data.length && data[j] === 0) out += (radix === "n" ? "" : address(skip + i) + " ") + bin(data.subarray(i, j)) + "\n";
                i = j + 1;
            }
            c.out(out);
            return 0;
        }

        /* Types of different sizes share a line: each block of bytes is as wide as the widest type needs. */
        const block = types.reduce((n, t) => lcm(n, t.size), 1);
        const blockWidth = Math.max(...types.map((t) => t.width * (block / t.size)));
        let perLine = block < 16 ? block * Math.floor(16 / block) : block;
        if (o.width !== undefined) {
            const asked = o.width === true ? 32 : whole(o.width, "line width");
            if (asked === 0 || asked % block) c.err(`od: warning: invalid width ${asked}; using ${block} instead\n`);
            perLine = asked === 0 || asked % block ? block : asked;
        }
        const buffer = new Uint8Array(perLine + 8), view = new DataView(buffer.buffer);
        const unit = (t, at) => {
            switch (t.kind) {
                case "a": { const b = buffer[at] & 127; return b <= 32 ? OD_NAMES[b] : b === 127 ? "del" : String.fromCharCode(b); }
                case "c": { const b = buffer[at]; return OD_ESCAPES[b] || (b >= 32 && b < 127 ? String.fromCharCode(b) : b.toString(8).padStart(3, "0")); }
                case "d": return String(t.size === 8 ? view.getBigInt64(at, little) : t.size === 4 ? view.getInt32(at, little) : t.size === 2 ? view.getInt16(at, little) : view.getInt8(at));
                case "f": return shortFloat(t.size === 4 ? view.getFloat32(at, little) : view.getFloat64(at, little), t.size, buffer[little ? at + t.size - 1 : at] > 127);
                default: {
                    const v = t.size === 8 ? view.getBigUint64(at, little) : t.size === 4 ? view.getUint32(at, little) : t.size === 2 ? view.getUint16(at, little) : buffer[at];
                    return t.kind === "u" ? String(v) : v.toString(t.kind === "x" ? 16 : 8).padStart(OD_DIGITS[t.kind][t.size], "0");
                }
            }
        };
        const out = [];
        const blank = " ".repeat(address(0).length);
        let before = null, starred = false;
        for (let off = 0; off < data.length; off += perLine) {
            sh.check();
            const part = data.subarray(off, off + perLine), n = part.length;
            if (!o.v && n === perLine && before && before.every((b, k) => b === part[k])) {
                if (!starred) out.push("*\n");
                starred = true;
                continue;
            }
            starred = false;
            before = n === perLine ? part : null;
            buffer.fill(0);
            buffer.set(part);
            types.forEach((t, k) => {
                const perBlock = block / t.size;
                let text = "";
                for (let f = 0; f < Math.ceil(n / t.size); f++) {
                    const j = f % perBlock;
                    text += unit(t, f * t.size).padStart(Math.ceil(((j + 1) * blockWidth) / perBlock) - Math.ceil((j * blockWidth) / perBlock));
                }
                if (t.z) text = text.padEnd((perLine / block) * blockWidth) + "  >" + bin(part).replace(/[^\x20-\x7e]/g, ".") + "<";
                out.push((k ? blank : address(skip + off)) + text + "\n");
            });
        }
        if (radix !== "n") out.push(address(skip + data.length) + "\n");
        c.out(out.join(""));
        return 0;
    });

    /* --------------------------------------------------------------- comm */

    add("comm", "text", "compare two sorted files line by line: comm -12 A B prints the lines that are in both", async (c) => {
        const { o, rest } = getopt(c.args, "123z", "", { "check-order": "check", "nocheck-order": "nocheck", "output-delimiter": "delim=", total: "total", "zero-terminated": "z" });
        if (rest.length < 2) throw new Failure(rest.length ? `missing operand after '${rest[0]}'` : "missing operand");
        if (rest.length > 2) throw new Failure(`extra operand '${rest[2]}'`);
        if (o.delim === "") throw new Failure("empty --output-delimiter not allowed");
        const end = o.z ? "\0" : "\n", tab = o.delim === undefined ? "\t" : lit(o.delim);
        const [a, b] = (await inputs(c, rest)).map((file) => records(bin(file.data), end));
        const lead = [o[1] ? null : "", o[2] ? null : o[1] ? "" : tab, o[3] ? null : (o[1] ? "" : tab) + (o[2] ? "" : tab)];
        const count = [0, 0, 0];
        let out = "", unpaired = false, disorder = false, stop = false;
        const warned = [false, false];
        const put = (column, line) => { count[column]++; if (lead[column] !== null) out += lead[column] + line + end; };
        /* A line is read: is it in order after the one before it? Asked only once a line had no partner, or with --check-order. */
        const read = (list, k, file) => {
            if (o.nocheck || k === 0 || k >= list.length || !(o.check || unpaired) || list[k] >= list[k - 1]) return;
            if (!warned[file]) c.err(`comm: file ${file + 1} is not in sorted order\n`);
            warned[file] = true;
            disorder = true;
            if (o.check) stop = true;
        };
        let i = 0, j = 0;
        while ((i < a.length || j < b.length) && !stop) {
            if (i < a.length && (j >= b.length || a[i] < b[j])) { put(0, a[i]); unpaired = true; read(a, ++i, 0); }
            else if (j < b.length && (i >= a.length || b[j] < a[i])) { put(1, b[j]); unpaired = true; read(b, ++j, 1); }
            else { put(2, a[i]); read(a, ++i, 0); if (!stop) read(b, ++j, 1); }
        }
        if (o.total && !stop) out += `${count[0]}${tab}${count[1]}${tab}${count[2]}${tab}total${end}`;
        c.out(unbin(out));
        if (disorder && !o.check) c.err("comm: input is not in sorted order\n");
        return disorder ? 1 : 0;
    });

    /* --------------------------------------------------------------- join */

    add("join", "text", "join the lines of two sorted files that share a field: join A B, join -t , -1 2 -2 1 A B", async (c) => {
        const { o, rest, many } = getopt(c.args, "iz", "aejotv12", { "ignore-case": "i", "check-order": "check", "nocheck-order": "nocheck", header: "header", "zero-terminated": "z" });
        if (rest.length < 2) throw new Failure(rest.length ? `missing operand after '${rest[0]}'` : "missing operand");
        if (rest.length > 2) throw new Failure(`extra operand '${rest[2]}'`);
        const fieldNumber = (text) => { if (!/^\d+$/.test(text) || Number(text) < 1) throw new Failure(`invalid field number: '${text}'`); return Number(text); };
        const fileNumber = (text) => { if (text !== "1" && text !== "2") throw new Failure(`invalid field number: '${text}'`); return Number(text) - 1; };
        const key = [fieldNumber(o[1] !== undefined ? o[1] : o.j !== undefined ? o.j : "1") - 1, fieldNumber(o[2] !== undefined ? o[2] : o.j !== undefined ? o.j : "1") - 1];
        const alone = [false, false];
        for (const text of many.a || []) alone[fileNumber(text)] = true;
        for (const text of many.v || []) alone[fileNumber(text)] = true;
        const pairs = !many.v;
        if (o.t !== undefined && [...o.t].length > 1 && o.t !== "\\0") throw new Failure(`multi-character tab '${o.t}'`);
        const tab = o.t === undefined ? null : o.t === "\\0" ? "\0" : lit(o.t), glue = tab === null ? " " : tab;
        const empty = o.e === undefined ? "" : lit(o.e);
        /* -o: 0 is the shared field, 1.3 is the third field of the first file */
        let format = null, auto = false;
        for (const list of many.o || []) {
            if (list === "auto") { auto = true; continue; }
            for (const item of list.split(/[, \t]+/).filter((item) => item !== "")) {
                const m = /^(?:(0)|(\d+)\.(\d+))$/.exec(item);
                if (!m) throw new Failure(`invalid field specifier: '${item}'`);
                if (m[1]) { (format = format || []).push([-1, 0]); continue; }
                if (m[2] !== "1" && m[2] !== "2") throw new Failure(`invalid file number in field spec: '${item}'`);
                if (m[3] === "0") throw new Failure(`invalid field number: '${m[3]}'`);
                (format = format || []).push([Number(m[2]) - 1, Number(m[3]) - 1]);
            }
        }
        const end = o.z ? "\0" : "\n";
        const fold = (text) => (o.i ? text.toLowerCase() : text);
        const files = (await inputs(c, rest)).map((file, which) => records(bin(file.data), end).map((raw, k) => {
            const fields = tab === null ? raw.replace(/^[ \t]+/, "").split(/[ \t]+/).filter((f, n, all) => f !== "" || n < all.length - 1) : tab === "" ? [raw] : raw.split(tab);
            if (tab === null && fields.length === 1 && fields[0] === "") fields.length = 0;
            return { raw, fields, key: fields[key[which]] === undefined ? "" : fields[key[which]], number: k + 1 };
        }));
        let out = "";
        const BLANK = { fields: [], key: "" };
        const print = (one, two) => {
            const from = [one || BLANK, two || BLANK];
            const shared = one ? one.key : two.key;
            let cells;
            if (format) cells = format.map(([file, field]) => (file < 0 ? shared : from[file].fields[field]));
            else {
                cells = [shared];
                from.forEach((line, which) => line.fields.forEach((field, k) => { if (k !== key[which]) cells.push(field); }));
            }
            out += cells.map((cell) => (cell === undefined || cell === "" ? empty : cell)).join(glue) + end;
        };
        const at = [0, 0];
        if (o.header && (files[0].length || files[1].length)) {
            if (auto) format = autoFormat();
            print(files[0][0], files[1][0]);
            at[0] = files[0].length ? 1 : 0;
            at[1] = files[1].length ? 1 : 0;
        }
        function autoFormat() {
            const list = [[-1, 0]];
            [0, 1].forEach((which) => { const first = files[which][0]; for (let k = 0; first && k < first.fields.length; k++) if (k !== key[which]) list.push([which, k]); });
            return list;
        }
        if (auto && !format) format = autoFormat();
        const first = at.slice();
        let unpaired = false, disorder = false, stop = false;
        const warned = [false, false];
        /* A line is read: is it in order after the one before it? Asked only once a line had no partner, or with --check-order. */
        const read = (which, k) => {
            const list = files[which];
            if (o.nocheck || warned[which] || k <= first[which] || k >= list.length || !(o.check || unpaired) || fold(list[k].key) >= fold(list[k - 1].key)) return;
            c.err(`join: ${rest[which]}:${list[k].number}: is not sorted: ${dec(unbin(list[k].raw))}\n`);
            warned[which] = true;
            disorder = true;
            if (o.check) stop = true;
        };
        const [a, b] = files;
        while (at[0] < a.length && at[1] < b.length && !stop) {
            const diff = order(fold(a[at[0]].key), fold(b[at[1]].key));
            if (diff < 0) { if (alone[0]) print(a[at[0]], null); read(0, ++at[0]); unpaired = true; continue; }
            if (diff > 0) { if (alone[1]) print(null, b[at[1]]); read(1, ++at[1]); unpaired = true; continue; }
            /* every line of the first file with this field, then every one of the second */
            let i = at[0], j = at[1];
            do read(0, ++i); while (!stop && i < a.length && fold(a[i].key) === fold(b[at[1]].key));
            if (!stop) do read(1, ++j); while (!stop && j < b.length && fold(b[j].key) === fold(a[at[0]].key));
            if (stop) break;
            if (pairs) for (let x = at[0]; x < i; x++) for (let y = at[1]; y < j; y++) print(a[x], b[y]);
            at[0] = i;
            at[1] = j;
        }
        /* what is left of one file has no partner */
        for (const which of [0, 1]) {
            if (stop) break;
            if (at[which] < files[which].length) unpaired = true;
            for (let k = at[which]; k < files[which].length && !stop; k++) {
                if (alone[which]) print(which === 0 ? files[0][k] : null, which === 1 ? files[1][k] : null);
                read(which, k + 1);
            }
        }
        c.out(unbin(out));
        if (disorder && !o.check) c.err("join: input is not in sorted order\n");
        return disorder ? 1 : 0;
    });

    /* ---------------------------------------------------- expand, unexpand */

    /* -4 and -4,8 are short for -t 4 and -t 4,8 */
    const tabArgs = (args) => args.map((arg) => (/^-\d[\d,]*$/.test(arg) ? "--tabs=" + arg.slice(1) : arg));

    add("expand", "text", "turn tabs into spaces: expand FILE, expand -t 4 FILE", async (c) => {
        const { o, rest } = getopt(tabArgs(c.args), "i", "t", { initial: "i", tabs: "t" });
        const next = tabStops(o.t);
        let out = "";
        for (const file of await inputs(c, rest)) {
            let col = 0, start = true;
            for (const ch of bin(file.data)) {
                if (ch === "\n") { out += ch; col = 0; start = true; continue; }
                if (ch === "\t" && (start || !o.i)) {
                    const stop = next(col);
                    out += " ".repeat(stop === null ? 1 : stop - col);
                    col = stop === null ? col + 1 : stop;
                    continue;
                }
                if (ch === "\b") col = Math.max(col - 1, 0); else col++;
                if (ch !== " " && ch !== "\t") start = false;
                out += ch;
            }
        }
        c.out(unbin(out));
        return 0;
    });

    add("unexpand", "text", "turn spaces into tabs: unexpand FILE (at the start of lines), unexpand -a FILE (everywhere)", async (c) => {
        const { o, rest } = getopt(tabArgs(c.args), "a", "t", { all: "a", "first-only": "first", tabs: "t" });
        const next = tabStops(o.t);
        const everywhere = (o.a || o.t !== undefined) && !o.first;
        let out = "";
        for (const file of await inputs(c, rest)) {
            const text = bin(file.data);
            let col = 0, convert = true, pending = 0;
            for (let i = 0; i < text.length; i++) {
                const ch = text[i];
                if (convert && ch === "\t") {
                    const stop = next(col);
                    if (stop === null) { out += " ".repeat(pending) + ch; col++; } else { out += ch; col = stop; }
                    pending = 0;
                    continue;
                }
                if (convert && ch === " ") {
                    const stop = next(col);
                    col++;
                    pending++;
                    /* at a tab stop the spaces become a tab; one space alone stays, unless more blanks follow it
                       and there is a tab stop further on for them */
                    if (col === stop && (pending > 1 || ((text[i + 1] === " " || text[i + 1] === "\t") && next(col) !== null))) { out += "\t"; pending = 0; }
                    continue;
                }
                out += " ".repeat(pending) + ch;
                pending = 0;
                if (ch === "\n") { col = 0; convert = true; continue; }
                if (ch === "\b") col = Math.max(col - 1, 0); else col++;
                if (!everywhere) convert = false;
            }
            out += " ".repeat(pending);
        }
        c.out(unbin(out));
        return 0;
    });

    /* -------------------------------------------------------------- tsort */

    add("tsort", "text", "put names in an order that fits pairs of before and after: tsort FILE", async (c) => {
        const { rest } = getopt(c.args, "", "", {});
        if (rest.length > 1) throw new Failure(`extra operand '${rest[1]}'`);
        const name = rest[0] || "-";
        const words = bin((await inputs(c, rest))[0].data).split(/[ \t\n\r\f\v]+/).filter((word) => word !== "");
        if (words.length % 2) throw new Failure(`${name}: input contains an odd number of tokens`);
        const nodes = new Map();
        const node = (word) => { if (!nodes.has(word)) nodes.set(word, { word, count: 0, after: [], done: false }); return nodes.get(word); };
        for (let k = 0; k < words.length; k += 2) {
            const one = node(words[k]), two = node(words[k + 1]);
            if (one !== two) { one.after.push(two); two.count++; }
        }
        const all = [...nodes.values()].sort((a, b) => order(a.word, b.word));
        const queue = all.filter((n) => n.count === 0);
        let out = "", left = all.length, status = 0;
        for (;;) {
            while (queue.length) {
                const n = queue.shift();
                n.done = true;
                left--;
                out += n.word + "\n";
                for (let k = n.after.length - 1; k >= 0; k--) if (--n.after[k].count === 0) queue.push(n.after[k]);
            }
            if (!left) break;
            /* What is left goes round in a loop. Name the shortest loop and cut it where it closes. */
            status = 1;
            c.err(`tsort: ${name}: input contains a loop:\n`);
            let best = null;
            for (const start of all) {
                if (start.done) continue;
                const from = new Map([[start, null]]), line = [start];
                let closes = null;
                for (let k = 0; k < line.length && !closes; k++) {
                    for (const to of line[k].after) {
                        if (to === start) { closes = line[k]; break; }
                        if (!to.done && !from.has(to)) { from.set(to, line[k]); line.push(to); }
                    }
                }
                if (!closes) continue;
                const loop = [];
                for (let n = closes; n; n = from.get(n)) loop.unshift(n);
                if (!best || loop.length < best.length) best = loop;
            }
            for (const n of best) c.err(`tsort: ${dec(unbin(n.word))}\n`);
            const lastOne = best[best.length - 1], firstOne = best[0];
            lastOne.after.splice(lastOne.after.indexOf(firstOne), 1);
            if (--firstOne.count === 0) queue.push(firstOne);
        }
        c.out(unbin(out));
        return status;
    });

    /* --------------------------------------------------------------- expr */

    add("expr", "text", "work out an expression: expr 2 + 3, expr length TEXT, expr TEXT : 'REGEX'", (c) => {
        const args = c.args[0] === "--" ? c.args.slice(1) : c.args;
        if (!args.length) { c.err("expr: missing operand\nTry 'expr --help' for the options.\n"); return 2; }
        class Wrong extends Error {}
        let i = 0, idle = 0;   /* idle: inside a part whose value does not count, as the right side of 5 | x */
        const isNumber = (text) => /^-?\d+$/.test(text);
        const number = (text) => { if (!isNumber(text)) { if (idle) return 0n; throw new Wrong("non-integer argument"); } return BigInt(text); };
        const nothing = (text) => text === "" || /^-?0+$/.test(text);
        const need = () => { if (i >= args.length) throw new Wrong(`syntax error: missing argument after '${args[i - 1]}'`); return args[i++]; };
        const peek = (...ops) => i < args.length && ops.includes(args[i]);
        /* TEXT : REGEX. The pattern has to fit at the start. The answer is what \( \) caught, or how many characters fit. */
        const match = (text, pattern) => {
            if (idle) return "0";
            const plain = makeRegex(pattern, { extended: false, global: false });
            const m = new RegExp("^(?:" + plain.source + ")", "s").exec(lit(text));
            const groups = new RegExp(plain.source + "|").exec("").length - 1;
            if (groups) return m && m[1] !== undefined ? dec(unbin(m[1])) : "";
            return String(m ? [...dec(unbin(m[0]))].length : 0);
        };
        function primary() {
            const word = need();
            if (word === "(") {
                const value = either();
                if (i >= args.length) throw new Wrong(`syntax error: expecting ')' after '${args[i - 1]}'`);
                if (args[i] !== ")") throw new Wrong(`syntax error: expecting ')' instead of '${args[i]}'`);
                i++;
                return value;
            }
            if (word === ")") throw new Wrong("syntax error: unexpected ')'");
            if (word === "+") return need();
            if (word === "length") return String([...primary()].length);
            if (word === "match") { const text = primary(); return match(text, primary()); }
            if (word === "index") {
                const text = [...primary()], chars = [...primary()];
                const at = text.findIndex((ch) => chars.includes(ch));
                return String(at + 1);
            }
            if (word === "substr") {
                const text = [...primary()], from = primary(), size = primary();
                if (!isNumber(from) || !isNumber(size) || Number(from) < 1 || Number(size) < 1) return "";
                return text.slice(Number(from) - 1, Number(from) - 1 + Number(size)).join("");
            }
            return word;
        }
        function colon() { let left = primary(); while (peek(":")) { i++; left = match(left, primary()); } return left; }
        function times() {
            let left = colon();
            while (peek("*", "/", "%")) {
                const op = args[i++], a = number(left), b = number(colon());
                if (op !== "*" && b === 0n) { if (!idle) throw new Wrong("division by zero"); left = "0"; continue; }
                left = String(op === "*" ? a * b : op === "/" ? a / b : a % b);
            }
            return left;
        }
        function plus() {
            let left = times();
            while (peek("+", "-")) { const op = args[i++], a = number(left), b = number(times()); left = String(op === "+" ? a + b : a - b); }
            return left;
        }
        function compare() {
            let left = plus();
            while (peek("<", "<=", "=", "==", "!=", ">=", ">")) {
                const op = args[i++], right = plus();
                const diff = isNumber(left) && isNumber(right) ? order(BigInt(left), BigInt(right)) : order(lit(left), lit(right));
                left = (op === "<" ? diff < 0 : op === "<=" ? diff <= 0 : op === "!=" ? diff !== 0 : op === ">=" ? diff >= 0 : op === ">" ? diff > 0 : diff === 0) ? "1" : "0";
            }
            return left;
        }
        const lazy = (skip, part) => { if (skip) idle++; try { return part(); } finally { if (skip) idle--; } };
        function both() { let left = compare(); while (peek("&")) { i++; const right = lazy(nothing(left), compare); left = nothing(left) || nothing(right) ? "0" : left; } return left; }
        function either() { let left = both(); while (peek("|")) { i++; const right = lazy(!nothing(left), both); left = !nothing(left) ? left : !nothing(right) ? right : "0"; } return left; }
        let value;
        try {
            value = either();
            if (i < args.length) throw new Wrong(`syntax error: unexpected argument '${args[i]}'`);
        } catch (e) {
            if (e instanceof Wrong) { c.err(`expr: ${e.message}\n`); return 2; }
            throw e;
        }
        c.out(value + "\n");
        return nothing(value) ? 1 : 0;
    });

    /* ------------------------------------------------------------- numfmt */

    add("numfmt", "text", "turn numbers into a form people read, and back: numfmt --to=iec 1048576, numfmt --from=si 1.5K", async (c) => {
        const { o, rest } = getopt(c.args, "z", "d", {
            from: "from=", to: "to=", "from-unit": "funit=", "to-unit": "tunit=", suffix: "suffix=", padding: "padding=", round: "round=", format: "format=", field: "field=",
            delimiter: "d", header: "header?", invalid: "invalid=", grouping: "grouping", "zero-terminated": "z", debug: "debug",
        });
        const pick = (value, name, choices, usual) => {
            if (value === undefined) return usual;
            const fits = choices.includes(value) ? [value] : choices.filter((choice) => choice.startsWith(value));
            if (value === "" || fits.length !== 1) throw new Failure(`invalid argument '${value}' for '--${name}'. Use one of: ${choices.join(", ")}`);
            return fits[0];
        };
        const from = pick(o.from, "from", ["none", "auto", "si", "iec", "iec-i"], "none"), to = pick(o.to, "to", ["none", "si", "iec", "iec-i"], "none");
        const mode = pick(o.round, "round", ["up", "down", "from-zero", "towards-zero", "nearest"], "from-zero");
        const invalid = pick(o.invalid, "invalid", ["abort", "fail", "warn", "ignore"], "abort");
        if (o.grouping && to !== "none") throw new Failure("grouping cannot be combined with --to");
        const LETTERS = "KMGTPEZYRQ";
        const unitSize = (text, name) => {
            const m = /^(\d+)(?:([KMGTPEZYRQ])(i?))?$/.exec(text);
            if (!m || BigInt(m[1]) === 0n) throw new Failure(`invalid unit size: '${text}'`);
            return BigInt(m[1]) * (m[2] ? (m[3] ? 1024n : 1000n) ** BigInt(LETTERS.indexOf(m[2]) + 1) : 1n);
        };
        const fromUnit = o.funit === undefined ? 1n : unitSize(o.funit), toUnit = o.tunit === undefined ? 1n : unitSize(o.tunit);
        const suffix = o.suffix === undefined ? "" : lit(o.suffix);
        let padding = 0;
        if (o.padding !== undefined) { if (!/^-?\d+$/.test(o.padding) || Number(o.padding) === 0) throw new Failure(`invalid padding value '${o.padding}'`); padding = Number(o.padding); }
        if (o.d !== undefined && [...o.d].length !== 1) throw new Failure("the delimiter must be a single character");
        const delimiter = o.d === undefined ? null : lit(o.d);
        let header = 0;
        if (o.header !== undefined) { if (o.header !== true && (!/^\d+$/.test(o.header) || Number(o.header) === 0)) throw new Failure(`invalid header value '${o.header}'`); header = o.header === true ? 1 : Number(o.header); }
        let chosen = (n) => n === 1;
        if (o.field !== undefined) {
            if (o.field === "-") chosen = () => true;
            else { if (/(^|,)0+(-|,|$)/.test(o.field)) throw new Failure("fields are numbered from 1"); chosen = ranges(o.field); }
        }
        /* --format: text, one %f with its flags, text */
        let before = "", after = "", places = -1, zeroFill = false, left = false, width = 0;
        if (o.format !== undefined) {
            const text = lit(o.format), marks = text.replace(/%%/g, "").split("%").length - 1;
            if (!marks) throw new Failure(`format '${o.format}' has no % directive`);
            const m = /^((?:[^%]|%%)*)%([0'-]*)(\d*)(?:\.(\d*))?f(.*)$/s.exec(text);
            if (!m) throw new Failure(`invalid format '${o.format}', directive must be %[0]['][-][N][.][N]f`);
            if (/%(?!%)/.test(m[5].replace(/%%/g, ""))) throw new Failure(`format '${o.format}' has too many % directives`);
            before = m[1].replace(/%%/g, "%");
            after = m[5];
            zeroFill = m[2].includes("0");
            left = m[2].includes("-");
            width = m[3] === "" ? 0 : Number(m[3]);
            if (m[4] !== undefined) places = m[4] === "" ? 0 : Number(m[4]);
        }
        if (o.debug && from === "none" && to === "none" && o.funit === undefined && o.tunit === undefined && !padding && o.format === undefined && !suffix) c.err("numfmt: no conversion option specified\n");

        class Wrong extends Error {}
        /** One number as text, turned into the form that was asked for. */
        const convert = (given) => {
            let text = given;
            if (suffix && text.endsWith(suffix)) text = text.slice(0, -suffix.length);
            const m = /^(-?)(\d+(?:\.(\d+))?|\.(\d+))(.*)$/s.exec(text);
            if (!m || text === "" || /^-?\d+\.$/.test(text)) throw new Wrong(`invalid number: '${dec(unbin(given))}'`);
            const decimals = m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : "", tail = m[5];
            let n = BigInt((m[1] === "-" ? "-" : "") + (m[2].split(".")[0] || "0") + decimals), d = 10n ** BigInt(decimals.length), power = 0, base = 1000n;
            if (tail !== "") {
                const shown = dec(unbin(given)), at = LETTERS.indexOf(tail[0]);
                if (at < 0) throw new Wrong(`invalid suffix in input: '${shown}'`);
                if (from === "none") throw new Wrong(`rejecting suffix in input: '${shown}' (consider using --from)`);
                power = at + 1;
                let more = tail.slice(1);
                if (from === "iec-i") { if (more[0] !== "i") throw new Wrong(`missing 'i' suffix in input: '${shown}' (e.g Ki/Mi/Gi)`); more = more.slice(1); base = 1024n; }
                else if (from === "auto" && more[0] === "i") { more = more.slice(1); base = 1024n; }
                else if (from === "iec") base = 1024n;
                if (more !== "") throw new Wrong(`invalid suffix in input '${shown}': '${dec(unbin(more))}'`);
            }
            n *= base ** BigInt(power) * fromUnit;
            d *= toUnit;
            let body;
            if (to === "none") {
                const p = places >= 0 ? places : power ? 0 : decimals.length;
                const scaled = roundDiv(n * 10n ** BigInt(p), d, mode);
                if (String(abs(scaled)).length - p > 18) throw new Wrong(`value too large to be printed: '${floatBody(Number(n) / Number(d), "g", 6, false, false)}' (consider using --to)`);
                body = fixedText(scaled, p, n < 0n);
            } else {
                const step = to === "si" ? 1000n : 1024n;
                let up = 0;
                while (abs(n) >= d * step) { d *= step; up++; }
                /* 1.5K, 15K, 150K: one digit after the point below ten. --format can ask for more, up to what the unit letter stands for */
                const fine = places >= 0 ? 10n ** BigInt(Math.min(places, 3 * up)) : abs(n) < 10n * d ? 10n : 1n;
                let top = roundDiv(n * fine, d, mode), bottom = fine;
                if (abs(top) >= step * bottom) { bottom *= step; up++; }
                if (up > LETTERS.length) throw new Wrong(`value too large to be printed: '${floatBody(Number(n) / Number(d), "g", 6, false, false)}' (cannot handle values > 999Q)`);
                const point = top !== 0n && abs(top) < 10n * bottom && up > 0;
                const p = places >= 0 ? places : point ? 1 : 0;
                body = fixedText(roundDiv(top * 10n ** BigInt(p), bottom, "even"), p, top < 0n) + (up ? LETTERS[up - 1] + (to === "iec-i" ? "i" : "") : "");
            }
            return body + suffix;
        };
        /** The number in its place: the text around it of --format, and the filling. */
        const dress = (body, room) => {
            let text = body;
            const wide = padding ? Math.abs(padding) : width ? width : room;
            if (zeroFill && !padding && width) text = (text[0] === "-" ? "-" : "") + text.replace(/^-/, "").padStart(width - (text[0] === "-" ? 1 : 0), "0");
            else if (padding < 0 || (!padding && left)) text = text.padEnd(wide);
            else text = text.padStart(wide);
            return before + text + after;
        };
        let status = 0, out = "";
        const end = o.z ? "\0" : "\n";
        /** One line: the chosen fields are turned, the rest stays. */
        const line = (text) => {
            const cells = [];
            if (delimiter !== null) for (const part of text.split(delimiter)) { const m = /^([ \t]*)(.*)$/s.exec(part); cells.push({ gap: m[1], word: m[2] }); }
            else {
                const re = /([ \t]*)([^ \t]*)/y;
                for (let at = 0; ;) {
                    re.lastIndex = at;
                    const m = re.exec(text);
                    cells.push({ gap: m[1], word: m[2] });
                    at = re.lastIndex;
                    if (at >= text.length) break;
                    at++;   /* one blank parts two fields; more blanks belong to the field after them */
                    if (at >= text.length) { cells.push({ gap: "", word: "" }); break; }
                }
            }
            return cells.map((cell, k) => {
                if (!chosen(k + 1) || (delimiter === null && k > 0 && cell.word === "" && cell.gap === "")) return cell.gap + cell.word;
                try { return dress(convert(cell.word), delimiter === null && (k > 0 || cell.gap) ? cell.gap.length + cell.word.length : 0); }
                catch (e) {
                    if (!(e instanceof Wrong)) throw e;
                    if (invalid !== "ignore") c.err(`numfmt: ${e.message}\n`);
                    if (invalid === "abort") throw new Wrong("stop");
                    if (invalid === "fail") status = 2;
                    return cell.gap + cell.word;
                }
            }).join(delimiter === null ? " " : delimiter);
        };
        try {
            if (rest.length) for (const arg of rest) out += line(lit(arg)) + end;
            else records(bin(await c.input()), end).forEach((text, k) => { out += (k < header ? text : line(text)) + end; });
        } catch (e) {
            if (!(e instanceof Wrong)) throw e;
            status = 2;
        }
        c.out(unbin(out));
        return status;
    });

    /* ------------------------------------------------------------- basenc */

    add("basenc", "bytes", "write bytes in base 64, 32, 16 or 2, or read them back: basenc --base16 FILE, basenc --base64url -d", async (c) => {
        const kinds = { base64: "base64", base64url: "base64url", base32: "base32", base32hex: "base32hex", base16: "base16", base2msbf: "base2msbf", base2lsbf: "base2lsbf", z85: "z85" };
        const { o, rest, order: typed } = getopt(c.args, "di", "w", { decode: "d", "ignore-garbage": "i", wrap: "w", ...kinds });
        const kind = typed.map(([key]) => key).filter((key) => kinds[key]).pop();
        if (!kind) { c.err("basenc: missing encoding type\nTry 'basenc --help' for the options.\n"); return 1; }
        if (rest.length > 1) throw new Failure(`extra operand '${rest[1]}'`);
        const data = (await inputs(c, rest))[0].data;
        if (o.d) {
            let text = bin(data).replace(/[\n\r]/g, "");
            const known = kind === "z85" ? Z85 : BASES[kind].alphabet + (BASES[kind].bits > 4 ? "=" : "");
            if (o.i) text = [...text].filter((ch) => known.includes(ch)).join("");
            const { bytes, ok } = baseDecode(text, kind);
            c.out(bytes);
            if (!ok) { c.err("basenc: invalid input\n"); return 1; }
            return 0;
        }
        if (kind === "z85" && data.length % 4) throw new Failure("invalid input (length must be multiple of 4 characters)");
        const wrap = o.w === undefined ? 76 : whole(o.w, "wrap size");
        const text = baseEncode(data, kind);
        if (!wrap) { c.out(text); return 0; }
        let out = "";
        for (let at = 0; at < text.length; at += wrap) out += text.slice(at, at + wrap) + "\n";
        c.out(out);
        return 0;
    });

    /* --------------------------------------------- sum, cksum, b2sum */

    /** Run ACT on the bytes of each named file, or on what is piped in. A file that cannot be read is reported and makes the status 1. */
    const eachFile = async (c, names, act) => {
        let status = 0;
        for (const name of names.length ? names : ["-"]) {
            let data;
            try { data = name === "-" ? await c.input() : fs.readFile(c.path(name)); }
            catch (e) { if (!(e instanceof FsError)) throw e; c.err(`${c.name}: ${name}: ${e.reason}\n`); status = 1; continue; }
            await act(name, data, !names.length);
        }
        return status;
    };
    const sumBsd = (data) => { let s = 0; for (const b of data) s = ((s >> 1) + ((s & 1) << 15) + b) & 0xffff; return s; };
    const sumSysv = (data) => { let s = 0; for (const b of data) s = (s + b) >>> 0; const r = (s & 0xffff) + (s >>> 16); return (r & 0xffff) + (r >>> 16); };
    const bsdLine = (data) => `${String(sumBsd(data)).padStart(5, "0")} ${String(Math.ceil(data.length / 1024)).padStart(5)}`;
    const sysvLine = (data) => `${sumSysv(data)} ${Math.ceil(data.length / 512)}`;
    /* The CRC of POSIX cksum: the bytes, then the length, most significant bit first. */
    let crcTable = null;
    const crcPosix = (data) => {
        if (!crcTable) {
            crcTable = new Uint32Array(256);
            for (let i = 0; i < 256; i++) { let v = i << 24; for (let k = 0; k < 8; k++) v = v & 0x80000000 ? (v << 1) ^ 0x04c11db7 : v << 1; crcTable[i] = v; }
        }
        let crc = 0;
        for (const b of data) crc = ((crc << 8) ^ crcTable[((crc >>> 24) ^ b) & 255]) >>> 0;
        for (let n = data.length; n > 0; n = Math.floor(n / 256)) crc = ((crc << 8) ^ crcTable[((crc >>> 24) ^ n) & 255]) >>> 0;
        return ~crc >>> 0;
    };
    const hexOf = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
    const unhex = (text) => Uint8Array.from(text.match(/../g) || [], (pair) => parseInt(pair, 16));

    add("sum", "bytes", "print a small checksum and the number of blocks of a file: sum FILE, sum -s FILE", async (c) => {
        const { rest, order: typed } = getopt(c.args, "rs", "", { sysv: "s" });
        const sysv = typed.length > 0 && typed[typed.length - 1][0] === "s";
        return eachFile(c, rest, (name, data, piped) => { c.out((sysv ? sysvLine(data) : bsdLine(data)) + (piped ? "" : " " + name) + "\n"); });
    });

    /** -c: read lists of checksums and say for each file whether it still fits. PARSE turns a line into { file, want, hash } or null. */
    const checkLists = async (c, o, lists, parse, label) => {
        let status = 0;
        for (const list of lists.length ? lists : ["-"]) {
            let text;
            try { text = bin(list === "-" ? await c.input() : fs.readFile(c.path(list))); }
            catch (e) { if (!(e instanceof FsError)) throw e; c.err(`${c.name}: ${list}: ${e.reason}\n`); status = 1; continue; }
            let bad = 0, unread = 0, good = 0, malformed = 0, formed = 0, number = 0;
            for (const raw of text.split(o.z ? "\0" : "\n")) {
                number++;
                const line = dec(unbin(raw));
                if (line === "" || line.startsWith("#")) continue;
                const entry = parse(line);
                if (!entry) { malformed++; if (o.w) c.err(`${c.name}: ${list}: ${number}: improperly formatted ${label} checksum line\n`); continue; }
                formed++;
                let data;
                try { data = fs.readFile(c.path(entry.file)); }
                catch (e) {
                    if (!(e instanceof FsError)) throw e;
                    if (o.missing) continue;
                    unread++;
                    if (!o.status) { c.err(`${c.name}: ${entry.file}: ${e.reason}\n`); c.out(`${entry.file}: FAILED open or read\n`); }
                    continue;
                }
                const ok = (await entry.hash(data)) === entry.want;
                if (ok) good++; else bad++;
                if (!o.status && !(ok && o.quiet)) c.out(`${entry.file}: ${ok ? "OK" : "FAILED"}\n`);
            }
            if (!formed) { c.err(`${c.name}: ${list}: no properly formatted checksum lines found\n`); status = 1; continue; }
            if (!o.status) {
                if (malformed) c.err(`${c.name}: WARNING: ${malformed} line${malformed === 1 ? " is" : "s are"} improperly formatted\n`);
                if (unread) c.err(`${c.name}: WARNING: ${unread} listed file${unread === 1 ? "" : "s"} could not be read\n`);
                if (bad) c.err(`${c.name}: WARNING: ${bad} computed checksum${bad === 1 ? "" : "s"} did NOT match\n`);
            }
            if (o.missing && !good && !bad && !unread) { if (!o.status) c.err(`${c.name}: ${list}: no file was verified\n`); status = 1; }
            if (bad || unread || (o.strict && malformed)) status = 1;
        }
        return status;
    };
    /** The number of bits of -l for BLAKE2b, or a message. */
    const blakeBits = (c, text) => {
        if (text === undefined) return 512;
        const wrong = (why) => { c.err(`${c.name}: invalid length: '${text}'\n${c.name}: ${why}\n`); return null; };
        if (!/^\d+$/.test(text)) return wrong("the length is a number of bits");
        const bits = Number(text);
        if (bits % 8) return wrong("length is not a multiple of 8");
        if (bits > 512) return wrong("maximum digest length for 'BLAKE2b' is 512 bits");
        return bits || 512;
    };

    add("b2sum", "bytes", "BLAKE2b checksum of files or of what is piped in: b2sum FILE, b2sum -l 256 FILE, b2sum -c LIST", async (c) => {
        const { o, rest } = getopt(c.args, "bctwz", "l", { binary: "b", check: "c", length: "l", tag: "tag", text: "t", zero: "z", "ignore-missing": "missing", quiet: "quiet", status: "status", strict: "strict", warn: "w" });
        const bits = blakeBits(c, o.l);
        if (bits === null) return 1;
        if (o.c) {
            return checkLists(c, o, rest, (line) => {
                const tagged = /^BLAKE2b(?:-(\d+))? \((.*)\) = ([0-9a-fA-F]+)$/.exec(line), plain = tagged ? null : /^([0-9a-fA-F]+) [ *](.+)$/.exec(line);
                if (!tagged && !plain) return null;
                const want = (tagged ? tagged[3] : plain[1]).toLowerCase();
                if (want.length % 2 || want.length > 128) return null;
                return { file: tagged ? tagged[2] : plain[2], want, hash: (data) => hexOf(blake2b(data, want.length / 2)) };
            }, "BLAKE2b");
        }
        const end = o.z ? "\0" : "\n";
        return eachFile(c, rest, (name, data) => {
            const hex = hexOf(blake2b(data, bits / 8));
            c.out(o.tag ? `BLAKE2b${bits === 512 ? "" : "-" + bits} (${name}) = ${hex}${end}` : `${hex} ${o.b ? "*" : " "}${name}${end}`);
        });
    });

    add("cksum", "bytes", "print a checksum and the size of a file: cksum FILE, cksum -a sha256 FILE, cksum -c LIST", async (c) => {
        const { o, rest } = getopt(c.args, "cwz", "al", {
            algorithm: "a", length: "l", check: "c", tag: "tag", untagged: "untagged", base64: "base64", raw: "raw", zero: "z", quiet: "quiet", status: "status", strict: "strict", warn: "w", "ignore-missing": "missing", debug: "debug",
        });
        const TAGS = { md5: "MD5", sha1: "SHA1", sha224: "SHA224", sha256: "SHA256", sha384: "SHA384", sha512: "SHA512", blake2b: "BLAKE2b", sm3: "SM3" };
        const names = ["bsd", "sysv", "crc", ...Object.keys(TAGS)];
        const algorithm = o.a === undefined ? "crc" : o.a;
        if (!names.includes(algorithm)) throw new Failure(`invalid argument '${algorithm}' for '--algorithm'. Use one of: ${names.join(", ")}`);
        if (o.l !== undefined && algorithm !== "blake2b") throw new Failure("--length is only supported with --algorithm=blake2b");
        const bits = blakeBits(c, o.l);
        if (bits === null) return 1;
        /** The digest of the bytes as hex. BLAKE2b is worked out here; the other ones come from CyberChef. */
        const digest = async (kind, data, size) => {
            if (kind === "blake2b") return hexOf(blake2b(data, size / 8));
            if (!sh.digest) throw new Failure(`the ${TAGS[kind]} sums are worked out by CyberChef, which is not loaded here`);
            return sh.digest(kind, data);
        };
        const legacy = !TAGS[algorithm];
        if (o.c) {
            if (legacy && o.a !== undefined) throw new Failure("--check is not supported with --algorithm={bsd,sysv,crc}");
            const byTag = Object.fromEntries(Object.entries(TAGS).map(([kind, tag]) => [tag, kind]));
            return checkLists(c, o, rest, (line) => {
                const tagged = /^([A-Za-z0-9]+)(?:-(\d+))? \((.*)\) = ([0-9a-fA-F]+|[A-Za-z0-9+/]+=*)$/.exec(line);
                if (tagged && byTag[tagged[1]]) {
                    const kind = byTag[tagged[1]];
                    const based = !/^[0-9a-fA-F]+$/.test(tagged[4]) || (kind !== "blake2b" && tagged[4].length !== { md5: 32, sha1: 40, sha224: 56, sha256: 64, sha384: 96, sha512: 128, sm3: 64 }[kind]);
                    const want = based ? hexOf(baseDecode(tagged[4], "base64").bytes) : tagged[4].toLowerCase();
                    return { file: tagged[3], want, hash: (data) => digest(kind, data, want.length * 4) };
                }
                const plain = o.a === undefined ? null : /^([0-9a-fA-F]+) [ *](.+)$/.exec(line);
                if (!plain) return null;
                return { file: plain[2], want: plain[1].toLowerCase(), hash: (data) => digest(algorithm, data, plain[1].length * 4) };
            }, legacy ? "checksum" : TAGS[algorithm]);
        }
        if (o.raw && rest.length > 1) throw new Failure("the --raw option is not supported with multiple files");
        const end = o.z ? "\0" : "\n";
        return eachFile(c, rest, async (name, data, piped) => {
            if (legacy) {
                if (o.raw) { const n = algorithm === "crc" ? crcPosix(data) : algorithm === "bsd" ? sumBsd(data) : sumSysv(data); c.out(algorithm === "crc" ? Uint8Array.of(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255) : Uint8Array.of(n >>> 8, n & 255)); return; }
                c.out((algorithm === "crc" ? `${crcPosix(data)} ${data.length}` : algorithm === "bsd" ? bsdLine(data) : sysvLine(data)) + (piped ? "" : " " + name) + end);
                return;
            }
            const hex = await digest(algorithm, data, bits);
            if (o.raw) { c.out(unhex(hex)); return; }
            const text = o.base64 ? baseEncode(unhex(hex), "base64") : hex;
            c.out(o.untagged ? `${text}  ${name}${end}` : `${TAGS[algorithm]}${algorithm === "blake2b" && bits !== 512 ? "-" + bits : ""} (${name}) = ${text}${end}`);
        });
    });

    /* ------------------------------------------------- split, csplit */

    /** The name of piece number N: the prefix, letters or digits that count up, the ending. */
    const pieceNames = (prefix, ending, kind, length, from) => {
        const digits = kind === "d" ? "0123456789" : kind === "x" ? "0123456789abcdef" : "abcdefghijklmnopqrstuvwxyz", r = digits.length;
        const text = (n, size) => { let out = ""; for (let k = 0; k < size; k++) { out = digits[n % r] + out; n = Math.floor(n / r); } return out; };
        return (index) => {
            let n = index + from;
            if (length) return n < r ** length ? prefix + text(n, length) + ending : null;
            /* No length given: aa to yz, then zaaa to zyzz, then zzaaaa ... so that the names stay in order. */
            for (let level = 0; ; level++) {
                const room = (r - 1) * r ** (level + 1);
                if (n < room) return prefix + digits[r - 1].repeat(level) + text(n, level + 2) + ending;
                n -= room;
            }
        };
    };

    add("split", "files", "cut a file into pieces: split -l 100 FILE, split -b 1M FILE part_, split -n 4 FILE", async (c) => {
        const args = c.args.map((arg) => (/^-\d+$/.test(arg) ? "-l" + arg.slice(1) : arg));
        const { o, rest, order: typed } = getopt(args, "dxe", "lbCnat", {
            lines: "l", bytes: "b", "line-bytes": "C", number: "n", "suffix-length": "a", "numeric-suffixes": "numeric?", "hex-suffixes": "hex?", "additional-suffix": "ending=",
            "elide-empty-files": "e", separator: "t", verbose: "verbose", filter: "filter=",
        });
        if (rest.length > 2) throw new Failure(`extra operand '${rest[2]}'`);
        if (["l", "b", "C", "n"].filter((key) => o[key] !== undefined).length > 1) throw new Failure("cannot split in more than one way");
        const positive = (text, what, size) => {
            let n;
            try { n = size ? byteCount(text, what) : /^\d+$/.test(text) ? Number(text) : NaN; } catch (e) { n = NaN; }
            if (!(n > 0)) throw new Failure(`invalid number of ${what}: '${text}'`);
            return n;
        };
        const sep = o.t === undefined ? "\n" : o.t === "\\0" ? "\0" : lit(o.t);
        if (sep.length !== 1) throw new Failure(`multi-character separator '${o.t}'`);
        /* the kind of the names: the last of -d, -x and their long forms counts */
        let kind = "a", from = 0, fixedStart = false;
        for (const [key, value] of typed) {
            if (key === "d" || key === "numeric") kind = "d";
            else if (key === "x" || key === "hex") kind = "x";
            else continue;
            if (typeof value === "string") { if (!/^[0-9a-fA-F]+$/.test(value)) throw new Failure(`invalid start value: '${value}'`); from = parseInt(value, kind === "x" ? 16 : 10); fixedStart = true; }
        }
        let length = o.a === undefined ? 0 : /^\d+$/.test(o.a) ? Number(o.a) : NaN;
        if (Number.isNaN(length)) throw new Failure(`invalid suffix length: '${o.a}'`);
        if (fixedStart && !length) length = 2;
        if (length && from >= (kind === "d" ? 10 : kind === "x" ? 16 : 26) ** length) throw new Failure("numerical suffix start value is too large for the suffix length");
        const ending = o.ending === undefined ? "" : o.ending;
        if (ending.includes("/")) throw new Failure(`invalid suffix '${ending}', contains directory separator`);
        const nameOf = pieceNames(rest[1] === undefined ? "x" : rest[1], ending, kind, length, from);
        let data;
        try { data = rest[0] === undefined || rest[0] === "-" ? await c.input() : fs.readFile(c.path(rest[0])); }
        catch (e) { if (!(e instanceof FsError)) throw e; throw new Failure(`cannot open '${rest[0]}' for reading: ${e.reason}`); }

        let made = 0;
        /** Write one piece to its file, or hand it to the command of --filter. */
        const put = async (piece) => {
            const name = nameOf(made++);
            if (name === null) throw new Failure("output file suffixes exhausted");
            if (o.filter !== undefined) {
                const before = sh.env.FILE;
                sh.env.FILE = name;
                try { await sh.runScript(o.filter, [], { stdin: new Stream(piece), out: c.io.out, err: c.io.err }); }
                finally { if (before === undefined) delete sh.env.FILE; else sh.env.FILE = before; }
                return;
            }
            if (o.verbose) c.out(`creating file '${name}'\n`);
            fs.writeFile(c.path(name), piece);
        };
        /* the records, each with its separator */
        const lineEnds = () => { const ends = []; for (let i = 0; i < data.length; i++) if (data[i] === sep.charCodeAt(0)) ends.push(i + 1); if (!ends.length || ends[ends.length - 1] !== data.length) { if (data.length) ends.push(data.length); } return ends; };

        if (o.n !== undefined) {
            const m = /^(?:([lr])\/)?(?:(\d+)\/)?(\d+)$/.exec(o.n);
            if (!m || Number(m[3]) < 1) throw new Failure(`invalid number of chunks: '${m ? m[3] : o.n}'`);
            const mode = m[1] || "b", total = Number(m[3]), only = m[2] === undefined ? 0 : Number(m[2]);
            if (m[2] !== undefined && (only < 1 || only > total)) throw new Failure(`invalid chunk number: '${m[2]}'`);
            /* the bytes are shared out evenly; the first pieces get the ones left over */
            const small = Math.floor(data.length / total), extra = data.length % total;
            const startOf = (k) => k * small + Math.min(k, extra);
            const pieces = [];
            if (mode === "b") for (let k = 0; k < total; k++) pieces.push(data.subarray(startOf(k), startOf(k + 1)));
            else {
                const ends = lineEnds(), parts = Array.from({ length: total }, () => []);
                let begin = 0;
                ends.forEach((stop, n) => {
                    let k = n % total;
                    if (mode === "l") { k = 0; while (k < total - 1 && begin >= startOf(k + 1)) k++; }
                    parts[k].push(data.subarray(begin, stop));
                    begin = stop;
                });
                for (const part of parts) pieces.push(concat(part.length ? part : [new Uint8Array(0)]));
            }
            if (only) { c.out(pieces[only - 1]); return 0; }
            for (const piece of pieces) { if (o.e && !piece.length) continue; await put(piece); }
            return 0;
        }
        if (o.b !== undefined) {
            const size = positive(o.b, "bytes", true);
            for (let at = 0; at < data.length; at += size) await put(data.subarray(at, at + size));
            return 0;
        }
        const ends = lineEnds();
        if (o.C !== undefined) {
            /* as many whole lines as fit into SIZE bytes; a line that is longer is cut */
            const size = positive(o.C, "bytes", true);
            let begin = 0, start = 0;
            for (const stop of ends) {
                if (stop - start > size && begin > start) { await put(data.subarray(start, begin)); start = begin; }
                while (stop - start > size) { await put(data.subarray(start, start + size)); start += size; }
                begin = stop;
            }
            if (data.length > start) await put(data.subarray(start));
            return 0;
        }
        const count = o.l === undefined ? 1000 : positive(o.l, "lines", false);
        for (let k = 0; k < ends.length; k += count) await put(data.subarray(k ? ends[k - 1] : 0, ends[Math.min(k + count, ends.length) - 1]));
        return 0;
    });

    add("csplit", "files", "cut a file where lines match: csplit FILE '/^Chapter/' '{*}', csplit FILE 10 20", async (c) => {
        const { o, rest } = getopt(c.args, "kszq", "fbn", { prefix: "f", "suffix-format": "b", digits: "n", "keep-files": "k", quiet: "s", silent: "s", "elide-empty-files": "z", "suppress-matched": "suppress" });
        if (!rest.length) throw new Failure("missing operand");
        if (rest.length < 2) throw new Failure(`missing operand after '${rest[0]}'`);
        const quiet = o.s || o.q;
        /* the name of a piece: the prefix and a number, as -b says or with -n digits */
        let pattern = `%0${o.n === undefined ? 2 : whole(o.n, "number")}d`;
        if (o.b !== undefined) {
            const marks = o.b.replace(/%%/g, "").split("%").length - 1;
            if (!marks) throw new Failure("missing % conversion specification in suffix");
            if (marks > 1) throw new Failure("too many % conversion specifications in suffix");
            if (!/%[-0# +']*\d*(?:\.\d+)?[diouxX]/.test(o.b.replace(/%%/g, ""))) throw new Failure(`invalid conversion specifier in suffix: ${(/%[-0# +']*\d*(?:\.\d+)?(.)/.exec(o.b.replace(/%%/g, "")) || [])[1] || ""}`);
            pattern = o.b;
        }
        const prefix = o.f === undefined ? "xx" : o.f;
        const nameOf = (n) => prefix + pattern.replace(/%%|%([-0# +']*)(\d*)(?:\.(\d+))?([diouxX])/g, (all, flags, width, precision, kind) => {
            if (all === "%%") return "%";
            let text = kind === "o" ? n.toString(8) : kind === "x" ? n.toString(16) : kind === "X" ? n.toString(16).toUpperCase() : String(n);
            if (precision !== undefined) text = text.padStart(Number(precision), "0");
            return flags.includes("-") ? text.padEnd(Number(width || 0)) : text.padStart(Number(width || 0), flags.includes("0") && precision === undefined ? "0" : " ");
        });
        /* the patterns: a line number, /REGEX/ or %REGEX% with an offset, and {N} or {*} for again */
        const steps = [];
        let lastNumber = 0;
        for (const text of rest.slice(1)) {
            const again = /^\{(.*)\}$/.exec(text);
            if (again) {
                if (!steps.length || steps[steps.length - 1].again !== undefined) throw new Failure(`'${text}': invalid pattern`);
                if (again[1] !== "*" && !/^\d+$/.test(again[1])) throw new Failure(`'{${again[1]}'}: integer required between '{' and '}'`);
                steps[steps.length - 1].again = again[1] === "*" ? Infinity : Number(again[1]);
                continue;
            }
            if (text[0] === "/" || text[0] === "%") {
                const close = text.lastIndexOf(text[0]);
                if (close === 0) throw new Failure(`${text}: closing delimiter '${text[0]}' missing`);
                const tail = text.slice(close + 1);
                if (tail !== "" && !/^[-+]?\d+$/.test(tail)) throw new Failure(`${text}: integer expected after delimiter`);
                let regex;
                try { regex = makeRegex(text.slice(1, close), { extended: false, global: false }); }
                catch (e) { if (!(e instanceof UsageError)) throw e; throw new Failure(`'${text}': invalid regular expression: ${e.message.replace(/^bad pattern [^:]*: /, "")}`); }
                steps.push({ text, regex, skip: text[0] === "%", offset: tail === "" ? 0 : Number(tail) });
                continue;
            }
            if (!/^\d+$/.test(text)) throw new Failure(`'${text}': invalid pattern`);
            const number = Number(text);
            if (number === 0) throw new Failure(`${text}: line number must be greater than zero`);
            if (number < lastNumber) throw new Failure(`line number '${text}' is smaller than preceding line number, ${lastNumber}`);
            if (number === lastNumber) c.err(`csplit: warning: line number '${text}' is the same as preceding line number\n`);
            lastNumber = number;
            steps.push({ text, number });
        }
        let data;
        try { data = rest[0] === "-" ? await c.input() : fs.readFile(c.path(rest[0])); }
        catch (e) { if (!(e instanceof FsError)) throw e; throw new Failure(`cannot open '${rest[0]}' for reading: ${e.reason}`); }
        const all = bin(data), lines = all === "" ? [] : all.match(/[^\n]*\n|[^\n]+$/g);
        const made = [];
        let pos = 0, searchFrom = 0, sizes = "";
        /** Write the lines from where we are up to STOP into the next piece. */
        const piece = (stop) => {
            const text = lines.slice(pos, stop).join("");
            pos = stop;
            if (o.z && text === "") return;
            const name = nameOf(made.length);
            fs.writeFile(c.path(name), unbin(text));
            made.push(name);
            if (!quiet) sizes += text.length + "\n";
        };
        const fail = (message, stop) => {
            c.err(`csplit: ${message}\n`);
            if (lines.length) piece(stop);
            c.out(sizes);
            if (!o.k) for (const name of made) fs.remove(c.path(name));
            return 1;
        };
        for (const step of steps) {
            const times = step.again === undefined ? 0 : step.again;
            for (let round = 0; round <= times; round++) {
                sh.check();
                const where = step.again === undefined ? "" : ` on repetition ${round}`;
                if (step.number !== undefined) {
                    const target = step.number * (round + 1);
                    if (target > lines.length) return fail(`'${step.text}': line number out of range${where}`, lines.length);
                    piece(target - 1);
                    if (o.suppress) pos++;
                    searchFrom = pos;
                    continue;
                }
                let found = -1;
                for (let k = Math.max(searchFrom, 0); k < lines.length && found < 0; k++) if (step.regex.test(lines[k].replace(/\n$/, ""))) found = k;
                if (found < 0) {
                    if (times !== Infinity) return fail(`'${step.text}': match not found${where}`, lines.length);
                    /* {*}: as often as it matches. What is left goes into a last piece, or is left out after %REGEX% */
                    if (!step.skip) piece(lines.length);
                    c.out(sizes);
                    return 0;
                }
                const target = found + step.offset;
                if (target < pos || target > lines.length) return fail(`'${step.text}': line number out of range${where}`, target < pos ? pos : lines.length);
                if (step.skip) pos = target; else piece(target);
                if (o.suppress && step.offset === 0 && pos < lines.length) pos++;
                searchFrom = Math.max(found, target) + 1;
            }
        }
        piece(lines.length);
        c.out(sizes);
        return 0;
    });

    /* ----------------------- truncate, mktemp, readlink, link, unlink */

    add("truncate", "files", "make a file shorter or longer: truncate -s 0 FILE, truncate -s 1M FILE, truncate -s -10 FILE", (c) => {
        const { o, rest } = getopt(c.args, "co", "sr", { "no-create": "c", "io-blocks": "o", size: "s", reference: "r" });
        if (o.s === undefined && o.r === undefined) throw new Failure("you must specify either '--size' or '--reference'");
        let sign = "", amount = 0;
        if (o.s !== undefined) {
            const m = /^([-+<>/%]?)(.+)$/.exec(o.s.trim());
            sign = m ? m[1] : "";
            try { amount = byteCount(m ? m[2] : "", "number"); } catch (e) { throw new Failure(`Invalid number: '${o.s}'`); }
            if (o.o) amount *= 4096;
            if ((sign === "/" || sign === "%") && amount === 0) throw new Failure("division by zero");
        }
        if (o.r !== undefined && o.s !== undefined && !sign) throw new Failure("you must specify a relative '--size' with '--reference'");
        if (!rest.length) throw new Failure("missing file operand");
        let base = null;
        if (o.r !== undefined) {
            const node = fs.lookup(c.path(o.r));
            if (!node) throw new Failure(`cannot stat '${o.r}': No such file or directory`);
            base = node.type === "file" ? node.data.length : 4096;
        }
        let status = 0;
        for (const name of rest) {
            const abs = c.path(name), node = fs.lookup(abs);
            if (!node && o.c) continue;
            if (node && node.type === "dir") { c.err(`truncate: cannot open '${name}' for writing: Is a directory\n`); status = 1; continue; }
            const now = base !== null ? base : node ? node.data.length : 0;
            const size = o.s === undefined ? now : sign === "+" ? now + amount : sign === "-" ? Math.max(now - amount, 0) : sign === "<" ? Math.min(now, amount) : sign === ">" ? Math.max(now, amount)
                : sign === "/" ? now - (now % amount) : sign === "%" ? Math.ceil(now / amount) * amount : amount;
            if (size > 2 ** 31) { c.err(`truncate: failed to truncate '${name}' at ${size} bytes: this terminal keeps files in memory, and that is too large\n`); status = 1; continue; }
            const bytes = new Uint8Array(size);
            if (node) bytes.set(node.data.subarray(0, size));
            try { fs.writeFile(abs, bytes); }
            catch (e) { if (!(e instanceof FsError)) throw e; c.err(`truncate: cannot open '${name}' for writing: ${e.reason}\n`); status = 1; }
        }
        return status;
    });

    add("mktemp", "files", "make a file or folder with a name nobody else has: mktemp, mktemp -d, mktemp report.XXXXXX", (c) => {
        const { o, rest } = getopt(c.args, "dqut", "p", { directory: "d", "dry-run": "u", quiet: "q", suffix: "suffix=", tmpdir: "tmpdir?" });
        if (rest.length > 1) throw new Failure("too many templates");
        let template = rest[0] === undefined ? "tmp.XXXXXXXXXX" : rest[0];
        const ending = o.suffix === undefined ? "" : o.suffix;
        if (ending.includes("/")) throw new Failure(`invalid suffix '${ending}', contains directory separator`);
        /* the X signs that are filled in: the last run of them */
        const run = /X+(?=[^X]*$)/.exec(template);
        if (!run || run[0].length < 3) throw new Failure(`too few X's in template '${template}'`);
        const tailOf = template.slice(run.index + run[0].length);
        if (tailOf.includes("/")) throw new Failure(`invalid suffix '${tailOf}', contains directory separator`);
        /* the folder: -p DIR or --tmpdir, else $TMPDIR or /tmp when no template was given or -t */
        const inTmp = o.p !== undefined || o.tmpdir !== undefined || o.t || rest[0] === undefined;
        if (inTmp) {
            const dir = o.p !== undefined ? o.p : typeof o.tmpdir === "string" ? o.tmpdir : sh.env.TMPDIR || "/tmp";
            if (o.t && template.includes("/")) throw new Failure(`invalid template, '${template}', contains directory separator`);
            if (template.startsWith("/")) throw new Failure(`invalid template, '${template}'; with --tmpdir, it may not be absolute`);
            template = dir.replace(/\/$/, "") + "/" + template;
        }
        const at = template.lastIndexOf(run[0] + tailOf), letters = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
        for (let attempt = 0; attempt < 100; attempt++) {
            let fill = "";
            for (let k = 0; k < run[0].length; k++) fill += letters[Math.floor(Math.random() * letters.length)];
            const name = template.slice(0, at) + fill + tailOf + ending, abs = c.path(name);
            if (fs.exists(abs)) continue;
            if (!o.u) {
                try {
                    if (o.d) { fs.mkdir(abs); fs.chmod(abs, 0o700); } else fs.writeFile(abs, new Uint8Array(0), { mode: 0o600 });
                } catch (e) {
                    if (!(e instanceof FsError)) throw e;
                    if (!o.q) c.err(`mktemp: failed to create ${o.d ? "directory" : "file"} via template '${template + ending}': ${e.reason}\n`);
                    return 1;
                }
            }
            c.out(name + "\n");
            return 0;
        }
        throw new Failure(`failed to create ${o.d ? "directory" : "file"} via template '${template + ending}': File exists`);
    });

    add("readlink", "files", "print the full path of a file: readlink -f FILE (there are no links to follow here)", (c) => {
        const { o, rest } = getopt(c.args, "femnqsvz", "", { canonicalize: "f", "canonicalize-existing": "e", "canonicalize-missing": "m", "no-newline": "n", quiet: "q", silent: "s", verbose: "v", zero: "z" });
        if (!rest.length) throw new Failure("missing operand");
        if (o.n && rest.length > 1) c.err("readlink: ignoring --no-newline with multiple arguments\n");
        const end = o.n && rest.length === 1 ? "" : o.z ? "\0" : "\n";
        let status = 0;
        for (const name of rest) {
            const abs = c.path(name), node = fs.lookup(abs);
            let why = null;
            if (!o.f && !o.e && !o.m) why = node ? "Invalid argument" : "No such file or directory";   /* no file here is a link */
            else if (!o.m) {
                const parent = fs.lookup(abs.slice(0, abs.lastIndexOf("/")) || "/");
                if (!parent || (o.e && !node)) why = "No such file or directory";
                else if (parent.type !== "dir" || (/\/$/.test(name) && node && node.type !== "dir")) why = "Not a directory";
            }
            if (why) { status = 1; if (o.v) c.err(`readlink: ${name}: ${why}\n`); continue; }
            c.out(abs + end);
        }
        return status;
    });

    add("unlink", "files", "remove one file: unlink FILE", (c) => {
        const { rest } = getopt(c.args, "", "", {});
        if (!rest.length) throw new Failure("missing operand");
        if (rest.length > 1) throw new Failure(`extra operand '${rest[1]}'`);
        const abs = c.path(rest[0]), node = fs.lookup(abs);
        if (!node || node.type === "dir") throw new Failure(`cannot unlink '${rest[0]}': ${node ? "Is a directory" : "No such file or directory"}`);
        fs.remove(abs);
        return 0;
    });

    add("link", "files", "links are not supported here", (c) => {
        const { rest } = getopt(c.args, "", "", {});
        if (!rest.length) throw new Failure("missing operand");
        if (rest.length < 2) throw new Failure(`missing operand after '${rest[0]}'`);
        if (rest.length > 2) throw new Failure(`extra operand '${rest[2]}'`);
        const from = fs.lookup(c.path(rest[0]));
        const why = !from ? "No such file or directory" : fs.exists(c.path(rest[1])) ? "File exists" : from.type === "dir" ? "Operation not permitted" : "this file system has no links. Copy the file with cp";
        throw new Failure(`cannot create link '${rest[1]}' to '${rest[0]}': ${why}`);
    });

    /* ------------------------------------------- chown, chgrp, dir, vdir */

    const USERS = { kali: "kali", root: "root", 1000: "kali", 0: "root" }, GROUPS = { kali: "kali", sudo: "sudo", root: "root", 1000: "kali", 27: "sudo", 0: "root" };
    const idName = (table, text) => (Object.prototype.hasOwnProperty.call(table, text) ? table[text] : /^\d+$/.test(text) ? text : null);
    /** chown and chgrp. WHO is what the command line asked for: { owner, group, text } with undefined for what stays,
        and TEXT as the messages name it. The messages are those of the real programs. */
    const changeOwner = (c, o, who, files, group) => {
        const what = group ? "group" : "ownership";
        const was = (owner, grp) => (group ? grp : who.group !== undefined ? `${owner}:${grp}` : who.owner !== undefined ? owner : "");
        let status = 0;
        const one = (name, abs) => {
            const node = fs.lookup(abs);
            if (!node) {
                if (!o.f) c.err(`${c.name}: cannot access '${name}': No such file or directory\n`);
                if (o.v) c.out(`failed to change ${what} of '${name}' to ${who.text}\n`);
                status = 1;
                return;
            }
            const owner = ownerOf(node), grp = groupOf(node), kept = was(owner, grp);
            const retained = () => { if (o.v) c.out(`${what} of '${name}' retained${kept ? " as " + kept : ""}\n`); };
            if (o.from) { const [fo, fg] = o.from; if ((fo !== undefined && fo !== owner) || (fg !== undefined && fg !== grp)) return retained(); }
            const newOwner = who.owner === undefined ? owner : who.owner, newGroup = who.group === undefined ? grp : who.group;
            if (newOwner === owner && newGroup === grp) return retained();
            /* Only root may give a file away. Its owner may hand it to one of his own groups. */
            const allowed = sh.env.USER === "root" || (owner === "kali" && newOwner === "kali" && ["kali", "sudo"].includes(newGroup));
            if (!allowed) {
                if (!o.f) c.err(`${c.name}: changing ${what} of '${name}': Operation not permitted\n`);
                if (o.v) c.out(`failed to change ${what} of '${name}' from ${kept} to ${who.text}\n`);
                status = 1;
                return;
            }
            fs.chown(abs, newOwner, newGroup);
            if (o.v || o.c) c.out(`changed ${what} of '${name}' from ${kept} to ${who.text}\n`);
        };
        /* what is in a folder comes before the folder itself */
        const deep = (name, abs) => {
            if (fs.isDir(abs)) for (const entry of fs.readdir(abs)) { sh.check(); deep(name.replace(/\/$/, "") + "/" + entry, abs.replace(/\/$/, "") + "/" + entry); }
            one(name, abs);
        };
        for (const name of files) (o.R ? deep : one)(name, c.path(name));
        return status;
    };
    const OWNER_LONGS = { changes: "c", silent: "f", quiet: "f", verbose: "v", recursive: "R", "no-dereference": "h", dereference: "deref", reference: "reference=", from: "from=", "preserve-root": "keep", "no-preserve-root": "nokeep" };

    add("chown", "files", "give a file to another user or group: sudo chown root FILE, chown kali:sudo FILE, chown -R kali DIR", (c) => {
        const { o, rest } = getopt(c.args, "cfvRhHLP", "", OWNER_LONGS);
        const refer = o.reference !== undefined;
        if (!rest.length) throw new Failure("missing operand");
        if (!refer && rest.length < 2) throw new Failure(`missing operand after '${rest[0]}'`);
        const who = { owner: undefined, group: undefined, text: "" };
        /** USER, USER:GROUP, USER: (with the user's own group) or :GROUP */
        const parse = (text, target) => {
            let spec = text;
            if (!spec.includes(":") && spec.includes(".") && idName(USERS, spec) === null) { c.err(`chown: warning: '.' should be ':': '${text}'\n`); spec = spec.replace(".", ":"); }
            const at = spec.indexOf(":"), user = at < 0 ? spec : spec.slice(0, at), grp = at < 0 ? undefined : spec.slice(at + 1);
            if (user !== "") { target.owner = idName(USERS, user); if (target.owner === null) throw new Failure(`invalid user: '${text}'`); }
            if (grp !== undefined && grp !== "") { target.group = idName(GROUPS, grp); if (target.group === null) throw new Failure(`invalid group: '${text}'`); }
            else if (grp === "" && user !== "") target.group = idName(GROUPS, target.owner) === null ? undefined : target.owner;
            target.text = user + (target.group === undefined ? "" : ":" + (grp || target.group));
        };
        if (refer) {
            const node = fs.lookup(c.path(o.reference));
            if (!node) throw new Failure(`failed to get attributes of '${o.reference}': No such file or directory`);
            who.owner = ownerOf(node); who.group = groupOf(node); who.text = `${who.owner}:${who.group}`;
        } else parse(rest[0], who);
        if (o.from !== undefined) { const from = {}; parse(o.from, from); o.from = [from.owner, from.group]; }
        return changeOwner(c, o, who, refer ? rest : rest.slice(1), false);
    });

    add("chgrp", "files", "give a file to another group: chgrp sudo FILE, chgrp -R kali DIR", (c) => {
        const { o, rest } = getopt(c.args, "cfvRhHLP", "", OWNER_LONGS);
        const refer = o.reference !== undefined;
        if (!rest.length) throw new Failure("missing operand");
        if (!refer && rest.length < 2) throw new Failure(`missing operand after '${rest[0]}'`);
        let group;
        if (refer) {
            const node = fs.lookup(c.path(o.reference));
            if (!node) throw new Failure(`failed to get attributes of '${o.reference}': No such file or directory`);
            group = groupOf(node);
        } else if (rest[0] !== "") { group = idName(GROUPS, rest[0]); if (group === null) throw new Failure(`invalid group: '${rest[0]}'`); }
        delete o.from;
        return changeOwner(c, o, { owner: undefined, group, text: refer ? group : rest[0] }, refer ? rest : rest.slice(1), true);
    });

    /* dir is ls -C -b and vdir is ls -l -b. The messages of ls carry the name that was typed. */
    const likeLs = (first) => async (c) => {
        const err = new Sink(false);
        /* -C or -l is only what these two do when no other form of list is asked for */
        const formed = c.args.some((arg) => /^-[^-]*[l1Cxmgno]/.test(arg) || arg.startsWith("--format"));
        /* no colors unless they are asked for: the colors of ls on Kali come from an alias that these two do not have */
        const status = await sh.invoke(["ls", "--color=never", ...(formed ? ["-b"] : first), ...c.args], { stdin: c.io.stdin, out: c.io.out, err });
        c.err(unbin(bin(err.bytes()).replace(/^ls:/gm, c.name + ":").replace(/'ls --help'/g, `'${c.name} --help'`)));
        return status;
    };
    add("dir", "files", "list a folder in columns, as ls -C -b does", likeLs(["-C", "-b"]));
    add("vdir", "files", "list a folder with all details, as ls -l -b does", likeLs(["-l", "-b"]));


    /* ---------------------------------------------------------------- fmt */

    add("fmt", "text", "fill and wrap the lines of paragraphs: fmt FILE, fmt -w 60 FILE, fmt -s FILE", async (c) => {
        const { o, rest } = getopt(c.args.map((arg) => (/^-\d+$/.test(arg) ? "-w" + arg.slice(1) : arg)), "cstu", "wgp", {
            "crown-margin": "c", "split-only": "s", "tagged-paragraph": "t", "uniform-spacing": "u", width: "w", goal: "g", prefix: "p",
        });
        const size = (text) => {
            if (!/^\d+$/.test(text)) throw new Failure(`invalid width: '${text}'`);
            if (Number(text) > 2500) throw new Failure(`invalid width: '${text}': Numerical result out of range`);
            return Number(text);
        };
        let width = o.w === undefined ? 75 : size(o.w), goal;
        if (o.g !== undefined) {
            goal = size(o.g);
            if (o.w === undefined) width = goal + 10;
            else if (goal > width) throw new Failure(`invalid width: '${o.g}': Numerical result out of range`);
        } else goal = Math.floor((width * 187) / 200);
        const given = o.p === undefined ? "" : lit(o.p), lead = given.length - given.replace(/^ +/, "").length;
        const prefix = given.trim(), prefixFull = given.replace(/^ +/, "").length;
        let tabs = false, hanging = 0, out = "", status = 0;
        /** N columns of white space, starting at column COL: tabs where the text had tabs and one fits, else spaces. */
        const gap = (col, n) => {
            let text = "", at = col;
            const target = col + n, stop = target - (target % 8);
            if (tabs && at + 1 < stop) while (at < stop) { text += "\t"; at = at - (at % 8) + 8; }
            return text + " ".repeat(target - at);
        };
        /** The start of a line: its blanks, the prefix, the blanks after it. Read ahead of the words, as fmt does,
            so that a tab is used in the output only once one was seen in the text. */
        const headOf = (line) => {
            let i = 0, col = 0;
            const blanks = () => { for (; i < line.length && (line[i] === " " || line[i] === "\t"); i++) { if (line[i] === "\t") { tabs = true; col = col - (col % 8) + 8; } else col++; } };
            blanks();
            const at = prefix ? col : Math.min(lead, col);
            if (prefix) {
                if (!line.startsWith(prefix, i)) return { plain: /^[ \t]*$/.test(line) ? "" : line };
                i += prefix.length;
                col += prefix.length;
                blanks();
            }
            if (i >= line.length) return { plain: prefix ? gap(0, at) + prefix : "" };
            if (at < lead || col < at + prefixFull) return { plain: line };
            return { at, indent: col, from: i, line };
        };
        /** The words of a line, each with the room after it. */
        const wordsOf = (head) => {
            const line = head.line, words = [];
            let i = head.from, col = head.indent;
            while (i < line.length) {
                let j = i;
                while (j < line.length && line[j] !== " " && line[j] !== "\t") j++;
                const text = line.slice(i, j), from = col + text.length;
                i = j;
                col = from;
                for (; i < line.length && (line[i] === " " || line[i] === "\t"); i++) { if (line[i] === "\t") { tabs = true; col = col - (col % 8) + 8; } else col++; }
                const core = text.replace(/[)\]'"]+$/, "") || text;
                const period = /[.?!]$/.test(core), last = i >= line.length;
                const final = period && (last || col - from > 1);
                words.push({ text, space: last || o.u ? (final ? 2 : 1) : col - from, period, final, punct: /[!-/:-@[-`{-~]$/.test(text), paren: /^[(['`"]/.test(text) });
            }
            return words;
        };
        /** Break the words of one paragraph into lines that are close to the goal width and even, and print them. */
        const fill = (given, at, first, other) => {
            /* the end of a paragraph counts as the end of a sentence */
            const words = given.map((word, k) => (k === given.length - 1 ? { ...word, period: true, final: true } : word));
            const n = words.length, best = new Array(n + 1).fill(0), next = new Array(n + 1).fill(n), size = new Array(n + 1).fill(0);
            for (let i = n - 1; i >= 0; i--) {
                let len = (i === 0 ? first : other) + words[i].text.length, least = Infinity;
                for (let j = i + 1; ; j++) {
                    /* a line of the words i to j-1 */
                    let cost = best[j];
                    if (j < n) { cost += 100 * (goal - len) ** 2; if (next[j] !== n) cost += 50 * (len - size[j]) ** 2; }
                    if (cost < least) { least = cost; next[i] = j; size[i] = len; }
                    if (j === n) break;
                    len += words[j - 1].space + words[j].text.length;
                    if (len >= width) break;
                }
                /* what it costs to start a line with this word: little after the end of a sentence, much inside a name like Mr. X */
                let start = 4900;
                if (i > 0) {
                    const before = words[i - 1];
                    if (before.period) start += before.final ? -2500 : 360000;
                    else if (before.punct) start -= 1600;
                    else if (i > 1 && words[i - 2].final) start += Math.floor(40000 / (before.text.length + 2));
                }
                if (words[i].paren) start -= 1600;
                else if (words[i].final) start += Math.floor(22500 / (words[i].text.length + 2));
                best[i] = least + start;
            }
            for (let i = 0; i < n; i = next[i]) {
                let line = gap(0, at) + prefix, col = at + prefix.length;
                const indent = i === 0 ? first : other;
                line += gap(col, indent - col);
                col = indent;
                for (let k = i; k < next[i]; k++) {
                    line += words[k].text;
                    col += words[k].text.length;
                    if (k < next[i] - 1) { line += gap(col, words[k].space); col += words[k].space; }
                }
                out += line + "\n";
            }
        };
        for (const name of rest.length ? rest : ["-"]) {
            let data;
            try { data = name === "-" ? await c.input() : fs.readFile(c.path(name)); }
            catch (e) { if (!(e instanceof FsError)) throw e; c.err(`fmt: cannot open '${name}' for reading: ${e.reason}\n`); status = 1; continue; }
            const text = bin(data), lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
            const heads = [];
            const head = (k) => (k < lines.length ? heads[k] || (heads[k] = headOf(lines[k])) : null);
            for (let i = 0; i < lines.length;) {
                sh.check();
                const top = head(i);
                if (top.plain !== undefined) { out += top.plain + "\n"; i++; continue; }
                const words = wordsOf(top);
                const joins = (line) => line && line.plain === undefined && line.at === top.at;
                let other = top.indent, j = i + 1;
                const take = () => { words.push(...wordsOf(head(j))); j++; };
                if (o.s) head(j);
                else if (o.c || o.t) {
                    if (joins(head(j)) && !(o.t && head(j).indent === top.indent)) { other = head(j).indent; while (joins(head(j)) && head(j).indent === other) take(); }
                    else if (o.t) other = hanging === top.indent ? (top.indent === 0 ? 3 : 0) : hanging;
                } else while (joins(head(j)) && head(j).indent === other) take();
                hanging = other;
                fill(words, top.at, top.indent, other);
                i = j;
            }
        }
        c.out(unbin(out));
        return status;
    });

    /* ----------------------------------------------------------------- pr */

    add("pr", "text", "split text into pages with a heading, or set it in columns: pr FILE, pr -3 -t FILE, pr -m A B", async (c) => {
        const o = { cols: 1, length: 66, width: 72, offset: 0, first: 1, last: Infinity, start: 1, dateFormat: "%Y-%m-%d %H:%M", numberSep: "\t", numberWidth: 5 };
        const files = [];
        const number = (text, what) => { if (!/^\d+$/.test(text) || Number(text) < 1) throw new Failure(`${what}: '${text}'`); return Number(text); };
        const LONG = { columns: "COLS", across: "a", "show-control-chars": "c", "double-space": "d", "date-format": "D", "expand-tabs": "e", "form-feed": "F", header: "h", "output-tabs": "i", "join-lines": "J", length: "l", merge: "m",
            "number-lines": "n", "first-line-number": "N", indent: "o", "no-file-warnings": "r", separator: "s", "sep-string": "S", "omit-header": "t", "omit-pagination": "T", "show-nonprinting": "v", width: "w", "page-width": "W", pages: "PAGES" };
        const set = (key, value) => {
            switch (key) {
                case "a": case "c": case "d": case "F": case "J": case "m": case "r": case "t": case "T": case "v": o[key] = true; break;
                case "f": o.F = true; break;
                case "h": o.header = value; break;
                case "D": o.dateFormat = value; break;
                case "l": o.length = number(value, "'-l PAGE_LENGTH' invalid number of lines"); break;
                /* -W goes before -w wherever it stands; a -w after it only takes back the cutting of lines that stand alone */
                case "w": { const n = number(value, "'-w PAGE_WIDTH' invalid number of characters"); if (!o.wide) o.width = n; o.widthGiven = true; o.cut = false; break; }
                case "W": o.width = number(value, "'-W PAGE_WIDTH' invalid number of characters"); o.widthGiven = true; o.cut = true; o.wide = true; break;
                case "o": if (!/^\d+$/.test(value)) throw new Failure(`'-o MARGIN' invalid line offset: '${value}'`); o.offset = Number(value); break;
                case "N": if (!/^-?\d+$/.test(value)) throw new Failure(`'-N NUMBER' invalid starting line number: '${value}'`); o.start = Number(value); o.startGiven = true; break;
                case "COLS": o.cols = number(value, "invalid number of columns"); break;
                case "PAGES": { const m = /^(\d+)(?::(\d+))?$/.exec(value); if (!m || m[1] === "0") throw new Failure(`invalid page range '${value}'`); o.first = Number(m[1]); if (m[2]) o.last = Number(m[2]); break; }
                /* an option that is given again without its sign or its number keeps what was said before */
                case "n": { const m = /^(\D?)(\d*)$/s.exec(value || ""); o.n = true; if (m && m[1]) o.numberSep = m[1]; if (m && m[2]) o.numberWidth = Number(m[2]); break; }
                case "s": if (value) o.sep = value; else if (o.sep === undefined) o.sep = null; o.s = true; break;
                case "S": o.sepString = value === undefined ? "" : value; break;
                case "e": { const m = /^(\D?)(\d*)$/s.exec(value || ""), was = o.expand || { char: "\t", width: 8 }; o.expand = { char: m && m[1] ? m[1] : was.char, width: m && m[2] ? Number(m[2]) || 8 : was.width }; break; }
                case "i": { const m = /^(\D?)(\d*)$/s.exec(value || ""), was = o.tabify || { char: "\t", width: 8 }; o.tabify = { char: m && m[1] ? m[1] : was.char, width: m && m[2] ? Number(m[2]) || 8 : was.width }; break; }
                default: throw new UsageError(`unknown option -${key}`);
            }
        };
        const args = c.args;
        for (let k = 0; k < args.length; k++) {
            const arg = args[k];
            if (arg === "--") { files.push(...args.slice(k + 1)); break; }
            if (/^\+\d/.test(arg)) { set("PAGES", arg.slice(1)); continue; }
            if (/^-\d+$/.test(arg)) { set("COLS", arg.slice(1)); continue; }
            if (arg.startsWith("--")) {
                const eq = arg.indexOf("="), name = eq < 0 ? arg.slice(2) : arg.slice(2, eq);
                const fits = Object.keys(LONG).filter((long) => long === name || long.startsWith(name));
                const long = fits.includes(name) ? name : fits.length === 1 ? fits[0] : null;
                if (!long) throw new UsageError(`unknown option --${name}`);
                const key = LONG[long];
                if ("hDlwWoN".includes(key) || key === "COLS" || key === "PAGES") { const value = eq < 0 ? args[++k] : arg.slice(eq + 1); if (value === undefined) throw new UsageError(`option --${long} needs a value`); set(key, value); }
                else set(key, eq < 0 ? undefined : arg.slice(eq + 1));
                continue;
            }
            if (arg[0] === "-" && arg.length > 1) {
                for (let j = 1; j < arg.length; j++) {
                    const key = arg[j];
                    if ("hDlwWoN".includes(key)) { const value = j + 1 < arg.length ? arg.slice(j + 1) : args[++k]; if (value === undefined) throw new UsageError(`option -${key} needs a value`); set(key, value); break; }
                    if ("nseiS".includes(key)) { set(key, arg.slice(j + 1)); break; }
                    set(key);
                }
                continue;
            }
            files.push(arg);
        }
        if (o.length <= 10) o.t = true;
        if (o.T) o.t = true;
        const body = o.t ? o.length : o.length - 10;
        /* with -d a line of text takes two rows, and a row that is left over on a page stays unused */
        const perPage = o.d ? Math.max(Math.floor(body / 2), 1) : body, pageRows = o.d ? perPage * 2 : body;
        const sources = [];
        let status = 0;
        for (const name of files.length ? files : ["-"]) {
            try { sources.push({ name, data: bin(name === "-" ? await c.input() : fs.readFile(c.path(name))), time: name === "-" ? new Date() : new Date(fs.stat(c.path(name)).mtime) }); }
            catch (e) { if (!(e instanceof FsError)) throw e; if (!o.r) c.err(`pr: ${name}: ${e.reason}\n`); status = 1; }
        }
        const cols = o.m ? Math.max(sources.length, 1) : o.cols;
        const inTab = o.expand || { char: "\t", width: 8 }, outTab = o.tabify || { char: "\t", width: 8 };
        /* columns are set side by side at fixed places, or joined with a sign and no filling (-J, and -s without a width) */
        const joined = cols > 1 && Boolean(o.J || (o.s && !o.widthGiven && o.sepString === undefined));
        let between = o.sepString !== undefined ? o.sepString : o.s ? (o.sep === null ? (o.widthGiven ? "" : "\t") : o.sep) : o.J ? "\t" : " ";
        if (!joined && between === "\t") between = " ";
        /* tabs in the text become spaces when there are columns, unless the columns are joined with a tab */
        const untab = Boolean(o.expand) || (cols > 1 && !(joined && between === "\t"));
        const tabRoom = 8 - (o.numberWidth % 8);
        const fieldWidth = o.n ? o.numberWidth + (o.numberSep === "\t" ? tabRoom : o.numberSep.length) : 0;
        const numberRoom = o.m ? fieldWidth : 0;
        const perColumn = Math.floor(((o.s && !o.widthGiven && o.sepString === undefined ? 512 : o.width) - numberRoom - (cols - 1) * between.length) / cols);
        if (cols > 1 && perColumn < 1) throw new Failure("page width too narrow");
        const digits = (n) => String(n).padStart(o.numberWidth).slice(-o.numberWidth);
        /* what a character adds to the place in the line: pr counts the printing ones, and takes one off for a backspace */
        const wide = (ch) => { const code = ch.charCodeAt(0); return code >= 32 && code < 127 ? 1 : ch === "\b" ? -1 : 0; };
        const after = (pos) => pos - (pos % inTab.width) + inTab.width;
        const expand = (text, start) => { let pos = start, done = ""; for (const ch of text) { if (ch === "\t" || ch === inTab.char) { done += " ".repeat(after(pos) - pos); pos = after(pos); } else { done += ch; pos = Math.max(pos + wide(ch), 0); } } return done; };
        const reach = (text) => { let pos = 0; for (const ch of text) pos = ch === "\t" ? after(pos) : Math.max(pos + wide(ch), 0); return pos; };
        /** One line of output. Spaces wait until something follows them: then they are written as tabs where a tab stop
            is reached and spares more than one space, as pr does. Spaces left at the end of the line are not written.
            The count of waiting spaces can go below zero when a cell ran over its column: then it eats the next spaces. */
        const liner = () => {
            let text = "", at = 0, waiting = 0;
            const stop = (from) => from - (from % outTab.width) + outTab.width;
            const write = () => { const goal = at + waiting; while (goal - at > 1 && stop(at) <= goal) { text += outTab.char; at = stop(at); } text += " ".repeat(goal - at); at = goal; waiting = 0; };
            return {
                space(n) { waiting += n; },
                put(chars) { for (const ch of chars) { if (ch === " ") { waiting++; continue; } if (waiting > 0) write(); text += ch; at = Math.max(at + wide(ch), 0); } },
                mark(ch) { if (waiting > 0) write(); text += ch; at++; },
                tab() { if (waiting > 0) write(); text += "\t"; at = stop(at); },
                to(target) { waiting = target - at; },
                flush() { if (waiting > 0) write(); },
                set(place) { if (!waiting) at = place; },
                done() { return text; },
            };
        };
        /** Text that is cut to a width: what does not fit is left off, a tab as a whole. With SPACES tabs become spaces.
            ROOM is the width of the line number before the text, which pr counts only after the first character. */
        const fit = (text, room, limit, spaces) => {
            let pos = 0, done = "";
            for (let k = 0; k < text.length; k++) {
                const ch = text[k], tab = ch === "\t" || (spaces && ch === inTab.char), to = tab ? after(pos) : Math.max(pos + wide(ch), 0);
                if (to > limit) break;
                done += tab && spaces ? " ".repeat(to - pos) : ch;
                pos = k ? to : to + room;
            }
            return done;
        };
        const strip = (line) => (o.v || o.c ? line.replace(/[\x00-\x08\x0b-\x1f\x7f-\xff]/g, (ch) => (o.c && ch.charCodeAt(0) < 32 ? "^" + String.fromCharCode(ch.charCodeAt(0) + 64) : "\\" + ch.charCodeAt(0).toString(8).padStart(3, "0"))) : line);
        const linesOf = (text) => (text === "" ? [] : text.replace(/\n$/, "").split("\n")).map(strip);
        /* where lines are cut to a width, pr leaves out a line that starts with a tab wider than that, and does not count it */
        const most = cols > 1 ? (joined ? Infinity : perColumn) : o.cut && !o.J ? o.width : Infinity;
        const left = (text) => (text[0] === "\t" || (o.expand && text[0] === inTab.char)) && inTab.width > most;
        /** A line that stands alone: as it is, or with its spaces turned into tabs when -i asks for that. */
        const single = (item) => {
            const text = o.cut && !o.J ? fit(item.text, fieldWidth, o.width, Boolean(o.expand)) : o.expand ? expand(item.text, 0) : item.text;
            if (!o.tabify) return " ".repeat(o.offset) + (o.n ? digits(item.number) + o.numberSep : "") + text;
            const line = liner();
            line.space(o.offset);
            if (o.n) { line.put(digits(item.number)); if (o.numberSep === "\t") line.tab(); else line.put(o.numberSep); }
            line.put(text);
            return line.done();
        };
        /** One printed line from the cells of its columns. */
        const row = (cells, number) => {
            /* a line that was left out prints nothing at all when the text runs across; down the columns its place stays empty */
            const gone = (cell) => cell === undefined || Boolean(cell.left && o.a);
            let last = cells.length - 1;
            while (last > 0 && gone(cells[last])) last--;
            const line = liner();
            line.space(o.offset);
            for (let k = 0; k <= last; k++) {
                const cell = cells[k];
                if (cell && gone(cell)) continue;
                if (!joined) line.to(o.offset + (k ? numberRoom : 0) + k * (perColumn + between.length) - (k ? between.length : 0));
                if (k) for (const ch of between) { if (ch === " ") line.space(1); else line.mark(ch); }
                line.flush();
                let text = cell === undefined ? "" : cell.text, field = "";
                /* the tab after a line number is a fixed run of spaces when there are columns */
                if (o.n && (o.m ? k === 0 : cell !== undefined && !cell.left)) field = digits(o.m ? number : cell.number) + (o.numberSep === "\t" ? " ".repeat(tabRoom) : o.numberSep);
                text = joined ? (untab ? expand(text, 0) : text) : fit(text, o.m ? 0 : field.length, perColumn, true);
                line.put(field);
                line.put(text);
                /* pr keeps its own count of the place when it prints stored columns: after a cell it is the width of the
                   text of that cell, without the line number, and only the first cell adds the margin */
                if (joined && !o.a && !o.m) line.set((k ? 0 : o.offset) + reach(text));
            }
            return line.done();
        };
        const out = [], FEED = { raw: "\f" };
        /* the left margin of the first line of a page is written before its heading */
        const margin = (() => { if (cols === 1 && !o.tabify) return " ".repeat(o.offset); const line = liner(); line.space(o.offset); line.flush(); return line.done(); })();
        /** The pages of one set of rows, each with its heading and its blank lines, or with a form feed at its end. */
        const pages = (rows, title, time) => {
            const count = Math.max(Math.ceil(rows.length / pageRows), 1);
            if (o.first > count) { c.err(`pr: starting page number ${o.first} exceeds page count ${count}\n`); return; }
            for (let page = o.first; page <= Math.min(count, o.last) && rows.length; page++) {
                const part = rows.slice((page - 1) * pageRows, page * pageRows);
                if (!o.t) {
                    const date = strftime(o.dateFormat, time, false), label = `Page ${page}`, room = o.width - date.length - label.length - title.length;
                    const left = Math.max(Math.floor(room / 2), 1), right = Math.max(room - left, 1);
                    out.push(margin, "", " ".repeat(o.offset) + date + " ".repeat(left) + title + " ".repeat(right) + label, "", "");
                }
                for (const line of part) out.push(line);
                if (!o.t) { if (o.F) out.push(FEED); else for (let k = part.length; k < pageRows + 5; k++) out.push(""); }
            }
        };
        const spaced = (rows) => (o.d ? rows.flatMap((text) => [text, ""]) : rows);
        /* -N says the number of the first line that is printed; without it the count starts at the top of the file */
        const firstNumber = (perSheet) => o.start - (o.startGiven ? (o.first - 1) * perSheet : 0);
        if (o.m) {
            const lists = sources.map((source) => linesOf(source.data)), most = Math.max(0, ...lists.map((list) => list.length));
            const rows = [], base = firstNumber(perPage);
            for (let k = 0; k < most; k++) rows.push(cols === 1 ? single({ text: lists[0][k], number: base + k }) : row(lists.map((list) => (list[k] === undefined ? undefined : { text: list[k] })), base + k));
            const all = spaced(rows);
            if (o.d && o.F && !o.t && all.length % pageRows) all.push("");
            if (sources.length) pages(all, o.header === undefined ? "" : o.header, new Date());
        } else {
            for (const source of sources) {
                const rows = [], chunks = source.data.split("\f");
                let index = firstNumber(perPage * cols);
                /* a form feed in the text starts a new page */
                chunks.forEach((chunk, at) => {
                    const items = linesOf(chunk).map((text) => (left(text) ? { text: "", left: true } : { text, number: index++ })), block = [];
                    const set = (cells) => { if (!o.a || cells.some((cell) => cell && !cell.left)) block.push(row(cells)); };
                    if (cols === 1) { for (const item of items) if (!item.left) block.push(single(item)); }
                    else if (o.a) for (let k = 0; k < items.length; k += cols) set(items.slice(k, k + cols));
                    else {
                        /* down the columns, a page at a time; on the last page the first columns take the lines that are left over */
                        for (let from = 0; from < items.length; from += perPage * cols) {
                            const part = items.slice(from, from + perPage * cols), least = Math.floor(part.length / cols), more = part.length % cols;
                            const starts = Array.from({ length: cols }, (_, k) => k * least + Math.min(k, more));
                            for (let r = 0; r < least + (more ? 1 : 0); r++) set(starts.map((start, k) => (r < least + (k < more ? 1 : 0) ? part[start + r] : undefined)));
                        }
                    }
                    for (const line of spaced(block)) rows.push(line);
                    /* a form feed in the text ends a page: -t writes it out again, -T drops it, and with headings the page is filled */
                    if (at < chunks.length - 1) { if (o.T) { /* nothing */ } else if (o.t) rows.push(FEED); else while (rows.length % pageRows) rows.push(""); }
                    /* without headings pr stops before the blank line of -d once it knows that nothing follows: after a
                       last page of columns that is not full, and after a row across that the end of the text left short */
                    else if (o.d && o.t && cols > 1 && rows.length && items.length % (o.a ? cols : perPage * cols)) rows.pop();
                    /* and with headings it writes one blank line more when it finds the end of the text at the start of a row */
                    else if (o.d && o.F && !o.t && rows.length % pageRows && (cols === 1 || (o.a && items.length % cols === 0))) rows.push("");
                });
                pages(rows, o.header !== undefined ? o.header : source.name === "-" ? "" : source.name, source.time);
            }
        }
        c.out(unbin(out.map((line) => (typeof line === "string" ? line + "\n" : line.raw)).join("")));
        return status;
    });

    /* ------------------------------------------------- shuf, yes, timeout */

    /** Lines that never end: all of them on a screen until Ctrl+C, and a megabyte into a pipe or a file, which here take their input in one piece. */
    const endless = async (c, line) => {
        if (!c.tty) {
            let text = "";
            for (let size = 0; size < 1048576;) { const piece = line(); text += piece; size += piece.length || 1; }
            c.out(unbin(text));
            return 0;
        }
        for (;;) {
            sh.check();
            let text = "";
            for (let k = 0; k < 200; k++) text += line();
            c.out(unbin(text));
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
    };

    add("yes", "text", "print a line again and again until it is stopped: yes | head -3, yes no", (c) => {
        const text = lit((c.args[0] === "--" ? c.args.slice(1) : c.args).join(" ") || (c.args.length ? "" : "y")) + "\n";
        return endless(c, () => text);
    });

    add("shuf", "text", "print lines in a random order: shuf FILE, shuf -n 1 FILE, shuf -i 1-10, shuf -e a b c", async (c) => {
        const { o, rest } = getopt(c.args, "erz", "ino", { echo: "e", "input-range": "i", "head-count": "n", output: "o", repeat: "r", "zero-terminated": "z", "random-source": "source=" });
        if (o.e && o.i !== undefined) throw new Failure("cannot combine -e and -i options");
        let most = Infinity;
        if (o.n !== undefined) { if (!/^\d+$/.test(o.n)) throw new Failure(`invalid line count: '${o.n}'`); most = Number(o.n); }
        const end = o.z ? "\0" : "\n";
        let items;
        if (o.i !== undefined) {
            const m = /^(\d+)-(\d+)$/.exec(o.i);
            if (!m || Number(m[1]) > Number(m[2]) + 1) throw new Failure(`invalid input range: '${o.i}'`);
            if (rest.length) throw new Failure(`extra operand '${rest[0]}'`);
            items = { length: Number(m[2]) - Number(m[1]) + 1, at: (k) => String(Number(m[1]) + k) };
        } else if (o.e) items = { length: rest.length, at: (k) => lit(rest[k]) };
        else {
            if (rest.length > 1) throw new Failure(`extra operand '${rest[1]}'`);
            const list = records(bin((await inputs(c, rest))[0].data), end);
            items = { length: list.length, at: (k) => list[k] };
        }
        /* chance: the browser's own, or with --random-source numbers that come out of the bytes of that file */
        let random = Math.random;
        if (o.source !== undefined) {
            const seed = fs.readFile(c.path(o.source));
            let a = 0x9e3779b9, at = 0;
            for (const b of seed) a = (Math.imul(a ^ b, 0x01000193) + 0x7f4a7c15) >>> 0;
            random = () => { a = (a + 0x6d2b79f5 + (seed.length ? seed[at++ % seed.length] : 0)) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
        }
        let out = "";
        if (o.r) {
            if (!items.length) { if (most === 0) return 0; throw new Failure("no lines to repeat"); }
            if (most === Infinity) return endless(c, () => items.at(Math.floor(random() * items.length)) + end);
            for (let k = 0; k < most; k++) out += items.at(Math.floor(random() * items.length)) + end;
        } else {
            const order = Array.from({ length: items.length }, (_, k) => k), count = Math.min(most, order.length);
            for (let k = 0; k < count; k++) { const pick = k + Math.floor(random() * (order.length - k)); [order[k], order[pick]] = [order[pick], order[k]]; out += items.at(order[k]) + end; }
        }
        if (o.o !== undefined) fs.writeFile(c.path(o.o), unbin(out)); else c.out(unbin(out));
        return 0;
    });

    const SIGNAL_NAMES = ["EXIT", "HUP", "INT", "QUIT", "ILL", "TRAP", "ABRT", "BUS", "FPE", "KILL", "USR1", "SEGV", "USR2", "PIPE", "ALRM", "TERM", "STKFLT", "CHLD", "CONT", "STOP", "TSTP", "TTIN", "TTOU", "URG", "XCPU", "XFSZ", "VTALRM", "PROF", "WINCH", "POLL", "PWR", "SYS"];
    add("timeout", "system", "run a command and stop it when it takes too long: timeout 5 COMMAND, timeout 2m COMMAND", async (c) => {
        const hint = (message) => { c.err(`timeout: ${message}\nTry 'timeout --help' for the options.\n`); return 125; };
        let o, rest;
        /* the options end at the time, so that the options of COMMAND stay with it */
        const split = c.args.findIndex((arg, k) => !arg.startsWith("-") && !["-s", "--signal", "-k", "--kill-after"].includes(c.args[k - 1]));
        try { ({ o, rest } = getopt(split < 0 ? c.args : c.args.slice(0, split), "v", "sk", { signal: "s", "kill-after": "k", "preserve-status": "preserve", foreground: "foreground", verbose: "v" })); }
        catch (e) { if (!(e instanceof UsageError)) throw e; return hint(e.message); }
        rest = rest.concat(split < 0 ? [] : c.args.slice(split));
        const seconds = (text) => { const m = /^(\d*\.?\d+|\d+\.)([smhd]?)$/.exec(text); return m ? Number(m[1]) * { "": 1, s: 1, m: 60, h: 3600, d: 86400 }[m[2]] : null; };
        if (!rest.length) return hint("missing operand");
        const limit = seconds(rest[0]);
        if (limit === null) return hint(`invalid time interval '${rest[0]}'`);
        if (rest.length < 2) return hint(`missing operand after '${rest[0]}'`);
        if (o.k !== undefined && seconds(o.k) === null) return hint(`invalid time interval '${o.k}'`);
        const asked = o.s === undefined ? "TERM" : o.s.toUpperCase().replace(/^SIG/, "");
        const signal = /^\d+$/.test(asked) ? Number(asked) : SIGNAL_NAMES.indexOf(asked);
        if (signal < 1 || signal >= SIGNAL_NAMES.length) return hint(`'${o.s}': invalid signal`);
        const command = rest[1];
        if (!sh.commands.has(command) && !sh.functions.has(command) && !sh.aliases.has(command) && !(command.includes("/") && fs.isFile(c.path(command)))) {
            c.err(`timeout: failed to run command '${command}': No such file or directory\n`);
            return 127;
        }
        let fired = false;
        const timer = limit > 0 ? setTimeout(() => { fired = true; if (o.v) c.err(`timeout: sending signal ${SIGNAL_NAMES[signal]} to command '${command}'\n`); sh.interrupt(); }, limit * 1000) : null;
        const late = () => { sh.interrupted = false; return o.preserve || signal === 9 ? 128 + signal : 124; };
        try {
            const status = await sh.invoke(rest.slice(1), c.io);
            return fired ? late() : status;
        } catch (e) {
            if (!fired || !(e instanceof Interrupt)) throw e;
            return late();
        } finally { if (timer !== null) clearTimeout(timer); }
    });

    /* ---------------------------- tty, nproc, groups, who, users, logname */

    const login = new Date();   /* when this terminal started */
    add("tty", "system", "print the name of the terminal that the keyboard is on", (c) => {
        const { o, rest } = getopt(c.args, "s", "", { silent: "s", quiet: "s" });
        if (rest.length) { c.err(`tty: extra operand '${rest[0]}'\nTry 'tty --help' for the options.\n`); return 2; }
        if (!o.s) c.out(c.io.stdin.tty ? "/dev/pts/0\n" : "not a tty\n");
        return c.io.stdin.tty ? 0 : 1;
    });
    add("nproc", "system", "print how many processors the browser may use", (c) => {
        const { o, rest } = getopt(c.args, "", "", { all: "all", ignore: "ignore=" });
        if (rest.length) throw new Failure(`extra operand '${rest[0]}'`);
        if (o.ignore !== undefined && !/^\d+$/.test(o.ignore)) throw new Failure(`invalid number: '${o.ignore}'`);
        const have = (typeof navigator !== "undefined" && navigator.hardwareConcurrency) || 1;
        c.out(Math.max(have - Number(o.ignore || 0), 1) + "\n");
        return 0;
    });
    const groupsOfUser = { kali: "kali sudo", root: "root" };
    add("groups", "system", "print the groups a user is in: groups, groups root", (c) => {
        const { rest } = getopt(c.args, "", "", {});
        if (!rest.length) { c.out((groupsOfUser[sh.env.USER] || "kali sudo") + "\n"); return 0; }
        let status = 0;
        for (const user of rest) {
            if (groupsOfUser[user]) c.out(`${user} : ${groupsOfUser[user]}\n`);
            else { c.err(`groups: '${user}': no such user\n`); status = 1; }
        }
        return status;
    });
    add("users", "system", "print the names of the users who are logged in", (c) => { getopt(c.args, "", "", {}); c.out("kali\n"); return 0; });
    add("logname", "system", "print the name you logged in with", (c) => {
        const { rest } = getopt(c.args, "", "", {});
        if (rest.length) throw new Failure(`extra operand '${rest[0]}'`);
        c.out("kali\n");
        return 0;
    });
    add("who", "system", "show who is logged in: who, who -H, who -b, who am i", (c) => {
        const { o, rest } = getopt(c.args, "abdHlmpqrsTtuw", "", {
            all: "a", boot: "b", dead: "d", heading: "H", login: "l", lookup: "lookup", count: "q", process: "p", runlevel: "r", short: "s", time: "t", mesg: "T", message: "T", writable: "T", users: "u",
        });
        if (rest.length > 2) throw new Failure(`extra operand '${rest[2]}'`);
        const when = strftime("%Y-%m-%d %H:%M", login, false);
        if (o.q) { c.out("kali\n# users=1\n"); return 0; }
        const idle = o.u || o.a, mesg = o.T || o.w || o.a;
        const line = (name, state, device, more) => (`${name.padEnd(8)}${mesg ? " " + state : ""} ${device.padEnd(12)} ${when}` + (idle ? ` ${more[0].padEnd(6)} ${more[1].padStart(10)}` : "")).replace(/ +$/, "");
        let out = "";
        if (o.H) out += (`${"NAME".padEnd(8)}${mesg ? "  " : ""} ${"LINE".padEnd(12)} ${"TIME".padEnd(16)}` + (idle ? ` ${"IDLE".padEnd(6)} ${"PID".padStart(10)}` : "") + " COMMENT").replace(/ +$/, "") + "\n";
        const only = o.b || o.d || o.l || o.p || o.r || o.t;
        if (o.b || o.a) out += line("", " ", "system boot", ["", ""]) + "\n";
        if (o.r || o.a) out += line("", " ", "run-level 5", ["", ""]) + "\n";
        if (!only || o.a || o.u || o.m || rest.length === 2) out += line("kali", "+", "pts/0", ["  .", String(Number(sh.getVar("$")) || 2048)]) + "\n";
        c.out(out);
        return 0;
    });

}
