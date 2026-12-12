/*
 * CTF Terminal: awk.
 * SPDX-License-Identifier: GPL-2.0-or-later
 *
 * A full awk: the language of POSIX awk with the usual gawk additions
 * (gensub, strftime, systime, mktime, strtonum, the bit functions, asort,
 * asorti, IGNORECASE, RT, **, nextfile, BEGINFILE, ENDFILE, switch).
 * The program is parsed to a tree (awk-parse.js) and the tree is turned into
 * JavaScript functions that call each other, without eval. Parts that may
 * have to wait (getline, system, close, a call of a function of the program,
 * loops) are async functions, the rest is plain, so simple programs stay
 * fast. Text is handled as byte strings, as everywhere in this terminal.
 */
import { awkRegex, RegexError } from "./awk-regex.js";
import { parseAwk, unescapeAwk, AwkSyntaxError } from "./awk-parse.js";
import { sprintf, numberText, FormatError } from "./awk-format.js";
import { bin, unbin, lit, dec } from "./bytes.js";
import { Stream, Sink } from "./shell.js";

class AwkError extends Error {}
/** exit, next or nextfile inside a function: it has to leave the function and the rule. */
class Unwind { constructor(signal) { this.signal = signal; } }

const BREAK = 1, CONTINUE = 2, NEXT = 3, EXIT = 4, RETURN = 5, NEXTFILE = 6;
const NEED = Symbol("more input is needed");

/** Text from input: it counts as a number when it looks like one. k: 0 not looked at yet, 1 a number, 2 text. */
class Sn { constructor(s) { this.s = s; this.k = 0; this.n = 0; } }
const EMPTY = new Sn("");
EMPTY.k = 2;

