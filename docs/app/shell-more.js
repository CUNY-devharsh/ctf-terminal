/*
 * CTF Terminal: more built-in commands of the shell, as zsh has them.
 * SPDX-License-Identifier: GPL-2.0-or-later
 *
 * bye, chdir, builtin; typeset, declare, local, readonly, integer, float;
 * let, getopts, print; pushd, popd, dirs; functions, unfunction, whence,
 * where; trap, umask. The shell itself (shell.js) keeps what they need:
 * the attributes of variables, the scopes of functions, the folder stack,
 * the traps. This file gets the pieces of shell.js it uses handed in, so
 * that the two files do not import each other in a circle.
 */

/* The built-in commands of zsh 5.9. A command of this terminal with one of these names counts as a built-in. */
const ZSH_BUILTINS = new Set(("- . : [ alias autoload bg bindkey break builtin bye cd chdir command compadd comparguments compcall compctl compdescribe compfiles "
    + "compgroups compquote compset comptags comptry compvalues continue declare dirs disable disown echo echotc echoti emulate enable eval exec exit export false fc fg "
    + "float functions getln getopts hash history integer jobs kill let limit local log logout noglob popd print printf private pushd pushln pwd r read readonly rehash "
    + "return sched set setopt shift source suspend test times trap true ttyctl type typeset ulimit umask unalias unfunction unhash unlimit unset unsetopt vared wait "
    + "whence where which zcompile zformat zle zmodload zparseopts zregexparse zstyle").split(" "));
const RESERVED = new Set(["!", "[[", "{", "}", "case", "coproc", "declare", "do", "done", "elif", "else", "end", "esac", "export", "fi", "float", "for", "foreach", "function", "if", "integer", "local", "nocorrect",
    "readonly", "repeat", "select", "then", "time", "typeset", "until", "while"]);
const TYPESET_LIKE = new Set(["typeset", "declare", "local", "readonly", "integer", "float", "export"]);
const SIGNALS = ["EXIT", "HUP", "INT", "QUIT", "ILL", "TRAP", "ABRT", "BUS", "FPE", "KILL", "USR1", "SEGV", "USR2", "PIPE", "ALRM", "TERM", "STKFLT", "CHLD", "CONT", "STOP", "TSTP", "TTIN", "TTOU",
    "URG", "XCPU", "XFSZ", "VTALRM", "PROF", "WINCH", "POLL", "PWR", "SYS", "ZERR", "DEBUG"];

/** A function as zsh prints it: one command on a line, a tab for each level. */
export function functionText(name, body) {
    const tab = (depth) => "\t".repeat(depth);
    const redirText = (r) => {
        if (r.op === "dup") return `${r.fd}>&${r.to}`;
        if (r.op === "<<") return `<< EOF\n${r.body}EOF`;
        const std = r.op.startsWith("<") ? 0 : 1;
        return `${r.fd !== null && r.fd !== undefined && r.fd !== std ? r.fd : ""}${r.op} ${r.target.raw !== undefined ? r.target.raw : ""}`;
    };
    const redirs = (node) => (node.redirs && node.redirs.length ? " " + node.redirs.map(redirText).join(" ") : "");
    const list = (node, depth) => node.items.map((item) => tab(depth) + andor(item, depth)).join("\n");
    const andor = (item, depth) => [pipeline(item.first, depth), ...item.rest.map((next) => `${next.op} ${pipeline(next.pipeline, depth)}`)].join(" ");
    const pipeline = (node, depth) => (node.negate ? "! " : "") + node.cmds.map((cmd) => command(cmd, depth)).join(" | ");
    const block = (node, depth) => (node.items.length ? list(node, depth + 1) + "\n" : "");
    function command(node, depth) {
        switch (node.type) {
            case "simple": {
                const words = node.words.map((w) => (w.raw !== undefined ? w.raw : ""));
                let text = [...node.assigns.map((a) => a.raw), ...words].join(" ");
                /* zsh leaves a space after a command that only sets variables, and after typeset NAME=VALUE */
                if ((!words.length && node.assigns.length) || (TYPESET_LIKE.has(words[0]) && words.slice(1).some((w) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w)))) text += " ";
                return text + redirs(node);
            }
            case "group": return (node.subshell ? "(\n" : "{\n") + block(node.body, depth) + tab(depth) + (node.subshell ? ")" : "}") + redirs(node);
            case "if": {
                let text = "";
                node.clauses.forEach((clause, k) => {
                    text += `${k ? tab(depth) + "elif" : "if"} ${list(clause.cond, 0).replace(/\n/g, "\n" + tab(depth + 1))}\n${tab(depth)}then\n${block(clause.body, depth)}`;
                });
                if (node.orElse) text += `${tab(depth)}else\n${block(node.orElse, depth)}`;
                return text + tab(depth) + "fi" + redirs(node);
            }
            case "for": return `for ${node.name}${node.items ? " in " + node.items.map((w) => w.raw).join(" ") : ""}\n${tab(depth)}do\n${block(node.body, depth)}${tab(depth)}done${redirs(node)}`;
            case "while": return `${node.until ? "until" : "while"} ${list(node.cond, 0).replace(/\n/g, "\n" + tab(depth + 1))}\n${tab(depth)}do\n${block(node.body, depth)}${tab(depth)}done${redirs(node)}`;
            case "function": return `${node.name} () {\n${block(node.body, depth)}${tab(depth)}}`;
            case "arith": return `((${node.src}))${redirs(node)}`;
            case "cfor": return `for ((${node.src.trimStart()})) do\n${block(node.body, depth)}${tab(depth)}done${redirs(node)}`;
            case "case": {
                let text = `case ${node.word.raw} in\n`;
                for (const clause of node.clauses) {
                    const lines = clause.body.items.map((item) => andor(item, depth + 2));
                    text += `${tab(depth + 1)}(${clause.patterns.map((pattern) => pattern.raw).join(" | ")}) ${lines.join("\n" + tab(depth + 2))} ${clause.end}\n`;
                }
                return text + tab(depth) + "esac" + redirs(node);
            }
        }
        return "";
    }
    return name === null ? list(body, 0) : `${name} () {\n${block(body, 0)}}`;
}

