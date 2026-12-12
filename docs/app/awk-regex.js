/*
 * CTF Terminal: the regular expressions of awk.
 * SPDX-License-Identifier: GPL-2.0-or-later
 *
 * POSIX extended regular expressions on byte strings, read the way gawk reads
 * them. A match starts at the leftmost possible place and is the longest one
 * that starts there. The regular expressions of JavaScript take the first
 * alternative that fits instead (http|https finds http in https), so each
 * pattern is turned into two things: a JavaScript expression that answers
 * "is there a match, and where does the leftmost one start", and a small
 * state machine that finds the longest match from that start.
 */

export class RegexError extends Error {}

const CLASSES = {
    alpha: (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122),
    digit: (c) => c >= 48 && c <= 57,
    alnum: (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122),
    upper: (c) => c >= 65 && c <= 90,
    lower: (c) => c >= 97 && c <= 122,
    space: (c) => c === 32 || (c >= 9 && c <= 13),
    blank: (c) => c === 32 || c === 9,
    punct: (c) => (c >= 33 && c <= 47) || (c >= 58 && c <= 64) || (c >= 91 && c <= 96) || (c >= 123 && c <= 126),
    print: (c) => c >= 32 && c <= 126,
    graph: (c) => c >= 33 && c <= 126,
    cntrl: (c) => c < 32 || c === 127,
    xdigit: (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102),
};

const isWord = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
const isLetter = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);

function setOf(test) {
    const set = new Uint8Array(256);
    for (let c = 0; c < 256; c++) if (test(c)) set[c] = 1;
    return set;
}

/** Both cases of every letter that is in the set. */
function foldSet(set) {
    for (let c = 65; c <= 90; c++) if (set[c] || set[c + 32]) set[c] = set[c + 32] = 1;
    return set;
}

function invert(set) {
    for (let c = 0; c < 256; c++) set[c] ^= 1;
    return set;
}

/* ------------------------------------------------------------ the parser */

/**
 * The tree of a pattern. Nodes: char, any, set, assert, group, cat, alt, rep, empty.
 * icase folds letters while the tree is built, so [^a] leaves out A as well.
 */
