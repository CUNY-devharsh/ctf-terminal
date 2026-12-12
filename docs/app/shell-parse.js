/* Reads a command line and turns it into a tree the shell can run.
   Supported: words and quotes, $VAR, ${VAR}, $(command), `command`, $((math)),
   pipes, && and ||, ; and new lines, redirections, here documents, here
   strings, groups, if, for, while, until and functions. */

/** The input stops in the middle of something. The terminal asks for more. */
export class Incomplete extends Error {
    constructor(what = "more input") { super(what); this.name = "Incomplete"; }
}

export class ParseError extends Error {
    constructor(near) { super(`parse error near \`${near}'`); this.name = "ParseError"; }
}

const META = new Set([" ", "\t", "\n", "|", "&", ";", "(", ")", "<", ">"]);
const NAME = /^[A-Za-z_][A-Za-z0-9_]*/;
const RESERVED = new Set(["if", "then", "elif", "else", "fi", "for", "in", "do", "done", "while", "until", "case", "esac", "{", "}", "!"]);
/* After one of these words a command starts, so (( there opens arithmetic. */
const BEFORE_COMMAND = new Set(["if", "elif", "while", "until", "then", "do", "else", "!", "{", "for"]);

class Lexer {
    constructor(src) { this.s = src; this.i = 0; this.tokens = []; this.pending = []; }

    run() {
        const s = this.s;
        while (this.i < s.length) {
            const c = s[this.i];
            if (c === " " || c === "\t") { this.i++; continue; }
            if (c === "\\" && s[this.i + 1] === "\n") { this.i += 2; continue; }
            if (c === "\n") { this.i++; this.tokens.push({ t: "op", v: "\n" }); this.heredocs(); continue; }
            if (c === "#") { while (this.i < s.length && s[this.i] !== "\n") this.i++; continue; }
            if (c === "(" && s[this.i + 1] === "(" && this.arithmetic()) continue;
            const fd = /^\d+(?=[<>])/.exec(s.slice(this.i, this.i + 4));
            if (fd) this.i += fd[0].length;
            const op = this.operator(fd ? Number(fd[0]) : null);
            if (op) { this.tokens.push(op); continue; }
            this.tokens.push(this.word());
        }
        if (this.pending.length) throw new Incomplete("here document");
        return this.tokens;
    }

    /** (( ... )) where a command starts is arithmetic. ((a); (b)), two subshells, is not: its first ) does not end it. */
    arithmetic() {
        const last = this.tokens[this.tokens.length - 1];
        const starts = !last || last.t === "op" || (last.t === "word" && last.parts.length === 1 && last.parts[0].k === "lit" && BEFORE_COMMAND.has(last.parts[0].v));
        if (!starts) return false;
        let end, inner;
        try { end = this.closeParen(this.i); inner = this.closeParen(this.i + 1); } catch (e) { return false; }
        if (inner !== end - 1) return false;
        this.tokens.push({ t: "arith", src: this.s.slice(this.i + 2, inner) });
        this.i = end + 1;
        return true;
    }

    operator(fd) {
        const s = this.s, at = this.i;
        const is = (text) => s.startsWith(text, at);
        const redir = (len, op, extra = {}) => { this.i += len; return { t: "redir", fd, op, ...extra }; };
        if (is("&&")) { this.i += 2; return { t: "op", v: "&&" }; }
        if (is("||")) { this.i += 2; return { t: "op", v: "||" }; }
        if (is("<<<")) return redir(3, "<<<");
        if (is("<<")) {
            const strip = s[at + 2] === "-";
            this.i += strip ? 3 : 2;
            while (s[this.i] === " " || s[this.i] === "\t") this.i++;
            if (this.i >= s.length || s[this.i] === "\n") throw new ParseError("<<");
            const word = this.word();
            const quoted = word.parts.some((part) => part.k !== "lit");
            const delim = word.parts.map((part) => (part.k === "dq" ? part.parts.map((p) => p.v || "").join("") : part.v || "")).join("");
            const token = { t: "redir", fd, op: "<<", delim, quoted, strip, body: "" };
            this.pending.push(token);
            return token;
        }
        if (is("&>>")) return redir(3, "&>>");
        if (is("&>")) return redir(2, "&>");
        if (is(">>")) return redir(2, ">>");
        if (is(">&") || is("<&")) {
            const to = /^\d+/.exec(s.slice(at + 2, at + 6));
            if (to) return redir(2 + to[0].length, "dup", { to: Number(to[0]) });
            return redir(2, "&>");
        }
        if (is(">|")) return redir(2, ">");
        if (is(">")) return redir(1, ">");
        if (is("<")) return redir(1, "<");
        if (fd !== null) { this.i -= String(fd).length; return null; }
        if (is("|&")) { this.i += 2; return { t: "op", v: "|&" }; }
        if (is(";;") || is(";&") || is(";|")) { this.i += 2; return { t: "op", v: s.slice(at, at + 2) }; }
        const c = s[at];
        if (c === "|" || c === "&" || c === ";" || c === "(" || c === ")") { this.i++; return { t: "op", v: c }; }
        return null;
    }