/** A glob pattern (* ? [abc]) as a test for a whole name. */
function globTest(pattern) {
    let source = "";
    for (let i = 0; i < pattern.length; i++) {
        const ch = pattern[i];
        if (ch === "*") source += ".*";
        else if (ch === "?") source += ".";
        else if (ch === "[") {
            const end = pattern.indexOf("]", i + 2);
            if (end < 0) { source += "\\["; continue; }
            let set = pattern.slice(i + 1, end);
            if (set[0] === "!" || set[0] === "^") set = "^" + set.slice(1);
            source += "[" + set.replace(/\\/g, "\\\\") + "]";
            i = end;
        } else source += ch.replace(/[.+^${}()|\\\]]/g, "\\$&");
    }
    const re = new RegExp("^(?:" + source + ")$", "s");
    return (text) => re.test(text);
}

/** The escapes of print and echo, as bytes: \n \t \a \b \e \f \r \v \\ \0NNN \xHH \uHHHH. \c ends the output. */
function escapeBytes(text) {
    const bytes = [];
    const encoder = new TextEncoder();
    const put = (s) => { for (const b of encoder.encode(s)) bytes.push(b); };
    let stop = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch !== "\\" || i + 1 >= text.length) { put(ch.codePointAt(0) > 0xffff ? text.slice(i, i + 2) : ch); if (ch.codePointAt(0) > 0xffff) i++; continue; }
        const e = text[++i];
        const simple = { n: 10, t: 9, a: 7, b: 8, e: 27, E: 27, f: 12, r: 13, v: 11, "\\": 92 }[e];
        if (simple !== undefined) { bytes.push(simple); continue; }
        if (e === "c") { stop = true; break; }
        if (e === "0" || (e >= "1" && e <= "7")) {
            /* at most three octal digits, and a zero in front is one of them: print '\\0101' is a backspace and a 1 */
            let digits = e;
            while (digits.length < 3 && i + 1 < text.length && text[i + 1] >= "0" && text[i + 1] <= "7") digits += text[++i];
            bytes.push(parseInt(digits, 8) & 255);
            continue;
        }
        if (e === "x") {
            let digits = "";
            while (digits.length < 2 && i + 1 < text.length && /[0-9a-fA-F]/.test(text[i + 1])) digits += text[++i];
            if (digits) bytes.push(parseInt(digits, 16)); else put("\\x");
            continue;
        }
        if (e === "u" || e === "U") {
            let digits = "";
            const most = e === "u" ? 4 : 8;
            while (digits.length < most && i + 1 < text.length && /[0-9a-fA-F]/.test(text[i + 1])) digits += text[++i];
            if (digits && parseInt(digits, 16) <= 0x10ffff) put(String.fromCodePoint(parseInt(digits, 16))); else put("\\" + e + digits);
            continue;
        }
        put("\\" + e);
    }
    return { bytes: Uint8Array.from(bytes), stop };
}

