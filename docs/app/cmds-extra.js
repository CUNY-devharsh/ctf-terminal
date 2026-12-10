/* More commands for capture the flag work.

   The first half are tools of this terminal's own: dd, cmp, diff, factor,
   ascii, crc32, pngcheck, xortool, less and more. The second half carry the
   names of familiar programs and hand the work to a CyberChef operation:
   tesseract, zbarimg, qrencode, zlib-flate, bzip2, 7z, shasum, ndisasm,
   readelf, base58 and zgrep. */

import { enc, show, concat, looksBinary, humanSize } from "./bytes.js";
import { UsageError, Failure, Stream, Sink } from "./shell.js";
import { getopt } from "./cmds-core.js";
import { VFS } from "./vfs.js";

/* ------------------------------------------------------------------ CRC-32 */

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }
    return table;
})();

/** The CRC-32 that zip, gzip and PNG use. */
export function crc32(bytes, start = 0, end = bytes.length) {
    let c = 0xffffffff;
    for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

/* ------------------------------------------------------------------- lines */

const linesOf = (bytes) => { const text = show(bytes); const list = text.split("\n"); if (list[list.length - 1] === "") list.pop(); return list; };

/** The steps that turn list a into list b: [" ", line], ["-", line] or ["+", line]. Myers' method. */
export function diffLines(a, b) {
    const n = a.length, m = b.length, max = n + m, off = max;
    const v = new Int32Array(2 * max + 2), trace = [];
    let found = -1;
    for (let d = 0; d <= max && found < 0; d++) {
        trace.push(v.slice());
        for (let k = -d; k <= d; k += 2) {
            let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
            let y = x - k;
            while (x < n && y < m && a[x] === b[y]) { x++; y++; }
            v[off + k] = x;
            if (x >= n && y >= m) { found = d; break; }
        }
    }
    const ops = [];
    let x = n, y = m;
    for (let d = found; d > 0; d--) {
        const before = trace[d], k = x - y;
        const prevK = k === -d || (k !== d && before[off + k - 1] < before[off + k + 1]) ? k + 1 : k - 1;
        const prevX = before[off + prevK], prevY = prevX - prevK;
        while (x > prevX && y > prevY) { ops.push([" ", a[x - 1]]); x--; y--; }
        if (x === prevX) { ops.push(["+", b[y - 1]]); y--; } else { ops.push(["-", a[x - 1]]); x--; }
    }
    while (x > 0 && y > 0) { ops.push([" ", a[x - 1]]); x--; y--; }
    return ops.reverse();
}

/* ----------------------------------------------------------------- numbers */

const modpow = (base, exp, mod) => { let r = 1n; base %= mod; while (exp > 0n) { if (exp & 1n) r = r * base % mod; base = base * base % mod; exp >>= 1n; } return r; };
const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a < 0n ? -a : a; };

/** Miller-Rabin. Exact below 3.3e24, and beyond that wrong less often than once in 10^7 composites. */
export function isPrime(n) {
    if (n < 2n) return false;
    for (const p of [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n]) { if (n === p) return true; if (n % p === 0n) return false; }
    let d = n - 1n, r = 0;
    while (!(d & 1n)) { d >>= 1n; r++; }
    next: for (const a of [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n]) {
        let x = modpow(a, d, n);
        if (x === 1n || x === n - 1n) continue;
        for (let i = 1; i < r; i++) { x = x * x % n; if (x === n - 1n) continue next; }
        return false;
    }
    return true;
}

/** The prime factors of n, smallest first. A part that could not be split in the time given comes last, in `left`. */
export async function factorize(n, { until = Date.now() + 10000, pause = null } = {}) {
    const primes = [];
    let left = null;
    for (const p of [2n, 3n, 5n]) while (n % p === 0n) { primes.push(p); n /= p; }
    for (let p = 7n, step = 4n; p * p <= n && p < 200000n; p += step, step = 6n - step) while (n % p === 0n) { primes.push(p); n /= p; }
    const split = async (m) => {
        if (m === 1n) return;
        if (isPrime(m)) { primes.push(m); return; }
        for (let c = 1n; c < 40n; c++) {                       /* Pollard's rho, checking 128 steps at a time */
            const f = (t) => (t * t + c) % m;
            let x = 2n, y = 2n, g = 1n, rounds = 0;
            while (g === 1n) {
                const sx = x, sy = y;
                let q = 1n;
                for (let i = 0; i < 128; i++) { x = f(x); y = f(f(y)); q = q * (x > y ? x - y : y - x) % m; }
                g = gcd(q, m);
                if (g === m) {                                 /* the 128 steps went past the factor: walk them again one by one */
                    x = sx; y = sy; g = 1n;
                    for (let i = 0; i < 128 && g === 1n; i++) { x = f(x); y = f(f(y)); g = gcd(x > y ? x - y : y - x, m); }
                    break;
                }
                if (++rounds % 64 === 0) { if (pause) await pause(); if (Date.now() > until) { left = left === null ? m : left * m; return; } }
            }
            if (g !== 1n && g !== m) { await split(g); await split(m / g); return; }
        }
        left = left === null ? m : left * m;
    };
    await split(n);
    primes.sort((p, q) => (p < q ? -1 : p > q ? 1 : 0));
    return { primes, left };
}

