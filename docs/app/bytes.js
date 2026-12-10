/* Bytes and text. Every command reads bytes and writes bytes.
   Text commands work on a "byte string": one character per byte, so no byte
   is ever lost, whatever the encoding of the data. */

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");
const strict = new TextDecoder("utf-8", { fatal: true });

/** Text to UTF-8 bytes. */
export const enc = (text) => encoder.encode(text);

/** UTF-8 bytes to text. Bad bytes become the replacement character. */
export const dec = (bytes) => decoder.decode(bytes);

export function isUtf8(bytes) {
    try { strict.decode(bytes); return true; } catch { return false; }
}

/** Bytes to a byte string (one character per byte). */
export function bin(bytes) {
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
        text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return text;
}

/** A byte string back to bytes. */
export function unbin(text) {
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 255;
    return bytes;
}

/** Text the user typed, as a byte string, so it can be matched against data. */
export const lit = (text) => bin(enc(text));

export function concat(list) {
    if (list.length === 1) return list[0];
    let size = 0;
    for (const part of list) size += part.length;
    const all = new Uint8Array(size);
    let at = 0;
    for (const part of list) { all.set(part, at); at += part.length; }
    return all;
}

/** Anything a command may write, as bytes. */
export function toBytes(value) {
    if (value instanceof Uint8Array) return value;
    if (typeof value === "string") return enc(value);
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    return enc(String(value));
}

/** True when the bytes are not text a terminal should print. */
export function looksBinary(bytes) {
    const n = Math.min(bytes.length, 4096);
    let odd = 0;
    for (let i = 0; i < n; i++) {
        const b = bytes[i];
        if (b === 0) return true;
        if (b < 32 && b !== 9 && b !== 10 && b !== 13 && b !== 27 && b !== 8) odd++;
    }
    return n > 0 && odd / n > 0.1;
}

/** Bytes as text for the screen: UTF-8 when valid, else one character per byte. */
export function show(bytes) {
    return isUtf8(bytes) ? dec(bytes) : bin(bytes);
}

export function hex(bytes, sep = "") {
    let out = "";
    for (let i = 0; i < bytes.length; i++) out += (i && sep ? sep : "") + (bytes[i] < 16 ? "0" : "") + bytes[i].toString(16);
    return out;
}

/** A classic hex dump, 16 bytes a line. */
export function hexdump(bytes, start = 0, width = 16) {
    const lines = [];
    for (let at = 0; at < bytes.length; at += width) {
        const row = bytes.subarray(at, at + width);
        let left = "", right = "";
        for (let i = 0; i < width; i++) {
            if (i < row.length) {
                left += (row[i] < 16 ? "0" : "") + row[i].toString(16) + " ";
                right += row[i] >= 32 && row[i] < 127 ? String.fromCharCode(row[i]) : ".";
            } else left += "   ";
            if (i === width / 2 - 1) left += " ";
        }
        lines.push((start + at).toString(16).padStart(8, "0") + "  " + left + " |" + right + "|");
    }
    if (bytes.length) lines.push((start + bytes.length).toString(16).padStart(8, "0"));
    return lines.join("\n") + (lines.length ? "\n" : "");
}

export function humanSize(n) {
    if (n < 1024) return n + "";
    const units = ["K", "M", "G"];
    let i = -1;
    do { n /= 1024; i++; } while (n >= 1024 && i < units.length - 1);
    return (n < 10 ? n.toFixed(1) : Math.round(n)) + units[i];
}
