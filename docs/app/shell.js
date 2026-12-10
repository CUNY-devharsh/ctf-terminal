/* The shell: runs the tree from shell-parse.js.
   Commands are plain functions that read bytes and write bytes. */

import { parse, parseWordText, Incomplete, ParseError } from "./shell-parse.js";
import { concat, toBytes, show, enc, dec } from "./bytes.js";
import { FsError } from "./vfs.js";

export { Incomplete, ParseError };

/** Bytes a command can read. `tty` means nothing was piped in. */
export class Stream {
    constructor(data = new Uint8Array(0), tty = false) { this.data = data; this.pos = 0; this.tty = tty; }
    rest() { const out = this.data.subarray(this.pos); this.pos = this.data.length; return out; }
    line() {
        if (this.pos >= this.data.length) return null;
        const end = this.data.indexOf(10, this.pos);
        const stop = end < 0 ? this.data.length : end;
        const out = this.data.subarray(this.pos, stop);
        this.pos = end < 0 ? stop : end + 1;
        return out;
    }
}

/** A place a command writes to: the screen, a pipe or a file. */
export class Sink {
    constructor(tty = false, direct = null) { this.chunks = []; this.tty = tty; this.direct = direct; }
    write(value) {
        const bytes = toBytes(value);
        if (!bytes.length) return;
        if (this.direct) this.direct(bytes); else this.chunks.push(bytes);
    }
    bytes() { return this.chunks.length ? concat(this.chunks) : new Uint8Array(0); }
}

/** A command was used the wrong way. The shell prints the text and returns 2. */
export class UsageError extends Error {}
/** A command that did not work. The shell prints the message and sets status 1. */
export class Failure extends Error {}
export class Interrupt extends Error { constructor() { super("interrupted"); } }
class ExitSignal extends Error { constructor(code) { super("exit"); this.code = code; } }
class ReturnSignal extends Error { constructor(code) { super("return"); this.code = code; } }
class LoopSignal extends Error { constructor(kind, levels) { super(kind); this.kind = kind; this.levels = levels; } }