/* --------------------------------------------------------------- the tools */

const CONTROL = "NUL SOH STX ETX EOT ENQ ACK BEL BS HT LF VT FF CR SO SI DLE DC1 DC2 DC3 DC4 NAK SYN ETB CAN EM SUB ESC FS GS RS US".split(" ");
const charName = (code) => (code < 32 ? CONTROL[code] : code === 32 ? "SPACE" : code === 127 ? "DEL" : String.fromCharCode(code));
const hex = (n, width) => n.toString(16).padStart(width, "0");

export function registerExtra(sh, registry = null, chef = null, host = {}) {
    const fs = sh.fs;
    const add = (name, group, summary, run) => sh.register(name, run, { summary, group });
    const readArg = async (c, name) => (name === undefined || name === "-" ? c.input() : fs.readFile(c.path(name)));

    add("dd", "bytes", "copy part of a file: dd if=FILE of=OUT bs=1 skip=START count=LENGTH", async (c) => {
        const o = {};
        for (const arg of c.args) {
            const eq = arg.indexOf("=");
            if (eq < 1 || !["if", "of", "bs", "ibs", "obs", "skip", "count", "seek", "status", "conv", "iflag", "oflag"].includes(arg.slice(0, eq))) throw new UsageError(`unrecognized operand ${arg}. Example: dd if=FILE of=OUT bs=1 skip=100 count=64`);
            o[arg.slice(0, eq)] = arg.slice(eq + 1);
        }
        const size = (text, name) => {
            const m = /^(\d+)(c|w|b|k|K|M|G|kB|MB|KiB|MiB)?$/.exec(text);
            if (!m) throw new UsageError(`${name}=${text} is not a number`);
            return Number(m[1]) * ({ c: 1, w: 2, b: 512, k: 1024, K: 1024, KiB: 1024, kB: 1000, M: 1048576, MiB: 1048576, MB: 1000000, G: 1073741824 }[m[2]] || 1);
        };
        const bs = size(o.ibs || o.bs || "512", "bs");
        if (bs < 1) throw new UsageError("bs must be 1 or more");
        const flags = (o.iflag || "").split(",");
        const data = o.if === undefined ? await c.input() : fs.readFile(c.path(o.if));
        const skip = o.skip === undefined ? 0 : size(o.skip, "skip") * (flags.includes("skip_bytes") ? 1 : bs);
        const count = o.count === undefined ? Infinity : size(o.count, "count") * (flags.includes("count_bytes") ? 1 : bs);
        const part = data.subarray(Math.min(skip, data.length), Math.min(skip + count, data.length));
        if (o.of === undefined) c.out(part);
        else {
            const path = c.path(o.of), seek = o.seek === undefined ? 0 : size(o.seek, "seek") * size(o.obs || o.bs || "512", "bs");
            const keep = (o.conv || "").split(",").includes("notrunc") || seek > 0;
            const old = keep && fs.isFile(path) ? fs.readFile(path) : new Uint8Array(0);
            const out = new Uint8Array(Math.max(seek + part.length, (o.conv || "").split(",").includes("notrunc") ? old.length : 0));
            out.set(old.subarray(0, Math.min(old.length, out.length)));
            if (!(o.conv || "").split(",").includes("notrunc")) out.fill(0, Math.min(seek, out.length));
            out.set(old.subarray(0, Math.min(seek, old.length)));
            out.set(part, seek);
            fs.writeFile(path, out);
        }
        const records = `${Math.floor(part.length / bs)}+${part.length % bs ? 1 : 0}`;
        if (o.status !== "none") c.err(`${records} records in\n${records} records out\n${part.length} bytes copied\n`);
        return 0;
    });

    add("cmp", "files", "compare two files byte by byte: cmp A B, -l lists every difference", async (c) => {
        const { o, rest } = getopt(c.args, "ls", "n", { silent: "s", quiet: "s", verbose: "l", bytes: "n" });
        if (rest.length < 1 || rest.length > 2) throw new UsageError("usage: cmp [-l] [-s] [-n BYTES] FILE1 FILE2");
        const names = [rest[0], rest[1] === undefined ? "-" : rest[1]];
        let a = await readArg(c, names[0]), b = await readArg(c, names[1]);
        if (o.n !== undefined) { const n = Number(o.n); if (!(n >= 0)) throw new UsageError(`-n ${o.n} is not a number`); a = a.subarray(0, n); b = b.subarray(0, n); }
        const n = Math.min(a.length, b.length);
        let status = 0, line = 1;
        for (let i = 0; i < n; i++) {
            if (a[i] !== b[i]) {
                status = 1;
                if (o.s) return 1;
                if (!o.l) { c.out(`${names[0]} ${names[1]} differ: byte ${i + 1}, line ${line}\n`); return 1; }
                c.out(`${String(i + 1).padStart(7)} ${a[i].toString(8).padStart(3)} ${b[i].toString(8).padStart(3)}\n`);
            }
            if (a[i] === 10) line++;
        }
        if (a.length !== b.length) { if (!o.s) c.err(`cmp: EOF on ${a.length < b.length ? names[0] : names[1]} after byte ${n}\n`); return 1; }
        return status;
    });

    add("diff", "text", "show the lines that differ between two files: diff A B, -u for the unified form", async (c) => {
        const { o, rest } = getopt(c.args, "uqsi", "", { unified: "u", brief: "q", "report-identical-files": "s", "ignore-case": "i" });
        if (rest.length !== 2) throw new UsageError("usage: diff [-u] [-q] [-i] FILE1 FILE2   (the CyberChef operation Diff is chef-diff)");
        const [a, b] = [linesOf(await readArg(c, rest[0])), linesOf(await readArg(c, rest[1]))];
        if (a.length + b.length > 40000) throw new Failure("these files have too many lines to compare here");
        const fold = (list) => (o.i ? list.map((line) => line.toLowerCase()) : list);
        const marks = diffLines(fold(a), fold(b));
        /* Give each step the real line and its place in both files. */
        const steps = [];
        let i = 0, j = 0;
        for (const [kind] of marks) {
            if (kind === " ") { steps.push({ kind, text: a[i], i, j }); i++; j++; }
            else if (kind === "-") { steps.push({ kind, text: a[i], i, j }); i++; }
            else { steps.push({ kind, text: b[j], i, j }); j++; }
        }
        const changed = steps.some((step) => step.kind !== " ");
        if (!changed) { if (o.s) c.out(`Files ${rest[0]} and ${rest[1]} are identical\n`); return 0; }
        if (o.q) { c.out(`Files ${rest[0]} and ${rest[1]} differ\n`); return 1; }
        const out = [];
        if (o.u) {
            out.push(`--- ${rest[0]}`, `+++ ${rest[1]}`);
            let at = 0;
            while (at < steps.length) {
                while (at < steps.length && steps[at].kind === " ") at++;
                if (at >= steps.length) break;
                const from = Math.max(at - 3, 0);
                let to = at, quiet = 0;
                for (let k = at; k < steps.length; k++) { if (steps[k].kind === " ") { if (++quiet > 6) break; } else { quiet = 0; to = k; } }
                to = Math.min(to + 3, steps.length - 1);
                const hunk = steps.slice(from, to + 1);
                const olds = hunk.filter((s) => s.kind !== "+").length, news = hunk.filter((s) => s.kind !== "-").length;
                out.push(`@@ -${olds ? hunk[0].i + 1 : hunk[0].i}${olds === 1 ? "" : "," + olds} +${news ? hunk[0].j + 1 : hunk[0].j}${news === 1 ? "" : "," + news} @@`);
                for (const s of hunk) out.push(s.kind + s.text);
                at = to + 1;
            }
        } else {
            for (let at = 0; at < steps.length;) {
                if (steps[at].kind === " ") { at++; continue; }
                let end = at;
                while (end < steps.length && steps[end].kind !== " ") end++;
                const block = steps.slice(at, end), gone = block.filter((s) => s.kind === "-"), came = block.filter((s) => s.kind === "+");
                const range = (first, count) => (count > 1 ? `${first},${first + count - 1}` : String(first));
                if (!gone.length) out.push(`${block[0].i}a${range(came[0].j + 1, came.length)}`);
                else if (!came.length) out.push(`${range(gone[0].i + 1, gone.length)}d${block[0].j}`);
                else out.push(`${range(gone[0].i + 1, gone.length)}c${range(came[0].j + 1, came.length)}`);
                for (const s of gone) out.push("< " + s.text);
                if (gone.length && came.length) out.push("---");
                for (const s of came) out.push("> " + s.text);
                at = end;
            }
        }
        c.out(out.join("\n") + "\n");
        return 1;
    });

    add("factor", "system", "split whole numbers into prime factors: factor 3233", async (c) => {
        const words = c.args.length ? c.args : show(await c.input()).split(/\s+/).filter(Boolean);
        if (!words.length) throw new UsageError("usage: factor NUMBER...");
        let status = 0;
        for (const word of words) {
            if (!/^\+?(\d+|0[xX][0-9a-fA-F]+)$/.test(word)) { c.err(`factor: ${word} is not a whole number above zero\n`); status = 1; continue; }
            const n = BigInt(word.replace(/^\+/, ""));
            if (n === 0n) { c.err("factor: 0 has no prime factors\n"); status = 1; continue; }
            const { primes, left } = await factorize(n, { pause: async () => { sh.check(); await new Promise((resolve) => setTimeout(resolve, 0)); } });
            c.out(`${n}: ${primes.concat(left === null ? [] : [left]).join(" ")}`.trimEnd() + "\n");
            if (left !== null) { c.err(`factor: ${left} is not prime, and its factors are too large to find here in ten seconds\n`); status = 1; }
        }
        return status;
    });

    add("ascii", "text", "the ASCII table, or the code of one character: ascii, ascii A, ascii 0x41", (c) => {
        const row = (code) => `${String(code).padStart(3)}  ${hex(code, 2)}  ${code.toString(8).padStart(3, "0")}  ${code.toString(2).padStart(8, "0")}  ${charName(code)}`;
        if (c.args.length) {
            const out = ["Dec  Hex  Oct  Binary    Char"];
            for (const arg of c.args) {
                const codes = /^0[xX][0-9a-fA-F]{1,2}$/.test(arg) ? [parseInt(arg, 16)] : /^\d{2,3}$/.test(arg) && Number(arg) < 128 ? [Number(arg)] : [...arg].map((ch) => ch.codePointAt(0));
                for (const code of codes) out.push(code < 128 ? row(code) : `${String(code).padStart(3)}  ${hex(code, 2)}  is not an ASCII character: ${String.fromCodePoint(code)}`);
            }
            c.out(out.join("\n") + "\n");
            return 0;
        }
        const out = [Array(4).fill("Dec Hex Char ").join("  ")];
        for (let r = 0; r < 32; r++) out.push([0, 32, 64, 96].map((col) => `${String(col + r).padStart(3)}  ${hex(col + r, 2)} ${charName(col + r).padEnd(5)}`).join("  ").trimEnd());
        c.out(out.join("\n") + "\n");
        return 0;
    });

    add("crc32", "bytes", "the CRC-32 checksum of files, as zip, gzip and PNG use it", async (c) => {
        const files = c.args.filter((arg) => !arg.startsWith("-") || arg === "-");
        for (const file of files.length ? files : ["-"]) c.out(hex(crc32(await readArg(c, file)), 8) + (files.length > 1 ? `\t${file}` : "") + "\n");
        return 0;
    });

    add("pngcheck", "bytes", "check a PNG file: its chunks, checksums, hidden text and extra data", async (c) => {
        const { o, rest } = getopt(c.args, "vqt7cp", "", { fix: "F" });
        const fixTo = c.args.map((arg) => /^--fix=(.+)$/.exec(arg)).filter(Boolean).map((m) => m[1])[0];
        const files = rest.filter((arg) => !arg.startsWith("--fix="));
        if (!files.length) throw new UsageError("usage: pngcheck [-v] FILE.png...     pngcheck --fix=FIXED.png FILE.png writes a copy with the size the checksum fits");
        const COLOR = { 0: "grayscale", 2: "RGB", 3: "palette", 4: "grayscale+alpha", 6: "RGB+alpha" };
        let status = 0;
        for (const file of files) {
            const data = fs.readFile(c.path(file)), out = [];
            const u32 = (at) => ((data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3]) >>> 0;
            if (data.length < 8 || [137, 80, 78, 71, 13, 10, 26, 10].some((b, n) => data[n] !== b)) { c.out(`${file}: this is not a PNG file (the first 8 bytes are not the PNG signature)\n`); status = 2; continue; }
            let pos = 8, chunks = 0, errors = 0, size = "", ended = false, fixed = null;
            while (pos + 12 <= data.length) {
                const length = u32(pos), type = show(data.subarray(pos + 4, pos + 8)), body = pos + 8;
                if (body + length + 4 > data.length) { out.push(`  chunk ${type} at offset 0x${hex(pos, 5)} says it is ${length} bytes long, but the file ends first`); errors++; break; }
                const stored = u32(body + length), real = crc32(data, pos + 4, body + length);
                let line = `  chunk ${type} at offset 0x${hex(pos, 5)}, length ${length}`;
                if (type === "IHDR" && length >= 13) {
                    size = `${u32(body)} x ${u32(body + 4)}`;
                    line += `: ${size} image, ${data[body + 8]}-bit ${COLOR[data[body + 9]] || "color type " + data[body + 9]}, ${data[body + 12] ? "interlaced" : "non-interlaced"}`;
                } else if (type === "tEXt") line += `: ${show(data.subarray(body, body + length)).replace("\0", " = ")}`;
                else if (type === "zTXt" || type === "iTXt") line += `: keyword ${show(data.subarray(body, body + length)).split("\0")[0]}`;
                out.push(line);
                chunks++;
                if (stored !== real) {
                    errors++;
                    out.push(`  CRC error in chunk ${type} (computed ${hex(real, 8)}, expected ${hex(stored, 8)})`);
                    if (type === "IHDR" && length === 13) {
                        /* A favorite trick: the size was changed, the checksum was not. Look for the size it fits. */
                        const head = data.slice(pos + 4, body + 13), set = (at, value) => { head[at] = value >>> 24; head[at + 1] = (value >>> 16) & 255; head[at + 2] = (value >>> 8) & 255; head[at + 3] = value & 255; };
                        const [w, h] = [u32(body), u32(body + 4)];
                        for (let n = 1; n <= 20000 && !fixed; n++) { set(8, n); if (crc32(head) === stored) fixed = [w, n]; }
                        set(8, h);
                        for (let n = 1; n <= 20000 && !fixed; n++) { set(4, n); if (crc32(head) === stored) fixed = [n, h]; }
                        if (fixed) out.push(`  The checksum fits a size of ${fixed[0]} x ${fixed[1]}. The size in the file was changed.`);
                        if (fixed && fixTo) {
                            const copy = data.slice();
                            [fixed[0], fixed[1]].forEach((value, n) => { const at = body + 4 * n; copy[at] = value >>> 24; copy[at + 1] = (value >>> 16) & 255; copy[at + 2] = (value >>> 8) & 255; copy[at + 3] = value & 255; });
                            fs.writeFile(c.path(fixTo), copy);
                            out.push(`  Wrote ${fixTo} with the size ${fixed[0]} x ${fixed[1]}.`);
                        } else if (fixed) out.push(`  Write a fixed copy with: pngcheck --fix=fixed.png ${file}`);
                    }
                }
                pos = body + length + 4;
                if (type === "IEND") { ended = true; break; }
            }
            if (ended && pos < data.length) out.push(`  additional data after the IEND chunk: ${data.length - pos} bytes at offset 0x${hex(pos, 5)}. See them with: dd if=${file} bs=1 skip=${pos} | xxd | head`);
            if (!ended && !errors) { out.push("  the file has no IEND chunk: it is cut short"); errors++; }
            if (o.q && !errors) continue;
            c.out(`File: ${file} (${data.length} bytes)\n${o.v || errors || (ended && pos < data.length) ? out.join("\n") + "\n" : ""}${errors ? `ERRORS DETECTED in ${file}` : `No errors detected in ${file} (${chunks} chunks${size ? ", " + size : ""}).`}\n`);
            if (errors) status = 2;
        }
        return status;
    });

    add("xortool", "bytes", "guess the length and the bytes of a repeating XOR key: xortool FILE, then -l LENGTH -c 20", async (c) => {
        const { o, rest } = getopt(c.args, "x", "lcmo", { "key-length": "l", char: "c", "max-keylen": "m", hex: "x", output: "o" });
        let data = await readArg(c, rest[0]);
        if (o.x) { const digits = show(data).replace(/[^0-9a-fA-F]/g, ""); data = Uint8Array.from(digits.match(/../g) || [], (pair) => parseInt(pair, 16)); }
        if (data.length < 8) throw new Failure("there is too little data to guess from");
        /* For each length, cut the data into that many columns. With the right
           length every column was XORed with one byte, so some bytes repeat a
           lot in it. The score is the chance that two bytes of a column are equal. */
        const max = Math.max(Math.min(Number(o.m || 32) || 32, Math.floor(data.length / 12)), 1);
        const score = (len) => {
            let total = 0;
            for (let at = 0; at < len; at++) {
                const seen = new Uint32Array(256);
                let n = 0, same = 0;
                for (let i = at; i < data.length; i += len) { seen[data[i]]++; n++; }
                for (let b = 0; b < 256; b++) same += seen[b] * (seen[b] - 1);
                total += n > 1 ? same / (n * (n - 1)) : 0;
            }
            return total / len;
        };
        const scores = [];
        for (let len = 1; len <= max; len++) scores.push([len, score(len)]);
        const best = Math.max(...scores.map(([, s]) => s));
        const length = o.l === undefined ? scores.find(([, s]) => s >= best * 0.8)[0] : Number(o.l);
        if (!(length >= 1) || length > data.length) throw new UsageError(`-l ${o.l} is not a key length`);
        const common = o.c === undefined ? 0x20 : /^[0-9a-fA-F]{2}$/.test(o.c) ? parseInt(o.c, 16) : [...o.c].length === 1 ? o.c.charCodeAt(0) : NaN;
        if (Number.isNaN(common)) throw new UsageError("-c takes one character or two hex digits, as in -c 20 for a space or -c 00");
        const key = new Uint8Array(length);
        for (let at = 0; at < length; at++) {
            const seen = new Uint32Array(256);
            for (let i = at; i < data.length; i += length) seen[data[i]]++;
            let top = 0;
            for (let b = 1; b < 256; b++) if (seen[b] > seen[top]) top = b;
            key[at] = top ^ common;
        }
        const plain = data.map((b, i) => b ^ key[i % length]);
        const readable = (bytes) => [...bytes].every((b) => b >= 32 && b < 127);
        const lines = [];
        if (o.l === undefined) {
            lines.push("Likely key lengths, by how often bytes repeat when the data is cut at that length:");
            for (const [len, s] of scores.slice().sort((p, q) => q[1] - p[1]).slice(0, 5)) lines.push(`  ${String(len).padStart(3)}   ${(s * 100).toFixed(1)}%`);
        }
        lines.push(`Key length ${length}. If the most common byte of the real data is 0x${hex(common, 2)}${common === 32 ? " (a space)" : ""}, the key is:`);
        lines.push(`  hex   ${[...key].map((b) => hex(b, 2)).join("")}` + (readable(key) ? `\n  text  ${show(key)}` : ""));
        if (o.o !== undefined) { fs.writeFile(c.path(o.o), plain); lines.push(`Wrote the result to ${o.o}.`); }
        else lines.push("The result starts with:", "  " + show(plain.subarray(0, 160)).replace(/[^\x20-\x7e]/g, "."));
        lines.push(`Not right? Try another length with -l N, or another common byte: -c 00 for binary data, -c 65 for the letter e. Save the result with -o FILE.`);
        c.out(lines.join("\n") + "\n");
        return 0;
    });

    const pager = async (c) => {
        const files = c.args.filter((arg) => arg === "-" || !arg.startsWith("-"));
        const parts = [];
        for (const file of files.length ? files : ["-"]) parts.push(await readArg(c, file));
        const data = concat(parts);
        const rows = host.rows ? host.rows() : 24;
        if (!c.io.out.tty || !host.text || looksBinary(data) || linesOf(data).length <= rows - 3) { c.out(data); return 0; }
        host.text(show(data), files.length ? files.join(" ") : "what was piped in");
        c.out(`${linesOf(data).length} lines. The whole text is in the viewer beside the terminal. Scroll it there, and search it with the Find command of your browser.\n`);
        return 0;
    };
    add("less", "text", "read a long text in the viewer beside the terminal: less FILE, or COMMAND | less", pager);
    add("more", "text", "read a long text in the viewer beside the terminal, as less does", pager);

    if (!registry || !chef) return;

    /* ------------------------------- familiar names for CyberChef operations */

    const { step, chefBytes, chefText, filesFrom, saveFiles } = chef;
    const has = (name) => registry.byName.has(name);
    const wrap = (name, needs, summary, run) => { if (needs.every(has)) sh.register(name, run, { summary, group: "wrappers" }); };
    const line = (text) => (text.endsWith("\n") || text === "" ? text : text + "\n");

    wrap("tesseract", ["Optical Character Recognition"], "read the text in a picture: tesseract IMAGE stdout", async (c) => {
        const names = c.args.filter((arg) => !arg.startsWith("-"));
        if (!names.length) throw new UsageError("usage: tesseract IMAGE stdout     tesseract IMAGE NAME writes NAME.txt");
        const text = line(await chefText(fs.readFile(c.path(names[0])), [step("Optical Character Recognition", ["--no-show-confidence"])]));
        if (names[1] === undefined || names[1] === "stdout" || names[1] === "-") c.out(text);
        else fs.writeFile(c.path(names[1] + ".txt"), enc(text));
        return 0;
    });

    wrap("zbarimg", ["Parse QR Code"], "read the QR code in a picture: zbarimg IMAGE", async (c) => {
        const raw = c.args.includes("--raw"), names = c.args.filter((arg) => !arg.startsWith("-"));
        if (!names.length) throw new UsageError("usage: zbarimg [--raw] IMAGE...");
        for (const name of names) c.out(line((raw ? "" : "QR-Code:") + await chefText(fs.readFile(c.path(name)), [step("Parse QR Code")])));
        return 0;
    });

    wrap("qrencode", ["Generate QR Code"], "make a QR code picture: qrencode -o FILE.png 'text'", async (c) => {
        const { o, rest } = getopt(c.args, "", "otsml", { output: "o", type: "t", size: "s", margin: "m", level: "l" });
        const type = (o.t || (o.o && /\.svg$/i.test(o.o) ? "SVG" : "PNG")).toUpperCase();
        if (type !== "PNG" && type !== "SVG") throw new UsageError("-t takes PNG or SVG");
        const level = { L: "Low", M: "Medium", Q: "Quartile", H: "High" }[(o.l || "L").toUpperCase()];
        if (!level) throw new UsageError("-l takes L, M, Q or H");
        const argv = ["--image-format", type, "--error-correction", level];
        if (o.s !== undefined) argv.push("--module-size-px", o.s);
        if (o.m !== undefined) argv.push("--margin-num-modules", o.m);
        const picture = await chefBytes(rest.length ? enc(rest.join(" ")) : await c.input(), [step("Generate QR Code", argv)]);
        if (o.o !== undefined && o.o !== "-") fs.writeFile(c.path(o.o), picture);
        else if (c.io.out.tty) throw new UsageError("say where the picture goes: qrencode -o FILE.png 'text'. Then look at it with: view FILE.png");
        else c.out(picture);
        return 0;
    });

    wrap("zlib-flate", ["Zlib Inflate", "Zlib Deflate"], "unpack or pack zlib data, as in git objects and PDF streams: zlib-flate -uncompress < FILE", async (c) => {
        const mode = c.args[0] || "";
        if (mode === "-uncompress") c.out(await chefBytes(await c.input(), [step("Zlib Inflate")]));
        else if (/^-compress(=\d)?$/.test(mode)) c.out(await chefBytes(await c.input(), [step("Zlib Deflate")]));
        else throw new UsageError("usage: zlib-flate -uncompress < FILE     zlib-flate -compress < FILE");
        return 0;
    });

    wrap("bzip2", ["Bzip2 Compress", "Bzip2 Decompress"], "pack a file as .bz2, or unpack one with -d", async (c) => {
        const { o, rest } = getopt(c.args, "dckzfqv123456789", "", { decompress: "d", stdout: "c", keep: "k" });
        const run = (data) => chefBytes(data, [step(o.d ? "Bzip2 Decompress" : "Bzip2 Compress")]);
        if (!rest.length) { c.out(await run(await c.input())); return 0; }
        for (const file of rest) {
            const path = c.path(file), out = await run(fs.readFile(path));
            if (o.c) { c.out(out); continue; }
            if (o.d && !/\.bz2$/.test(path)) throw new Failure(`${file}: the name does not end in .bz2. Use -c to print the result.`);
            fs.writeFile(o.d ? path.replace(/\.bz2$/, "") : path + ".bz2", out);
            if (!o.k) fs.remove(path);
        }
        return 0;
    });

    wrap("7z", ["Unzip", "Untar", "Gunzip", "Bzip2 Decompress"], "list or unpack a zip, tar, gz or bz2 archive: 7z l FILE, 7z x FILE -oFOLDER", async (c) => {
        const mode = c.args[0], words = c.args.slice(1);
        const name = words.find((arg) => !arg.startsWith("-"));
        if (!["l", "x", "e"].includes(mode) || name === undefined) throw new UsageError("usage: 7z l ARCHIVE     7z x ARCHIVE [-oFOLDER] [-pPASSWORD]");
        const folder = (words.find((arg) => /^-o./.test(arg)) || "-o.").slice(2), password = (words.find((arg) => /^-p/.test(arg)) || "").slice(2);
        let data = fs.readFile(c.path(name)), inner = VFS.split(c.path(name))[1], files = null;
        for (let depth = 0; depth < 4 && !files; depth++) {
            if (data[0] === 0x50 && data[1] === 0x4b) files = await filesFrom(data, [step("Unzip", password ? ["--password", password] : [])]);
            else if (show(data.subarray(257, 262)) === "ustar") files = await filesFrom(data, [step("Untar")]);
            else if (data[0] === 0x1f && data[1] === 0x8b) { data = await chefBytes(data, [step("Gunzip")]); inner = inner.replace(/\.t?gz$/i, (ext) => (/tgz/i.test(ext) ? ".tar" : "")); }
            else if (show(data.subarray(0, 3)) === "BZh") { data = await chefBytes(data, [step("Bzip2 Decompress")]); inner = inner.replace(/\.bz2$/i, ""); }
            else if (depth === 0) throw new Failure(`${name} is not a zip, tar, gz or bz2 archive. Ask what it is with: file ${name}`);
            else files = [new File([data], inner || "data")];
        }
        if (!files) files = [new File([data], inner || "data")];
        if (mode === "l") {
            c.out(`Listing archive: ${name}\n\n      Size  Name\n----------  ------------------------\n` + files.map((file) => `${String(file.size).padStart(10)}  ${file.name}`).join("\n") + `\n----------  ------------------------\n${String(files.reduce((sum, file) => sum + file.size, 0)).padStart(10)}  ${files.length} file${files.length === 1 ? "" : "s"}\n`);
            return 0;
        }
        await saveFiles(c, files, folder, true);
        c.out(`Everything is Ok\n\nFiles: ${files.length}\nSize:  ${humanSize(files.reduce((sum, file) => sum + file.size, 0))}\nFolder: ${folder}\n`);
        return 0;
    });

    wrap("shasum", ["SHA1", "SHA2"], "SHA checksums of files: shasum -a 256 FILE", async (c) => {
        const { o, rest } = getopt(c.args, "bt", "a", { algorithm: "a" });
        const kind = o.a === undefined ? "1" : o.a;
        const steps = kind === "1" ? [step("SHA1")] : ["224", "256", "384", "512"].includes(kind) ? [step("SHA2", ["--size", kind])] : kind === "512224" || kind === "512256" ? [step("SHA2", ["--size", "512/" + kind.slice(3)])] : null;
        if (!steps) throw new UsageError("-a takes 1, 224, 256, 384, 512, 512224 or 512256");
        for (const file of rest.length ? rest : ["-"]) c.out((await chefText(await readArg(c, file), steps)).trim() + "  " + file + "\n");
        return 0;
    });

    wrap("ndisasm", ["Disassemble x86"], "turn x86 machine code into assembly: ndisasm -b 64 FILE", async (c) => {
        const { o, rest } = getopt(c.args, "", "boes", {});
        const bits = o.b === undefined ? "16" : o.b;
        if (!["16", "32", "64"].includes(bits)) throw new UsageError("-b takes 16, 32 or 64");
        let data = await readArg(c, rest[0]);
        if (o.e !== undefined) data = data.subarray(Number(o.e) || 0);
        const digits = [...data].map((b) => hex(b, 2)).join("");
        c.out(line(await chefText(enc(digits), [step("Disassemble x86", ["--bit-mode", bits].concat(o.o === undefined ? [] : ["--offset-ip", String(o.o).replace(/^0x/i, "").replace(/h$/i, "")]))])));
        return 0;
    });

    wrap("readelf", ["ELF Info"], "show the headers, sections and symbols of a Linux program file: readelf -a FILE", async (c) => {
        const names = c.args.filter((arg) => !arg.startsWith("-"));
        if (!names.length) throw new UsageError("usage: readelf -a FILE");
        for (const name of names) c.out(line(await chefText(fs.readFile(c.path(name)), [step("ELF Info")])));
        return 0;
    });

    wrap("base58", ["To Base58", "From Base58"], "Base58 encode, or decode with -d", async (c) => {
        const { o, rest } = getopt(c.args, "d", "", { decode: "d" });
        const data = await readArg(c, rest[0]);
        if (o.d) c.out(await chefBytes(data, [step("From Base58")]));
        else c.out(line(await chefText(data, [step("To Base58")])));
        return 0;
    });

    wrap("zgrep", ["Gunzip"], "search inside .gz files: zgrep PATTERN FILE.gz", async (c) => {
        const options = [], args = c.args.slice();
        let pattern;
        while (args.length && args[0].startsWith("-") && args[0] !== "-") {
            const word = args.shift();
            if (word === "-e") { pattern = args.shift(); continue; }
            options.push(word);
            if (/^-[mABC]$/.test(word)) options.push(args.shift());
        }
        if (pattern === undefined) pattern = args.shift();
        if (pattern === undefined) throw new UsageError("usage: zgrep [grep options] PATTERN FILE.gz...");
        let status = 1;
        for (const file of args.length ? args : ["-"]) {
            let data = await readArg(c, file);
            if (data[0] === 0x1f && data[1] === 0x8b) data = await chefBytes(data, [step("Gunzip")]);
            const found = new Sink(false);
            const code = await sh.invoke(["grep", ...options, "-e", pattern], { stdin: new Stream(data), out: found, err: c.io.err });
            const text = show(found.bytes());
            if (text !== "") c.out(args.length > 1 ? text.replace(/^(?=.)/gm, file + ":") : text);
            if (code === 0) status = 0; else if (code > 1) status = code;
        }
        return status;
    });
}
