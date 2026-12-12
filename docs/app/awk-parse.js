/*
 * CTF Terminal: the awk language, from program text to a tree.
 * SPDX-License-Identifier: GPL-2.0-or-later
 *
 * The program text is a byte string (see bytes.js), so the text of string
 * constants and of patterns is a byte string too. The grammar is the one of
 * POSIX awk with the usual gawk additions: ** and **=, func, nextfile,
 * delete of a whole array, BEGINFILE and ENDFILE, switch, and a slash inside
 * a bracket expression of a pattern.
 */

export class AwkSyntaxError extends Error {}

const KEYWORDS = new Set([
    "BEGIN", "END", "BEGINFILE", "ENDFILE", "function", "func", "if", "else", "while", "for", "do", "break", "continue",
    "next", "nextfile", "exit", "return", "delete", "in", "getline", "print", "printf", "switch", "case", "default",
]);

export const BUILTINS = new Set([
    "length", "substr", "index", "split", "sub", "gsub", "match", "sprintf", "sin", "cos", "atan2", "exp", "log", "sqrt", "int",
    "rand", "srand", "tolower", "toupper", "system", "close", "fflush",
    "gensub", "strftime", "systime", "mktime", "strtonum", "and", "or", "xor", "lshift", "rshift", "compl", "asort", "asorti",
    "isarray", "typeof",
]);

const TWO = new Set(["+=", "-=", "*=", "/=", "%=", "^=", "==", "<=", ">=", "!=", "!~", "&&", "||", ">>", "|&"]);
const ASSIGN = new Set(["=", "+=", "-=", "*=", "/=", "%=", "^="]);

/**
 * The text of a string constant without its quotes, or of a -v value: \n \t \\ \" \/ \a \b \f \r \v, \101 and \x41.
 * A backslash before any other character is dropped, as gawk does.
 */
export function unescapeAwk(text) {
    if (!text.includes("\\")) return text;
    let out = "";
    const n = text.length;
    for (let i = 0; i < n; i++) {
        const ch = text[i];
        if (ch !== "\\") { out += ch; continue; }
        if (i + 1 >= n) { out += "\\"; break; }
        const e = text[++i];
        switch (e) {
            case "n": out += "\n"; break;
            case "t": out += "\t"; break;
            case "r": out += "\r"; break;
            case "a": out += "\x07"; break;
            case "b": out += "\b"; break;
            case "f": out += "\f"; break;
            case "v": out += "\v"; break;
            case "\n": break;
            case "x": {
                let digits = "";
                while (digits.length < 2 && i + 1 < n && /[0-9a-fA-F]/.test(text[i + 1])) digits += text[++i];
                out += digits ? String.fromCharCode(parseInt(digits, 16)) : "x";
                break;
            }
            default:
                if (e >= "0" && e <= "7") {
                    let digits = e;
                    while (digits.length < 3 && i + 1 < n && text[i + 1] >= "0" && text[i + 1] <= "7") digits += text[++i];
                    out += String.fromCharCode(parseInt(digits, 8) & 255);
                } else out += e;
        }
    }
    return out;
}

/* -------------------------------------------------------------- the lexer */