function parseRegex(src, icase) {
    const n = src.length;
    let i = 0, groups = 0;
    const fail = (message) => { throw new RegexError(`${message}: /${src}/`); };
    const charNode = (c) => (icase && isLetter(c) ? { t: "set", set: foldSet(setOf((x) => x === c)) } : { t: "char", c });

    /** The escape that starts at src[i], just after the backslash. */
    function escape(inBracket) {
        const ch = src[i++];
        switch (ch) {
            case "n": return { c: 10 };
            case "t": return { c: 9 };
            case "r": return { c: 13 };
            case "f": return { c: 12 };
            case "v": return { c: 11 };
            case "a": return { c: 7 };
            case "b": return { c: 8 };
            case "x": {
                let digits = "";
                while (digits.length < 2 && i < n && /[0-9a-fA-F]/.test(src[i])) digits += src[i++];
                return { c: digits ? parseInt(digits, 16) : 120 };
            }
        }
        if (ch >= "0" && ch <= "7") {
            let digits = ch;
            while (digits.length < 3 && i < n && src[i] >= "0" && src[i] <= "7") digits += src[i++];
            return { c: parseInt(digits, 8) & 255 };
        }
        if (!inBracket) {
            switch (ch) {
                case "y": return { op: "wordb" };
                case "B": return { op: "nwordb" };
                case "<": return { op: "wstart" };
                case ">": return { op: "wend" };
                case "`": return { op: "bol" };
                case "'": return { op: "eol" };
                case "s": return { set: setOf(CLASSES.space) };
                case "S": return { set: invert(setOf(CLASSES.space)) };
                case "w": return { set: setOf(isWord) };
                case "W": return { set: invert(setOf(isWord)) };
            }
        }
        return { c: ch.charCodeAt(0) };
    }

    /** A bracket expression. src[i] is just after the opening bracket. */
    function bracket() {
        const open = "Unmatched [, [^, [:, [., or [=";
        const set = new Uint8Array(256);
        let negate = false, first = true;
        if (src[i] === "^") { negate = true; i++; }
        /* One member: a character, or null after a class such as [:digit:] was added. */
        const member = () => {
            const ch = src[i];
            if (ch === "[" && (src[i + 1] === ":" || src[i + 1] === "." || src[i + 1] === "=")) {
                const kind = src[i + 1];
                const end = src.indexOf(kind + "]", i + 2);
                if (end < 0) fail(open);
                const name = src.slice(i + 2, end);
                i = end + 2;
                if (kind === ":") {
                    if (!Object.hasOwn(CLASSES, name)) fail("Invalid character class name");
                    for (let c = 0; c < 256; c++) if (CLASSES[name](c)) set[c] = 1;
                    return null;
                }
                if (name.length !== 1) fail("Invalid collation character");
                return name.charCodeAt(0);
            }
            if (ch === "\\" && i + 1 < n) { i++; return escape(true).c; }
            i++;
            return ch.charCodeAt(0);
        };
        for (;;) {
            if (i >= n) fail(open);
            if (src[i] === "]" && !first) { i++; break; }
            first = false;
            const lo = member();
            if (lo === null) continue;
            if (src[i] === "-" && i + 1 < n && src[i + 1] !== "]") {
                i++;
                const hi = member();
                if (hi === null || hi < lo) fail("Invalid range end");
                for (let c = lo; c <= hi; c++) set[c] = 1;
                if (src[i] === "-" && i + 1 < n && src[i + 1] !== "]") fail("Invalid range end");
            } else set[lo] = 1;
        }
        if (icase) foldSet(set);
        if (negate) invert(set);
        return { t: "set", set };
    }

    /** {2}, {2,}, {2,5} or {,5} at src[i]: [least, most, length], or null when it is plain text. */
    function interval() {
        const m = /^\{(\d*)(,(\d*))?\}/.exec(src.slice(i, i + 24));
        if (!m || (m[1] === "" && (m[2] === undefined || m[3] === ""))) return null;
        const min = m[1] === "" ? 0 : Number(m[1]);
        const max = m[2] === undefined ? min : m[3] === "" ? Infinity : Number(m[3]);
        if (min > 32767 || (max !== Infinity && max > 32767)) fail("Regular expression too big");
        if (max < min) fail("Invalid content of \\{\\}");
        return [min, max, m[0].length];
    }

    function alternation(depth) {
        const list = [sequence(depth)];
        while (i < n && src[i] === "|") { i++; list.push(sequence(depth)); }
        return list.length === 1 ? list[0] : { t: "alt", list };
    }

    function sequence(depth) {
        const list = [];
        /* At the start of a branch and after ^ there is nothing to repeat: * + ? are plain text there. */
        while (i < n) {
            const ch = src[i];
            if (ch === "|" || (ch === ")" && depth > 0)) break;
            let node;
            if (ch === "(") {
                i++;
                const num = ++groups;
                const inner = alternation(depth + 1);
                if (src[i] !== ")") fail("Unmatched ( or \\(");
                i++;
                node = { t: "group", node: inner, num };
            } else if (ch === "[") { i++; node = bracket(); }
            else if (ch === ".") { i++; node = { t: "any" }; }
            else if (ch === "^") { i++; list.push({ t: "assert", kind: "bol" }); continue; }
            else if (ch === "$") { i++; node = { t: "assert", kind: "eol" }; }
            else if (ch === "\\") {
                if (i + 1 >= n) fail("Trailing backslash");
                i++;
                const e = escape(false);
                node = e.op ? { t: "assert", kind: e.op } : e.set ? { t: "set", set: icase ? foldSet(e.set) : e.set } : charNode(e.c);
            } else { i++; node = charNode(ch.charCodeAt(0)); }
            for (;;) {
                const q = src[i];
                if (q === "*") { i++; node = { t: "rep", node, min: 0, max: Infinity }; }
                else if (q === "+") { i++; node = { t: "rep", node, min: 1, max: Infinity }; }
                else if (q === "?") { i++; node = { t: "rep", node, min: 0, max: 1 }; }
                else if (q === "{") {
                    const iv = interval();
                    if (!iv) break;
                    i += iv[2];
                    node = { t: "rep", node, min: iv[0], max: iv[1] };
                } else break;
            }
            list.push(node);
        }
        return list.length === 0 ? { t: "empty" } : list.length === 1 ? list[0] : { t: "cat", list };
    }

    const ast = alternation(0);
    return { ast, groups };
}

/* --------------------------------------------- the JavaScript expression */

const hex2 = (c) => "\\x" + (c < 16 ? "0" : "") + c.toString(16);
const jsChar = (c) => ((c >= 48 && c <= 57) || isLetter(c) ? String.fromCharCode(c) : hex2(c));

function jsSet(set) {
    let count = 0;
    for (let c = 0; c < 256; c++) count += set[c];
    if (count === 0) return "[]";
    if (count === 256) return "[^]";
    let out = "[";
    for (let c = 0; c < 256; c++) {
        if (!set[c]) continue;
        let end = c;
        while (end < 255 && set[end + 1]) end++;
        out += end === c ? hex2(c) : end === c + 1 ? hex2(c) + hex2(end) : hex2(c) + "-" + hex2(end);
        c = end;
    }
    return out + "]";
}