    heredocs() {
        const s = this.s;
        for (const token of this.pending) {
            let body = "";
            for (;;) {
                if (this.i >= s.length) throw new Incomplete("here document");
                let end = s.indexOf("\n", this.i);
                const last = end < 0;
                if (last) end = s.length;
                let line = s.slice(this.i, end);
                this.i = last ? end : end + 1;
                if (token.strip) line = line.replace(/^\t+/, "");
                if (line === token.delim) break;
                if (last) throw new Incomplete("here document");
                body += line + "\n";
            }
            token.body = body;
        }
        this.pending = [];
    }

    word() {
        const s = this.s, parts = [], start = this.i;
        let lit = "";
        const flush = () => { if (lit) { parts.push({ k: "lit", v: lit }); lit = ""; } };
        while (this.i < s.length) {
            const c = s[this.i];
            if (META.has(c)) break;
            if (c === "\\") {
                if (this.i + 1 >= s.length) throw new Incomplete("line");
                if (s[this.i + 1] === "\n") { this.i += 2; continue; }
                flush(); parts.push({ k: "q", v: s[this.i + 1] }); this.i += 2; continue;
            }
            if (c === "'") {
                const end = s.indexOf("'", this.i + 1);
                if (end < 0) throw new Incomplete("quote");
                flush(); parts.push({ k: "q", v: s.slice(this.i + 1, end) }); this.i = end + 1; continue;
            }
            if (c === '"') { flush(); parts.push(this.dquote()); continue; }
            if (c === "$" && s[this.i + 1] === "'") { flush(); parts.push({ k: "q", v: this.ansiC() }); continue; }
            if (c === "$") {
                const part = this.dollar();
                if (part) { flush(); parts.push(part); } else { lit += "$"; this.i++; }
                continue;
            }
            if (c === "`") { flush(); parts.push(this.backtick()); continue; }
            lit += c; this.i++;
        }
        flush();
        /* The text as it was typed, for printing a function back (functions NAME). */
        parts.raw = s.slice(start, this.i);
        return { t: "word", parts };
    }

    dquote() {
        const s = this.s, parts = [];
        let lit = "";
        const flush = () => { if (lit) { parts.push({ k: "q", v: lit }); lit = ""; } };
        this.i++;
        for (;;) {
            if (this.i >= s.length) throw new Incomplete("dquote");
            const c = s[this.i];
            if (c === '"') { this.i++; break; }
            if (c === "\\") {
                const next = s[this.i + 1];
                if (next === undefined) throw new Incomplete("dquote");
                if (next === "\n") { this.i += 2; continue; }
                if ("$`\"\\".includes(next)) { lit += next; this.i += 2; continue; }
                lit += "\\"; this.i++; continue;
            }
            if (c === "$") {
                const part = this.dollar();
                if (part) { flush(); parts.push(part); } else { lit += "$"; this.i++; }
                continue;
            }
            if (c === "`") { flush(); parts.push(this.backtick()); continue; }
            lit += c; this.i++;
        }
        flush();
        return { k: "dq", parts };
    }