const MARKS = { "*": "", "?": "", "[": "" };
const UNMARK = { "": "*", "": "?", "": "[" };
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Quote a word so the shell reads it back as one word. */
export function quote(word) {
    if (word !== "" && /^[A-Za-z0-9_@%+=:,./-]+$/.test(word)) return word;
    return "'" + word.replace(/'/g, "'\\''") + "'";
}

export class Shell {
    constructor({ fs, home = "/home/kali", user = "kali", hostname = "ctf", host = {} }) {
        this.fs = fs;
        this.host = host;
        this.cwd = home;
        this.status = 0;
        this.commands = new Map();
        this.aliases = new Map();
        this.functions = new Map();
        this.params = [];
        this.history = [];
        this.interrupted = false;
        this.depth = 0;
        this.aliasGuard = new Set();
        this.env = {
            HOME: home, USER: user, LOGNAME: user, HOSTNAME: hostname, SHELL: "/usr/bin/zsh",
            PATH: "/usr/local/bin:/usr/bin:/bin", TERM: "xterm-256color", LANG: "en_US.UTF-8",
            PWD: home, OLDPWD: home,
        };
        registerBuiltins(this);
    }

    /** Add a command. `run(ctx)` returns the exit status. */
    register(name, run, info = {}) {
        this.commands.set(name, { name, run, summary: "", group: "other", ...info });
    }

    interrupt() { this.interrupted = true; }
    check() { if (this.interrupted) throw new Interrupt(); }

    getVar(name) {
        if (name === "?") return String(this.status);
        if (name === "#") return String(this.params.length);
        if (name === "$") return "4242";
        if (name === "!") return "";
        if (name === "0") return "zsh";
        if (name === "@" || name === "*") return this.params.join(" ");
        if (/^\d$/.test(name)) return this.params[Number(name) - 1] || "";
        if (name === "RANDOM") return String(Math.floor(Math.random() * 32768));
        if (name === "PWD") return this.cwd;
        if (name === "COLUMNS") return String(this.host.cols ? this.host.cols() : 80);
        const value = this.env[name];
        return value === undefined ? "" : value;
    }

    setVar(name, value) { this.env[name] = String(value); }

    /* ---------------------------------------------------------- running */

    /** Run a command line. Throws Incomplete when the text is not finished. */
    async run(source, io) {
        let tree;
        try { tree = parse(source); } catch (e) {
            if (e instanceof Incomplete) throw e;
            const background = e.message.endsWith("near `&'");
            io.err.write("zsh: " + (background ? "background jobs (&) are not supported here" : e.message) + "\n");
            this.status = 1;
            return 1;
        }
        this.interrupted = false;
        try {
            await this.execList(tree, io);
        } catch (e) {
            if (e instanceof ExitSignal) { this.status = e.code; if (this.host.onExit) this.host.onExit(e.code); }
            else if (e instanceof Interrupt) this.status = 130;
            else if (e instanceof ReturnSignal) this.status = e.code;
            else if (e instanceof LoopSignal) { /* break outside a loop */ }
            else if (e instanceof Incomplete || e instanceof ParseError) { io.err.write(`zsh: ${e.message}\n`); this.status = 1; }
            else { io.err.write(`zsh: ${e && e.message ? e.message : e}\n`); this.status = 1; }
        }
        return this.status;
    }

    async execList(list, io) {
        let status = 0;
        for (const item of list.items) {
            this.check();
            status = await this.execPipeline(item.first, io);
            for (const next of item.rest) {
                if (next.op === "&&" ? status === 0 : status !== 0) status = await this.execPipeline(next.pipeline, io);
            }
        }
        return status;
    }

    async execPipeline(pipeline, io) {
        const stages = [];
        for (const node of pipeline.cmds) stages.push(node.type === "simple" ? await this.prepare(node, io) : { node });
        let input = io.stdin, status = 0;
        for (let k = 0; k < stages.length;) {
            /* Operations of CyberChef that follow each other run as one recipe. */
            let j = k;
            if (stages[k].step) {
                while (j + 1 < stages.length && stages[j + 1].step && stages[j].joinsNext && stages[j + 1].joinsPrev) j++;
            }
            const last = j === stages.length - 1;
            const out = last ? io.out : new Sink(false);
            const stageIo = { stdin: input, out, err: io.err };
            this.check();
            if (stages[k].step) status = await this.runSteps(stages.slice(k, j + 1), stageIo);
            else if (stages[k].node.type === "simple") status = await this.runSimple(stages[k], stageIo);
            else status = await this.runCompound(stages[k].node, stageIo);
            if (!last) input = new Stream(out.bytes());
            k = j + 1;
        }
        if (pipeline.negate) status = status === 0 ? 1 : 0;
        this.status = status;
        return status;
    }

    /** Expand one simple command and find out what it will run. */
    async prepare(node, io) {
        const prep = { node, assigns: [], argv: [], redirs: [] };
        try {
            for (const assign of node.assigns) prep.assigns.push({ name: assign.name, value: await this.expandJoin(assign.parts, io) });
            for (const word of node.words) prep.argv.push(...await this.expandWord(word, io));
            for (const redir of node.redirs) prep.redirs.push(await this.resolveRedir(redir, io));
        } catch (e) {
            if (e instanceof Interrupt || e instanceof ExitSignal || e instanceof ReturnSignal || e instanceof LoopSignal) throw e;
            prep.error = `zsh: ${e.message}\n`;
            return prep;
        }
        const first = node.words[0];
        const name = prep.argv[0];
        if (name !== undefined && first.length === 1 && first[0].k === "lit" && this.aliases.has(name) && !this.aliasGuard.has(name)) {
            prep.alias = name;
            return prep;
        }
        const cmd = name !== undefined && !this.functions.has(name) ? this.commands.get(name) : null;
        if (cmd && cmd.chef) {
            /* A CyberChef operation. Work out its recipe step now, so that
               neighbours in a pipe can be merged into one recipe. */
            const spec = cmd.chef(prep.argv.slice(1), this);
            if (spec && spec.steps) {
                prep.step = spec;
                const hasIn = prep.redirs.some((r) => r.fd === 0), hasOut = prep.redirs.some((r) => r.fd !== 0);
                prep.joinsPrev = !hasIn && !spec.ownInput;
                prep.joinsNext = !hasOut && !spec.ownOutput;
            }
        }
        return prep;
    }

    async runSteps(group, io) {
        const first = group[0], lastStage = group[group.length - 1];
        const steps = [];
        for (const stage of group) steps.push(...stage.step.steps);
        const merged = { ...first, redirs: first.redirs.filter((r) => r.fd === 0).concat(lastStage === first ? first.redirs.filter((r) => r.fd !== 0) : lastStage.redirs) };
        const opened = await this.applyRedirs(merged.redirs, io);
        if (opened.fail) { io.err.write(opened.fail); return 1; }
        try {
            return await this.host.bake({ steps, first: first.step, last: lastStage.step, io: opened.io, sh: this, names: group.map((s) => s.argv[0]) });
        } finally { await opened.finish(); }
    }

    async runSimple(prep, io) {
        if (prep.error) { io.err.write(prep.error); return 1; }
        if (prep.alias) {
            const name = prep.alias;
            const source = this.aliases.get(name) + " " + prep.argv.slice(1).map(quote).join(" ");
            const opened = await this.applyRedirs(prep.redirs, io);
            if (opened.fail) { io.err.write(opened.fail); return 1; }
            this.aliasGuard.add(name);
            try { return await this.execList(parse(source), opened.io); } finally { this.aliasGuard.delete(name); await opened.finish(); }
        }
        if (!prep.argv.length) {
            for (const assign of prep.assigns) this.setVar(assign.name, assign.value);
            const opened = await this.applyRedirs(prep.redirs, io);
            if (opened.fail) { io.err.write(opened.fail); return 1; }
            await opened.finish();
            return 0;
        }
        const opened = await this.applyRedirs(prep.redirs, io);
        if (opened.fail) { io.err.write(opened.fail); return 1; }
        const saved = prep.assigns.map((assign) => [assign.name, this.env[assign.name]]);
        for (const assign of prep.assigns) this.env[assign.name] = assign.value;
        try {
            return await this.invoke(prep.argv, opened.io);
        } finally {
            for (const [name, value] of saved) { if (value === undefined) delete this.env[name]; else this.env[name] = value; }
            await opened.finish();
        }
    }

    /** Run a command by name with ready arguments. */
    async invoke(argv, io) {
        const name = argv[0];
        this.check();
        if (this.functions.has(name)) return this.callFunction(name, argv.slice(1), io);
        const cmd = this.commands.get(name);
        if (cmd) return this.callCommand(cmd, argv, io);
        if (name.includes("/")) return this.execFile(name, argv.slice(1), io);
        io.err.write(`zsh: command not found: ${name}\n`);
        const hint = this.host.hint ? this.host.hint(name) : "";
        if (hint) io.err.write(hint + "\n");
        return 127;
    }

    context(argv, io) {
        const sh = this;
        return {
            name: argv[0], args: argv.slice(1), sh, fs: this.fs, env: this.env, cwd: this.cwd, io, stdin: io.stdin,
            tty: io.out.tty, piped: !io.stdin.tty,
            cols: this.host.cols ? this.host.cols() : 80,
            out: (value) => io.out.write(value),
            err: (value) => io.err.write(value),
            path: (p) => sh.fs.resolve(p, sh.cwd),
            /** Everything on standard input. Asks the keyboard when nothing was piped in. */
            async input() {
                if (io.stdin.tty && sh.host.readInput) {
                    io.stdin.data = await sh.host.readInput();
                    io.stdin.pos = 0;
                    io.stdin.tty = false;
                }
                return io.stdin.rest();
            },
            /** Standard input if something was piped in, else nothing. */
            given() { return io.stdin.tty ? new Uint8Array(0) : io.stdin.rest(); },
        };
    }

    async callCommand(cmd, argv, io) {
        /* NAME --help prints the manual page of an everyday command (see manual.js). */
        if (argv.length === 2 && argv[1] === "--help" && this.manual && this.helpSwitch && this.helpSwitch(cmd)) {
            io.out.write(this.manual(cmd, this.host.cols ? this.host.cols() : 80));
            return 0;
        }
        try {
            const code = await cmd.run(this.context(argv, io));
            return typeof code === "number" ? code : 0;
        } catch (e) {
            if (e instanceof FsError) { io.err.write(`${argv[0]}: ${e.message}\n`); return 1; }
            if (e instanceof UsageError) {
                io.err.write(`${argv[0]}: ${e.message}\n`);
                if (/^(unknown option|option )/.test(e.message) && this.helpSwitch && this.helpSwitch(cmd)) io.err.write(`Try '${argv[0]} --help' for the options.\n`);
                return 2;
            }
            if (e instanceof Failure) { io.err.write(`${argv[0]}: ${e.message}\n`); return 1; }
            throw e;
        }
    }

    async callFunction(name, args, io) {
        if (this.depth > 100) { io.err.write(`zsh: ${name}: too many nested calls\n`); return 1; }
        const saved = this.params;
        this.params = args;
        this.depth++;
        try { return await this.execList(this.functions.get(name), io); }
        catch (e) { if (e instanceof ReturnSignal) return e.code; throw e; }
        finally { this.params = saved; this.depth--; }
    }

    async execFile(path, args, io) {
        const abs = this.fs.resolve(path, this.cwd);
        if (!this.fs.exists(abs)) { io.err.write(`zsh: no such file or directory: ${path}\n`); return 127; }
        if (this.fs.isDir(abs)) { io.err.write(`zsh: permission denied: ${path}\n`); return 126; }
        const data = this.fs.readFile(abs);
        if (data.indexOf(0) >= 0) {
            io.err.write(`zsh: exec format error: ${path}\nThis terminal runs shell scripts, not programs. Try: file ${quote(path)}\n`);
            return 126;
        }
        return this.runScript(dec(data), args, io);
    }

    /** Run the text of a script. exit ends the script, not the shell, unless the text is sourced (inShell). */
    async runScript(text, args, io, inShell = false) {
        if (this.depth > 100) { io.err.write("zsh: too many nested scripts\n"); return 1; }
        const saved = this.params;
        this.params = args;
        this.depth++;
        try { return await this.execList(parse(text), io); }
        catch (e) {
            if (e instanceof ExitSignal && !inShell) return e.code;
            if (e instanceof ReturnSignal) return e.code;
            if (e instanceof Incomplete) { io.err.write("zsh: unexpected end of script\n"); return 1; }
            if (e instanceof ParseError) { io.err.write(`zsh: ${e.message}\n`); return 1; }
            throw e;
        }
        finally { this.params = saved; this.depth--; }
    }

    async runCompound(node, io) {
        const resolved = [];
        try { for (const redir of node.redirs) resolved.push(await this.resolveRedir(redir, io)); }
        catch (e) { io.err.write(`zsh: ${e.message}\n`); return 1; }
        const opened = await this.applyRedirs(resolved, io);
        if (opened.fail) { io.err.write(opened.fail); return 1; }
        const inner = opened.io;
        try {
            switch (node.type) {
                case "function": this.functions.set(node.name, node.body); return 0;
                case "group": {
                    if (!node.subshell) return await this.execList(node.body, inner);
                    const cwd = this.cwd, env = { ...this.env };
                    try { return await this.execList(node.body, inner); }
                    catch (e) { if (e instanceof ExitSignal) return e.code; throw e; }
                    finally { this.cwd = cwd; this.env = env; }
                }
                case "if": {
                    for (const clause of node.clauses) {
                        if (await this.execList(clause.cond, inner) === 0) return await this.execList(clause.body, inner);
                    }
                    return node.orElse ? await this.execList(node.orElse, inner) : 0;
                }
                case "for": {
                    let items = this.params;
                    if (node.items) { items = []; for (const word of node.items) items.push(...await this.expandWord(word, inner)); }
                    return await this.loop(inner, async (round) => {
                        if (round >= items.length) return false;
                        this.setVar(node.name, items[round]);
                        return true;
                    }, node.body);
                }
                case "while":
                    return await this.loop(inner, async () => (await this.execList(node.cond, inner) === 0) !== node.until, node.body);
                default: return 0;
            }
        } finally { await opened.finish(); }
    }

    async loop(io, more, body) {
        let status = 0;
        for (let round = 0; ; round++) {
            this.check();
            if (round % 50 === 49) await new Promise((resolve) => setTimeout(resolve, 0));
            if (!await more(round)) break;
            try { status = await this.execList(body, io); }
            catch (e) {
                if (!(e instanceof LoopSignal)) throw e;
                if (e.levels > 1) { e.levels--; throw e; }
                if (e.kind === "break") break;
            }
        }
        return status;
    }

    /* ------------------------------------------------------ redirections */

    async resolveRedir(redir, io) {
        if (redir.op === "dup") return redir;
        if (redir.op === "<<") {
            const text = redir.quoted ? redir.body : await this.expandJoin(parseWordText(redir.body), io);
            return { fd: 0, op: "data", data: enc(text) };
        }
        const fields = await this.expandWord(redir.target, io);
        if (redir.op === "<<<") return { fd: 0, op: "data", data: enc(fields.join(" ") + "\n") };
        if (fields.length !== 1) throw new Error("ambiguous redirect");
        return { fd: redir.fd, op: redir.op, file: fields[0] };
    }

    async applyRedirs(redirs, io) {
        let stdin = io.stdin, out = io.out, err = io.err;
        const writes = [];
        const fileSink = (file, append) => {
            const sink = new Sink(false);
            if (file !== "/dev/null") writes.push({ sink, file, append });
            return sink;
        };
        for (const r of redirs) {
            if (r.op === "data") { stdin = new Stream(r.data); continue; }
            if (r.op === "dup") { if (r.fd === 2 && r.to === 1) err = out; else if (r.fd === 1 && r.to === 2) out = err; continue; }
            if (r.op === "<") {
                if (r.file === "/dev/null") { stdin = new Stream(); continue; }
                const abs = this.fs.resolve(r.file, this.cwd);
                if (!this.fs.exists(abs)) return { fail: `zsh: no such file or directory: ${r.file}\n` };
                if (this.fs.isDir(abs)) return { fail: `zsh: is a directory: ${r.file}\n` };
                stdin = new Stream(this.fs.readFile(abs));
                continue;
            }
            const append = r.op === ">>" || r.op === "&>>";
            const abs = r.file === "/dev/null" ? r.file : this.fs.resolve(r.file, this.cwd);
            if (abs !== "/dev/null") {
                if (this.fs.isDir(abs)) return { fail: `zsh: is a directory: ${r.file}\n` };
                const [dir] = [abs.slice(0, Math.max(abs.lastIndexOf("/"), 1))];
                if (!this.fs.isDir(dir)) return { fail: `zsh: no such file or directory: ${r.file}\n` };
            }
            const sink = fileSink(abs, append);
            if (r.op === "&>" || r.op === "&>>") { out = sink; err = sink; }
            else if (r.fd === 2) err = sink;
            else out = sink;
        }
        const fs = this.fs;
        return {
            io: { stdin, out, err },
            async finish() {
                for (const w of writes) {
                    try { fs.writeFile(w.file, w.sink.bytes(), { append: w.append }); }
                    catch (e) { io.err.write(`zsh: ${e.message}\n`); }
                }
            },
        };
    }

    /* --------------------------------------------------------- expansion */

    /** Output of a command, for $(command). */
    async capture(source, io) {
        const out = new Sink(false);
        if (this.depth > 100) throw new Error("too many nested commands");
        this.depth++;
        try { await this.execList(parse(source), { stdin: new Stream(new Uint8Array(0), true), out, err: io.err }); }
        catch (e) { if (e instanceof Incomplete || e instanceof ParseError) throw new Error(e.message); throw e; }
        finally { this.depth--; }
        return show(out.bytes()).replace(/\n+$/, "");
    }

    async varValue(part, io) {
        const value = this.getVar(part.name);
        if (part.len) return String([...value].length);
        if (!part.op) return value;
        const arg = async () => this.expandJoin(parseWordText(part.arg), io);
        switch (part.op) {
            case ":-": return value !== "" ? value : await arg();
            case "-": return this.env[part.name] !== undefined ? value : await arg();
            case ":=": if (value !== "") return value; { const v = await arg(); this.setVar(part.name, v); return v; }
            case ":+": return value !== "" ? await arg() : "";
            case "+": return this.env[part.name] !== undefined ? await arg() : "";
            case "sub": {
                const chars = [...value];
                const from = part.from < 0 ? Math.max(chars.length + part.from, 0) : part.from;
                const end = part.count === null ? chars.length : part.count < 0 ? chars.length + part.count : from + part.count;
                return chars.slice(from, end).join("");
            }
            case "#": case "##": case "%": case "%%": {
                const pattern = globToRegex((await arg()).replace(/[*?[]/g, (c) => MARKS[c]), part.op.length === 2);
                if (part.op[0] === "#") { const m = new RegExp("^" + pattern).exec(value); return m ? value.slice(m[0].length) : value; }
                for (let i = part.op === "%" ? value.length : 0; part.op === "%" ? i >= 0 : i <= value.length; i += part.op === "%" ? -1 : 1) {
                    if (new RegExp("^" + pattern + "$").test(value.slice(i))) return value.slice(0, i);
                }
                return value;
            }
            case "/": case "//": {
                const pattern = globToRegex(part.arg.replace(/[*?[]/g, (c) => MARKS[c]), true);
                return value.replace(new RegExp(pattern, part.op === "//" ? "g" : ""), () => part.rep);
            }
            default: return value;
        }
    }

    /** A word as one text, the way a quoted word or an assignment is read. */
    async expandJoin(parts, io) {
        let out = "";
        for (let n = 0; n < parts.length; n++) {
            const part = parts[n];
            if (part.k === "lit") out += n === 0 ? this.tilde(part.v) : part.v;
            else if (part.k === "q") out += part.v;
            else if (part.k === "dq") out += await this.expandJoin(part.parts, io);
            else if (part.k === "var") out += await this.varValue(part, io);
            else if (part.k === "cmd") out += await this.capture(part.src, io);
            else if (part.k === "arith") out += String(await this.math(part.src, io));
        }
        return out;
    }

    /** $(( )) after the $VAR and $(command) inside it are filled in. */
    async math(source, io) {
        return this.arith(/[$`]/.test(source) ? await this.expandJoin(parseWordText(source), io) : source);
    }

    tilde(text) {
        if (text === "~" || text.startsWith("~/")) return this.env.HOME + text.slice(1);
        return text;
    }

    /** A word as the list of arguments it becomes. */
    async expandWord(parts, io) {
        const out = [];
        for (const variant of braceExpand(parts)) out.push(...await this.expandFields(variant, io));
        return out;
    }

    async expandFields(parts, io) {
        const fields = [[]];
        let breakNext = false;
        const push = (v, g) => {
            if (breakNext) { if (fields[fields.length - 1].length) fields.push([]); breakNext = false; }
            fields[fields.length - 1].push({ v, g });
        };
        const split = (value) => {
            const re = /[ \t\n]+|[^ \t\n]+/g;
            let m;
            while ((m = re.exec(value))) {
                if (m[0][0] === " " || m[0][0] === "\t" || m[0][0] === "\n") { if (fields[fields.length - 1].length) breakNext = true; }
                else push(m[0], true);
            }
        };
        const many = (list, quoted) => {
            list.forEach((item, n) => {
                if (n > 0) breakNext = true;
                if (quoted) push(item, false); else split(item);
            });
        };
        for (let n = 0; n < parts.length; n++) {
            const part = parts[n];
            if (part.k === "lit") push(n === 0 ? this.tilde(part.v) : part.v, true);
            else if (part.k === "q") push(part.v, false);
            else if (part.k === "var") { if (part.name === "@" || part.name === "*") many(this.params, false); else split(await this.varValue(part, io)); }
            else if (part.k === "cmd") split(await this.capture(part.src, io));
            else if (part.k === "arith") push(String(await this.math(part.src, io)), false);
            else if (part.k === "dq") {
                if (part.parts.length === 1 && part.parts[0].k === "var" && part.parts[0].name === "@") { many(this.params, true); continue; }
                let text = "";
                for (const inner of part.parts) {
                    if (inner.k === "q") text += inner.v;
                    else if (inner.k === "var") text += await this.varValue(inner, io);
                    else if (inner.k === "cmd") text += await this.capture(inner.src, io);
                    else if (inner.k === "arith") text += String(await this.math(inner.src, io));
                }
                push(text, false);
            }
        }
        const out = [];
        for (const field of fields) {
            if (!field.length) continue;
            const matches = this.glob(field);
            if (matches) out.push(...matches); else out.push(field.map((seg) => seg.v).join(""));
        }
        return out;
    }

    /** File names that match a word with * ? or [ ]. Null when none match. */
    glob(field) {
        let pattern = "";
        for (const seg of field) pattern += seg.g ? seg.v.replace(/[*?[]/g, (c) => MARKS[c]) : seg.v;
        if (!/[-]/.test(pattern)) return null;
        const absolute = pattern.startsWith("/");
        const onlyDirs = pattern.endsWith("/");
        let found = [{ path: absolute ? "/" : this.cwd, shown: absolute ? "/" : "" }];
        for (const comp of pattern.split("/")) {
            if (comp === "") continue;
            const next = [];
            if (!/[-]/.test(comp)) {
                for (const base of found) {
                    const path = this.fs.resolve(comp, base.path);
                    if (this.fs.exists(path)) next.push({ path, shown: base.shown + comp + "/" });
                }
            } else {
                const re = new RegExp("^" + globToRegex(comp, true) + "$");
                for (const base of found) {
                    if (!this.fs.isDir(base.path)) continue;
                    for (const name of this.fs.readdir(base.path)) {
                        if (name.startsWith(".") && !comp.startsWith(".")) continue;
                        if (re.test(name)) next.push({ path: this.fs.resolve(name, base.path), shown: base.shown + name + "/" });
                    }
                }
            }
            found = next;
            if (!found.length) return null;
        }
        const names = found.filter((f) => !onlyDirs || this.fs.isDir(f.path)).map((f) => (onlyDirs ? f.shown : f.shown.slice(0, -1)));
        return names.length ? names.sort() : null;
    }

    /* -------------------------------------------------------- arithmetic */

    /** $(( ... )) with whole numbers of any size. */
    arith(source) {
        const tokens = [];
        const re = /\s*(?:(0[xX][0-9a-fA-F]+|0[bB][01]+|\d+)|\$?\{?([A-Za-z_][A-Za-z0-9_]*)\}?|(\*\*=?|<<=?|>>=?|<=|>=|==|!=|&&|\|\||\+\+|--|[-+*/%&|^]=|[-+*/%()<>&|^~!?:,=]))/y;
        let at = 0;
        while (at < source.length) {
            re.lastIndex = at;
            const m = re.exec(source);
            if (!m) { if (/^\s*$/.test(source.slice(at))) break; throw new Error(`bad math expression: ${source.trim()}`); }
            at = re.lastIndex;
            if (m[1] !== undefined) tokens.push({ t: "num", v: /^0[0-7]+$/.test(m[1]) ? BigInt("0o" + m[1].slice(1)) : BigInt(m[1]) });
            else if (m[2] !== undefined) tokens.push({ t: "name", v: m[2] });
            else tokens.push({ t: "op", v: m[3] });
        }
        let i = 0;
        const sh = this;
        const peek = () => tokens[i];
        const isOp = (v) => tokens[i] && tokens[i].t === "op" && tokens[i].v === v;
        const numOf = (name) => {
            const text = sh.getVar(name).trim();
            if (text === "") return 0n;
            try { return BigInt(text); } catch { throw new Error(`bad math expression: ${name} is not a number`); }
        };
        const bool = (b) => (b ? 1n : 0n);
        const BIN = {
            "||": [3, (a, b) => bool(a !== 0n || b !== 0n)], "&&": [4, (a, b) => bool(a !== 0n && b !== 0n)],
            "|": [5, (a, b) => a | b], "^": [6, (a, b) => a ^ b], "&": [7, (a, b) => a & b],
            "==": [8, (a, b) => bool(a === b)], "!=": [8, (a, b) => bool(a !== b)],
            "<": [9, (a, b) => bool(a < b)], "<=": [9, (a, b) => bool(a <= b)], ">": [9, (a, b) => bool(a > b)], ">=": [9, (a, b) => bool(a >= b)],
            "<<": [10, (a, b) => a << b], ">>": [10, (a, b) => a >> b],
            "+": [11, (a, b) => a + b], "-": [11, (a, b) => a - b],
            "*": [12, (a, b) => a * b],
            "/": [12, (a, b) => { if (b === 0n) throw new Error("division by zero"); return a / b; }],
            "%": [12, (a, b) => { if (b === 0n) throw new Error("division by zero"); return a % b; }],
            "**": [13, (a, b) => { if (b < 0n) throw new Error("negative exponent"); return a ** b; }],
        };
        function primary() {
            const tok = tokens[i++];
            if (!tok) throw new Error("bad math expression: operand expected");
            if (tok.t === "num") return tok.v;
            if (tok.t === "name") {
                if (isOp("++") || isOp("--")) { const old = numOf(tok.v); sh.setVar(tok.v, old + (tokens[i++].v === "++" ? 1n : -1n)); return old; }
                return numOf(tok.v);
            }
            if (tok.v === "(") { const v = comma(); if (!isOp(")")) throw new Error("bad math expression: ')' expected"); i++; return v; }
            if (tok.v === "-") return -unary();
            if (tok.v === "+") return unary();
            if (tok.v === "!") return bool(unary() === 0n);
            if (tok.v === "~") return ~unary();
            if ((tok.v === "++" || tok.v === "--") && peek() && peek().t === "name") {
                const name = tokens[i++].v, v = numOf(name) + (tok.v === "++" ? 1n : -1n);
                sh.setVar(name, v);
                return v;
            }
            throw new Error(`bad math expression: unexpected ${tok.v}`);
        }
        function unary() { return binary(14); }
        function binary(min) {
            let left = primary();
            for (;;) {
                const tok = peek();
                if (!tok || tok.t !== "op" || !BIN[tok.v] || BIN[tok.v][0] < min) return left;
                const [prec, fn] = BIN[tok.v];
                i++;
                left = fn(left, binary(tok.v === "**" ? prec : prec + 1));
            }
        }
        function ternary() {
            const cond = binary(3);
            if (!isOp("?")) return cond;
            i++;
            const yes = assign();
            if (!isOp(":")) throw new Error("bad math expression: ':' expected");
            i++;
            const no = assign();
            return cond !== 0n ? yes : no;
        }
        function assign() {
            const tok = peek(), next = tokens[i + 1];
            if (tok && tok.t === "name" && next && next.t === "op" && /^(\*\*|<<|>>|[-+*/%&|^])?=$/.test(next.v)) {
                i += 2;
                const right = assign();
                const value = next.v === "=" ? right : BIN[next.v.slice(0, -1)][1](numOf(tok.v), right);
                sh.setVar(tok.v, value);
                return value;
            }
            return ternary();
        }
        function comma() { let v = assign(); while (isOp(",")) { i++; v = assign(); } return v; }
        if (!tokens.length) return 0n;
        const value = comma();
        if (i < tokens.length) throw new Error(`bad math expression: unexpected ${tokens[i].v}`);
        return value;
    }
}

function globToRegex(marked, greedy) {
    let out = "";
    for (let i = 0; i < marked.length; i++) {
        const c = marked[i];
        if (c === "") out += greedy ? "[^/]*" : "[^/]*?";
        else if (c === "") out += "[^/]";
        else if (c === "") {
            const end = marked.indexOf("]", i + 2);
            if (end < 0) { out += "\\["; continue; }
            let set = marked.slice(i + 1, end).replace(/[-]/g, (m) => UNMARK[m]);
            if (set[0] === "!") set = "^" + set.slice(1);
            out += "[" + set.replace(/\\/g, "\\\\") + "]";
            i = end;
        } else out += escapeRegex(c);
    }
    return out;
}

/** {a,b} and {1..5} in words that are not quoted. */
function braceExpand(parts) {
    let results = [parts];
    for (let guard = 0; guard < 8; guard++) {
        const next = [];
        let changed = false;
        for (const variant of results) {
            const at = variant.findIndex((part) => part.k === "lit" && /\{[^{}]*(,|\.\.)[^{}]*\}/.test(part.v) && !/\$\{/.test(part.v));
            if (at < 0) { next.push(variant); continue; }
            const text = variant[at].v;
            const m = /\{([^{}]*(?:,|\.\.)[^{}]*)\}/.exec(text);
            let items = null;
            const range = /^(-?\d+)\.\.(-?\d+)(?:\.\.(-?\d+))?$/.exec(m[1]);
            const letters = /^([A-Za-z])\.\.([A-Za-z])$/.exec(m[1]);
            if (range) {
                const from = Number(range[1]), to = Number(range[2]);
                const step = Math.max(Math.abs(Number(range[3] || 1)), 1) * (from <= to ? 1 : -1);
                const width = /^-?0\d/.test(range[1]) || /^-?0\d/.test(range[2]) ? Math.max(range[1].length, range[2].length) : 0;
                items = [];
                for (let n = from; from <= to ? n <= to : n >= to; n += step) {
                    items.push(width ? String(Math.abs(n)).padStart(width, "0").replace(/^/, n < 0 ? "-" : "") : String(n));
                    if (items.length > 20000) break;
                }
            } else if (letters) {
                const from = letters[1].charCodeAt(0), to = letters[2].charCodeAt(0);
                items = [];
                for (let n = from; from <= to ? n <= to : n >= to; n += from <= to ? 1 : -1) items.push(String.fromCharCode(n));
            } else if (m[1].includes(",")) items = m[1].split(",");
            if (!items) { next.push(variant); continue; }
            changed = true;
            for (const item of items) {
                const copy = variant.slice();
                copy[at] = { k: "lit", v: text.slice(0, m.index) + item + text.slice(m.index + m[0].length) };
                next.push(copy);
            }
        }
        results = next;
        if (!changed || results.length > 20000) break;
    }
    return results;
}

/* ---------------------------------------------- commands that need the shell */

function registerBuiltins(sh) {
    const add = (name, summary, run) => sh.register(name, run, { summary, group: "shell" });

    add("cd", "change the current folder", (c) => {
        let target = c.args[0] === undefined ? sh.env.HOME : c.args[0];
        const back = target === "-";
        if (back) target = sh.env.OLDPWD || sh.cwd;
        const abs = c.path(target);
        if (!sh.fs.exists(abs)) { c.err(`cd: no such file or directory: ${target}\n`); return 1; }
        if (!sh.fs.isDir(abs)) { c.err(`cd: not a directory: ${target}\n`); return 1; }
        sh.env.OLDPWD = sh.cwd;
        sh.cwd = abs;
        sh.env.PWD = abs;
        if (back) c.out(abs + "\n");
        return 0;
    });
    add("pwd", "print the current folder", (c) => { c.out(sh.cwd + "\n"); });
    add("export", "set a variable", (c) => {
        if (!c.args.length) { for (const name of Object.keys(sh.env).sort()) c.out(`${name}=${quote(sh.env[name])}\n`); return 0; }
        for (const arg of c.args) { const at = arg.indexOf("="); if (at > 0) sh.setVar(arg.slice(0, at), arg.slice(at + 1)); }
        return 0;
    });
    add("unset", "remove a variable or a function", (c) => {
        for (const arg of c.args) { if (arg === "-f" || arg === "-v") continue; delete sh.env[arg]; sh.functions.delete(arg); }
    });
    add("set", "list variables, or set the script arguments with set -- a b c", (c) => {
        if (!c.args.length) { for (const name of Object.keys(sh.env).sort()) c.out(`${name}=${quote(sh.env[name])}\n`); return 0; }
        const at = c.args.indexOf("--");
        if (at >= 0) sh.params = c.args.slice(at + 1);
        return 0;
    });
    add("alias", "give a command a short name", (c) => {
        if (!c.args.length) { for (const [name, value] of [...sh.aliases].sort()) c.out(`${name}=${quote(value)}\n`); return 0; }
        let status = 0;
        for (const arg of c.args) {
            const at = arg.indexOf("=");
            if (at > 0) sh.aliases.set(arg.slice(0, at), arg.slice(at + 1));
            else if (sh.aliases.has(arg)) c.out(`${arg}=${quote(sh.aliases.get(arg))}\n`);
            else status = 1;
        }
        return status;
    });
    add("unalias", "remove a short name", (c) => { for (const arg of c.args) sh.aliases.delete(arg); });
    add("read", "read a line into a variable", async (c) => {
        const names = [];
        let prompt = "";
        for (let i = 0; i < c.args.length; i++) {
            const arg = c.args[i];
            if (arg === "-r" || arg === "-s") continue;
            if (arg === "-p") { prompt = c.args[++i] || ""; continue; }
            names.push(arg);
        }
        let line;
        if (c.stdin.tty) line = sh.host.readLine ? await sh.host.readLine(prompt) : null;
        else { const bytes = c.stdin.line(); line = bytes === null ? null : show(bytes); }
        if (line === null) return 1;
        if (!names.length) names.push("REPLY");
        const words = names.length === 1 ? [line.trim()] : line.trim().split(/\s+/);
        names.forEach((name, n) => sh.setVar(name, n === names.length - 1 ? words.slice(n).join(" ") : words[n] || ""));
        return 0;
    });
    const source = async (c) => {
        if (!c.args.length) throw new UsageError("usage: source FILE");
        const abs = c.path(c.args[0]);
        return sh.execList(parse(dec(sh.fs.readFile(abs))), c.io);
    };
    add("source", "run the commands of a file in this shell", source);
    add(".", "run the commands of a file in this shell", source);
    add("eval", "run the arguments as a command line", (c) => sh.execList(parse(c.args.join(" ")), c.io));
    add("exit", "leave the shell", (c) => { throw new ExitSignal(Number(c.args[0] || sh.status) | 0); });
    add("logout", "leave the shell", () => { throw new ExitSignal(0); });
    add("return", "leave a function", (c) => { throw new ReturnSignal(Number(c.args[0] || sh.status) | 0); });
    add("break", "leave a loop", (c) => { throw new LoopSignal("break", Number(c.args[0] || 1)); });
    add("continue", "start the next round of a loop", (c) => { throw new LoopSignal("continue", Number(c.args[0] || 1)); });
    add("shift", "drop the first script argument", (c) => { sh.params = sh.params.slice(Number(c.args[0] || 1)); });
    add("true", "do nothing, with success", () => 0);
    add(":", "do nothing, with success", () => 0);
    add("false", "do nothing, with failure", () => 1);

    const test = (args) => {
        const fs = sh.fs;
        const file = (p) => sh.fs.resolve(p, sh.cwd);
        const one = (list) => {
            if (list[0] === "!") return !one(list.slice(1));
            if (list.length === 1) return list[0] !== "";
            if (list.length === 2) {
                const [op, v] = list;
                switch (op) {
                    case "-z": return v === "";
                    case "-n": return v !== "";
                    case "-e": case "-r": case "-w": return fs.exists(file(v));
                    case "-f": return fs.isFile(file(v));
                    case "-d": return fs.isDir(file(v));
                    case "-s": return fs.isFile(file(v)) && fs.readFile(file(v)).length > 0;
                    case "-x": return fs.exists(file(v)) && (fs.stat(file(v)).mode & 0o111) !== 0;
                    default: throw new UsageError(`unknown condition: ${op}`);
                }
            }
            if (list.length === 3) {
                const [a, op, b] = list;
                const num = (text) => { const n = Number(text); if (text.trim() === "" || Number.isNaN(n)) throw new UsageError(`integer expression expected: ${text}`); return n; };
                switch (op) {
                    case "=": case "==": return a === b;
                    case "!=": return a !== b;
                    case "<": return a < b;
                    case ">": return a > b;
                    case "-eq": return num(a) === num(b);
                    case "-ne": return num(a) !== num(b);
                    case "-lt": return num(a) < num(b);
                    case "-le": return num(a) <= num(b);
                    case "-gt": return num(a) > num(b);
                    case "-ge": return num(a) >= num(b);
                    default: throw new UsageError(`unknown condition: ${op}`);
                }
            }
            throw new UsageError("too many arguments");
        };
        const any = [];
        let all = [];
        let part = [];
        for (const arg of args) {
            if (arg === "-o" || arg === "||") { all.push(part); any.push(all); all = []; part = []; }
            else if (arg === "-a" || arg === "&&") { all.push(part); part = []; }
            else part.push(arg);
        }
        all.push(part); any.push(all);
        if (args.length === 0) return false;
        return any.some((group) => group.every((cond) => one(cond)));
    };
    add("test", "check a condition, for if and while", (c) => (test(c.args) ? 0 : 1));
    add("[", "check a condition, for if and while", (c) => {
        if (c.args[c.args.length - 1] !== "]") throw new UsageError("']' expected");
        return test(c.args.slice(0, -1)) ? 0 : 1;
    });
    add("[[", "check a condition, for if and while", (c) => {
        if (c.args[c.args.length - 1] !== "]]") throw new UsageError("']]' expected");
        return test(c.args.slice(0, -1)) ? 0 : 1;
    });

    const describe = (name) => {
        if (sh.aliases.has(name)) return `${name} is an alias for ${sh.aliases.get(name)}`;
        if (sh.functions.has(name)) return `${name} is a shell function`;
        const cmd = sh.commands.get(name);
        if (!cmd) return null;
        if (cmd.op) return `${name} is the CyberChef operation ${cmd.op}`;
        return `${name} is a command of this terminal`;
    };
    add("type", "say what a name is", (c) => {
        let status = 0;
        for (const name of c.args) { const text = describe(name); if (text) c.out(text + "\n"); else { c.err(`${name} not found\n`); status = 1; } }
        return status;
    });
    add("which", "say what a name is", (c) => {
        let status = 0;
        for (const name of c.args) { const text = describe(name); if (text) c.out(text + "\n"); else { c.err(`${name} not found\n`); status = 1; } }
        return status;
    });
    add("command", "run a command, or with -v say what a name is", (c) => {
        if (c.args[0] === "-v" || c.args[0] === "-V") {
            const text = c.args[1] === undefined ? null : describe(c.args[1]);
            if (!text) return 1;
            c.out((c.args[0] === "-v" ? c.args[1] : text) + "\n");
            return 0;
        }
        if (!c.args.length) return 0;
        return sh.invoke(c.args, c.io);
    });
    add("time", "run a command and say how long it took", async (c) => {
        const start = Date.now();
        const status = c.args.length ? await sh.invoke(c.args, c.io) : 0;
        c.err(`\nreal\t${((Date.now() - start) / 1000).toFixed(3)}s\n`);
        return status;
    });
    add("sudo", "run a command as root (there is nothing to protect here)", async (c) => {
        const args = c.args.filter((arg, n) => !(n === 0 && arg.startsWith("-")));
        if (!args.length) { c.err("usage: sudo COMMAND\n"); return 1; }
        const user = sh.env.USER;
        sh.env.USER = "root";
        try { return await sh.invoke(args, c.io); } finally { sh.env.USER = user; }
    });
    const subshell = async (c) => {
        if (c.args[0] === "-c") { if (c.args[1] === undefined) throw new UsageError("-c needs a command"); return sh.runScript(c.args[1], c.args.slice(3), c.io); }
        if (c.args.length) return sh.execFile(c.args[0], c.args.slice(1), c.io);
        if (c.piped) return sh.runScript(show(c.stdin.rest()), [], c.io);
        c.out("This is already a shell. Run a script with: " + c.name + " FILE\n");
        return 0;
    };
    for (const name of ["sh", "bash", "zsh"]) add(name, "run a shell script", subshell);
    add("xargs", "run a command with arguments read from standard input: find . -name '*.txt' | xargs wc -l", async (c) => {
        let per = 0, perLines = 0, replace = null, nul = false, delim = null, trace = false, skipEmpty = false, file = null;
        const args = c.args.slice();
        const LONG = { "--null": "-0", "--no-run-if-empty": "-r", "--verbose": "-t", "--max-args": "-n", "--max-lines": "-L", "--replace": "-I", "--delimiter": "-d", "--arg-file": "-a", "--max-procs": "-P" };
        while (args.length && /^-./.test(args[0])) {
            const flag = args.shift();
            if (flag === "--") break;
            const long = /^(--[a-z-]+)(?:=(.*))?$/s.exec(flag);
            if (long && !LONG[long[1]]) throw new UsageError(`unknown option ${long[1]}`);
            const key = long ? LONG[long[1]] : flag.slice(0, 2);
            let stuck = long ? long[2] : flag.slice(2) === "" ? undefined : flag.slice(2);
            const value = () => { const v = stuck !== undefined ? stuck : args.shift(); stuck = undefined; if (v === undefined) throw new UsageError(`option ${long ? long[1] : key} needs a value`); return v; };
            const whole = (what) => { const text = value(), n = Number(text); if (!/^\d+$/.test(text) || n < 1) throw new UsageError(`invalid number for ${what}: '${text}'`); return n; };
            switch (key) {
                case "-0": nul = true; break;
                case "-r": skipEmpty = true; break;
                case "-t": trace = true; break;
                case "-n": per = whole("-n"); break;
                case "-L": perLines = whole("-L"); break;
                case "-I": replace = value(); break;
                case "-d": delim = value().replace(/\\(n|t|0|r|\\)/g, (all, k) => ({ n: "\n", t: "\t", 0: "\0", r: "\r", "\\": "\\" }[k])); if ([...delim].length !== 1) throw new UsageError("the delimiter of -d must be one character, such as -d , or -d '\\n'"); break;
                case "-a": file = value(); break;
                case "-P": whole("-P"); break;
                default: throw new UsageError(`unknown option ${key}`);
            }
            if (stuck !== undefined && !long) args.unshift("-" + stuck);   /* the rest of a group such as -0r */
        }
        const text = show(file !== null ? sh.fs.readFile(sh.fs.resolve(file, sh.cwd)) : c.given());
        const cmd = args.length ? args : ["echo"];
        const io = { stdin: new Stream(), out: c.io.out, err: c.io.err };
        /* Words the way xargs reads them: blanks part them, quotes and backslashes keep them together. */
        const words = (line) => {
            const list = [];
            let cur = "", open = false, quote = "";
            for (let i = 0; i < line.length; i++) {
                const ch = line[i];
                if (quote) { if (ch === quote) quote = ""; else cur += ch; continue; }
                if (ch === "'" || ch === '"') { quote = ch; open = true; continue; }
                if (ch === "\\" && i + 1 < line.length) { cur += line[++i]; open = true; continue; }
                if (/\s/.test(ch)) { if (open) list.push(cur); cur = ""; open = false; continue; }
                cur += ch; open = true;
            }
            if (quote) throw new Failure(`unmatched ${quote === "'" ? "single" : "double"} quote; by default quotes are special to xargs unless you use the -0 option`);
            if (open) list.push(cur);
            return list;
        };
        let groups;
        if (nul || delim !== null) {
            const items = text.split(nul ? "\0" : delim);
            if (items[items.length - 1] === "") items.pop();
            groups = replace !== null ? items.map((item) => [item]) : per ? items.reduce((all, item, n) => { if (n % per === 0) all.push([]); all[all.length - 1].push(item); return all; }, []) : items.length ? [items] : [];
        } else if (replace !== null || perLines) {
            const rows = text.split("\n").map((line) => line.replace(/^\s+/, "")).filter((line) => line !== "");
            if (replace !== null) groups = rows.map((line) => [line]);
            else { groups = []; for (let n = 0; n < rows.length; n += perLines) groups.push(rows.slice(n, n + perLines).flatMap(words)); }
        } else {
            const items = words(text);
            groups = !items.length ? [] : per ? items.reduce((all, item, n) => { if (n % per === 0) all.push([]); all[all.length - 1].push(item); return all; }, []) : [items];
        }
        if (!groups.length && !skipEmpty && replace === null) groups = [[]];
        let failed = false;
        for (const group of groups) {
            const line = replace !== null ? cmd.map((arg) => arg.split(replace).join(group[0])) : cmd.concat(group);
            if (trace) c.err(line.join(" ") + "\n");
            const status = await sh.invoke(line, io);
            if (status === 127 || status === 126) return status;
            if (status) failed = true;
        }
        return failed ? 123 : 0;
    });
    add("history", "show the commands typed so far", (c) => {
        if (c.args[0] === "-c") { sh.history.length = 0; if (sh.host.saveHistory) sh.host.saveHistory(); return 0; }
        const count = c.args[0] && /^\d+$/.test(c.args[0]) ? Number(c.args[0]) : sh.history.length;
        const from = Math.max(sh.history.length - count, 0);
        for (let n = from; n < sh.history.length; n++) c.out(String(n + 1).padStart(5) + "  " + sh.history[n] + "\n");
        return 0;
    });
}