const JS_ASSERT = { bol: "^", eol: "$", wordb: "\\b", nwordb: "\\B", wstart: "\\b(?=\\w)", wend: "\\b(?!\\w)" };

function toJs(node) {
    switch (node.t) {
        case "empty": return "";
        case "char": return jsChar(node.c);
        case "any": return "[^]";
        case "set": return jsSet(node.set);
        case "assert": return JS_ASSERT[node.kind];
        case "group": return "(" + toJs(node.node) + ")";
        case "cat": return node.list.map(toJs).join("");
        case "alt": return "(?:" + node.list.map(toJs).join("|") + ")";
        case "rep": {
            const inner = node.node;
            const single = inner.t === "char" || inner.t === "any" || inner.t === "set" || inner.t === "group";
            const body = single ? toJs(inner) : "(?:" + toJs(inner) + ")";
            const { min, max } = node;
            const sign = min === 0 && max === Infinity ? "*" : min === 1 && max === Infinity ? "+" : min === 0 && max === 1 ? "?"
                : max === Infinity ? `{${min},}` : max === min ? `{${min}}` : `{${min},${max}}`;
            return body + sign;
        }
    }
    throw new RegexError("unknown node");
}

/** The one length every match has, or -1 when matches can differ in length. */
function fixedLength(node) {
    switch (node.t) {
        case "empty": case "assert": return 0;
        case "char": case "any": case "set": return 1;
        case "group": return fixedLength(node.node);
        case "cat": { let sum = 0; for (const k of node.list) { const len = fixedLength(k); if (len < 0) return -1; sum += len; } return sum; }
        case "alt": { const len = fixedLength(node.list[0]); return len >= 0 && node.list.every((k) => fixedLength(k) === len) ? len : -1; }
        case "rep": { const len = fixedLength(node.node); return len >= 0 && (node.min === node.max || len === 0) ? len * node.min : -1; }
    }
    return -1;
}

/**
 * True when the first match JavaScript finds is also the longest one: every
 * part has one length, except at most one repeated single character.
 */
function greedyIsLongest(ast) {
    const parts = ast.t === "cat" ? ast.list : [ast];
    let repeats = 0;
    for (const part of parts) {
        if (fixedLength(part) >= 0) continue;
        const inner = part.t === "rep" ? part.node : null;
        if (!inner || !(inner.t === "char" || inner.t === "any" || inner.t === "set")) return false;
        if (++repeats > 1) return false;
    }
    return true;
}

/* ---------------------------------------------------- the state machine */

const CHAR = 1, ANY = 2, SET = 3, SPLIT = 4, JMP = 5, ASSERT = 6, MATCH = 7;
const KIND = { bol: 1, eol: 2, wordb: 3, nwordb: 4, wstart: 5, wend: 6 };

function compile(ast) {
    const op = [], a = [], b = [], sets = [];
    const emit = (code, x = 0, y = 0) => {
        if (op.length >= 200000) throw new RegexError("Regular expression too big");
        op.push(code); a.push(x); b.push(y);
        return op.length - 1;
    };
    const gen = (node) => {
        switch (node.t) {
            case "empty": return;
            case "char": emit(CHAR, node.c); return;
            case "any": emit(ANY); return;
            case "set": sets.push(node.set); emit(SET, sets.length - 1); return;
            case "assert": emit(ASSERT, KIND[node.kind]); return;
            case "group": gen(node.node); return;
            case "cat": for (const k of node.list) gen(k); return;
            case "alt": {
                const jumps = [];
                node.list.forEach((branch, k) => {
                    if (k === node.list.length - 1) { gen(branch); return; }
                    const split = emit(SPLIT);
                    a[split] = op.length;
                    gen(branch);
                    jumps.push(emit(JMP));
                    b[split] = op.length;
                });
                for (const j of jumps) a[j] = op.length;
                return;
            }
            case "rep": {
                for (let k = 0; k < node.min; k++) gen(node.node);
                if (node.max === Infinity) {
                    const split = emit(SPLIT);
                    a[split] = op.length;
                    gen(node.node);
                    emit(JMP, split);
                    b[split] = op.length;
                } else {
                    const splits = [];
                    for (let k = node.min; k < node.max; k++) { const split = emit(SPLIT); a[split] = op.length; splits.push(split); gen(node.node); }
                    for (const s of splits) b[s] = op.length;
                }
                return;
            }
        }
    };
    gen(ast);
    emit(MATCH);
    const size = op.length;
    return {
        op: Uint8Array.from(op), a: Int32Array.from(a), b: Int32Array.from(b), sets, size,
        list1: new Int32Array(size), list2: new Int32Array(size), mark: new Int32Array(size), stack: new Int32Array(2 * size + 2), gen: 0,
    };
}