    /** $'text with \n and \x41 escapes' */
    ansiC() {
        const s = this.s;
        let out = "";
        this.i += 2;
        for (;;) {
            if (this.i >= s.length) throw new Incomplete("quote");
            const c = s[this.i];
            if (c === "'") { this.i++; return out; }
            if (c !== "\\") { out += c; this.i++; continue; }
            const rest = s.slice(this.i + 1, this.i + 10);
            let m;
            if ((m = /^x([0-9a-fA-F]{1,2})/.exec(rest))) { out += String.fromCharCode(parseInt(m[1], 16)); this.i += 1 + m[0].length; continue; }
            if ((m = /^u([0-9a-fA-F]{1,4})/.exec(rest)) || (m = /^U([0-9a-fA-F]{1,8})/.exec(rest))) { out += String.fromCodePoint(parseInt(m[1], 16)); this.i += 1 + m[0].length; continue; }
            if ((m = /^[0-7]{1,3}/.exec(rest))) { out += String.fromCharCode(parseInt(m[0], 8)); this.i += 1 + m[0].length; continue; }
            const map = { n: "\n", t: "\t", r: "\r", e: "\x1b", E: "\x1b", a: "\x07", b: "\b", f: "\f", v: "\v", "\\": "\\", "'": "'", '"': '"' };
            const next = s[this.i + 1];
            if (next === undefined) throw new Incomplete("quote");
            out += next in map ? map[next] : "\\" + next;
            this.i += 2;
        }
    }

    /** Index of the ")" that closes the "(" at `open`. */
    closeParen(open) {
        const s = this.s;
        let depth = 0;
        for (let i = open; i < s.length; i++) {
            const c = s[i];
            if (c === "\\") { i++; continue; }
            if (c === "'") { const end = s.indexOf("'", i + 1); if (end < 0) break; i = end; continue; }
            if (c === '"') {
                for (i++; i < s.length && s[i] !== '"'; i++) if (s[i] === "\\") i++;
                continue;
            }
            if (c === "(") depth++;
            if (c === ")" && --depth === 0) return i;
        }
        throw new Incomplete("command substitution");
    }