const NUM_PREFIX = /^[ \t\n\r\f\v]*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/;
const NUM_WHOLE = /^[ \t\n\r\f\v]*[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?[ \t\n\r\f\v]*$/;
const INF_NAN = /^[ \t\n\r\f\v]*([-+])(inf|nan)/i;

/** The number a text starts with, as awk reads it: decimal only, 0 when there is none. */
function strToNum(s) {
    if (s === "") return 0;
    const m = NUM_PREFIX.exec(s);
    if (m) return Number(m[1]);
    const w = INF_NAN.exec(s);
    if (w) return w[2].toLowerCase() === "nan" ? NaN : w[1] === "-" ? -Infinity : Infinity;
    return 0;
}

function classify(v) {
    if (NUM_WHOLE.test(v.s)) { v.k = 1; v.n = Number(v.s); } else { v.k = 2; v.n = strToNum(v.s); }
    return v.k;
}

const mark = (fn) => { fn.a = true; return fn; };

/*
 * The random numbers of gawk, so that rand() gives the same numbers here for the same seed: the additive
 * generator of BSD random() with 63 words of state, behind a shuffle buffer of 512 numbers, seeded with 1.
 */
class Random {
    constructor() { this.state = new Int32Array(63); this.buffer = new Int32Array(512); this.seed(1); }
    seed(x) {
        const st = this.state;
        st[0] = x | 0;
        for (let i = 1; i < 63; i++) {
            let v = st[i - 1];
            if (v === 0) v = 123459876;
            const hi = Math.trunc(v / 127773), lo = v % 127773;
            v = 16807 * lo - 2836 * hi;
            if (v < 0) v += 0x7fffffff;
            st[i] = v;
        }
        this.f = 1;
        this.r = 0;
        this.fresh = true;
        for (let i = 0; i < 630; i++) this.next();
    }
    plain() {
        const st = this.state;
        st[this.f] = (st[this.f] + st[this.r]) | 0;
        const out = (st[this.f] >>> 1) & 0x7fffffff;
        if (++this.f >= 63) { this.f = 0; ++this.r; } else if (++this.r >= 63) this.r = 0;
        return out;
    }
    next() {
        if (this.fresh) {
            for (let k = 0; k < 512; k++) this.buffer[k] = this.plain();
            this.last = this.plain();
            this.fresh = false;
        }
        const r = this.plain();
        const k = this.last & 511;
        this.last = this.buffer[k];
        this.buffer[k] = r;
        return this.last;
    }
    /** 0 <= n < 1, from two draws, as gawk does it. */
    real() {
        for (;;) {
            const d1 = this.next(), d2 = this.next();
            const v = 0.5 + ((d1 / 2147483648 + d2) / 2147483648) - 0.5;
            if (v !== 1) return v;
        }
    }
}

const asciiLower = (s) => s.replace(/[A-Z]+/g, (m) => m.toLowerCase());
const asciiUpper = (s) => s.replace(/[a-z]+/g, (m) => m.toUpperCase());
const isBlank = (c) => c === 32 || c === 9 || c === 10;

/** Fields the default way: runs of spaces, tabs and newlines separate. seps, when given, gets every run: the one before the first field, those between fields, the one after the last. */
function splitBlank(s, seps) {
    const out = [];
    const n = s.length;
    let i = 0;
    for (;;) {
        const start = i;
        while (i < n && isBlank(s.charCodeAt(i))) i++;
        if (seps) seps.push(s.slice(start, i));
        if (i >= n) break;
        let j = i + 1;
        while (j < n && !isBlank(s.charCodeAt(j))) j++;
        out.push(s.slice(i, j));
        i = j;
    }
    return out;
}

/** Fields between matches of a pattern. A match of no characters separates nothing. */
function splitRegex(s, re, seps) {
    if (s === "") return [];
    const out = [];
    const n = s.length;
    let pos = 0, from = 0;
    while (from <= n && re.find(s, from)) {
        if (re.to === re.from) { from = re.from + 1; continue; }
        out.push(s.slice(pos, re.from));
        if (seps) seps.push(s.slice(re.from, re.to));
        pos = from = re.to;
    }
    out.push(s.slice(pos));
    return out;
}

function splitChar(s, ch, seps) {
    if (s === "") return [];
    const out = s.split(ch);
    if (seps) for (let i = 1; i < out.length; i++) seps.push(ch);
    return out;
}

/* ------------------------------------------------------- the interpreter */

function createAwk(c, program, helpers) {
    const sh = c.sh;
    const text = (s) => dec(unbin(s));

    /* ---- variables: every global has a place in G ---- */
    const G = [];
    const slots = new Map();
    const slot = (name) => {
        let i = slots.get(name);
        if (i === undefined) { i = G.length; G.push(undefined); slots.set(name, i); }
        return i;
    };
    const S_NR = slot("NR"), S_FNR = slot("FNR"), S_FS = slot("FS"), S_OFS = slot("OFS"), S_ORS = slot("ORS"), S_RS = slot("RS"),
        S_SUBSEP = slot("SUBSEP"), S_CONVFMT = slot("CONVFMT"), S_OFMT = slot("OFMT"), S_RSTART = slot("RSTART"), S_RLENGTH = slot("RLENGTH"),
        S_FILENAME = slot("FILENAME"), S_ENVIRON = slot("ENVIRON"), S_ARGC = slot("ARGC"), S_ARGV = slot("ARGV"),
        S_IGNORECASE = slot("IGNORECASE"), S_RT = slot("RT"), S_PROCINFO = slot("PROCINFO"), S_ERRNO = slot("ERRNO");
    G[S_NR] = 0; G[S_FNR] = 0; G[S_FS] = " "; G[S_OFS] = " "; G[S_ORS] = "\n"; G[S_RS] = "\n"; G[S_SUBSEP] = "\x1c";
    G[S_CONVFMT] = "%.6g"; G[S_OFMT] = "%.6g"; G[S_RSTART] = 0; G[S_RLENGTH] = -1; G[S_FILENAME] = ""; G[S_IGNORECASE] = 0;
    G[S_RT] = ""; G[S_ERRNO] = ""; G[S_PROCINFO] = new Map();

    /* ---- values ---- */
    const scalarError = () => new AwkError("an array is used where a plain value is needed");
    const num = (v) => {
        if (typeof v === "number") return v;
        if (typeof v === "string") return strToNum(v);
        if (v === undefined) return 0;
        if (v instanceof Sn) { if (v.k === 0) classify(v); return v.n; }
        throw scalarError();
    };
    const str = (v) => {
        if (typeof v === "string") return v;
        if (typeof v === "number") {
            if (Number.isInteger(v)) return v < 9007199254740992 && v > -9007199254740992 ? "" + v : BigInt(v).toString();
            return numberText(v, str(G[S_CONVFMT]), VALUES);
        }
        if (v === undefined) return "";
        if (v instanceof Sn) return v.s;
        throw scalarError();
    };
    /** A value as print shows it: numbers that are not whole go by OFMT. */
    const outStr = (v) => (typeof v === "number" && !Number.isInteger(v) ? numberText(v, str(G[S_OFMT]), VALUES) : str(v));
    const bool = (v) => {
        if (typeof v === "number") return v !== 0;
        if (typeof v === "string") return v !== "";
        if (v === undefined) return false;
        if (v instanceof Sn) { if (v.k === 0) classify(v); return v.k === 1 ? v.n !== 0 : v.s !== ""; }
        throw scalarError();
    };
    /** True for a value that is compared as a number: a number, an unset variable, input that looks like a number. */
    const numeric = (v) => typeof v === "number" || v === undefined || (v instanceof Sn && (v.k === 0 ? classify(v) : v.k) === 1);
    const isString = (v) => typeof v === "string" || (v instanceof Sn && (v.k === 0 ? classify(v) : v.k) === 2);
    const VALUES = { num, str, isString };
    const checkValue = (v) => { if (v instanceof Map) throw scalarError(); return v; };
    const CMP = {
        "<": (a, b) => ((typeof a === "number" && typeof b === "number" ? a < b : numeric(a) && numeric(b) ? num(a) < num(b) : str(a) < str(b)) ? 1 : 0),
        "<=": (a, b) => ((typeof a === "number" && typeof b === "number" ? a <= b : numeric(a) && numeric(b) ? num(a) <= num(b) : str(a) <= str(b)) ? 1 : 0),
        "==": (a, b) => ((typeof a === "number" && typeof b === "number" ? a === b : numeric(a) && numeric(b) ? num(a) === num(b) : str(a) === str(b)) ? 1 : 0),
        "!=": (a, b) => ((typeof a === "number" && typeof b === "number" ? a !== b : numeric(a) && numeric(b) ? num(a) !== num(b) : str(a) !== str(b)) ? 1 : 0),
        ">": (a, b) => ((typeof a === "number" && typeof b === "number" ? a > b : numeric(a) && numeric(b) ? num(a) > num(b) : str(a) > str(b)) ? 1 : 0),
        ">=": (a, b) => ((typeof a === "number" && typeof b === "number" ? a >= b : numeric(a) && numeric(b) ? num(a) >= num(b) : str(a) >= str(b)) ? 1 : 0),
    };
    const ARITH = {
        "+": (a, b) => a + b,
        "-": (a, b) => a - b,
        "*": (a, b) => a * b,
        "/": (a, b) => { if (b === 0) throw new AwkError("division by zero"); return a / b; },
        "%": (a, b) => { if (b === 0) throw new AwkError("division by zero in %"); return a % b; },
        "^": (a, b) => Math.pow(a, b),
    };
    const icase = () => { const v = G[S_IGNORECASE]; return v !== 0 && v !== undefined && bool(v); };
    const regexFor = (src) => awkRegex(src, icase());
    /** A pattern written in the program: compiled once for each setting of IGNORECASE. */
    const staticRegex = (src) => {
        let plain, folded = null;
        try { plain = awkRegex(src, false); } catch (e) { if (e instanceof RegexError) throw new AwkSyntaxError(e.message); throw e; }
        return () => (icase() ? folded || (folded = awkRegex(src, true)) : plain);
    };

    /* ---- the record and its fields ---- */
    let rec0 = EMPTY, fields = [undefined], nf = 0, splitDone = true, dirty = false, rebuildOFS = " ", recFS = " ", recPara = false;
    const setRecord = (s) => {
        rec0 = new Sn(s);
        splitDone = false;
        dirty = false;
        recFS = str(G[S_FS]);
        recPara = str(G[S_RS]) === "";
    };
    const splitFields = (s, fs, para, seps) => {
        if (fs === " ") return splitBlank(s, seps);
        if (fs === "") { const out = s.split(""); if (seps) for (let i = 1; i < out.length; i++) seps.push(""); return out; }
        if (fs.length === 1) {
            if (para && fs !== "\n") return splitRegex(s, awkRegex(fs === "\\" ? "[\\\\\n]" : "[" + (fs === "^" ? "\\^" : fs === "]" ? "\\]" : fs) + "\n]", false), seps);
            return splitChar(s, fs, seps);
        }
        return splitRegex(s, regexFor(para ? "(" + fs + ")|\n" : fs), seps);
    };
    const ensureSplit = () => {
        splitDone = true;
        const list = splitFields(rec0.s, recFS, recPara, null);
        nf = list.length;
        fields = new Array(nf + 1);
        for (let i = 0; i < nf; i++) fields[i + 1] = new Sn(list[i]);
    };
    const rebuild = () => {
        let s = nf > 0 ? str(fields[1]) : "";
        for (let i = 2; i <= nf; i++) s += rebuildOFS + str(fields[i]);
        rec0 = new Sn(s);
        dirty = false;
    };
    const recordText = () => { if (dirty) rebuild(); return rec0.s; };
    const getField = (i) => {
        if (!(i >= 0)) throw new AwkError(`there is no field ${i}`);
        i = Math.trunc(i);
        if (i === 0) { if (dirty) rebuild(); return rec0; }
        if (!splitDone) ensureSplit();
        return i <= nf ? fields[i] : EMPTY;
    };
    const setField = (i, v) => {
        if (!(i >= 0)) throw new AwkError(`there is no field ${i}`);
        i = Math.trunc(i);
        if (i === 0) { setRecord(str(v)); return; }
        if (!splitDone) ensureSplit();
        if (i > nf) { for (let k = nf + 1; k < i; k++) fields[k] = EMPTY; nf = i; }
        fields[i] = v === undefined ? EMPTY : v;
        dirty = true;
        rebuildOFS = str(G[S_OFS]);
    };
    const setNF = (v) => {
        const n = Math.trunc(num(v));
        if (!(n >= 0)) throw new AwkError("NF cannot be below zero");
        if (!splitDone) ensureSplit();
        for (let k = nf + 1; k <= n; k++) fields[k] = EMPTY;
        nf = n;
        fields.length = n + 1;
        dirty = true;
        rebuildOFS = str(G[S_OFS]);
    };

    /* ---- output ---- */
    const outBuf = [];
    let outSize = 0;
    const flushOut = () => {
        if (!outBuf.length) return;
        c.out(unbin(outBuf.join("")));
        outBuf.length = 0;
        outSize = 0;
    };
    const emitOut = (s) => { outBuf.push(s); outSize += s.length; if (outSize > 65536) flushOut(); };
    const outFiles = new Map(), outPipes = new Map(), inFiles = new Map(), inCmds = new Map();
    const flushFile = (f) => {
        if (!f.chunks.length) return;
        try { c.fs.writeFile(f.path, unbin(f.chunks.join("")), { append: true }); }
        catch (e) { throw new AwkError(`cannot write to ${f.name}: ${lit(String(e.message))}`); }
        f.chunks.length = 0;
        f.size = 0;
    };
    const flushAll = () => { flushOut(); for (const f of outFiles.values()) flushFile(f); };
    const writeTo = (kind, name, s) => {
        if (kind === "|") {
            let p = outPipes.get(name);
            if (!p) { p = { chunks: [] }; outPipes.set(name, p); }
            p.chunks.push(s);
            return;
        }
        if (name === "/dev/stdout" || name === "-") { emitOut(s); return; }
        if (name === "/dev/stderr" || name === "/dev/tty") { flushOut(); c.err(unbin(s)); return; }
        if (name === "/dev/null") return;
        let f = outFiles.get(name);
        if (!f) {
            if (name === "") throw new AwkError("the file name after > is empty");
            const path = c.path(text(name));
            try {
                if (c.fs.isDir(path)) throw new Error("it is a folder");
                if (kind === ">" || !c.fs.exists(path)) c.fs.writeFile(path, new Uint8Array(0));
            } catch (e) { throw new AwkError(`cannot write to ${name}: ${lit(String(e.message))}`); }
            f = { path, name, chunks: [], size: 0 };
            outFiles.set(name, f);
        }
        f.chunks.push(s);
        f.size += s.length;
        if (f.size > 262144) flushFile(f);
    };
    /** Run a command line of the terminal. Its output goes to the screen, or is returned when capture is set. */
    const runShell = async (command, input, capture) => {
        flushAll();
        const sink = capture ? new Sink(false) : null;
        const io = { stdin: new Stream(input || new Uint8Array(0), false), out: sink || c.io.out, err: c.io.err };
        const status = await sh.runScript(text(command), [], io);
        return capture ? { status, data: bin(sink.bytes()) } : { status, data: "" };
    };
    const closeStream = async (name) => {
        let found = false, status = 0;
        const f = outFiles.get(name);
        if (f) { flushFile(f); outFiles.delete(name); found = true; }
        const p = outPipes.get(name);
        if (p) { outPipes.delete(name); status = (await runShell(name, unbin(p.chunks.join("")), false)).status; found = true; }
        if (inFiles.delete(name)) found = true;
        const cmd = inCmds.get(name);
        if (cmd) { inCmds.delete(name); status = cmd.status; found = true; }
        return found ? status : -1;
    };

    /* ---- input ---- */
    class Reader {
        constructor(data, more) { this.buf = data; this.pos = 0; this.more = more || null; this.eof = !more; }
    }
    /** The next record of a reader by RS: a text, null at the end, or NEED when more has to be read first. */
    const nextRecord = (r) => {
        const rs = str(G[S_RS]);
        const buf = r.buf, n = buf.length;
        if (rs.length === 1) {
            if (r.pos >= n) return r.eof ? null : NEED;
            const at = buf.indexOf(rs, r.pos);
            if (at < 0) {
                if (!r.eof) return NEED;
                const rec = buf.slice(r.pos);
                r.pos = n;
                G[S_RT] = "";
                return rec;
            }
            const rec = buf.slice(r.pos, at);
            r.pos = at + 1;
            G[S_RT] = rs;
            return rec;
        }
        if (rs === "") {
            let p = r.pos;
            while (p < n && buf[p] === "\n") p++;
            r.pos = p;
            if (p >= n) return r.eof ? null : NEED;
            const at = buf.indexOf("\n\n", p);
            if (at < 0) {
                if (!r.eof) return NEED;
                let rec = buf.slice(p);
                G[S_RT] = "";
                if (rec.endsWith("\n")) { rec = rec.slice(0, -1); G[S_RT] = "\n"; }
                r.pos = n;
                return rec;
            }
            let e = at + 2;
            while (e < n && buf[e] === "\n") e++;
            if (e >= n && !r.eof) return NEED;
            G[S_RT] = buf.slice(at, e);
            r.pos = e;
            return buf.slice(p, at);
        }
        if (r.pos >= n) return r.eof ? null : NEED;
        const re = regexFor(rs);
        let from = r.pos;
        while (from <= n && re.find(buf, from)) {
            if (re.to === re.from) { from = re.from + 1; continue; }
            if (re.to >= n && !r.eof) return NEED;
            const rec = buf.slice(r.pos, re.from);
            G[S_RT] = buf.slice(re.from, re.to);
            r.pos = re.to;
            return rec;
        }
        if (!r.eof) return NEED;
        const rec = buf.slice(r.pos);
        r.pos = n;
        G[S_RT] = "";
        return rec;
    };
    const readRecord = async (r) => {
        let rec = nextRecord(r);
        while (rec === NEED) {
            if (!(await r.more())) r.eof = true;
            rec = nextRecord(r);
        }
        return rec;
    };
    let stdinReader = null;
    const openStdin = async () => {
        if (stdinReader) return stdinReader;
        if (c.io.stdin.tty && sh.host.readLine) {
            const r = new Reader("", null);
            r.eof = false;
            r.more = async () => {
                flushAll();
                const line = await sh.host.readLine("");
                if (line === null) return false;
                r.buf = r.buf.slice(r.pos) + lit(line) + "\n";
                r.pos = 0;
                return true;
            };
            stdinReader = r;
        } else stdinReader = new Reader(bin(await c.input()), null);
        return stdinReader;
    };
    const openFile = async (name) => {
        if (name === "-" || name === "/dev/stdin") return openStdin();
        try { return new Reader(bin(c.fs.readFile(c.path(text(name)))), null); }
        catch (e) { G[S_ERRNO] = lit(String(e.message)); return null; }
    };

    /* the main input: the files named on the command line, or standard input */
    let mainReader = null, argIndex = 1, sawFile = false, mainDone = false, exitCode = 0;
    let beginFileRules = [], endFileRules = [];
    const assignOperand = (name, value) => {
        const v = new Sn(unescapeAwk(value));
        if (name === "NF") { setNF(v); return; }
        if (program.functions.has(name)) throw new AwkError(`${name} is a function of the program, so it cannot be set`);
        const i = slot(name);
        if (G[i] instanceof Map) throw new AwkError(`${name} is an array, so NAME=VALUE cannot set it`);
        G[i] = v;
    };
    const openNextMain = async () => {
        const argv = G[S_ARGV];
        while (argv instanceof Map && argIndex < num(G[S_ARGC])) {
            const raw = argv.get(String(argIndex++));
            const arg = raw === undefined ? "" : str(raw);
            if (arg === "") continue;
            const m = /^([A-Za-z_][A-Za-z0-9_]*)=([^]*)$/.exec(arg);
            if (m) { assignOperand(m[1], m[2]); continue; }
            sawFile = true;
            if (arg !== "-" && c.fs.isDir(c.path(text(arg)))) {
                flushOut();
                c.err(unbin(`awk: ${arg} is a folder: skipped\n`));
                continue;
            }
            const reader = await openFile(arg);
            if (!reader) throw new AwkError(`cannot open the file ${arg}: ${str(G[S_ERRNO])}`);
            G[S_FILENAME] = arg;
            G[S_FNR] = 0;
            mainReader = reader;
            if (beginFileRules.length) await runRules(beginFileRules, "BEGINFILE");
            return true;
        }
        if (!sawFile) {
            sawFile = true;
            mainReader = await openStdin();
            G[S_FILENAME] = "-";
            G[S_FNR] = 0;
            if (beginFileRules.length) await runRules(beginFileRules, "BEGINFILE");
            return true;
        }
        mainDone = true;
        return false;
    };
    const nextMainRecord = async () => {
        for (;;) {
            if (mainDone) return null;
            if (!mainReader && !(await openNextMain())) return null;
            const rec = await readRecord(mainReader);
            if (rec !== null) {
                G[S_NR] = num(G[S_NR]) + 1;
                G[S_FNR] = num(G[S_FNR]) + 1;
                return rec;
            }
            mainReader = null;
            if (endFileRules.length) await runRules(endFileRules, "ENDFILE");
        }
    };

    /* ---- pauses, so that Ctrl+C and the screen get their turn ---- */
    let ticks = 0, lastPause = Date.now(), depth = 0;
    const breathe = async () => {
        ticks = 0;
        if (Date.now() - lastPause < 40) return;
        flushOut();
        sh.check();
        await new Promise((resolve) => setTimeout(resolve, 0));
        sh.check();
        lastPause = Date.now();
    };

    /* ---- the compiler: a tree node becomes a function of the frame of the running function ---- */
    const lift1 = (f, a) => (a.a ? mark(async (fr) => f(await a(fr))) : (fr) => f(a(fr)));
    const lift2 = (f, a, b) => (a.a || b.a
        ? mark(async (fr) => { const x = await a(fr); return f(x, await b(fr)); })
        : (fr) => f(a(fr), b(fr)));
    const liftN = (f, A) => {
        const n = A.length;
        if (A.some((a) => a.a)) return mark(async (fr) => { const v = new Array(n); for (let i = 0; i < n; i++) v[i] = await A[i](fr); return f(v); });
        if (n === 1) { const a0 = A[0]; return (fr) => f([a0(fr)]); }
        if (n === 2) { const a0 = A[0], a1 = A[1]; return (fr) => { const x = a0(fr); return f([x, a1(fr)]); }; }
        return (fr) => { const v = new Array(n); for (let i = 0; i < n; i++) v[i] = A[i](fr); return f(v); };
    };

    const isLocal = (name, scope) => scope !== null && scope.has(name);
    /** The array a name stands for; an unset name becomes an array, also in the function that passed it on. */
    const arrayOf = (name, scope) => {
        if (isLocal(name, scope)) {
            const i = scope.get(name);
            return (fr) => {
                const v = fr[i];
                if (v instanceof Map) return v;
                if (v !== undefined) throw new AwkError(`${name} holds a plain value and is used as an array`);
                const m = new Map();
                fr[i] = m;
                for (let l = fr.links ? fr.links[i] : null; l; l = l.next) if (l.store[l.idx] === undefined) l.store[l.idx] = m;
                return m;
            };
        }
        if (program.functions.has(name)) throw new AwkSyntaxError(`function ${name} is used as an array`);
        if (name === "NF") throw new AwkSyntaxError("NF is used as an array");
        const i = slot(name);
        return () => {
            const v = G[i];
            if (v instanceof Map) return v;
            if (v !== undefined) throw new AwkError(`${name} holds a plain value and is used as an array`);
            return (G[i] = new Map());
        };
    };
    /** The text of a subscript: several parts are joined by SUBSEP. */
    const subscript = (subs, scope) => {
        const K = subs.map((s) => E(s, scope));
        if (K.length === 1) return lift1(str, K[0]);
        return liftN((v) => { const sep = str(G[S_SUBSEP]); let s = str(v[0]); for (let i = 1; i < v.length; i++) s += sep + str(v[i]); return s; }, K);
    };
    const readVar = (name, scope) => {
        if (isLocal(name, scope)) { const i = scope.get(name); return (fr) => fr[i]; }
        if (name === "NF") return () => { if (!splitDone) ensureSplit(); return nf; };
        if (program.functions.has(name)) throw new AwkSyntaxError(`function ${name} is used as a variable`);
        const i = slot(name);
        return () => G[i];
    };
    /** Something that can be assigned to: key works out the subscript or field number, get and set use it. */
    const lvalue = (node, scope) => {
        if (node.t === "var") {
            const name = node.name;
            if (isLocal(name, scope)) {
                const i = scope.get(name);
                return { key: null, get: (fr) => fr[i], set: (fr, k, v) => { if (fr[i] instanceof Map) throw new AwkError(`${name} is an array and cannot take a plain value`); fr[i] = v; } };
            }
            if (name === "NF") return { key: null, get: () => { if (!splitDone) ensureSplit(); return nf; }, set: (fr, k, v) => setNF(v) };
            if (program.functions.has(name)) throw new AwkSyntaxError(`function ${name} is used as a variable`);
            const i = slot(name);
            return { key: null, get: () => G[i], set: (fr, k, v) => { if (G[i] instanceof Map) throw new AwkError(`${name} is an array and cannot take a plain value`); G[i] = v; } };
        }
        if (node.t === "index") {
            const arr = arrayOf(node.name, scope);
            return {
                key: subscript(node.subs, scope),
                get: (fr, k) => { const m = arr(fr); const v = m.get(k); if (v === undefined && !m.has(k)) m.set(k, undefined); return v; },
                set: (fr, k, v) => { arr(fr).set(k, v); },
            };
        }
        if (node.t === "field") return { key: lift1(num, E(node.e, scope)), get: (fr, k) => getField(k), set: (fr, k, v) => setField(k, v) };
        throw new AwkSyntaxError("a variable, an array element or a field is needed here");
    };
    const FIELD0 = { key: null, get: () => getField(0), set: (fr, k, v) => setField(0, v) };
    /** A pattern argument of match, split, sub, gsub and gensub: /re/ as written, or the text of any other value. */
    const regexArg = (node, scope) => {
        if (node.t === "regex") { const re = staticRegex(node.src); return () => re(); }
        if (node.t === "str") { const src = node.v; let plain = null, folded = null; return () => (icase() ? folded || (folded = awkRegex(src, true)) : plain || (plain = awkRegex(src, false))); }
        return lift1((v) => regexFor(str(v)), E(node, scope));
    };
    const arrayArg = (node, scope, what) => {
        if (!node || node.t !== "var") throw new AwkSyntaxError(`${what} needs the name of an array`);
        return arrayOf(node.name, scope);
    };

    /* sub, gsub: & is the matched text, \& a plain &; other backslashes stay as they are */
    const replCache = new Map();
    const AMP = { amp: true };
    const replacement = (r) => {
        let parts = replCache.get(r);
        if (parts) return parts;
        parts = [];
        let cur = "";
        for (let i = 0; i < r.length; i++) {
            const ch = r[i];
            if (ch === "\\") {
                /* the rules of gawk: \\\& gives \&, four backslashes give two, \\& a backslash and the match, \& a plain & */
                if (r.startsWith("\\\\\\&", i) || r.startsWith("\\\\\\\\", i)) { cur += "\\" + r[i + 3]; i += 3; continue; }
                if (r.startsWith("\\\\&", i)) { parts.push(cur + "\\"); cur = ""; parts.push(AMP); i += 2; continue; }
                if (r[i + 1] === "&") { cur += "&"; i++; continue; }
                cur += ch;
                continue;
            }
            if (ch === "&") { if (cur) parts.push(cur); cur = ""; parts.push(AMP); continue; }
            cur += ch;
        }
        if (cur || !parts.length) parts.push(cur);
        if (replCache.size > 200) replCache.clear();
        replCache.set(r, parts);
        return parts;
    };
    let subText = "";
    const substitute = (re, r, s, global) => {
        const parts = replacement(r);
        const constant = parts.length === 1 && parts[0] !== AMP ? parts[0] : null;
        const n = s.length;
        let out = "", pos = 0, from = 0, count = 0, lastEnd = -1;
        while (from <= n && re.find(s, from)) {
            const ms = re.from, me = re.to;
            if (me === ms && ms === lastEnd) { from = ms + 1; continue; }
            let piece = constant;
            if (piece === null) { piece = ""; const matched = s.slice(ms, me); for (const p of parts) piece += p === AMP ? matched : p; }
            out += s.slice(pos, ms) + piece;
            count++;
            if (me === ms) { pos = ms; from = ms + 1; } else { pos = from = lastEnd = me; }
            if (!global) break;
        }
        subText = count ? out + s.slice(pos) : s;
        return count;
    };
    /* gensub: \0 or & the matched text, \1 to \9 a group, \& a plain &, \\ a backslash */
    const gensub = (re, r, how, s) => {
        const h = typeof how === "number" || (how instanceof Sn && numeric(how)) ? num(how) : str(how);
        const global = typeof h === "string" && /^[gG]/.test(h);
        let which = global ? 0 : typeof h === "number" ? Math.trunc(h) : strToNum(h) || 1;
        if (!global && which < 1) which = 1;
        const n = s.length;
        let out = "", pos = 0, from = 0, seen = 0, lastEnd = -1;
        while (from <= n && re.find(s, from)) {
            const ms = re.from, me = re.to;
            if (me === ms && ms === lastEnd) { from = ms + 1; continue; }
            seen++;
            if (global || seen === which) {
                const m = re.captures(s, ms, me);
                let piece = "";
                for (let i = 0; i < r.length; i++) {
                    const ch = r[i];
                    if (ch === "&") piece += m[0];
                    else if (ch === "\\" && i + 1 < r.length) {
                        const e = r[++i];
                        if (e >= "0" && e <= "9") piece += m[Number(e)] === undefined ? "" : m[Number(e)];
                        else piece += e;
                    } else piece += ch;
                }
                out += s.slice(pos, ms) + piece;
                pos = me;
                if (!global) { if (me === ms) { /* the text after an empty match stays */ } break; }
            }
            if (me === ms) from = ms + 1; else from = lastEnd = me;
        }
        return out + s.slice(pos);
    };

    const random = new Random();
    let seed = 1;
    const bits = (v, name) => {
        const n = num(v);
        if (n < 0) throw new AwkError(`${name}: negative numbers are not allowed`);
        return BigInt.asUintN(53, BigInt(Math.trunc(n)));
    };
    /* The order of asort and of a sorted for (k in a): numbers before text, each kind ascending. */
    const byType = (a, b) => {
        const na = numeric(a), nb = numeric(b);
        if (na && nb) { const x = num(a), y = num(b); return x < y ? -1 : x > y ? 1 : 0; }
        if (na !== nb) return na ? -1 : 1;
        const x = str(a), y = str(b);
        return x < y ? -1 : x > y ? 1 : 0;
    };
    const byText = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
    const orderedKeys = (m) => {
        const keys = Array.from(m.keys());
        const info = G[S_PROCINFO];
        const how = info instanceof Map ? info.get("sorted_in") : undefined;
        if (how === undefined) return keys;
        const mode = /^@(ind|val)_(str|num|type)_(asc|desc)$/.exec(str(how));
        if (!mode) return keys;
        let compare;
        if (mode[1] === "ind") compare = mode[2] === "num" ? (a, b) => strToNum(a) - strToNum(b) || byText(a, b) : byText;
        else if (mode[2] === "num") compare = (a, b) => num(m.get(a)) - num(m.get(b)) || byText(a, b);
        else if (mode[2] === "str") compare = (a, b) => byText(str(m.get(a)), str(m.get(b))) || byText(a, b);
        else compare = (a, b) => byType(m.get(a), m.get(b)) || byText(a, b);
        keys.sort(compare);
        if (mode[3] === "desc") keys.reverse();
        return keys;
    };

    /* built-in functions that only need their values */
    const PURE = {
        substr: [2, 3, (v) => {
            const s = str(v[0]);
            let start = Math.trunc(num(v[1]));
            if (!(start >= 1)) start = 1;
            if (v.length < 3) return s.slice(start - 1);
            const len = Math.trunc(num(v[2]));
            return len > 0 ? s.substr(start - 1, len) : "";
        }],
        index: [2, 2, (v) => str(v[0]).indexOf(str(v[1])) + 1],
        sprintf: [1, Infinity, (v) => sprintf(str(v[0]), v.slice(1), VALUES)],
        sin: [1, 1, (v) => Math.sin(num(v[0]))],
        cos: [1, 1, (v) => Math.cos(num(v[0]))],
        atan2: [2, 2, (v) => Math.atan2(num(v[0]), num(v[1]))],
        exp: [1, 1, (v) => Math.exp(num(v[0]))],
        log: [1, 1, (v) => Math.log(num(v[0]))],
        sqrt: [1, 1, (v) => Math.sqrt(num(v[0]))],
        int: [1, 1, (v) => Math.trunc(num(v[0]))],
        rand: [0, 0, () => random.real()],
        srand: [0, 1, (v) => { const old = seed; seed = v.length ? Math.trunc(num(v[0])) : Math.floor(Date.now() / 1000); random.seed(seed); return old; }],
        tolower: [1, 1, (v) => asciiLower(str(v[0]))],
        toupper: [1, 1, (v) => asciiUpper(str(v[0]))],
        fflush: [0, 1, () => { flushAll(); return 0; }],
        systime: [0, 0, () => Math.floor(Date.now() / 1000)],
        strftime: [0, 3, (v) => {
            const format = v.length ? str(v[0]) : "%a %b %e %H:%M:%S %Z %Y";
            const date = v.length > 1 ? new Date(num(v[1]) * 1000) : new Date();
            const utc = v.length > 2 && bool(v[2]);
            /* gawk names the zone of a UTC time GMT */
            return lit(helpers.strftime(text(utc ? format.replace(/%(%|Z)/g, (all, k) => (k === "Z" ? "GMT" : all)) : format), date, utc));
        }],
        mktime: [1, 2, (v) => {
            const p = str(v[0]).trim().split(/[ \t]+/).map(Number);
            if (p.length < 6 || p.slice(0, 6).some((x) => !Number.isFinite(x))) return -1;
            const ms = v.length > 1 && bool(v[1]) ? Date.UTC(p[0], p[1] - 1, p[2], p[3], p[4], p[5]) : new Date(p[0], p[1] - 1, p[2], p[3], p[4], p[5]).getTime();
            return Number.isFinite(ms) ? Math.floor(ms / 1000) : -1;
        }],
        strtonum: [1, 1, (v) => {
            const x = v[0];
            if (typeof x === "number") return x;
            const s = str(x).trim();
            let m = /^[-+]?0[xX][0-9a-fA-F]+/.exec(s);
            if (m) { const neg = s[0] === "-"; const n = Number(BigInt(m[0].replace(/^[-+]/, ""))); return neg ? -n : n; }
            m = /^[-+]?0[0-7]+(?![0-9.eE])/.exec(s);
            if (m) { const neg = s[0] === "-"; const n = Number(BigInt("0o" + m[0].replace(/^[-+]?0/, ""))); return neg ? -n : n; }
            return strToNum(s);
        }],
        and: [2, Infinity, (v) => Number(v.reduce((acc, x) => acc & bits(x, "and"), (1n << 53n) - 1n))],
        or: [2, Infinity, (v) => Number(v.reduce((acc, x) => acc | bits(x, "or"), 0n))],
        xor: [2, Infinity, (v) => Number(v.reduce((acc, x) => acc ^ bits(x, "xor"), 0n))],
        lshift: [2, 2, (v) => Number(BigInt.asUintN(53, bits(v[0], "lshift") << BigInt(Math.min(64, Math.max(0, Math.trunc(num(v[1])))))))],
        rshift: [2, 2, (v) => Number(bits(v[0], "rshift") >> BigInt(Math.min(64, Math.max(0, Math.trunc(num(v[1]))))))],
        compl: [1, 1, (v) => Number(BigInt.asUintN(53, ~bits(v[0], "compl")))],
    };

    function builtin(node, scope) {
        const { name, args } = node;
        const count = (min, max) => {
            if (args.length < min || args.length > max) throw new AwkSyntaxError(`line ${node.line}: ${name} takes ${min === max ? min : max === Infinity ? `${min} or more` : `${min} to ${max}`} value${max === 1 ? "" : "s"}, not ${args.length}`);
        };
        if (Object.hasOwn(PURE, name)) {
            const [min, max, f] = PURE[name];
            count(min, max);
            const A = args.map((a) => E(a, scope));
            if (!A.length) return () => f([]);
            return liftN(f, A);
        }
        switch (name) {
            case "length": {
                count(0, 1);
                if (!args.length) return () => recordText().length;
                return lift1((v) => (v instanceof Map ? v.size : str(v).length), E(args[0], scope));
            }
            case "split": {
                count(2, 4);
                const s = E(args[0], scope);
                const arr = arrayArg(args[1], scope, "split");
                const sepNode = args[2];
                const sep = !sepNode ? null : sepNode.t === "regex" ? regexArg(sepNode, scope) : E(sepNode, scope);
                const sepsArr = args[3] ? arrayArg(args[3], scope, "split") : null;
                const run = (fr, textValue, sepValue) => {
                    const src = str(textValue);
                    const seps = sepsArr ? [] : null;
                    let parts;
                    if (!sepNode) parts = splitFields(src, str(G[S_FS]), false, seps);
                    else if (sepNode.t === "regex") parts = splitRegex(src, sepValue, seps);
                    else parts = splitFields(src, str(sepValue), false, seps);
                    const m = arr(fr);
                    m.clear();
                    for (let i = 0; i < parts.length; i++) m.set(String(i + 1), new Sn(parts[i]));
                    if (sepsArr) {
                        const sm = sepsArr(fr);
                        sm.clear();
                        const blank = sepNode ? sepNode.t !== "regex" && str(sepValue) === " " : str(G[S_FS]) === " ";
                        if (blank) { for (let i = 0; i < seps.length; i++) if (seps[i] !== "") sm.set(String(i), seps[i]); }
                        else for (let i = 0; i < seps.length; i++) sm.set(String(i + 1), seps[i]);
                    }
                    return parts.length;
                };
                if (s.a || (sep && sep.a)) return mark(async (fr) => { const t = await s(fr); return run(fr, t, sep ? await sep(fr) : undefined); });
                return (fr) => { const t = s(fr); return run(fr, t, sep ? sep(fr) : undefined); };
            }
            case "sub": case "gsub": {
                count(2, 3);
                const global = name === "gsub";
                const re = regexArg(args[0], scope);
                const repl = E(args[1], scope);
                const lv = args[2] ? lvalue(args[2], scope) : FIELD0;
                const key = lv.key;
                const run = (fr, regex, r, k) => {
                    const n = substitute(regex, str(r), str(lv.get(fr, k)), global);
                    if (n) lv.set(fr, k, subText);
                    return n;
                };
                if (re.a || repl.a || (key && key.a)) return mark(async (fr) => { const regex = await re(fr); const r = await repl(fr); return run(fr, regex, r, key ? await key(fr) : undefined); });
                return (fr) => { const regex = re(fr); const r = repl(fr); return run(fr, regex, r, key ? key(fr) : undefined); };
            }
            case "gensub": {
                count(3, 4);
                const re = regexArg(args[0], scope);
                const rest = args.slice(1).map((a) => E(a, scope));
                const run = (regex, v) => gensub(regex, str(v[0]), v[1], v.length > 2 ? str(v[2]) : recordText());
                if (re.a || rest.some((a) => a.a)) return mark(async (fr) => { const regex = await re(fr); const v = []; for (const a of rest) v.push(await a(fr)); return run(regex, v); });
                return (fr) => { const regex = re(fr); return run(regex, rest.map((a) => a(fr))); };
            }
            case "match": {
                count(2, 3);
                const s = E(args[0], scope);
                const re = regexArg(args[1], scope);
                const arr = args[2] ? arrayArg(args[2], scope, "match") : null;
                const run = (fr, textValue, regex) => {
                    const src = str(textValue);
                    const m = arr ? arr(fr) : null;
                    if (m) m.clear();
                    if (!regex.find(src, 0)) { G[S_RSTART] = 0; G[S_RLENGTH] = -1; return 0; }
                    G[S_RSTART] = regex.from + 1;
                    G[S_RLENGTH] = regex.to - regex.from;
                    if (m) {
                        const sep = str(G[S_SUBSEP]);
                        const groups = regex.captures(src, regex.from, regex.to);
                        for (let i = 0; i < groups.length; i++) {
                            if (groups[i] === undefined) continue;
                            m.set(String(i), new Sn(groups[i]));
                            if (groups.indices && groups.indices[i]) {
                                m.set(i + sep + "start", groups.indices[i][0] + 1);
                                m.set(i + sep + "length", groups.indices[i][1] - groups.indices[i][0]);
                            }
                        }
                    }
                    return regex.from + 1;
                };
                if (s.a || re.a) return mark(async (fr) => { const t = await s(fr); return run(fr, t, await re(fr)); });
                return (fr) => { const t = s(fr); return run(fr, t, re(fr)); };
            }
            case "system": {
                count(1, 1);
                const cmd = E(args[0], scope);
                return mark(async (fr) => (await runShell(str(await cmd(fr)), null, false)).status);
            }
            case "close": {
                count(1, 2);
                const what = E(args[0], scope);
                return mark(async (fr) => closeStream(str(await what(fr))));
            }
            case "asort": case "asorti": {
                count(1, 2);
                const src = arrayArg(args[0], scope, name);
                const dest = args[1] ? arrayArg(args[1], scope, name) : null;
                return (fr) => {
                    const from = src(fr);
                    const list = name === "asort" ? Array.from(from.values()).sort(byType) : Array.from(from.keys()).sort(byText);
                    const to = dest ? dest(fr) : from;
                    to.clear();
                    list.forEach((v, i) => to.set(String(i + 1), v));
                    return list.length;
                };
            }
            case "isarray": {
                count(1, 1);
                return lift1((v) => (v instanceof Map ? 1 : 0), E(args[0], scope));
            }
            case "typeof": {
                count(1, 1);
                const plain = args[0].t === "var";
                return lift1((v) => (v instanceof Map ? "array" : typeof v === "number" ? "number" : typeof v === "string" ? "string"
                    : v === undefined ? (plain ? "untyped" : "unassigned") : numeric(v) ? "strnum" : "string"), E(args[0], scope));
            }
        }
        throw new AwkSyntaxError(`line ${node.line}: ${name} is not available`);
    }

    /* functions of the program: compiled when first met, so that they can call each other */
    const compiled = new Map();
    const functionOf = (name) => {
        let fn = compiled.get(name);
        if (fn) return fn;
        const def = program.functions.get(name);
        const scope = new Map(def.params.map((p, i) => [p, i]));
        fn = { nparams: def.params.length, body: null };
        compiled.set(name, fn);
        fn.body = S(def.body, scope, { loop: false, fn: true });
        return fn;
    };

    function E(node, scope) {
        switch (node.t) {
            case "num": case "str": { const v = node.v; return () => v; }
            case "regex": { const re = staticRegex(node.src); return () => (re().test(recordText()) ? 1 : 0); }
            case "group": throw new AwkSyntaxError("a list in parentheses can only stand before in, or as the values of print");
            case "var": return readVar(node.name, scope);
            case "index": {
                const arr = arrayOf(node.name, scope);
                const key = subscript(node.subs, scope);
                const read = (fr, k) => { const m = arr(fr); const v = m.get(k); if (v === undefined && !m.has(k)) m.set(k, undefined); return v; };
                return key.a ? mark(async (fr) => read(fr, await key(fr))) : (fr) => read(fr, key(fr));
            }
            case "field": {
                if (node.e.t === "num") { const i = node.e.v; return () => getField(i); }
                return lift1((v) => getField(num(v)), E(node.e, scope));
            }
            case "assign": {
                const lv = lvalue(node.target, scope);
                const val = E(node.value, scope);
                const key = lv.key;
                if (node.op === "=") {
                    if (val.a || (key && key.a)) return mark(async (fr) => { const v = checkValue(await val(fr)); lv.set(fr, key ? await key(fr) : undefined, v); return v; });
                    if (!key) return (fr) => { const v = checkValue(val(fr)); lv.set(fr, undefined, v); return v; };
                    return (fr) => { const v = checkValue(val(fr)); lv.set(fr, key(fr), v); return v; };
                }
                const f = ARITH[node.op];
                if (val.a || (key && key.a)) return mark(async (fr) => { const r = num(await val(fr)); const k = key ? await key(fr) : undefined; const v = f(num(lv.get(fr, k)), r); lv.set(fr, k, v); return v; });
                return (fr) => { const r = num(val(fr)); const k = key ? key(fr) : undefined; const v = f(num(lv.get(fr, k)), r); lv.set(fr, k, v); return v; };
            }
            case "incdec": {
                const lv = lvalue(node.target, scope);
                const key = lv.key;
                const step = node.op === "++" ? 1 : -1;
                const prefix = node.prefix;
                const run = (fr, k) => { const old = num(lv.get(fr, k)); lv.set(fr, k, old + step); return prefix ? old + step : old; };
                if (key && key.a) return mark(async (fr) => run(fr, await key(fr)));
                return key ? (fr) => run(fr, key(fr)) : (fr) => run(fr, undefined);
            }
            case "cond": {
                const cnd = E(node.c, scope), a = E(node.a, scope), b = E(node.b, scope);
                if (cnd.a || a.a || b.a) return mark(async (fr) => (bool(await cnd(fr)) ? a(fr) : b(fr)));
                return (fr) => (bool(cnd(fr)) ? a(fr) : b(fr));
            }
            case "or": {
                const a = E(node.a, scope), b = E(node.b, scope);
                if (a.a || b.a) return mark(async (fr) => (bool(await a(fr)) || bool(await b(fr)) ? 1 : 0));
                return (fr) => (bool(a(fr)) || bool(b(fr)) ? 1 : 0);
            }
            case "and": {
                const a = E(node.a, scope), b = E(node.b, scope);
                if (a.a || b.a) return mark(async (fr) => (bool(await a(fr)) && bool(await b(fr)) ? 1 : 0));
                return (fr) => (bool(a(fr)) && bool(b(fr)) ? 1 : 0);
            }
            case "in": {
                const arr = arrayOf(node.name, scope);
                const key = subscript(node.subs, scope);
                return key.a ? mark(async (fr) => (arr(fr).has(await key(fr)) ? 1 : 0)) : (fr) => (arr(fr).has(key(fr)) ? 1 : 0);
            }
            case "match": {
                const a = E(node.a, scope);
                const re = regexArg(node.b, scope);
                const neg = node.neg;
                if (a.a || re.a) return mark(async (fr) => { const s = str(await a(fr)); return (await re(fr)).test(s) !== neg ? 1 : 0; });
                return (fr) => { const s = str(a(fr)); return re(fr).test(s) !== neg ? 1 : 0; };
            }
            case "cmp": return lift2(CMP[node.op], E(node.a, scope), E(node.b, scope));
            case "concat": return lift2((x, y) => str(x) + str(y), E(node.a, scope), E(node.b, scope));
            case "bin": { const f = ARITH[node.op]; return lift2((x, y) => f(num(x), num(y)), E(node.a, scope), E(node.b, scope)); }
            case "neg": return lift1((v) => -num(v), E(node.e, scope));
            case "pos": return lift1((v) => +num(v), E(node.e, scope));
            case "not": return lift1((v) => (bool(v) ? 0 : 1), E(node.e, scope));
            case "builtin": return builtin(node, scope);
            case "call": {
                const def = program.functions.get(node.name);
                const nparams = def.params.length;
                /* A bare name that is still unset is handed over so that the function can make it an array. */
                const args = node.args.map((a) => {
                    if (a.t === "var" && a.name !== "NF" && !program.functions.has(a.name)) {
                        if (isLocal(a.name, scope)) { const i = scope.get(a.name); return { bare: true, read: (fr) => fr[i], link: (fr) => ({ store: fr, idx: i, next: fr.links ? fr.links[i] || null : null }) }; }
                        const i = slot(a.name);
                        return { bare: true, read: () => G[i], link: () => ({ store: G, idx: i, next: null }) };
                    }
                    return { bare: false, read: E(a, scope) };
                });
                let fn = null;
                return mark(async (fr) => {
                    if (!fn) fn = functionOf(node.name);
                    const frame = new Array(nparams);
                    for (let i = 0; i < args.length; i++) {
                        const arg = args[i];
                        if (i >= nparams) { if (!arg.bare) { if (arg.read.a) await arg.read(fr); else arg.read(fr); } continue; }
                        if (arg.bare) {
                            const v = arg.read(fr);
                            if (v === undefined) (frame.links || (frame.links = []))[i] = arg.link(fr); else frame[i] = v;
                        } else frame[i] = arg.read.a ? await arg.read(fr) : arg.read(fr);
                    }
                    if (++ticks > 2000) await breathe();
                    if (++depth > 200000) { depth = 0; throw new AwkError(`function ${node.name}: more than 200000 calls are nested, so the function seems to call itself without end`); }
                    let r;
                    try { r = fn.body.a ? await fn.body(frame) : fn.body(frame); }
                    catch (e) {
                        if (e instanceof RangeError) throw new AwkError(`function ${node.name}: the calls are nested too deeply`);
                        throw e;
                    } finally { depth--; }
                    if (r === RETURN) { const v = retval; retval = undefined; return v; }
                    if (r === EXIT || r === NEXT || r === NEXTFILE) throw new Unwind(r);
                    return undefined;
                });
            }
            case "getline": {
                const lv = node.target ? lvalue(node.target, scope) : null;
                const key = lv ? lv.key : null;
                const src = node.src ? E(node.src, scope) : null;
                const kind = node.kind;
                const deliver = async (fr, rec) => {
                    if (lv) lv.set(fr, key ? await key(fr) : undefined, new Sn(rec)); else setRecord(rec);
                };
                if (kind === "plain") return mark(async (fr) => {
                    const rec = await nextMainRecord();
                    if (rec === null) return 0;
                    await deliver(fr, rec);
                    return 1;
                });
                if (kind === "file") return mark(async (fr) => {
                    const name = str(await src(fr));
                    let reader = inFiles.get(name);
                    if (!reader) {
                        flushAll();
                        reader = await openFile(name);
                        if (!reader) return -1;
                        inFiles.set(name, reader);
                    }
                    const rec = await readRecord(reader);
                    if (rec === null) return 0;
                    await deliver(fr, rec);
                    return 1;
                });
                return mark(async (fr) => {
                    const command = str(await src(fr));
                    let entry = inCmds.get(command);
                    if (!entry) {
                        const done = await runShell(command, null, true);
                        entry = { reader: new Reader(done.data, null), status: done.status };
                        inCmds.set(command, entry);
                    }
                    const rec = await readRecord(entry.reader);
                    if (rec === null) return 0;
                    await deliver(fr, rec);
                    return 1;
                });
            }
        }
        throw new AwkSyntaxError(`this part of the program is not understood (${node.t})`);
    }

    let retval;

    /* statements: a function that returns 0, or the reason the statement list has to be left */
    function S(node, scope, ctx) {
        switch (node.t) {
            case "block": {
                const list = node.body.map((s) => S(s, scope, ctx));
                const n = list.length;
                if (n === 0) return () => 0;
                if (n === 1) return list[0];
                if (list.some((s) => s.a)) return mark(async (fr) => {
                    for (let i = 0; i < n; i++) { const s = list[i]; const r = s.a ? await s(fr) : s(fr); if (r) return r; }
                    return 0;
                });
                return (fr) => { for (let i = 0; i < n; i++) { const r = list[i](fr); if (r) return r; } return 0; };
            }
            case "expr": {
                const e = E(node.e, scope);
                return e.a ? mark(async (fr) => { await e(fr); return 0; }) : (fr) => { e(fr); return 0; };
            }
            case "print": case "printf": {
                const A = node.args.map((a) => E(a, scope));
                const n = A.length;
                const render = node.t === "printf"
                    ? (v) => sprintf(str(v[0]), v.slice(1), VALUES)
                    : (v) => {
                        if (!v.length) return recordText() + str(G[S_ORS]);
                        let s = outStr(v[0]);
                        if (v.length > 1) { const ofs = str(G[S_OFS]); for (let i = 1; i < v.length; i++) s += ofs + outStr(v[i]); }
                        return s + str(G[S_ORS]);
                    };
                const target = node.redir ? E(node.redir.e, scope) : null;
                const kind = node.redir ? node.redir.kind : "";
                if (A.some((a) => a.a) || (target && target.a)) return mark(async (fr) => {
                    const v = new Array(n);
                    for (let i = 0; i < n; i++) v[i] = await A[i](fr);
                    const s = render(v);
                    if (target) writeTo(kind, str(await target(fr)), s); else emitOut(s);
                    return 0;
                });
                if (target) return (fr) => { const v = new Array(n); for (let i = 0; i < n; i++) v[i] = A[i](fr); const s = render(v); writeTo(kind, str(target(fr)), s); return 0; };
                if (node.t === "print" && n === 0) return () => { emitOut(recordText() + str(G[S_ORS])); return 0; };
                if (node.t === "print" && n === 1) { const a0 = A[0]; return (fr) => { emitOut(outStr(a0(fr)) + str(G[S_ORS])); return 0; }; }
                return (fr) => { const v = new Array(n); for (let i = 0; i < n; i++) v[i] = A[i](fr); emitOut(render(v)); return 0; };
            }
            case "if": {
                const cnd = E(node.c, scope), a = S(node.a, scope, ctx), b = node.b ? S(node.b, scope, ctx) : null;
                if (cnd.a || a.a || (b && b.a)) return mark(async (fr) => (bool(await cnd(fr)) ? a(fr) : b ? b(fr) : 0));
                return b ? (fr) => (bool(cnd(fr)) ? a(fr) : b(fr)) : (fr) => (bool(cnd(fr)) ? a(fr) : 0);
            }
            case "while": {
                const cnd = E(node.c, scope), body = S(node.body, scope, { ...ctx, loop: true });
                return mark(async (fr) => {
                    for (;;) {
                        if (!bool(cnd.a ? await cnd(fr) : cnd(fr))) return 0;
                        const r = body.a ? await body(fr) : body(fr);
                        if (r) { if (r === BREAK) return 0; if (r !== CONTINUE) return r; }
                        if (++ticks > 2000) await breathe();
                    }
                });
            }
            case "do": {
                const cnd = E(node.c, scope), body = S(node.body, scope, { ...ctx, loop: true });
                return mark(async (fr) => {
                    for (;;) {
                        const r = body.a ? await body(fr) : body(fr);
                        if (r) { if (r === BREAK) return 0; if (r !== CONTINUE) return r; }
                        if (!bool(cnd.a ? await cnd(fr) : cnd(fr))) return 0;
                        if (++ticks > 2000) await breathe();
                    }
                });
            }
            case "for": {
                const init = node.init ? S(node.init, scope, ctx) : null;
                const cnd = node.c ? E(node.c, scope) : null;
                const step = node.step ? S(node.step, scope, ctx) : null;
                const body = S(node.body, scope, { ...ctx, loop: true });
                return mark(async (fr) => {
                    if (init) { if (init.a) await init(fr); else init(fr); }
                    for (;;) {
                        if (cnd && !bool(cnd.a ? await cnd(fr) : cnd(fr))) return 0;
                        const r = body.a ? await body(fr) : body(fr);
                        if (r) { if (r === BREAK) return 0; if (r !== CONTINUE) return r; }
                        if (step) { if (step.a) await step(fr); else step(fr); }
                        if (++ticks > 2000) await breathe();
                    }
                });
            }
            case "forin": {
                const arr = arrayOf(node.arr, scope);
                const lv = lvalue({ t: "var", name: node.name }, scope);
                const body = S(node.body, scope, { ...ctx, loop: true });
                return mark(async (fr) => {
                    const m = arr(fr);
                    for (const k of orderedKeys(m)) {
                        if (!m.has(k)) continue;
                        lv.set(fr, undefined, k);
                        const r = body.a ? await body(fr) : body(fr);
                        if (r) { if (r === BREAK) return 0; if (r !== CONTINUE) return r; }
                        if (++ticks > 2000) await breathe();
                    }
                    return 0;
                });
            }
            case "switch": {
                const e = E(node.e, scope);
                const inner = { ...ctx, loop: true, sw: true };
                const cases = node.cases.map((cs) => ({
                    kind: cs.kind, v: cs.v, re: cs.kind === "re" ? staticRegex(cs.v) : null,
                    body: S({ t: "block", body: cs.body }, scope, inner),
                }));
                const fits = (cs, v) => (cs.kind === "num" ? numeric(v) && num(v) === cs.v : cs.kind === "str" ? str(v) === cs.v : cs.kind === "re" ? cs.re().test(str(v)) : false);
                return mark(async (fr) => {
                    const v = e.a ? await e(fr) : e(fr);
                    let start = cases.findIndex((cs) => fits(cs, v));
                    if (start < 0) start = cases.findIndex((cs) => cs.kind === "default");
                    if (start < 0) return 0;
                    for (let i = start; i < cases.length; i++) {
                        const b = cases[i].body;
                        const r = b.a ? await b(fr) : b(fr);
                        if (r) return r === BREAK ? 0 : r;
                    }
                    return 0;
                });
            }
            case "break": case "continue":
                if (!ctx.loop) throw new AwkSyntaxError(`line ${node.line}: ${node.t} is used outside a loop`);
                return node.t === "break" ? () => BREAK : () => CONTINUE;
            case "next": return () => NEXT;
            case "nextfile": return () => NEXTFILE;
            case "exit": {
                if (!node.e) return () => EXIT;
                const e = E(node.e, scope);
                return e.a ? mark(async (fr) => { exitCode = Math.trunc(num(await e(fr))) & 255; return EXIT; }) : (fr) => { exitCode = Math.trunc(num(e(fr))) & 255; return EXIT; };
            }
            case "return": {
                if (!ctx.fn) throw new AwkSyntaxError(`line ${node.line}: return is used outside a function`);
                if (!node.e) return () => { retval = undefined; return RETURN; };
                const e = E(node.e, scope);
                return e.a ? mark(async (fr) => { retval = await e(fr); return RETURN; }) : (fr) => { retval = e(fr); return RETURN; };
            }
            case "delete": {
                const arr = arrayOf(node.name, scope);
                if (!node.subs) return (fr) => { arr(fr).clear(); return 0; };
                const key = subscript(node.subs, scope);
                return key.a ? mark(async (fr) => { arr(fr).delete(await key(fr)); return 0; }) : (fr) => { arr(fr).delete(key(fr)); return 0; };
            }
        }
        throw new AwkSyntaxError(`this statement is not understood (${node.t})`);
    }

    /* ---- running the rules ---- */
    const TOP = { loop: false, fn: false };
    const printRecord = () => { emitOut(recordText() + str(G[S_ORS])); return 0; };
    const rules = program.rules.map((rule) => ({
        kind: rule.kind,
        p1: rule.pattern ? E(rule.pattern, null) : null,
        p2: rule.pattern2 ? E(rule.pattern2, null) : null,
        body: rule.body ? S(rule.body, null, TOP) : printRecord,
        on: false,
    }));
    const beginRules = rules.filter((r) => r.kind === "BEGIN"), endRules = rules.filter((r) => r.kind === "END");
    beginFileRules = rules.filter((r) => r.kind === "BEGINFILE");
    endFileRules = rules.filter((r) => r.kind === "ENDFILE");
    const mainRules = rules.filter((r) => r.kind === "always" || r.kind === "pattern" || r.kind === "range");

    async function runRules(list, where) {
        for (const rule of list) {
            let r;
            try { r = rule.body.a ? await rule.body(null) : rule.body(null); }
            catch (e) { if (e instanceof Unwind) r = e.signal; else throw e; }
            if (r === EXIT) return EXIT;
            if (r === NEXT || (r === NEXTFILE && where !== "BEGINFILE")) throw new AwkError(`next is used in ${where}, where there is no line to leave`);
            if (r === NEXTFILE) { if (mainReader) { mainReader.pos = mainReader.buf.length; mainReader.eof = true; } return 0; }
        }
        return 0;
    }
    const fits = async (rule) => {
        if (rule.kind === "always") return true;
        const test = async (p) => bool(p.a ? await p(null) : p(null));
        if (rule.kind === "pattern") return test(rule.p1);
        if (!rule.on) {
            if (!(await test(rule.p1))) return false;
            rule.on = !(await test(rule.p2));
            return true;
        }
        if (await test(rule.p2)) rule.on = false;
        return true;
    };

    async function run() {
        let ended = (await runRules(beginRules, "BEGIN")) === EXIT;
        if (!ended && (mainRules.length || endRules.length || beginFileRules.length || endFileRules.length)) {
            const simple = mainRules.length > 0 && mainRules.every((r) => r.kind !== "range" && !(r.p1 && r.p1.a) && !r.body.a);
            reading: for (;;) {
                const rec = await nextMainRecord();
                if (rec === null) break;
                setRecord(rec);
                for (const rule of mainRules) {
                    let r;
                    try {
                        if (simple) { if (rule.p1 && !bool(rule.p1(null))) continue; r = rule.body(null); }
                        else { if (!(await fits(rule))) continue; r = rule.body.a ? await rule.body(null) : rule.body(null); }
                    } catch (e) { if (e instanceof Unwind) r = e.signal; else throw e; }
                    if (r === NEXT) break;
                    if (r === EXIT) { ended = true; break reading; }
                    if (r === NEXTFILE) { if (mainReader) { mainReader.pos = mainReader.buf.length; mainReader.eof = true; } break; }
                }
                if (++ticks > 500) await breathe();
            }
        }
        void ended;
        await runRules(endRules, "END");
    }

    return {
        /** -v NAME=VALUE and the like, before BEGIN. */
        assign: assignOperand,
        setFS: (fs) => { G[S_FS] = fs; },
        setArgs: (list) => {
            const argv = new Map();
            list.forEach((a, i) => argv.set(String(i), i === 0 ? a : new Sn(a)));
            G[S_ARGV] = argv;
            G[S_ARGC] = list.length;
            const env = new Map();
            for (const name of Object.keys(sh.env)) env.set(lit(name), new Sn(lit(String(sh.env[name]))));
            G[S_ENVIRON] = env;
        },
        async run() {
            try {
                await run();
                flushAll();
                for (const [command, p] of Array.from(outPipes)) { outPipes.delete(command); await runShell(command, unbin(p.chunks.join("")), false); }
                flushAll();
            } catch (e) {
                try { flushAll(); } catch { /* the first error is the one to report */ }
                throw e;
            }
            return exitCode;
        },
    };
}

/* ------------------------------------------------------------ the command */

const USAGE = "usage: awk [-F SEP] [-v NAME=VALUE] 'PROGRAM' [FILE...]   or   awk -f PROGRAMFILE [FILE...]";
const VERSION = "awk of the CTF Terminal: POSIX awk with the common gawk additions\n";

/**
 * The awk command. helpers = { strftime } from the everyday commands.
 * The exit status is the one gawk gives: 1 for a wrong command line or a mistake in the program text,
 * 2 for a failure while the program runs, else the value of exit.
 */
export async function awkCommand(c, helpers) {
    const args = c.args;
    const assigns = [], sources = [];
    let fs = null, i = 0;
    const say = (message, status) => { c.err(unbin(`awk: ${message}\n`)); return status; };
    const wrong = (message) => { c.err(`awk: ${message}\nTry 'awk --help' for the options.\n`); return 1; };
    const value = (attached) => (attached !== null && attached !== "" ? attached : i + 1 < args.length ? args[++i] : null);
    for (; i < args.length; i++) {
        const a = args[i];
        if (a === "--") { i++; break; }
        if (a === "-" || a[0] !== "-") break;
        let flag = a[1], attached = a.slice(2);
        if (a.startsWith("--")) {
            const eq = a.indexOf("=");
            const name = eq < 0 ? a : a.slice(0, eq);
            attached = eq < 0 ? null : a.slice(eq + 1);
            flag = { "--field-separator": "F", "--assign": "v", "--file": "f", "--source": "e", "--version": "V" }[name];
            if (!flag) return wrong(`unknown option ${name}`);
        }
        if (flag === "V" && (a === "-V" || a.startsWith("--"))) { c.out(VERSION); return 0; }
        if (!"Fvfe".includes(flag) || flag === undefined) return wrong(`unknown option ${a}`);
        const v = value(attached);
        if (v === null) return wrong(`option ${a} needs a value`);
        if (flag === "F") fs = v;
        else if (flag === "v") assigns.push(v);
        else if (flag === "f") sources.push({ file: v });
        else sources.push({ text: v });
    }
    const operands = args.slice(i);
    if (!sources.length) {
        if (!operands.length) return wrong(USAGE);
        sources.push({ text: operands.shift() });
    }
    const parts = [];
    for (const source of sources) {
        if (source.text !== undefined) { parts.push(lit(source.text)); continue; }
        try { parts.push(bin(c.fs.readFile(c.path(source.file)))); }
        catch (e) { c.err(`awk: cannot open the program file ${source.file}: ${e.message}\n`); return 2; }
    }
    const failed = (e) => {
        if (e instanceof AwkSyntaxError) return say(e.message, e.fatal ? 2 : 1);
        if (e instanceof AwkError || e instanceof RegexError || e instanceof FormatError) return say(e.message, 2);
        throw e;
    };
    let awk;
    try {
        awk = createAwk(c, parseAwk(parts.join("\n")), helpers);
        awk.setArgs(["awk", ...operands.map((o) => lit(o))]);
        if (fs !== null) awk.setFS(unescapeAwk(lit(fs)));
        for (const a of assigns) {
            const m = /^([A-Za-z_][A-Za-z0-9_]*)=([^]*)$/.exec(a);
            if (!m) return wrong(`option -v needs NAME=VALUE, not ${a}`);
            awk.assign(m[1], lit(m[2]));
        }
    } catch (e) { return failed(e); }
    try { return await awk.run(); }
    catch (e) { return failed(e); }
}