export function registerMore(sh, { ExitSignal, parse, quote }) {
    const add = (name, summary, run) => sh.register(name, run, { summary, group: "shell" });
    /* A mistake in how a command was called: a message, a pointer to the manual page for a wrong option, and status 1 as in zsh. */
    class Bad extends Error {}
    const guard = (run) => async (c) => {
        try { return await run(c); }
        catch (e) {
            if (!(e instanceof Bad)) throw e;
            c.err(`${c.name}: ${e.message}\n`);
            if (/^bad option/.test(e.message)) c.err(`Try '${c.name} --help' for the options.\n`);
            return 1;
        }
    };
    const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
    const home = (path) => { const h = sh.env.HOME; return h && h !== "/" && (path === h || path.startsWith(h + "/")) ? "~" + path.slice(h.length) : path; };
    const isBuiltin = (name) => { const cmd = sh.commands.get(name); return !!cmd && (cmd.group === "shell" || ZSH_BUILTINS.has(name)); };

    add("bye", "leave the shell, as exit does", (c) => { throw new ExitSignal(Number(c.args[0] || sh.status) | 0); });
    add("chdir", "change the current folder, as cd does", (c) => sh.invoke(["cd", ...c.args], c.io));
    add("builtin", "run a built-in command of the shell, not a function with its name", (c) => {
        if (!c.args.length) return 0;
        const name = c.args[0];
        if (!isBuiltin(name)) { c.err(`zsh: no such builtin: ${name}\n`); return 1; }
        return sh.callCommand(sh.commands.get(name), c.args, c.io);
    });

    /* ------------------------------------------- typeset and its family */

    const flagText = (name) => {
        const a = sh.attrs.get(name) || {};
        let text = "";
        if (a.i !== undefined) text += a.i === 10 ? " -i" : ` -i${a.i}`;
        if (a.F !== undefined) text += " -F";
        if (a.E !== undefined) text += " -E";
        if (a.L !== undefined) text += ` -L${a.L}`;
        if (a.R !== undefined) text += ` -R${a.R}`;
        if (a.Z !== undefined) text += ` -Z${a.Z}`;
        if (a.l) text += " -l";
        if (a.u) text += " -u";
        if (a.r) text += " -r";
        return text;
    };
    const definition = (name) => {
        const a = sh.attrs.get(name) || {};
        let value = sh.env[name] === undefined ? "" : sh.env[name];
        if (a.raw !== undefined) value = a.raw;
        else if (a.i !== undefined && a.i !== 10) { try { value = String(sh.arith(value)); } catch (e) { /* shown as it is kept */ } }
        return `${sh.exported.has(name) ? "export" : "typeset"}${flagText(name)} ${name}=${quote(value)}`;
    };
    const printFunctions = (c, names) => {
        let status = 0;
        for (const name of names.length ? names : [...sh.functions.keys()].sort()) {
            if (sh.functions.has(name)) c.out(functionText(name, sh.functions.get(name)) + "\n"); else status = 1;
        }
        return status;
    };

    /** typeset, declare, local, readonly, integer, float: preset holds what the name of the command itself says. */
    const typeset = (c, preset) => {
        const on = { ...preset }, off = {};
        let i = 0, print = false, functions = false, global = false;
        const args = c.args;
        for (; i < args.length; i++) {
            const arg = args[i];
            if (arg === "--") { i++; break; }
            if (arg.length < 2 || (arg[0] !== "-" && arg[0] !== "+")) break;
            const plus = arg[0] === "+";
            for (let k = 1; k < arg.length; k++) {
                const letter = arg[k];
                /* the number of -i16, or of -i 16 when the letter ends its word */
                const number = (unset) => {
                    const m = /^\d+/.exec(arg.slice(k + 1));
                    if (m) { k += m[0].length; return Number(m[0]); }
                    if (k === arg.length - 1 && /^\d+$/.test(args[i + 1] || "")) return Number(args[++i]);
                    return unset;
                };
                if (plus) { if ("xrilu".includes(letter)) off[letter] = true; else if (letter === "f") functions = true; else throw new Bad(`bad option: +${letter}`); continue; }
                if (letter === "p") print = true;
                else if (letter === "f") functions = true;
                else if (letter === "g") global = true;
                else if (letter === "x" || letter === "r" || letter === "l" || letter === "u") on[letter] = true;
                else if (letter === "h" || letter === "H" || letter === "t" || letter === "U") { /* taken, with no effect here */ }
                else if (letter === "i") { on.i = number(10); if (on.i < 2 || on.i > 36) throw new Bad(`invalid base (must be 2 to 36 inclusive): ${on.i}`); delete on.F; delete on.E; }
                else if (letter === "F" || letter === "E") { on[letter] = number(10); delete on.i; delete on[letter === "F" ? "E" : "F"]; }
                else if (letter === "Z" || letter === "L" || letter === "R") on[letter] = number(0);
                else if (letter === "a" || letter === "A") throw new Bad("arrays are not part of this shell. A variable holds one text.");
                else throw new Bad(`bad option: -${letter}`);
            }
        }
        const names = args.slice(i);
        if (functions) return printFunctions(c, names);
        const attrKeys = Object.keys(on).filter((key) => key !== "x");
        if (!names.length) {
            const has = (name) => attrKeys.every((key) => (sh.attrs.get(name) || {})[key] !== undefined) && (!on.x || sh.exported.has(name));
            for (const name of Object.keys(sh.env).sort()) {
                if ((attrKeys.length || on.x) && !has(name)) continue;
                c.out(print ? definition(name) + "\n" : `${name}=${quote(sh.env[name])}\n`);
            }
            return 0;
        }
        let status = 0;
        for (const word of names) {
            const at = word.indexOf("=");
            const name = at < 0 ? word : word.slice(0, at), value = at < 0 ? undefined : word.slice(at + 1);
            if (!NAME.test(name)) { c.err(`${c.name}: not an identifier: ${name}\n`); status = 1; continue; }
            if (print && value === undefined) {
                if (sh.env[name] === undefined) { c.err(`${c.name}: no such variable: ${name}\n`); status = 1; } else c.out(definition(name) + "\n");
                continue;
            }
            const changes = attrKeys.length || on.x || Object.keys(off).length;
            const inFunction = !global && sh.functionScope() !== null;
            /* typeset NAME at the top, for a variable that is there: show it */
            if (value === undefined && !changes && !inFunction && sh.env[name] !== undefined) { c.out(`${name}=${quote(sh.env[name])}\n`); continue; }
            const before = sh.attrs.get(name);
            if (before && before.r && (value !== undefined || on.r === undefined || inFunction) && !off.r) {
                if (value !== undefined || inFunction) throw new Error(`read-only variable: ${name}`);
            }
            const fresh = inFunction ? !sh.functionScope().vars.has(name) && sh.makeLocal(name) : false;
            const attr = { ...(fresh ? {} : sh.attrs.get(name) || {}) };
            const given = attr.raw !== undefined ? attr.raw : sh.env[name];
            delete attr.raw;
            for (const key of attrKeys) attr[key] = on[key];
            if (on.i !== undefined) { delete attr.F; delete attr.E; }
            if (on.F !== undefined) { delete attr.i; delete attr.E; }
            if (on.E !== undefined) { delete attr.i; delete attr.F; }
            for (const key of Object.keys(off)) if (key !== "x") delete attr[key];
            const readonly = attr.r;
            delete attr.r;
            if (Object.keys(attr).length) sh.attrs.set(name, attr); else sh.attrs.delete(name);
            /* the value: the one given, else the one the variable has, shaped by its new attributes */
            if (value !== undefined) sh.setVar(name, value);
            else if (given !== undefined) { if (changes) sh.setVar(name, given); }
            else sh.setVar(name, "");
            if (readonly) sh.attrs.set(name, { ...(sh.attrs.get(name) || {}), r: true });
            if (on.x) sh.exported.add(name);
            if (off.x) sh.exported.delete(name);
        }
        return status;
    };
    add("typeset", "say what kind a variable is: typeset -i n=5, typeset -r KEY=value, typeset -p NAME", guard((c) => typeset(c, {})));
    add("declare", "the same as typeset", guard((c) => typeset(c, {})));
    add("local", "make a variable that lives until the function ends: local name=value", guard((c) => typeset(c, {})));
    add("readonly", "make a variable that cannot be changed: readonly NAME=value", guard((c) => typeset(c, { r: true })));
    add("integer", "make a variable that holds a whole number: integer n=5; n=n+1", guard((c) => typeset(c, { i: 10 })));
    add("float", "make a variable that holds a decimal number: float x=1.5", guard((c) => typeset(c, { E: 10 })));

    /* ----------------------------------------------------- arithmetic */

    add("let", "work out arithmetic: let 'x = 3 + 4' 'y = x * 2'", (c) => {
        if (!c.args.length) { c.err("let: not enough arguments\n"); return 1; }
        let value = 0n;
        try { for (const arg of c.args) value = sh.arith(arg); }
        catch (e) {
            if (!/^(bad math expression|division by zero)/.test(e.message)) throw e;
            c.err(`zsh: ${e.message}\n`);
            return 1;
        }
        return (typeof value === "number" ? value === 0 : value === 0n) ? 1 : 0;
    });

    /* -------------------------------------------------------- getopts */

    add("getopts", "read the options of a script one by one: while getopts 'ab:' opt; do ...", (c) => {
        if (c.args.length < 2) { c.err("getopts: not enough arguments\n"); return 1; }
        let optstr = c.args[0];
        const variable = c.args[1];
        const words = c.args.length > 2 ? c.args.slice(2) : sh.params;
        if (!NAME.test(variable)) { c.err(`getopts: not an identifier: ${variable}\n`); return 1; }
        /* OPTIND is the number of the word that is being read. Setting it starts a new reading. */
        let ind = Number(sh.getVar("OPTIND")) || 0, optChar = sh.optChar;
        if (sh.env.OPTIND !== sh.optSeen) optChar = 0;
        if (ind < 1) { ind = 1; optChar = 0; }
        const done = (status) => { sh.setVar("OPTIND", String(ind)); sh.optSeen = sh.env.OPTIND; sh.optChar = optChar; return status; };
        if (words.length < ind) return done(1);
        const quiet = optstr[0] === ":";
        if (quiet) optstr = optstr.slice(1);
        let str = words[ind - 1];
        if (!str.length) return done(1);
        if (optChar >= str.length) {
            optChar = 0;
            ind++;
            if (words.length < ind) return done(1);
            str = words[ind - 1];
        }
        if (!optChar) {
            if (str.length < 2 || (str[0] !== "-" && str[0] !== "+")) return done(1);
            if (str === "--") { ind++; return done(1); }
            optChar++;
        }
        const opch = str[optChar++];
        const shown = (str[0] === "+" ? "+" : "") + opch;
        const at = opch === ":" ? -1 : optstr.indexOf(opch);
        if (at < 0) {
            sh.setVar(variable, "?");
            if (quiet) sh.setVar("OPTARG", shown);
            else { c.err(`zsh: bad option: ${str[0]}${opch}\n`); sh.setVar("OPTARG", ""); }
            return done(0);
        }
        if (optstr[at + 1] === ":") {
            let value;
            if (optChar === str.length) {
                if (words.length <= ind) {
                    if (quiet) { sh.setVar(variable, ":"); sh.setVar("OPTARG", shown); return done(0); }
                    sh.setVar(variable, "?");
                    sh.setVar("OPTARG", "");
                    c.err(`zsh: argument expected after ${str[0]}${opch} option\n`);
                    return done(0);
                }
                value = words[ind++];
            } else value = str.slice(optChar);
            optChar = 0;
            ind++;
            sh.setVar("OPTARG", value);
        } else sh.setVar("OPTARG", "");
        sh.setVar(variable, shown);
        return done(0);
    });

    /* ---------------------------------------------------------- print */

    add("print", "print the arguments, with more ways than echo: print -l one per line, print -n no line end", guard(async (c) => {
        const args = c.args;
        const o = {};
        let i = 0, columns, unit = 1, format, pattern, missing = "";
        for (; i < args.length && !missing; i++) {
            const arg = args[i];
            if (arg === "-" || arg === "--") { i++; break; }
            if (arg[0] !== "-" || arg.length < 2) break;
            let stop = false;
            for (let k = 1; k < arg.length && !stop; k++) {
                const letter = arg[k];
                const value = () => {
                    const attached = arg.slice(k + 1);
                    stop = true;
                    if (attached !== "") return attached;
                    if (i + 1 >= args.length) { missing = letter; return ""; }
                    return args[++i];
                };
                if ("nrRlNoOicasDzPb".includes(letter)) o[letter] = true;
                else if (letter === "C") { columns = Number(value()); if (!(columns >= 1)) throw new Bad("bad number of columns"); }
                else if (letter === "u") { unit = Number(value()); if (unit !== 1 && unit !== 2) { c.err(`print: bad file number: ${unit}\n`); return 1; } }
                else if (letter === "f") format = value();
                else if (letter === "x" || letter === "X") value();
                else if (letter === "m") o.m = true;
                else throw new Bad(`bad option: -${letter}`);
            }
        }
        if (missing) { c.err(`print: argument expected: -${missing}\n`); return 1; }
        let words = args.slice(i);
        if (o.m) { if (!words.length) throw new Bad("argument expected: -m"); pattern = globTest(words[0]); words = words.slice(1).filter((w) => pattern(w)); }
        if (o.s || o.z) { if (words.length) sh.history.push(words.join(" ")); return 0; }
        if (format !== undefined) return sh.invoke(["printf", format, ...words], unit === 2 ? { stdin: c.io.stdin, out: c.io.err, err: c.io.err } : c.io);
        if (o.o || o.O) {
            const keyOf = (w) => (o.i ? w.toLowerCase() : w);
            words = [...words].sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0));
            if (o.O) words.reverse();
        }
        if (o.D) words = words.map(home);
        const raw = o.r || o.R;
        let stopped = false;
        const pieces = [];
        for (const w of words) {
            if (raw) { pieces.push(new TextEncoder().encode(w)); continue; }
            const { bytes, stop } = escapeBytes(w);
            pieces.push(bytes);
            /* \c ends the output: nothing after it, no line end */
            if (stop) { stopped = true; break; }
        }
        const text = (bytes) => new TextDecoder().decode(bytes);
        const out = [];
        const put = (value) => out.push(typeof value === "string" ? new TextEncoder().encode(value) : value);
        if (o.N) for (const piece of pieces) { put(piece); put("\0"); }
        else if (o.c || columns !== undefined) {
            /* columns: down the columns, or across with -a. Every column is as wide as the longest word and two spaces. */
            const cells = pieces.map(text);
            let width = Math.max(0, ...cells.map((cell) => cell.length)) + 2;
            const cols = columns !== undefined ? columns : Math.max(1, Math.floor(((c.tty ? c.cols : 0) + 1) / width));
            const rows = Math.ceil(cells.length / cols);
            /* with -C the columns are as wide as the longest word that has another one after it on its line */
            if (columns !== undefined) {
                width = 2;
                cells.forEach((cell, index) => {
                    const lastOnLine = o.a ? index % cols === cols - 1 || index === cells.length - 1 : index + rows >= cells.length;
                    if (!lastOnLine) width = Math.max(width, cell.length + 2);
                });
            }
            for (let r = 0; r < rows; r++) {
                let line = "";
                for (let k = 0; k < cols; k++) {
                    const index = o.a ? r * cols + k : k * rows + r;
                    if (index >= cells.length) continue;
                    const last = o.a ? k === cols - 1 : (k + 1) * rows + r >= cells.length;
                    line += last ? cells[index] : cells[index].padEnd(width);
                }
                put(line + "\n");
            }
        } else {
            pieces.forEach((piece, k) => { if (k) put(o.l ? "\n" : " "); put(piece); });
            if (!o.n && !stopped) put("\n");
        }
        const size = out.reduce((n, piece) => n + piece.length, 0);
        const all = new Uint8Array(size);
        let at = 0;
        for (const piece of out) { all.set(piece, at); at += piece.length; }
        if (unit === 2) c.err(all); else c.out(all);
        return 0;
    }));

    /* ------------------------------------------------ the folder stack */

    const stackText = (c, { long = false, perLine = false, numbered = false } = {}) => {
        const all = [sh.cwd, ...sh.dirStack].map((dir) => (long ? dir : home(dir)));
        if (numbered) return all.map((dir, n) => `${n}\t${dir}\n`).join("");
        return perLine ? all.map((dir) => dir + "\n").join("") : all.join(" ") + "\n";
    };
    const goTo = (c, dir) => {
        const abs = c.path(dir);
        if (!sh.fs.exists(abs)) { c.err(`${c.name}: no such file or directory: ${dir}\n`); return false; }
        if (!sh.fs.isDir(abs)) { c.err(`${c.name}: not a directory: ${dir}\n`); return false; }
        sh.env.OLDPWD = sh.cwd;
        sh.cwd = abs;
        sh.env.PWD = abs;
        return true;
    };
    /** +N counts from the left of the stack, -N from the right; the current folder is number 0 from the left. */
    const entry = (word) => {
        const m = /^([-+])(\d+)$/.exec(word);
        if (!m) return null;
        const size = sh.dirStack.length + 1, n = Number(m[2]);
        return m[1] === "+" ? n : size - 1 - n;
    };
    const quietFlag = (c) => { const q = c.args[0] === "-q"; return { quiet: q, args: q ? c.args.slice(1) : c.args }; };
    add("pushd", "go to a folder and remember the one you leave: pushd DIR, then popd to come back", (c) => {
        const { quiet, args } = quietFlag(c);
        const show = () => { if (!quiet && c.tty) c.out(stackText(c)); return 0; };
        if (!args.length) {
            const here = sh.cwd;
            /* with nothing remembered, pushd alone goes home */
            if (!sh.dirStack.length) { if (!goTo(c, sh.env.HOME || "/")) return 1; sh.dirStack.unshift(here); return show(); }
            const there = sh.dirStack[0];
            if (!goTo(c, there)) return 1;
            sh.dirStack[0] = here;
            return show();
        }
        const n = entry(args[0]);
        if (n !== null) {
            const all = [sh.cwd, ...sh.dirStack];
            if (n < 0 || n >= all.length) { c.err("pushd: no such entry in dir stack\n"); return 1; }
            const turned = [...all.slice(n), ...all.slice(0, n)];
            if (!goTo(c, turned[0])) return 1;
            sh.dirStack = turned.slice(1);
            return show();
        }
        const here = sh.cwd;
        if (!goTo(c, args[0])) return 1;
        sh.dirStack.unshift(here);
        return show();
    });
    add("popd", "go back to the folder that pushd remembered", (c) => {
        const { quiet, args } = quietFlag(c);
        const show = () => { if (!quiet && c.tty) c.out(stackText(c)); return 0; };
        const n = args.length ? entry(args[0]) : 0;
        if (args.length && n === null) { c.err(`popd: bad argument: ${args[0]}\n`); return 1; }
        if (!sh.dirStack.length) { c.err("popd: directory stack empty\n"); return 1; }
        if (n < 0 || n > sh.dirStack.length) { c.err("popd: no such entry in dir stack\n"); return 1; }
        if (n === 0) {
            const there = sh.dirStack[0];
            if (!goTo(c, there)) return 1;
            sh.dirStack.shift();
        } else sh.dirStack.splice(n - 1, 1);
        return show();
    });
    add("dirs", "show the folders that pushd remembered", (c) => {
        const o = { long: false, perLine: false, numbered: false };
        for (const arg of c.args) {
            if (!/^-[clpv]+$/.test(arg)) { c.err(`dirs: bad option: ${arg}\nTry 'dirs --help' for the options.\n`); return 1; }
            if (arg.includes("c")) { sh.dirStack = []; return 0; }
            if (arg.includes("l")) o.long = true;
            if (arg.includes("p")) o.perLine = true;
            if (arg.includes("v")) o.numbered = true;
        }
        c.out(stackText(c, o));
        return 0;
    });

    /* ------------------------------------- functions and what a name is */

    add("functions", "print the functions you have defined: functions, functions NAME", (c) => printFunctions(c, c.args.filter((arg) => arg !== "--")));
    add("unfunction", "remove a function", (c) => {
        let status = 0;
        for (const name of c.args) {
            if (!sh.functions.delete(name)) { c.err(`unfunction: no such hash table element: ${name}\n`); status = 1; }
        }
        return status;
    });

    /** Everything a name can be here, in the order the shell looks: alias, reserved word, function, built-in, command. */
    const kindsOf = (name) => {
        const kinds = [];
        if (sh.aliases.has(name)) kinds.push({ kind: "alias", value: sh.aliases.get(name) });
        if (RESERVED.has(name)) kinds.push({ kind: "reserved" });
        if (sh.functions.has(name)) kinds.push({ kind: "function" });
        const cmd = sh.commands.get(name);
        if (cmd) kinds.push({ kind: isBuiltin(name) ? "builtin" : "command", cmd });
        return kinds;
    };
    const whence = (c, preset) => {
        const o = { ...preset };
        let i = 0;
        for (; i < c.args.length; i++) {
            const arg = c.args[i];
            if (arg === "--") { i++; break; }
            if (arg[0] !== "-" || arg.length < 2) break;
            for (const letter of arg.slice(1)) {
                if (!"vcwafpmsS".includes(letter)) throw new Bad(`bad option: -${letter}`);
                o[letter] = true;
            }
        }
        let names = c.args.slice(i);
        if (!names.length) { c.err(`${c.name}: not enough arguments\n`); return 1; }
        if (o.m) {
            /* for each pattern in turn: the aliases, the functions, the built-in commands, the other commands */
            const found = [];
            for (const test of names.map(globTest)) {
                const groups = [[...sh.aliases.keys()], [...RESERVED], [...sh.functions.keys()], [...sh.commands.keys()].filter(isBuiltin), [...sh.commands.keys()].filter((name) => !isBuiltin(name))];
                for (const group of groups) for (const name of group.filter(test).sort()) if (!found.includes(name)) found.push(name);
            }
            names = found;
        }
        let status = 0;
        for (const name of names) {
            let kinds = kindsOf(name);
            if (o.p) kinds = kinds.filter((k) => k.kind === "command");
            if (!kinds.length) {
                status = 1;
                if (o.w) c.out(`${name}: none\n`); else if (o.v || o.c) c.out(`${name} not found\n`);
                continue;
            }
            for (const k of o.a ? kinds : kinds.slice(0, 1)) {
                if (o.w) { c.out(`${name}: ${k.kind}\n`); continue; }
                if (k.kind === "function" && (o.f || o.c) && !o.v) { c.out(functionText(name, sh.functions.get(name)) + "\n"); continue; }
                if (o.v) {
                    c.out(k.kind === "alias" ? `${name} is an alias for ${k.value}\n` : k.kind === "reserved" ? `${name} is a reserved word\n` : k.kind === "function" ? `${name} is a shell function\n`
                        : k.kind === "builtin" ? `${name} is a shell builtin\n` : k.cmd.op ? `${name} is the CyberChef operation ${k.cmd.op}\n` : `${name} is a command of this terminal\n`);
                    if (k.kind === "function" && o.f) c.out(functionText(name, sh.functions.get(name)) + "\n");
                    continue;
                }
                if (o.c) { c.out(k.kind === "alias" ? `${name}: aliased to ${k.value}\n` : k.kind === "reserved" ? `${name}: shell reserved word\n` : k.kind === "builtin" ? `${name}: shell built-in command\n` : `${name}\n`); continue; }
                c.out(k.kind === "alias" ? k.value + "\n" : name + "\n");
            }
        }
        return status;
    };
    add("whence", "say what a name is: whence -v NAME, whence -w NAME, whence -m 'sha*'", guard((c) => whence(c, {})));
    add("where", "say everything a name is: an alias, a function, a command", guard((c) => whence(c, { c: true, a: true })));

    /* ---------------------------------------------------------- traps */

    const signalName = (word) => {
        if (/^\d+$/.test(word)) return SIGNALS[Number(word)] && Number(word) < 32 ? SIGNALS[Number(word)] : null;
        const name = word.toUpperCase().replace(/^SIG/, "");
        if (name === "ERR") return "ZERR";
        return SIGNALS.includes(name) ? name : null;
    };
    /** The commands of a trap as zsh lists them: one on a line, in $'...' when that takes more than one line. */
    const actionText = (action) => {
        let text = action;
        try { text = functionText(null, parse(action)); } catch (e) { /* listed as it was typed */ }
        if (!/[\n\t]/.test(text)) return quote(text);
        return "$'" + text.replace(/[\\']/g, "\\$&").replace(/\n/g, "\\n").replace(/\t/g, "\\t") + "'";
    };
    add("trap", "run commands when the script ends, fails or is stopped: trap 'rm -f tmp' EXIT", (c) => {
        let args = c.args[0] === "--" ? c.args.slice(1) : c.args;
        const scope = sh.scopes.length ? sh.scopes[sh.scopes.length - 1] : null;
        if (!args.length) {
            const lines = [];
            if (scope && scope.exitTrap !== null) lines.push(`trap -- ${actionText(scope.exitTrap)} EXIT`);
            for (const name of SIGNALS) if (sh.traps.has(name) && !(name === "EXIT" && scope && scope.exitTrap !== null)) lines.push(`trap -- ${actionText(sh.traps.get(name))} ${sh.trapNames.get(name) || name}`);
            c.out(lines.map((line) => line + "\n").join(""));
            return 0;
        }
        let action = args[0];
        /* trap NAME... with only signal names takes their traps away */
        if (args.every((word) => signalName(word) !== null)) action = "-"; else args = args.slice(1);
        if (!args.length) {
            if (action === "-") { sh.traps.clear(); if (scope) scope.exitTrap = null; return 0; }
            c.err(`trap: undefined signal: ${action}\n`);
            return 1;
        }
        let status = 0;
        for (const word of args) {
            const name = signalName(word);
            if (name === null) { c.err(`trap: undefined signal: ${word}\n`); status = 1; continue; }
            if (name === "EXIT" && scope) { scope.exitTrap = action === "-" ? null : action; continue; }
            if (action === "-") sh.traps.delete(name);
            else { sh.traps.set(name, action); sh.trapNames.set(name, /^(SIG)?ERR$/i.test(word) ? "ERR" : name); }
        }
        return status;
    });

    /* ---------------------------------------------------------- umask */

    add("umask", "show or set the rights that new files do not get: umask, umask 077, umask -S", (c) => {
        const symbolic = c.args[0] === "-S";
        const args = symbolic ? c.args.slice(1) : c.args;
        const mask = sh.fs.umask;
        const letters = (bits) => (bits & 4 ? "r" : "") + (bits & 2 ? "w" : "") + (bits & 1 ? "x" : "");
        if (!args.length) {
            const allowed = ~mask & 0o777;
            c.out(symbolic ? `u=${letters(allowed >> 6)},g=${letters(allowed >> 3 & 7)},o=${letters(allowed & 7)}\n` : mask.toString(8).padStart(3, "0") + "\n");
            return 0;
        }
        const word = args[0];
        if (/^[0-7]{1,4}$/.test(word)) { sh.fs.umask = parseInt(word, 8) & 0o777; return 0; }
        if (/^\d+$/.test(word)) { c.err("umask: bad umask\n"); return 1; }
        let allowed = ~mask & 0o777;
        for (const clause of word.split(",")) {
            const m = /^([ugoa]*)([-+=])([rwx]*)$/.exec(clause);
            if (!m) { c.err("umask: bad symbolic mode operator: " + (clause[0] || "") + "\n"); return 1; }
            const who = m[1] === "" || m[1].includes("a") ? "ugo" : m[1];
            let bits = 0;
            for (const ch of m[3]) bits |= { r: 4, w: 2, x: 1 }[ch];
            for (const w of who) {
                const shift = { u: 6, g: 3, o: 0 }[w];
                if (m[2] === "=") allowed = (allowed & ~(7 << shift)) | (bits << shift);
                else if (m[2] === "+") allowed |= bits << shift;
                else allowed &= ~(bits << shift);
            }
        }
        sh.fs.umask = ~allowed & 0o777;
        return 0;
    });
}