function holds(kind, s, pos) {
    const n = s.length;
    if (kind === 1) return pos === 0;
    if (kind === 2) return pos === n;
    const before = pos > 0 && isWord(s.charCodeAt(pos - 1));
    const after = pos < n && isWord(s.charCodeAt(pos));
    if (kind === 3) return before !== after;
    if (kind === 4) return before === after;
    if (kind === 5) return !before && after;
    return before && !after;
}

/** The end of the longest match that starts at `start`, or -1. */
function longest(prog, s, start) {
    const { op, a, b, sets, mark, stack } = prog;
    const n = s.length;
    let clist = prog.list1, nlist = prog.list2;
    let best = -1, matched = false, count = 0;
    if (prog.gen > 2000000000) { mark.fill(0); prog.gen = 0; }
    let gen = ++prog.gen;
    const add = (list, len, first, pos) => {
        let sp = 0;
        stack[sp++] = first;
        while (sp) {
            const pc = stack[--sp];
            if (mark[pc] === gen) continue;
            mark[pc] = gen;
            switch (op[pc]) {
                case JMP: stack[sp++] = a[pc]; break;
                case SPLIT: stack[sp++] = b[pc]; stack[sp++] = a[pc]; break;
                case ASSERT: if (holds(a[pc], s, pos)) stack[sp++] = pc + 1; break;
                case MATCH: matched = true; break;
                default: list[len++] = pc;
            }
        }
        return len;
    };
    count = add(clist, 0, 0, start);
    if (matched) best = start;
    for (let i = start; i < n && count > 0; i++) {
        const c = s.charCodeAt(i);
        gen = ++prog.gen;
        matched = false;
        let next = 0;
        for (let k = 0; k < count; k++) {
            const pc = clist[k];
            const code = op[pc];
            if (code === CHAR ? a[pc] === c : code === ANY ? true : sets[a[pc]][c] === 1) next = add(nlist, next, pc + 1, i + 1);
        }
        if (matched) best = i + 1;
        const swap = clist; clist = nlist; nlist = swap;
        count = next;
    }
    return best;
}

/* ------------------------------------------------------------ the object */

export class AwkRegex {
    constructor(src, icase = false) {
        const { ast, groups } = parseRegex(src, icase);
        this.source = src;
        this.groups = groups;
        this.js = toJs(ast);
        try {
            this.tester = new RegExp(this.js, "s");
            this.scanner = new RegExp(this.js, "sg");
        } catch (e) { throw new RegexError(`${e.message}: /${src}/`); }
        this.ast = ast;
        this.greedy = greedyIsLongest(ast);
        this.prog = null;
        this.anchored = null;
        /* The match that find() found last. */
        this.from = 0;
        this.to = 0;
    }

    /** True when the text has a match somewhere. */
    test(s) { return this.tester.test(s); }

    /** The leftmost longest match at or after `at`: sets from and to, and returns true. */
    find(s, at = 0) {
        const re = this.scanner;
        re.lastIndex = at;
        const m = re.exec(s);
        if (!m) return false;
        let end = m.index + m[0].length;
        if (!this.greedy) {
            if (!this.prog) this.prog = compile(this.ast);
            const far = longest(this.prog, s, m.index);
            if (far > end) end = far;
        }
        this.from = m.index;
        this.to = end;
        return true;
    }

    /** The text of each group for the match from..to: [whole, group 1, ...]; a group that took no part is undefined. */
    captures(s, from, to) {
        if (!this.anchored) {
            /* d: also where each group starts and ends, in browsers that know the flag */
            try { this.anchored = new RegExp("(?:" + this.js + ")$", "syd"); } catch { this.anchored = new RegExp("(?:" + this.js + ")$", "sy"); }
        }
        const cut = to === s.length ? s : s.slice(0, to);
        this.anchored.lastIndex = from;
        const m = this.anchored.exec(cut);
        if (m) return m;
        const fallback = [s.slice(from, to)];
        fallback.index = from;
        return fallback;
    }
}

const cache = new Map();

/** The compiled form of a pattern text; kept, since awk programs use the same few patterns on every line. */
export function awkRegex(src, icase = false) {
    const key = (icase ? "i" : "c") + src;
    let re = cache.get(key);
    if (!re) {
        re = new AwkRegex(src, icase);
        if (cache.size >= 400) cache.clear();
        cache.set(key, re);
    }
    return re;
}