    dollar() {
        const s = this.s, at = this.i, next = s[at + 1];
        if (next === "(") {
            const end = this.closeParen(at + 1);
            if (s[at + 2] === "(" && s[end - 1] === ")") {
                const inner = s.slice(at + 3, end - 1);
                let depth = 0, ok = true;
                for (const c of inner) { if (c === "(") depth++; if (c === ")" && --depth < 0) { ok = false; break; } }
                if (ok && depth === 0) { this.i = end + 1; return { k: "arith", src: inner }; }
            }
            this.i = end + 1;
            return { k: "cmd", src: s.slice(at + 2, end) };
        }
        if (next === "{") {
            let depth = 0, end = -1;
            for (let i = at + 1; i < s.length; i++) {
                if (s[i] === "\\") { i++; continue; }
                if (s[i] === "{") depth++;
                if (s[i] === "}" && --depth === 0) { end = i; break; }
            }
            if (end < 0) throw new Incomplete("brace");
            const inner = s.slice(at + 2, end);
            this.i = end + 1;
            let m;
            if ((m = /^#([A-Za-z_][A-Za-z0-9_]*|[@*#?0-9])$/.exec(inner))) return { k: "var", name: m[1], len: true };
            m = /^([A-Za-z_][A-Za-z0-9_]*|[@*#?$!0-9])(.*)$/s.exec(inner);
            if (!m) throw new ParseError("${" + inner + "}");
            const name = m[1], rest = m[2];
            if (rest === "") return { k: "var", name };
            let op;
            if ((op = /^(:-|:=|:\+|-|\+)(.*)$/s.exec(rest))) return { k: "var", name, op: op[1], arg: op[2] };
            if ((op = /^(##|#|%%|%)(.*)$/s.exec(rest))) return { k: "var", name, op: op[1], arg: op[2] };
            if ((op = /^:(-?\d+)(?::(-?\d+))?$/.exec(rest))) return { k: "var", name, op: "sub", from: Number(op[1]), count: op[2] === undefined ? null : Number(op[2]) };
            if ((op = /^(\/\/?)((?:[^/\\]|\\.)*)(?:\/(.*))?$/s.exec(rest))) return { k: "var", name, op: op[1], arg: op[2], rep: op[3] || "" };
            throw new ParseError("${" + inner + "}");
        }
        if (next !== undefined && "?#$!@*0123456789".includes(next)) { this.i += 2; return { k: "var", name: next }; }
        const m = NAME.exec(s.slice(at + 1, at + 200));
        if (m) { this.i += 1 + m[0].length; return { k: "var", name: m[0] }; }
        return null;
    }

    backtick() {
        const s = this.s;
        let src = "";
        this.i++;
        for (;;) {
            if (this.i >= s.length) throw new Incomplete("backquote");
            const c = s[this.i];
            if (c === "`") { this.i++; return { k: "cmd", src }; }
            if (c === "\\" && "`\\$".includes(s[this.i + 1] || "")) { src += s[this.i + 1]; this.i += 2; continue; }
            src += c; this.i++;
        }
    }
}

class Parser {
    constructor(tokens) { this.t = tokens; this.i = 0; }

    peek() { return this.t[this.i]; }
    next() { return this.t[this.i++]; }
    done() { return this.i >= this.t.length; }
    isOp(v) { const tok = this.peek(); return !!tok && tok.t === "op" && tok.v === v; }

    /** The token is the bare word `text`, so it can be a keyword. */
    wordIs(text) {
        const tok = this.peek();
        return !!tok && tok.t === "word" && tok.parts.length === 1 && tok.parts[0].k === "lit" && tok.parts[0].v === text;
    }

    bareWord() {
        const tok = this.peek();
        return tok && tok.t === "word" && tok.parts.length === 1 && tok.parts[0].k === "lit" ? tok.parts[0].v : null;
    }

    near() {
        const tok = this.peek();
        if (!tok) return "\\n";
        if (tok.t === "op") return tok.v === "\n" ? "\\n" : tok.v;
        if (tok.t === "redir") return tok.op;
        return this.bareWord() || "word";
    }

    skipLines() { while (this.isOp("\n")) this.i++; }

    expect(text) {
        if (this.done()) throw new Incomplete(text);
        if (!this.wordIs(text)) throw new ParseError(this.near());
        this.i++;
    }

    program() {
        const list = this.list([]);
        if (!this.done()) throw new ParseError(this.near());
        return list;
    }

    list(stops) {
        const items = [];
        for (;;) {
            while (this.isOp("\n") || this.isOp(";")) this.i++;
            if (this.done() || this.isOp(")") || this.isOp(";;") || this.isOp(";&") || this.isOp(";|")) break;
            const word = this.bareWord();
            if (word !== null && stops.includes(word)) break;
            items.push(this.andOr());
            if (this.isOp(";") || this.isOp("\n")) continue;
            if (this.isOp("&")) throw new ParseError("&");
            break;
        }
        return { type: "list", items };
    }

    andOr() {
        const first = this.pipeline(), rest = [];
        while (this.isOp("&&") || this.isOp("||")) {
            const op = this.next().v;
            this.skipLines();
            if (this.done()) throw new Incomplete(op);
            rest.push({ op, pipeline: this.pipeline() });
        }
        return { type: "andor", first, rest };
    }

    pipeline() {
        let negate = false;
        if (this.wordIs("!")) { this.i++; negate = true; }
        const cmds = [this.command()];
        while (this.isOp("|") || this.isOp("|&")) {
            const both = this.next().v === "|&";
            if (both) cmds[cmds.length - 1].redirs.push({ fd: 2, op: "dup", to: 1 });
            this.skipLines();
            if (this.done()) throw new Incomplete("pipe");
            cmds.push(this.command());
        }
        return { type: "pipeline", negate, cmds };
    }

    redirs() {
        const list = [];
        while (this.peek() && this.peek().t === "redir") list.push(this.redir());
        return list;
    }

    redir() {
        const tok = this.next();
        if (tok.op === "dup") return { fd: tok.fd === null ? 1 : tok.fd, op: "dup", to: tok.to };
        if (tok.op === "<<") return { fd: 0, op: "<<", body: tok.body, quoted: tok.quoted };
        const target = this.peek();
        if (!target || target.t !== "word") throw new ParseError(this.near());
        this.i++;
        return { fd: tok.fd, op: tok.op, target: target.parts };
    }

    command() {
        if (this.done()) throw new Incomplete("command");
        if (this.peek().t === "arith") return { type: "arith", src: this.next().src, redirs: this.redirs() };
        if (this.isOp("(")) {
            this.i++;
            const body = this.list([]);
            if (this.done()) throw new Incomplete("(");
            if (!this.isOp(")")) throw new ParseError(this.near());
            this.i++;
            return { type: "group", subshell: true, body, redirs: this.redirs() };
        }
        const word = this.bareWord();
        if (word === "{") {
            this.i++;
            const body = this.list(["}"]);
            this.expect("}");
            return { type: "group", subshell: false, body, redirs: this.redirs() };
        }
        if (word === "if") return this.ifClause();
        if (word === "for") return this.forClause();
        if (word === "while" || word === "until") return this.whileClause();
        if (word === "case") return this.caseClause();
        if (word !== null && RESERVED.has(word) && word !== "!") throw new ParseError(word);
        if (word === "function") { this.i++; return this.funcDef(this.funcName()); }
        if (word !== null && NAME.test(word) && this.t[this.i + 1] && this.t[this.i + 1].t === "op" && this.t[this.i + 1].v === "(" &&
            this.t[this.i + 2] && this.t[this.i + 2].t === "op" && this.t[this.i + 2].v === ")") {
            return this.funcDef(this.funcName());
        }
        return this.simple();
    }

    funcName() {
        const name = this.bareWord();
        if (name === null) throw new ParseError(this.near());
        this.i++;
        if (this.isOp("(")) { this.i++; if (!this.isOp(")")) throw new ParseError(this.near()); this.i++; }
        return name;
    }

    funcDef(name) {
        this.skipLines();
        if (this.done()) throw new Incomplete("function");
        if (!this.wordIs("{")) throw new ParseError(this.near());
        this.i++;
        const body = this.list(["}"]);
        this.expect("}");
        return { type: "function", name, body, redirs: [] };
    }

    ifClause() {
        this.i++;
        const clauses = [];
        let orElse = null;
        for (;;) {
            const cond = this.list(["then"]);
            this.expect("then");
            const body = this.list(["elif", "else", "fi"]);
            clauses.push({ cond, body });
            if (this.wordIs("elif")) { this.i++; continue; }
            break;
        }
        if (this.wordIs("else")) { this.i++; orElse = this.list(["fi"]); }
        this.expect("fi");
        return { type: "if", clauses, orElse, redirs: this.redirs() };
    }

    /** case WORD in PATTERN|PATTERN) commands ;; ... esac. ;& runs the next commands too, ;| goes on testing. */
    caseClause() {
        this.i++;
        const subject = this.peek();
        if (!subject) throw new Incomplete("case");
        if (subject.t !== "word") throw new ParseError(this.near());
        this.i++;
        this.skipLines();
        this.expect("in");
        const clauses = [];
        for (;;) {
            while (this.isOp("\n") || this.isOp(";")) this.i++;
            if (this.done()) throw new Incomplete("case");
            if (this.wordIs("esac")) { this.i++; break; }
            if (this.isOp("(")) this.i++;
            const patterns = [];
            for (;;) {
                const tok = this.peek();
                if (!tok) throw new Incomplete("case");
                if (tok.t !== "word") throw new ParseError(this.near());
                patterns.push(tok.parts);
                this.i++;
                if (!this.isOp("|")) break;
                this.i++;
            }
            if (this.done()) throw new Incomplete("case");
            if (!this.isOp(")")) throw new ParseError(this.near());
            this.i++;
            const body = this.list(["esac"]);
            let end = ";;";
            if (this.done()) throw new Incomplete("case");
            if (this.isOp(";;") || this.isOp(";&") || this.isOp(";|")) end = this.next().v;
            else if (!this.wordIs("esac")) throw new ParseError(this.near());
            clauses.push({ patterns, body, end });
        }
        return { type: "case", word: subject.parts, clauses, redirs: this.redirs() };
    }

    forClause() {
        this.i++;
        if (this.peek() && this.peek().t === "arith") {
            /* for (( start; test; step )) do ... done */
            const src = this.next().src, parts = src.split(";");
            if (parts.length !== 3) throw new ParseError("((");
            while (this.isOp(";") || this.isOp("\n")) this.i++;
            this.expect("do");
            const body = this.list(["done"]);
            this.expect("done");
            return { type: "cfor", src, init: parts[0], cond: parts[1], step: parts[2], body, redirs: this.redirs() };
        }
        const name = this.bareWord();
        if (name === null || !NAME.test(name)) { if (this.done()) throw new Incomplete("for"); throw new ParseError(this.near()); }
        this.i++;
        let items = null;
        this.skipLines();
        if (this.wordIs("in")) {
            this.i++;
            items = [];
            while (this.peek() && this.peek().t === "word") items.push(this.next().parts);
        }
        while (this.isOp(";") || this.isOp("\n")) this.i++;
        this.expect("do");
        const body = this.list(["done"]);
        this.expect("done");
        return { type: "for", name, items, body, redirs: this.redirs() };
    }

    whileClause() {
        const until = this.next().parts[0].v === "until";
        const cond = this.list(["do"]);
        this.expect("do");
        const body = this.list(["done"]);
        this.expect("done");
        return { type: "while", until, cond, body, redirs: this.redirs() };
    }

    simple() {
        const assigns = [], words = [], redirs = [];
        for (;;) {
            const tok = this.peek();
            if (!tok) break;
            if (tok.t === "redir") { redirs.push(this.redir()); continue; }
            if (tok.t !== "word") break;
            const first = tok.parts[0];
            /* a } of its own ends the command, as in zsh: { echo hi } */
            if (tok.parts.length === 1 && first.k === "lit" && first.v === "}" && (words.length || assigns.length)) break;
            const m = !words.length && first && first.k === "lit" ? /^([A-Za-z_][A-Za-z0-9_]*)(\+?)=/.exec(first.v) : null;
            if (m) {
                const rest = first.v.slice(m[0].length);
                assigns.push({ name: m[1], add: m[2] === "+", raw: tok.parts.raw, parts: (rest ? [{ k: "lit", v: rest }] : []).concat(tok.parts.slice(1)) });
            } else words.push(tok.parts);
            this.i++;
        }
        if (!assigns.length && !words.length && !redirs.length) throw new ParseError(this.near());
        return { type: "simple", assigns, words, redirs };
    }
}

/** A command line as a tree. Throws Incomplete when more lines are needed. */
export function parse(src) {
    return new Parser(new Lexer(src).run()).program();
}

/** One word, as the text inside a ${VAR:-word}. */
export function parseWordText(text) {
    const lexer = new Lexer('"' + text.replace(/(["\\])/g, "\\$1").replace(/\\\\\$/g, "\\$") + '"');
    return [lexer.dquote()];
}

/** The word under the cursor, for completion. */
export function wordAt(line, pos) {
    let start = 0, quote = null, first = true, wordIndex = 0;
    for (let i = 0; i < pos; i++) {
        const c = line[i];
        if (quote) { if (c === quote) quote = null; else if (c === "\\" && quote === '"') i++; continue; }
        if (c === "'" || c === '"') { quote = c; continue; }
        if (c === "\\") { i++; continue; }
        if (c === " " || c === "\t") { start = i + 1; if (i > 0 && line[i - 1] !== " " && line[i - 1] !== "\t") wordIndex++; continue; }
        if (c === "|" || c === ";" || c === "&" || c === "(" || c === "\n") { start = i + 1; wordIndex = 0; first = true; continue; }
        if (c === "<" || c === ">") { start = i + 1; continue; }
    }
    const head = line.slice(0, start);
    const lastSep = Math.max(head.lastIndexOf("|"), head.lastIndexOf(";"), head.lastIndexOf("&"), head.lastIndexOf("("), head.lastIndexOf("\n"));
    const segment = head.slice(lastSep + 1);
    first = segment.trim() === "" && !/[<>]\s*$/.test(head);
    const command = first ? null : (segment.trim().split(/\s+/)[0] || null);
    return { start, text: line.slice(start, pos), first, command, afterRedirect: /[<>]\s*$/.test(head) };
}