export function lex(src) {
    const toks = [];
    const n = src.length;
    let i = 0, line = 1;
    /* True after something a division can follow: a value, a name, ) or ]. A slash after anything else starts a pattern. */
    let operand = false;
    const fail = (message) => { throw new AwkSyntaxError(`line ${line}: ${message}`); };
    const push = (t, v) => { toks.push({ t, v, line }); };
    while (i < n) {
        const ch = src[i];
        if (ch === " " || ch === "\t" || ch === "\r") { i++; continue; }
        if (ch === "\\" && src[i + 1] === "\n") { i += 2; line++; continue; }
        if (ch === "\\" && src[i + 1] === "\r" && src[i + 2] === "\n") { i += 3; line++; continue; }
        if (ch === "#") { while (i < n && src[i] !== "\n") i++; continue; }
        if (ch === "\n") {
            if (toks.length && toks[toks.length - 1].t !== "nl") push("nl", "\n");
            i++; line++; operand = false;
            continue;
        }
        if ((ch >= "0" && ch <= "9") || (ch === "." && src[i + 1] >= "0" && src[i + 1] <= "9")) {
            const rest = src.slice(i, i + 400);
            let m = /^0[xX][0-9a-fA-F]+/.exec(rest), value;
            if (m) value = Number(BigInt(m[0]));
            else {
                m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(rest);
                value = /^0[0-7]+$/.test(m[0]) ? Number(BigInt("0o" + m[0].slice(1))) : Number(m[0]);
            }
            i += m[0].length;
            push("num", value);
            operand = true;
            continue;
        }
        if (ch === '"') {
            let j = i + 1;
            for (;;) {
                if (j >= n || src[j] === "\n") fail("unterminated string");
                if (src[j] === '"') break;
                if (src[j] === "\\" && j + 1 < n) { if (src[j + 1] === "\n") line++; j += 2; } else j++;
            }
            push("str", unescapeAwk(src.slice(i + 1, j)));
            i = j + 1;
            operand = true;
            continue;
        }
        if (ch === "/" && !operand) {
            let j = i + 1, text = "";
            for (;;) {
                if (j >= n || src[j] === "\n") fail("unterminated regexp");
                const c = src[j];
                if (c === "/") break;
                if (c === "\\" && j + 1 < n) {
                    if (src[j + 1] === "\n") { j += 2; line++; continue; }
                    text += c + src[j + 1];
                    j += 2;
                    continue;
                }
                if (c === "[") {
                    /* A bracket expression: a slash inside it does not end the pattern. */
                    let k = j + 1;
                    if (src[k] === "^") k++;
                    if (src[k] === "]") k++;
                    for (;;) {
                        if (k >= n || src[k] === "\n") fail("unterminated regexp");
                        if (src[k] === "]") break;
                        if (src[k] === "\\" && k + 1 < n && src[k + 1] !== "\n") { k += 2; continue; }
                        if (src[k] === "[" && (src[k + 1] === ":" || src[k + 1] === "." || src[k + 1] === "=")) {
                            const end = src.indexOf(src[k + 1] + "]", k + 2);
                            if (end >= 0 && !src.slice(k, end).includes("\n")) { k = end + 2; continue; }
                        }
                        k++;
                    }
                    text += src.slice(j, k + 1);
                    j = k + 1;
                    continue;
                }
                text += c;
                j++;
            }
            push("re", text);
            i = j + 1;
            operand = true;
            continue;
        }
        if ((ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "_") {
            let j = i + 1;
            while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++;
            const word = src.slice(i, j);
            i = j;
            if (KEYWORDS.has(word)) { push("kw", word); operand = false; }
            else if (BUILTINS.has(word)) { push("builtin", word); operand = true; }
            else if (src[i] === "(") { push("func", word); operand = false; }
            else { push("name", word); operand = true; }
            continue;
        }
        const two = src.substr(i, 2);
        if (src.substr(i, 3) === "**=") { push("op", "^="); i += 3; operand = false; continue; }
        if (two === "**") { push("op", "^"); i += 2; operand = false; continue; }
        if (two === "++" || two === "--") { push("op", two); i += 2; continue; }
        if (TWO.has(two)) { push("op", two); i += 2; operand = false; continue; }
        if ("{}()[];,+-*/%^!><|?:~$=".includes(ch)) { push("op", ch); i++; operand = ch === ")" || ch === "]"; continue; }
        fail(`unexpected character ${ch}`);
    }
    toks.push({ t: "eof", v: "", line });
    return toks;
}

/* ------------------------------------------------------------- the parser */

const isLvalue = (node) => node.t === "var" || node.t === "index" || node.t === "field";

/**
 * The tree of a program: { rules, functions }.
 * A rule is { kind, pattern, pattern2, body }: kind is BEGIN, END, BEGINFILE, ENDFILE, always, pattern or range;
 * body is a block, or null for "print the line".
 */
export function parseAwk(src) {
    const toks = lex(src);
    let p = 0;
    const functions = new Map();
    const rules = [];
    const calls = [];
    const declared = new Set();
    for (let k = 0; k + 1 < toks.length; k++) {
        if (toks[k].t === "kw" && (toks[k].v === "function" || toks[k].v === "func") && (toks[k + 1].t === "name" || toks[k + 1].t === "func")) declared.add(toks[k + 1].v);
    }

    const show = (tok) => (tok.t === "nl" ? "the end of the line" : tok.t === "str" ? `"${tok.v.slice(0, 20)}"` : tok.t === "re" ? `/${tok.v.slice(0, 20)}/` : String(tok.v));
    const fail = (tok = toks[p], message = "") => {
        if (message) throw new AwkSyntaxError(`line ${tok.line}: ${message}`);
        throw new AwkSyntaxError(tok.t === "eof" ? `line ${tok.line}: the program ends too early (a closing brace, parenthesis or quote is missing)` : `line ${tok.line}: syntax error at or near ${show(tok)}`);
    };
    const isOp = (v) => toks[p].t === "op" && toks[p].v === v;
    const isKw = (v) => toks[p].t === "kw" && toks[p].v === v;
    const eatOp = (v) => { if (!isOp(v)) fail(); p++; };
    const skipNl = () => { while (toks[p].t === "nl") p++; };
    const skipEnds = () => { while (toks[p].t === "nl" || isOp(";")) p++; };
    /** True where a simple statement can end. */
    const atEnd = () => toks[p].t === "nl" || toks[p].t === "eof" || isOp(";") || isOp("}");
    const endSimple = () => {
        if (isOp(";")) { p++; return; }
        if (toks[p].t === "nl") { skipNl(); return; }
        if (toks[p].t === "eof" || isOp("}")) return;
        fail();
    };
    const emptyBlock = () => ({ t: "block", body: [] });

    /* ---- expressions; noGt is true in the list of print, where > sends the output to a file ---- */

    function exprList(noGt) {
        const list = [ternary(noGt)];
        while (isOp(",")) { p++; skipNl(); list.push(ternary(noGt)); }
        return list;
    }

    function ternary(noGt) {
        const c = orOp(noGt);
        if (!isOp("?")) return c;
        p++; skipNl();
        const a = ternary(noGt);
        eatOp(":"); skipNl();
        const b = ternary(noGt);
        return { t: "cond", c, a, b };
    }

    function orOp(noGt) {
        let a = andOp(noGt);
        while (isOp("||")) { p++; skipNl(); a = { t: "or", a, b: andOp(noGt) }; }
        return a;
    }

    function andOp(noGt) {
        let a = inOp(noGt);
        while (isOp("&&")) { p++; skipNl(); a = { t: "and", a, b: inOp(noGt) }; }
        return a;
    }

    function inOp(noGt) {
        let a = matchOp(noGt);
        while (isKw("in")) {
            p++;
            if (toks[p].t !== "name") fail();
            a = { t: "in", subs: a.t === "group" ? a.list : [a], name: toks[p].v };
            p++;
        }
        return a;
    }

    function matchOp(noGt) {
        let a = relOp(noGt);
        while (isOp("~") || isOp("!~")) {
            const neg = toks[p].v === "!~";
            p++;
            a = { t: "match", neg, a, b: relOp(noGt) };
        }
        return a;
    }

    function relOp(noGt) {
        let a = concat(noGt);
        for (;;) {
            const tok = toks[p];
            if (tok.t !== "op" || !(tok.v === "<" || tok.v === "<=" || tok.v === "==" || tok.v === "!=" || tok.v === ">=" || (tok.v === ">" && !noGt))) break;
            p++;
            a = { t: "cmp", op: tok.v, a, b: concat(noGt) };
        }
        return a;
    }

    const startsOperand = (tok) => tok.t === "num" || tok.t === "str" || tok.t === "re" || tok.t === "name" || tok.t === "func" || tok.t === "builtin"
        || (tok.t === "op" && (tok.v === "$" || tok.v === "(" || tok.v === "!" || tok.v === "++" || tok.v === "--"));

    function concat(noGt) {
        let a = additive(noGt);
        for (;;) {
            const tok = toks[p];
            if (tok.t === "op" && tok.v === "|" && toks[p + 1].t === "kw" && toks[p + 1].v === "getline") {
                p += 2;
                a = { t: "getline", kind: "cmd", src: a, target: optLvalue() };
                continue;
            }
            if (!startsOperand(tok)) break;
            a = { t: "concat", a, b: additive(noGt) };
        }
        return a;
    }

    function additive(noGt) {
        let a = multiplicative(noGt);
        while (isOp("+") || isOp("-")) { const op = toks[p].v; p++; a = { t: "bin", op, a, b: multiplicative(noGt) }; }
        return a;
    }

    function multiplicative(noGt) {
        let a = unary(noGt);
        while (isOp("*") || isOp("/") || isOp("%")) { const op = toks[p].v; p++; a = { t: "bin", op, a, b: unary(noGt) }; }
        return a;
    }

    function unary(noGt) {
        if (isOp("!")) { p++; return { t: "not", e: unary(noGt) }; }
        if (isOp("-")) { p++; return { t: "neg", e: unary(noGt) }; }
        if (isOp("+")) { p++; return { t: "pos", e: unary(noGt) }; }
        return power(noGt);
    }

    function power(noGt) {
        const a = postfix(noGt);
        if (!isOp("^")) return a;
        p++;
        return { t: "bin", op: "^", a, b: powerRight(noGt) };
    }

    /** The right side of ^: it may have a sign, and 2^3^2 is 2^(3^2). */
    function powerRight(noGt) {
        if (isOp("-")) { p++; return { t: "neg", e: powerRight(noGt) }; }
        if (isOp("+")) { p++; return { t: "pos", e: powerRight(noGt) }; }
        if (isOp("!")) { p++; return { t: "not", e: powerRight(noGt) }; }
        return power(noGt);
    }

    function postfix(noGt) {
        const a = primary();
        if (!isLvalue(a)) return a;
        const tok = toks[p];
        if (tok.t !== "op") return a;
        if (tok.v === "++" || tok.v === "--") { p++; return { t: "incdec", op: tok.v, prefix: false, target: a }; }
        if (ASSIGN.has(tok.v)) { p++; skipNl(); return { t: "assign", op: tok.v === "=" ? "=" : tok.v[0], target: a, value: ternary(noGt) }; }
        return a;
    }

    /** The variable that getline fills, when one is named. */
    function optLvalue() {
        const tok = toks[p];
        if (tok.t === "name") return primary();
        if (tok.t === "op" && tok.v === "$") { p++; return { t: "field", e: fieldOperand() }; }
        return null;
    }

    /** What follows a dollar sign: $NF, $(NF-1), $i (then ++ belongs to the field), $++i, $$0. */
    function fieldOperand() {
        const tok = toks[p];
        if (tok.t === "op" && (tok.v === "++" || tok.v === "--")) { p++; return { t: "incdec", op: tok.v, prefix: true, target: lvalueOperand() }; }
        if (tok.t === "op" && tok.v === "-") { p++; return { t: "neg", e: fieldOperand() }; }
        if (tok.t === "op" && tok.v === "+") { p++; return { t: "pos", e: fieldOperand() }; }
        if (tok.t === "op" && tok.v === "!") { p++; return { t: "not", e: fieldOperand() }; }
        return primary();
    }

    function lvalueOperand() {
        const node = primary();
        if (!isLvalue(node)) fail();
        return node;
    }

    function primary() {
        const tok = toks[p];
        switch (tok.t) {
            case "num": p++; return { t: "num", v: tok.v };
            case "str": p++; return { t: "str", v: tok.v };
            case "re": p++; return { t: "regex", src: tok.v };
            case "name": {
                p++;
                if (isOp("[")) {
                    p++;
                    const subs = exprList(false);
                    eatOp("]");
                    return { t: "index", name: tok.v, subs };
                }
                if (isOp("(") && declared.has(tok.v)) return call(tok);
                return { t: "var", name: tok.v };
            }
            case "func": p++; return call(tok);
            case "builtin": {
                p++;
                if (isOp("(")) {
                    p++; skipNl();
                    const args = isOp(")") ? [] : exprList(false);
                    skipNl(); eatOp(")");
                    return { t: "builtin", name: tok.v, args, line: tok.line };
                }
                if (tok.v === "length") return { t: "builtin", name: "length", args: [], line: tok.line };
                fail(tok);
                break;
            }
            case "kw":
                if (tok.v === "getline") {
                    p++;
                    const target = optLvalue();
                    if (isOp("<")) { p++; return { t: "getline", kind: "file", target, src: additive(false) }; }
                    return { t: "getline", kind: "plain", target, src: null };
                }
                break;
            case "op":
                if (tok.v === "$") { p++; return { t: "field", e: fieldOperand() }; }
                if (tok.v === "(") {
                    p++; skipNl();
                    const list = exprList(false);
                    skipNl(); eatOp(")");
                    return list.length === 1 ? list[0] : { t: "group", list };
                }
                if (tok.v === "++" || tok.v === "--") { p++; return { t: "incdec", op: tok.v, prefix: true, target: lvalueOperand() }; }
                if (tok.v === "-") { p++; return { t: "neg", e: primary() }; }
                if (tok.v === "+") { p++; return { t: "pos", e: primary() }; }
                if (tok.v === "!") { p++; return { t: "not", e: primary() }; }
                break;
        }
        return fail(tok);
    }

    function call(tok) {
        eatOp("("); skipNl();
        const args = isOp(")") ? [] : exprList(false);
        skipNl(); eatOp(")");
        const node = { t: "call", name: tok.v, args, line: tok.line };
        calls.push(node);
        return node;
    }

    /* ---- statements ---- */

    function simpleStatement() {
        if (isKw("print") || isKw("printf")) {
            const which = toks[p].v;
            const first = toks[p];
            p++;
            let args = [];
            if (!(atEnd() || isOp(">") || isOp(">>") || isOp("|"))) {
                args = exprList(true);
                if (args.length === 1 && args[0].t === "group") args = args[0].list;
            }
            let redir = null;
            if (isOp(">") || isOp(">>") || isOp("|")) {
                const kind = toks[p].v;
                p++;
                redir = { kind, e: concat(true) };
            }
            if (isOp("|&")) fail(toks[p], "two-way pipes (|&) are not available here");
            if (which === "printf" && !args.length) fail(first, "printf needs a format");
            return { t: which, args, redir };
        }
        if (isKw("delete")) {
            p++;
            if (toks[p].t !== "name") fail();
            const name = toks[p].v;
            p++;
            let subs = null;
            if (isOp("[")) { p++; subs = exprList(false); eatOp("]"); }
            return { t: "delete", name, subs };
        }
        return { t: "expr", e: ternary(false) };
    }

    function block() {
        eatOp("{");
        const body = [];
        for (;;) {
            skipEnds();
            if (isOp("}")) { p++; break; }
            if (toks[p].t === "eof") fail();
            body.push(statement());
        }
        return { t: "block", body };
    }

    function statement() {
        const tok = toks[p];
        if (tok.t === "op" && tok.v === "{") return block();
        if (tok.t === "op" && tok.v === ";") { p++; return emptyBlock(); }
        if (tok.t === "kw") {
            switch (tok.v) {
                case "if": {
                    p++; eatOp("(");
                    const c = ternary(false);
                    skipNl(); eatOp(")"); skipNl();
                    const a = statement();
                    skipEnds();
                    let b = null;
                    if (isKw("else")) { p++; skipNl(); b = statement(); }
                    return { t: "if", c, a, b };
                }
                case "while": {
                    p++; eatOp("(");
                    const c = ternary(false);
                    skipNl(); eatOp(")");
                    if (isOp(";")) { p++; return { t: "while", c, body: emptyBlock() }; }
                    skipNl();
                    return { t: "while", c, body: statement() };
                }
                case "do": {
                    p++; skipNl();
                    const body = statement();
                    skipEnds();
                    if (!isKw("while")) fail();
                    p++; eatOp("(");
                    const c = ternary(false);
                    skipNl(); eatOp(")");
                    endSimple();
                    return { t: "do", body, c };
                }
                case "for": {
                    p++; eatOp("(");
                    if (toks[p].t === "name" && toks[p + 1].t === "kw" && toks[p + 1].v === "in" && toks[p + 2].t === "name" && toks[p + 3].t === "op" && toks[p + 3].v === ")") {
                        const name = toks[p].v, arr = toks[p + 2].v;
                        p += 4;
                        if (isOp(";")) { p++; return { t: "forin", name, arr, body: emptyBlock() }; }
                        skipNl();
                        return { t: "forin", name, arr, body: statement() };
                    }
                    const init = isOp(";") ? null : simpleStatement();
                    eatOp(";"); skipNl();
                    const c = isOp(";") ? null : ternary(false);
                    eatOp(";"); skipNl();
                    const step = isOp(")") ? null : simpleStatement();
                    eatOp(")");
                    if (isOp(";")) { p++; return { t: "for", init, c, step, body: emptyBlock() }; }
                    skipNl();
                    return { t: "for", init, c, step, body: statement() };
                }
                case "switch": {
                    p++; eatOp("(");
                    const e = ternary(false);
                    skipNl(); eatOp(")"); skipNl(); eatOp("{");
                    const cases = [];
                    for (;;) {
                        skipEnds();
                        if (isOp("}")) { p++; break; }
                        if (isKw("case")) {
                            p++;
                            let sign = 1;
                            if (isOp("-")) { sign = -1; p++; } else if (isOp("+")) p++;
                            const v = toks[p];
                            if (v.t === "num") cases.push({ kind: "num", v: sign * v.v, body: [] });
                            else if (v.t === "str" && sign === 1) cases.push({ kind: "str", v: v.v, body: [] });
                            else if (v.t === "re" && sign === 1) cases.push({ kind: "re", v: v.v, body: [] });
                            else fail();
                            p++; eatOp(":");
                        } else if (isKw("default")) { p++; eatOp(":"); cases.push({ kind: "default", body: [] }); }
                        else if (toks[p].t === "eof" || !cases.length) fail();
                        else cases[cases.length - 1].body.push(statement());
                    }
                    return { t: "switch", e, cases };
                }
                case "break": case "continue": case "next": case "nextfile":
                    p++; endSimple();
                    return { t: tok.v, line: tok.line };
                case "exit": case "return": {
                    p++;
                    const e = atEnd() ? null : ternary(false);
                    endSimple();
                    return { t: tok.v, e, line: tok.line };
                }
            }
        }
        const s = simpleStatement();
        endSimple();
        return s;
    }

    /* ---- rules and functions ---- */

    function parseFunction() {
        p++;
        const nameTok = toks[p];
        if (nameTok.t !== "name" && nameTok.t !== "func") fail();
        p++;
        if (functions.has(nameTok.v)) fail(nameTok, `function ${nameTok.v} is defined twice`);
        eatOp("("); skipNl();
        const params = [];
        while (!isOp(")")) {
            if (toks[p].t !== "name") fail();
            if (params.includes(toks[p].v)) fail(toks[p], `function ${nameTok.v}: parameter ${toks[p].v} is named twice`);
            params.push(toks[p].v);
            p++;
            if (isOp(",")) { p++; skipNl(); } else if (!isOp(")")) fail();
        }
        p++; skipNl();
        if (!isOp("{")) fail();
        functions.set(nameTok.v, { name: nameTok.v, params, body: block(), line: nameTok.line });
    }

    function parseRule() {
        const tok = toks[p];
        if (tok.t === "kw" && (tok.v === "BEGIN" || tok.v === "END" || tok.v === "BEGINFILE" || tok.v === "ENDFILE")) {
            p++;
            if (!isOp("{")) fail(toks[p], `${tok.v} needs an action in braces on the same line`);
            return { kind: tok.v, pattern: null, pattern2: null, body: block() };
        }
        if (isOp("{")) return { kind: "always", pattern: null, pattern2: null, body: block() };
        const pattern = ternary(false);
        let pattern2 = null;
        if (isOp(",")) { p++; skipNl(); pattern2 = ternary(false); }
        let body = null;
        if (isOp("{")) body = block();
        else if (!(toks[p].t === "nl" || toks[p].t === "eof" || isOp(";"))) fail();
        return { kind: pattern2 ? "range" : "pattern", pattern, pattern2, body };
    }

    skipEnds();
    while (toks[p].t !== "eof") {
        if (isKw("function") || isKw("func")) parseFunction();
        else rules.push(parseRule());
        skipEnds();
    }
    for (const node of calls) {
        const fn = functions.get(node.name);
        if (!fn) { const e = new AwkSyntaxError(`line ${node.line}: function ${node.name} is called but never defined`); e.fatal = true; throw e; }
    }
    return { rules, functions };
}
