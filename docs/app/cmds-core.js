/* The everyday commands: files and text. They are written in JavaScript and
   behave like the GNU tools for the common options. Text is handled as bytes,
   so no data is lost when it is not UTF-8. */

import { enc, dec, bin, unbin, lit, concat, isUtf8, show, hex, hexdump, humanSize } from "./bytes.js";
import { UsageError, Stream, quote } from "./shell.js";
import { FsError, VFS } from "./vfs.js";

/** Read options the usual way: -a -b, -ab, -n 5, -n5, --long, --long=value. */
export function getopt(args, bools = "", values = "", longs = {}) {
    const o = {}, rest = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "--") { rest.push(...args.slice(i + 1)); break; }
        if (a.startsWith("--") && a.length > 2) {
            const eq = a.indexOf("=");
            const key = longs[eq < 0 ? a.slice(2) : a.slice(2, eq)];
            if (!key) throw new UsageError(`unknown option ${eq < 0 ? a : a.slice(0, eq)}`);
            if (values.includes(key)) {
                o[key] = eq < 0 ? args[++i] : a.slice(eq + 1);
                if (o[key] === undefined) throw new UsageError(`option ${a} needs a value`);
            } else o[key] = true;
            continue;
        }
        if (a[0] === "-" && a.length > 1) {
            for (let j = 1; j < a.length; j++) {
                const f = a[j];
                if (values.includes(f)) {
                    o[f] = j + 1 < a.length ? a.slice(j + 1) : args[++i];
                    if (o[f] === undefined) throw new UsageError(`option -${f} needs a value`);
                    break;
                } else if (bools.includes(f)) o[f] = true;
                else throw new UsageError(`unknown option -${f}`);
            }
            continue;
        }
        rest.push(a);
    }
    return { o, rest };
}

const count = (text, what) => {
    const n = Number(text);
    if (text === undefined || text === "" || !Number.isFinite(n)) throw new UsageError(`invalid ${what}: ${text}`);
    return n;
};

/** The inputs of a text command: the named files, or standard input. */
async function inputs(c, files) {
    if (!files.length) return [{ name: "-", data: await c.input() }];
    const list = [];
    for (const name of files) list.push({ name, data: name === "-" ? await c.input() : c.fs.readFile(c.path(name)) });
    return list;
}

/** Lines of a byte string, without the final empty piece. */
function lines(text) {
    if (text === "") return [];
    const list = text.split("\n");
    if (list[list.length - 1] === "") list.pop();
    return list;
}

/** Backslash escapes of echo -e and printf, on a byte string. */
function unescape(text) {
    let stop = false;
    const out = text.replace(/\\(x[0-9a-fA-F]{1,2}|0[0-7]{0,3}|[0-7]{1,3}|u[0-9a-fA-F]{4}|.)/gs, (all, e) => {
        if (stop) return "";
        switch (e[0]) {
            case "n": return "\n";
            case "t": return "\t";
            case "r": return "\r";
            case "a": return "\x07";
            case "b": return "\b";
            case "e": return "\x1b";
            case "f": return "\f";
            case "v": return "\v";
            case "\\": return "\\";
            case "c": stop = true; return "￿";
            case "x": return String.fromCharCode(parseInt(e.slice(1), 16));
            case "u": return lit(String.fromCharCode(parseInt(e.slice(1), 16)));
            default:
                if (/^[0-7]/.test(e)) return String.fromCharCode(parseInt(e, 8) & 255);
                return all;
        }
    });
    const cut = out.indexOf("￿");
    return cut < 0 ? out : out.slice(0, cut);
}

/** [:upper:] and friends inside a bracket of a pattern. */
const POSIX = {
    alpha: "a-zA-Z", digit: "0-9", alnum: "a-zA-Z0-9", upper: "A-Z", lower: "a-z", space: " \\t\\n\\r\\f\\v",
    xdigit: "0-9A-Fa-f", punct: "!-\\/:-@\\[-`{-~", blank: " \\t", print: " -~", graph: "!-~", cntrl: "\\x00-\\x1f\\x7f",
};
const posixClasses = (pattern) => pattern.replace(/\[:(\w+):\]/g, (all, name) => POSIX[name] || all);

/** A basic regular expression (plain grep, sed) as a JavaScript one. */
function basicToJs(pattern) {
    let out = "", inSet = false;
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i];
        if (inSet) { out += c; if (c === "]" && pattern[i - 1] !== "[" ) inSet = false; continue; }
        if (c === "[") { inSet = true; out += c; if (pattern[i + 1] === "^") { out += "^"; i++; } if (pattern[i + 1] === "]") { out += "\\]"; i++; } continue; }
        if (c === "\\" && i + 1 < pattern.length) {
            const n = pattern[++i];
            out += "|+?(){}".includes(n) ? n : "\\" + n;
            continue;
        }
        out += "|+?(){}".includes(c) ? "\\" + c : c;
    }
    return out;
}

function makeRegex(pattern, { fixed = false, extended = true, ignoreCase = false, word = false, line = false, global = true } = {}) {
    const one = (text) => {
        const source = lit(text);
        if (fixed) return source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return posixClasses(extended ? source : basicToJs(source));
    };
    let source = Array.isArray(pattern) ? pattern.map((text) => `(?:${one(text)})`).join("|") : one(pattern);
    if (word) source = `\\b(?:${source})\\b`;
    if (line) source = `^(?:${source})$`;
    try { return new RegExp(source, (global ? "g" : "") + (ignoreCase ? "i" : "")); }
    catch (e) { throw new UsageError(`bad pattern ${pattern}: ${e.message.replace(/^Invalid regular expression: /, "")}`); }
}

/** A list like 1,3-5,7- as a test for a position that starts at 1. */
function ranges(spec) {
    const list = spec.split(",").map((part) => {
        const m = /^(\d*)(-?)(\d*)$/.exec(part);
        if (!m || (m[1] === "" && m[3] === "")) throw new UsageError(`invalid list: ${spec}`);
        const from = m[1] === "" ? 1 : Number(m[1]);
        const to = m[2] === "" ? from : m[3] === "" ? Infinity : Number(m[3]);
        return [from, to];
    });
    return (n) => list.some(([from, to]) => n >= from && n <= to);
}

/** The characters of a tr set: a-z, [:upper:], \n, \012. */
function trSet(spec) {
    let s = unescape(lit(spec)).replace(/\[:(\w+):\]/g, (all, name) => {
        const set = { alpha: "A-Za-z", digit: "0-9", alnum: "0-9A-Za-z", upper: "A-Z", lower: "a-z", xdigit: "0-9A-Fa-f", space: " \t\n\r\f\v", blank: " \t", punct: "!-/:-@[-`{-~" }[name];
        if (!set) throw new UsageError(`invalid character class ${name}`);
        return set;
    });
    let out = "";
    for (let i = 0; i < s.length; i++) {
        if (s[i + 1] === "-" && i + 2 < s.length) {
            const from = s.charCodeAt(i), to = s.charCodeAt(i + 2);
            if (to < from) throw new UsageError(`range ${s.slice(i, i + 3)} is reversed`);
            for (let n = from; n <= to; n++) out += String.fromCharCode(n);
            i += 2;
        } else out += s[i];
    }
    return out;
}

const pad2 = (n) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const FULL_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const FULL_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function strftime(format, date, utc) {
    const g = (name) => date[(utc ? "getUTC" : "get") + name]();
    const offset = utc ? 0 : -date.getTimezoneOffset();
    let zone = "UTC";
    if (!utc) {
        try { zone = new Intl.DateTimeFormat("en-US", { timeZoneName: "short" }).formatToParts(date).find((p) => p.type === "timeZoneName").value; } catch { zone = ""; }
    }
    const yday = Math.floor((Date.UTC(g("FullYear"), g("Month"), g("Date")) - Date.UTC(g("FullYear"), 0, 1)) / 86400000) + 1;
    return format.replace(/%([a-zA-Z%])/g, (all, k) => {
        switch (k) {
            case "Y": return String(g("FullYear"));
            case "y": return pad2(g("FullYear") % 100);
            case "m": return pad2(g("Month") + 1);
            case "d": return pad2(g("Date"));
            case "e": return String(g("Date")).padStart(2, " ");
            case "H": return pad2(g("Hours"));
            case "I": return pad2(g("Hours") % 12 || 12);
            case "M": return pad2(g("Minutes"));
            case "S": return pad2(g("Seconds"));
            case "p": return g("Hours") < 12 ? "AM" : "PM";
            case "s": return String(Math.floor(date.getTime() / 1000));
            case "N": return String(g("Milliseconds")).padStart(3, "0") + "000000";
            case "j": return String(yday).padStart(3, "0");
            case "a": return DAYS[g("Day")];
            case "A": return FULL_DAYS[g("Day")];
            case "b": case "h": return MONTHS[g("Month")];
            case "B": return FULL_MONTHS[g("Month")];
            case "u": return String(g("Day") || 7);
            case "w": return String(g("Day"));
            case "Z": return zone;
            case "z": return (offset < 0 ? "-" : "+") + pad2(Math.floor(Math.abs(offset) / 60)) + pad2(Math.abs(offset) % 60);
            case "F": return `${g("FullYear")}-${pad2(g("Month") + 1)}-${pad2(g("Date"))}`;
            case "T": return `${pad2(g("Hours"))}:${pad2(g("Minutes"))}:${pad2(g("Seconds"))}`;
            case "R": return `${pad2(g("Hours"))}:${pad2(g("Minutes"))}`;
            case "D": return `${pad2(g("Month") + 1)}/${pad2(g("Date"))}/${pad2(g("FullYear") % 100)}`;
            case "c": return strftime("%a %b %e %H:%M:%S %Y", date, utc);
            case "n": return "\n";
            case "t": return "\t";
            case "%": return "%";
            default: return all;
        }
    });
}

function modeText(node) {
    const bits = "rwxrwxrwx";
    let out = node.type === "dir" ? "d" : "-";
    for (let i = 0; i < 9; i++) out += node.mode & (1 << (8 - i)) ? bits[i] : "-";
    return out;
}

const COLOR = { dir: "\x1b[01;34m", exec: "\x1b[01;32m", archive: "\x1b[01;31m", image: "\x1b[01;35m", off: "\x1b[0m" };
function colorOf(name, node) {
    if (node.type === "dir") return COLOR.dir;
    if (/\.(zip|gz|tgz|tar|bz2|xz|7z|rar|zst|lz4|jar)$/i.test(name)) return COLOR.archive;
    if (/\.(png|jpe?g|gif|bmp|webp|svg|ico|tiff?)$/i.test(name)) return COLOR.image;
    if (node.mode & 0o111) return COLOR.exec;
    return "";
}

/** Names in columns, the way ls prints them on a screen. */
export function columns(names, cols, widthOf = (s) => s.length, paint = (s) => s) {
    if (!names.length) return "";
    const max = Math.max(...names.map(widthOf)) + 2;
    const perRow = Math.max(Math.floor(cols / max), 1);
    const rows = Math.ceil(names.length / perRow);
    let out = "";
    for (let r = 0; r < rows; r++) {
        let line = "";
        for (let k = r; k < names.length; k += rows) {
            const last = k + rows >= names.length;
            line += paint(names[k]) + (last ? "" : " ".repeat(max - widthOf(names[k])));
        }
        out += line + "\n";
    }
    return out;
}

export function registerCore(sh) {
    const fs = sh.fs;
    const add = (name, group, summary, run) => sh.register(name, run, { summary, group });

    /* ------------------------------------------------------------ text */

    add("echo", "text", "print the arguments", (c) => {
        let args = c.args, newline = true, escapes = false;
        while (args.length && /^-[neE]+$/.test(args[0])) {
            if (args[0].includes("n")) newline = false;
            if (args[0].includes("e")) escapes = true;
            if (args[0].includes("E")) escapes = false;
            args = args.slice(1);
        }
        const text = args.join(" ");
        c.out(escapes ? unbin(unescape(lit(text))) : enc(text));
        if (newline) c.out("\n");
    });

    add("printf", "text", "print with a format: printf '%s is %d\\n' name 5", (c) => {
        if (!c.args.length) throw new UsageError("usage: printf FORMAT [ARGUMENT...]");
        const format = unescape(lit(c.args[0]));
        const args = c.args.slice(1);
        let at = 0, out = "";
        const number = (text) => {
            if (text === undefined || text === "") return 0;
            if (/^['"]/.test(text)) return text.codePointAt(1) || 0;
            const n = Number(text);
            if (Number.isNaN(n)) throw new UsageError(`${text}: not a number`);
            return n;
        };
        do {
            const before = at;
            out += format.replace(/%([-+ 0#]*)(\d+)?(?:\.(\d+))?([sdiuxXocbfeEgG%])/g, (all, flags, width, precision, kind) => {
                if (kind === "%") return "%";
                const arg = args[at++];
                let text;
                switch (kind) {
                    case "s": text = lit(arg === undefined ? "" : arg); if (precision !== undefined) text = text.slice(0, Number(precision)); break;
                    case "b": text = unescape(lit(arg === undefined ? "" : arg)); break;
                    case "c": text = lit(arg === undefined ? "" : arg).slice(0, 1); break;
                    case "d": case "i": case "u": text = String(Math.trunc(number(arg))); break;
                    case "x": text = Math.trunc(number(arg)).toString(16); break;
                    case "X": text = Math.trunc(number(arg)).toString(16).toUpperCase(); break;
                    case "o": text = Math.trunc(number(arg)).toString(8); break;
                    case "f": text = number(arg).toFixed(precision === undefined ? 6 : Number(precision)); break;
                    case "e": case "E": text = number(arg).toExponential(precision === undefined ? 6 : Number(precision)); if (kind === "E") text = text.toUpperCase(); break;
                    default: text = String(number(arg));
                }
                if (flags.includes("+") && "dif".includes(kind) && !text.startsWith("-")) text = "+" + text;
                if (flags.includes("#") && kind === "x") text = "0x" + text;
                if (width !== undefined) {
                    const w = Number(width);
                    if (flags.includes("-")) text = text.padEnd(w);
                    else if (flags.includes("0") && kind !== "s") text = (text.startsWith("-") ? "-" : "") + text.replace(/^-/, "").padStart(w - (text.startsWith("-") ? 1 : 0), "0");
                    else text = text.padStart(w);
                }
                return text;
            });
            if (at === before) break;
        } while (at < args.length);
        c.out(unbin(out));
    });

    add("cat", "text", "print files, or what is piped in", async (c) => {
        const { o, rest } = getopt(c.args, "nAbsET", "", { number: "n" });
        for (const file of await inputs(c, rest)) {
            if (!o.n && !o.A && !o.E) { c.out(file.data); continue; }
            let text = lines(bin(file.data));
            if (o.A || o.E) text = text.map((line) => line + "$");
            if (o.n) text = text.map((line, n) => String(n + 1).padStart(6) + "\t" + line);
            c.out(unbin(text.join("\n") + (text.length ? "\n" : "")));
        }
    });

    add("tac", "text", "print the lines in reverse order", async (c) => {
        for (const file of await inputs(c, c.args)) {
            const list = lines(bin(file.data)).reverse();
            c.out(unbin(list.join("\n") + (list.length ? "\n" : "")));
        }
    });

    add("rev", "text", "reverse every line", async (c) => {
        for (const file of await inputs(c, c.args)) {
            const utf8 = isUtf8(file.data);
            const list = lines(utf8 ? dec(file.data) : bin(file.data)).map((line) => [...line].reverse().join(""));
            const text = list.join("\n") + (list.length && file.data[file.data.length - 1] === 10 ? "\n" : "");
            c.out(utf8 ? enc(text) : unbin(text));
        }
    });

    add("nl", "text", "number the lines", async (c) => {
        let n = 0;
        for (const file of await inputs(c, c.args)) {
            const list = lines(bin(file.data)).map((line) => (line === "" ? "" : String(++n).padStart(6) + "\t" + line));
            c.out(unbin(list.join("\n") + (list.length ? "\n" : "")));
        }
    });

    const headTail = (tail) => async (c) => {
        let args = c.args.slice();
        const short = args.findIndex((arg) => /^-\d+$/.test(arg));
        if (short >= 0) args.splice(short, 1, "-n", args[short].slice(1));
        const { o, rest } = getopt(args, "q", "nc", { lines: "n", bytes: "c" });
        const files = await inputs(c, rest);
        files.forEach((file, index) => {
            if (files.length > 1) c.out(`${index ? "\n" : ""}==> ${file.name === "-" ? "standard input" : file.name} <==\n`);
            if (o.c !== undefined) {
                const from = tail && o.c.startsWith("+");
                const n = count(o.c.replace(/^[+-]/, ""), "number of bytes");
                c.out(tail ? (from ? file.data.subarray(Math.max(n - 1, 0)) : file.data.subarray(Math.max(file.data.length - n, 0))) : (o.c.startsWith("-") ? file.data.subarray(0, Math.max(file.data.length - n, 0)) : file.data.subarray(0, n)));
                return;
            }
            const spec = o.n === undefined ? "10" : o.n;
            const n = count(spec.replace(/^[+-]/, ""), "number of lines");
            const list = lines(bin(file.data));
            let keep;
            if (tail) keep = spec.startsWith("+") ? list.slice(Math.max(n - 1, 0)) : list.slice(Math.max(list.length - n, 0));
            else keep = spec.startsWith("-") ? list.slice(0, Math.max(list.length - n, 0)) : list.slice(0, n);
            const ended = file.data.length && file.data[file.data.length - 1] === 10;
            const whole = keep.length && keep[keep.length - 1] === list[list.length - 1] && (tail || keep.length === list.length);
            c.out(unbin(keep.join("\n") + (keep.length && (ended || !whole) ? "\n" : "")));
        });
    };
    add("head", "text", "print the first lines: head -n 5 FILE", headTail(false));
    add("tail", "text", "print the last lines: tail -n 5 FILE", headTail(true));

    add("wc", "text", "count lines, words and bytes", async (c) => {
        const { o, rest } = getopt(c.args, "lwcm", "", { lines: "l", words: "w", bytes: "c", chars: "m" });
        const all = !o.l && !o.w && !o.c && !o.m;
        const files = await inputs(c, rest);
        const total = [0, 0, 0, 0];
        const rows = files.map((file) => {
            const text = bin(file.data);
            let newlines = 0;
            for (let i = 0; i < file.data.length; i++) if (file.data[i] === 10) newlines++;
            const row = [newlines, (text.match(/[^\s]+/g) || []).length, file.data.length, isUtf8(file.data) ? [...dec(file.data)].length : file.data.length];
            row.forEach((n, i) => { total[i] += n; });
            return { name: file.name, row };
        });
        const print = (row, name) => {
            const shown = [];
            if (all || o.l) shown.push(row[0]);
            if (all || o.w) shown.push(row[1]);
            if (all || o.c) shown.push(row[2]);
            if (o.m) shown.push(row[3]);
            const width = shown.length === 1 && files.length === 1 ? 0 : 7;
            c.out(shown.map((n) => String(n).padStart(width)).join(" ") + (name === "-" ? "" : " " + name) + "\n");
        };
        rows.forEach((r) => print(r.row, r.name));
        if (files.length > 1) print(total, "total");
    });

    add("grep", "text", "print the lines that match a pattern: grep -i flag FILE", async (c) => {
        const args = c.args.slice(), patterns = [];
        for (let i = 0; i < args.length; i++) if (args[i] === "-e" && args[i + 1] !== undefined) { patterns.push(args[i + 1]); args.splice(i, 2); i--; }
        const { o, rest } = getopt(args, "ivncoEFPwxqlLHhrRas", "mABC", {
            "ignore-case": "i", "invert-match": "v", "line-number": "n", count: "c", "only-matching": "o", "extended-regexp": "E",
            "fixed-strings": "F", "perl-regexp": "P", "word-regexp": "w", "line-regexp": "x", quiet: "q", "files-with-matches": "l",
            recursive: "r", text: "a", color: "K", colour: "K", "max-count": "m", "after-context": "A", "before-context": "B", context: "C",
        });
        if (!patterns.length) { if (!rest.length) throw new UsageError("usage: grep [OPTIONS] PATTERN [FILE...]"); patterns.push(rest.shift()); }
        const test = makeRegex(patterns.flatMap((p) => p.split("\n")), { fixed: !!o.F, extended: !!(o.E || o.P), ignoreCase: !!o.i, word: !!o.w, line: !!o.x });
        let files = [];
        if (o.r || o.R) {
            for (const start of rest.length ? rest : ["."]) {
                for (const [path, node] of fs.walk(c.path(start))) {
                    if (node.type === "file") files.push({ name: start === "." ? path.slice(c.path(".").length + 1) || path : path, data: node.data });
                }
            }
        } else files = await inputs(c, rest);
        const named = (o.H || files.length > 1 || o.r || o.R) && !o.h;
        const before = o.C !== undefined ? count(o.C, "context") : o.B !== undefined ? count(o.B, "context") : 0;
        const after = o.C !== undefined ? count(o.C, "context") : o.A !== undefined ? count(o.A, "context") : 0;
        const max = o.m === undefined ? Infinity : count(o.m, "count");
        const color = c.tty;
        let any = false;
        for (const file of files) {
            const list = lines(bin(file.data));
            const label = file.name === "-" ? "(standard input)" : file.name;
            const prefix = (n, sep) => (named ? (color ? `\x1b[35m${label}\x1b[36m${sep}\x1b[0m` : label + sep) : "") + (o.n ? (color ? `\x1b[32m${n + 1}\x1b[36m${sep}\x1b[0m` : n + 1 + sep) : "");
            let hits = 0, lastPrinted = -1;
            const out = [];
            for (let n = 0; n < list.length && hits < max; n++) {
                test.lastIndex = 0;
                const matched = test.test(list[n]) !== !!o.v;
                if (!matched) continue;
                hits++;
                if (o.q || o.l || o.L || o.c) continue;
                if (o.o && !o.v) {
                    test.lastIndex = 0;
                    let m;
                    while ((m = test.exec(list[n]))) { if (m[0] === "") { test.lastIndex++; continue; } out.push(prefix(n, ":") + (color ? `\x1b[01;31m${m[0]}\x1b[0m` : m[0])); }
                    continue;
                }
                const start = Math.max(n - before, lastPrinted + 1);
                if ((before || after) && lastPrinted >= 0 && start > lastPrinted + 1) out.push(color ? "\x1b[36m--\x1b[0m" : "--");
                for (let k = start; k < n; k++) out.push(prefix(k, "-") + list[k]);
                test.lastIndex = 0;
                out.push(prefix(n, ":") + (color && !o.v ? list[n].replace(test, (m) => (m === "" ? m : `\x1b[01;31m${m}\x1b[0m`)) : list[n]));
                lastPrinted = n;
                for (let k = n + 1; k <= Math.min(n + after, list.length - 1); k++) {
                    test.lastIndex = 0;
                    if (test.test(list[k]) !== !!o.v) break;
                    out.push(prefix(k, "-") + list[k]);
                    lastPrinted = k;
                }
            }
            if (hits) any = true;
            if (o.q) { if (any) return 0; continue; }
            if (o.c) c.out((named ? label + ":" : "") + hits + "\n");
            else if (o.l) { if (hits) c.out(label + "\n"); }
            else if (o.L) { if (!hits) c.out(label + "\n"); }
            else if (out.length) c.out(unbin(out.join("\n") + "\n"));
        }
        return any ? 0 : 1;
    });

    add("sort", "text", "sort the lines: sort -n, sort -r, sort -u, sort -k 2 -t ,", async (c) => {
        const { o, rest } = getopt(c.args, "rnufRhbV", "kt", { reverse: "r", "numeric-sort": "n", unique: "u", "ignore-case": "f", key: "k", "field-separator": "t" });
        let list = [];
        for (const file of await inputs(c, rest)) list.push(...lines(bin(file.data)));
        const field = o.k === undefined ? 0 : count(o.k.split(/[,.]/)[0], "key");
        const sep = o.t === undefined ? null : lit(o.t);
        const key = (line) => {
            let k = line;
            if (field) { const parts = sep === null ? line.trim().split(/\s+/) : line.split(sep); k = parts[field - 1] === undefined ? "" : parts[field - 1]; }
            if (o.b) k = k.trimStart();
            return o.f ? k.toUpperCase() : k;
        };
        const size = (text) => { const m = /^\s*(-?[\d.]+)\s*([KMGTP]?)/i.exec(text); return m ? parseFloat(m[1]) * 1024 ** " KMGTP".indexOf(m[2].toUpperCase() || " ") : 0; };
        const num = (text) => { const n = parseFloat(text); return Number.isNaN(n) ? 0 : n; };
        const version = (a, b) => a.localeCompare(b, "en", { numeric: true });
        const cmp = (a, b) => {
            const x = key(a), y = key(b);
            let r = o.n ? num(x) - num(y) : o.h ? size(x) - size(y) : o.V ? version(x, y) : x < y ? -1 : x > y ? 1 : 0;
            if (r === 0 && !o.u && (o.n || o.h || field)) r = a < b ? -1 : a > b ? 1 : 0;
            return o.r ? -r : r;
        };
        if (o.R) { for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; } }
        else list.sort(cmp);
        if (o.u) list = list.filter((line, n) => n === 0 || cmp(list[n - 1], line) !== 0);
        c.out(unbin(list.join("\n") + (list.length ? "\n" : "")));
    });

    add("uniq", "text", "drop repeated lines that follow each other: sort | uniq -c", async (c) => {
        const { o, rest } = getopt(c.args, "cdui", "", { count: "c", repeated: "d", unique: "u", "ignore-case": "i" });
        const list = lines(bin((await inputs(c, rest.slice(0, 1)))[0].data));
        const out = [];
        for (let n = 0; n < list.length;) {
            let m = n + 1;
            const same = (a, b) => (o.i ? a.toLowerCase() === b.toLowerCase() : a === b);
            while (m < list.length && same(list[m], list[n])) m++;
            const times = m - n;
            if ((!o.d || times > 1) && (!o.u || times === 1)) out.push((o.c ? String(times).padStart(7) + " " : "") + list[n]);
            n = m;
        }
        c.out(unbin(out.join("\n") + (out.length ? "\n" : "")));
    });

    add("cut", "text", "print parts of every line: cut -d : -f 2, cut -c 1-8", async (c) => {
        const { o, rest } = getopt(c.args, "s", "dfcb", { delimiter: "d", fields: "f", characters: "c", bytes: "b", "only-delimited": "s", complement: "X" });
        if (o.f === undefined && o.c === undefined && o.b === undefined) throw new UsageError("give a list of fields with -f, or of characters with -c");
        const pick = ranges(o.f !== undefined ? o.f : o.c !== undefined ? o.c : o.b);
        const want = (n) => pick(n) !== !!o.X;
        const sep = o.d === undefined ? "\t" : lit(o.d);
        for (const file of await inputs(c, rest)) {
            const utf8 = o.c !== undefined && isUtf8(file.data);
            const out = [];
            for (const line of lines(utf8 ? dec(file.data) : bin(file.data))) {
                if (o.f !== undefined) {
                    if (!line.includes(sep)) { if (!o.s) out.push(line); continue; }
                    out.push(line.split(sep).filter((part, n) => want(n + 1)).join(sep));
                } else out.push([...line].filter((ch, n) => want(n + 1)).join(""));
            }
            const text = out.join("\n") + (out.length ? "\n" : "");
            c.out(utf8 ? enc(text) : unbin(text));
        }
    });

    add("tr", "text", "replace or delete characters: tr a-z A-Z, tr -d '\\n'", async (c) => {
        const { o, rest } = getopt(c.args, "dsc", "", { delete: "d", "squeeze-repeats": "s", complement: "c" });
        if (!rest.length) throw new UsageError("usage: tr [-d] [-s] [-c] SET1 [SET2]");
        let set1 = trSet(rest[0]);
        const set2 = rest[1] === undefined ? "" : trSet(rest[1]);
        if (o.c) { let all = ""; for (let n = 0; n < 256; n++) { const ch = String.fromCharCode(n); if (!set1.includes(ch)) all += ch; } set1 = all; }
        const text = bin(await c.input());
        let out = "";
        if (o.d) { for (const ch of text) if (!set1.includes(ch)) out += ch; }
        else if (set2 !== "") {
            const map = new Map();
            [...set1].forEach((ch, n) => map.set(ch, set2[Math.min(n, set2.length - 1)]));
            for (const ch of text) out += map.has(ch) ? map.get(ch) : ch;
        } else if (!o.s) throw new UsageError("two sets are needed to replace characters");
        else out = text;
        if (o.s) {
            const squeeze = o.d ? set2 : set2 !== "" ? set2 : set1;
            let prev = "", s = "";
            for (const ch of out) { if (ch === prev && squeeze.includes(ch)) continue; s += ch; prev = ch; }
            out = s;
        }
        c.out(unbin(out));
    });

    add("fold", "text", "wrap long lines: fold -w 40", async (c) => {
        const { o, rest } = getopt(c.args, "sb", "w", { width: "w" });
        const width = o.w === undefined ? 80 : count(o.w, "width");
        if (width < 1) throw new UsageError("invalid width");
        for (const file of await inputs(c, rest)) {
            const out = [];
            for (const line of lines(bin(file.data))) {
                if (line === "") out.push("");
                for (let n = 0; n < line.length; n += width) out.push(line.slice(n, n + width));
            }
            c.out(unbin(out.join("\n") + (out.length ? "\n" : "")));
        }
    });

    add("paste", "text", "join lines: paste -s -d , joins all lines with commas", async (c) => {
        const { o, rest } = getopt(c.args, "s", "d", { serial: "s", delimiters: "d" });
        const sep = o.d === undefined ? "\t" : unescape(lit(o.d));
        const files = await inputs(c, rest);
        const join = (items) => items.map((item, n) => item + (n < items.length - 1 ? sep[n % sep.length] || "" : "")).join("");
        const out = [];
        if (o.s) for (const file of files) out.push(join(lines(bin(file.data))));
        else {
            const cols = files.map((file) => lines(bin(file.data)));
            const rows = Math.max(...cols.map((col) => col.length));
            for (let r = 0; r < rows; r++) out.push(join(cols.map((col) => col[r] || "")));
        }
        c.out(unbin(out.join("\n") + (out.length ? "\n" : "")));
    });

    add("column", "text", "line up columns: column -t -s ,", async (c) => {
        const { o, rest } = getopt(c.args, "t", "s", { table: "t", separator: "s" });
        const list = [];
        for (const file of await inputs(c, rest)) list.push(...lines(show(file.data)));
        if (!o.t) { c.out(columns(list.filter((line) => line !== ""), c.cols)); return; }
        const rows = list.map((line) => (o.s === undefined ? line.trim().split(/\s+/) : line.split(o.s)));
        const widths = [];
        for (const row of rows) row.forEach((cell, n) => { widths[n] = Math.max(widths[n] || 0, [...cell].length); });
        c.out(rows.map((row) => row.map((cell, n) => (n === row.length - 1 ? cell : cell + " ".repeat(widths[n] - [...cell].length + 2))).join("")).join("\n") + (rows.length ? "\n" : ""));
    });

    add("tee", "text", "write the input to a file and pass it on", async (c) => {
        const { o, rest } = getopt(c.args, "a", "", { append: "a" });
        const data = await c.input();
        for (const name of rest) fs.writeFile(c.path(name), data.slice(), { append: !!o.a });
        c.out(data);
    });

    add("seq", "text", "print a row of numbers: seq 1 10, seq 0 5 100", (c) => {
        const { o, rest } = getopt(c.args.map((a) => (/^-\d/.test(a) ? " " + a : a)), "w", "s", { separator: "s", "equal-width": "w" });
        const nums = rest.map((a) => count(a.trim(), "number"));
        if (nums.length < 1 || nums.length > 3) throw new UsageError("usage: seq [FIRST [STEP]] LAST");
        const first = nums.length > 1 ? nums[0] : 1, step = nums.length > 2 ? nums[1] : 1, last = nums[nums.length - 1];
        if (step === 0) throw new UsageError("the step must not be 0");
        const out = [];
        for (let n = first; step > 0 ? n <= last : n >= last; n += step) { out.push(String(Number(n.toFixed(10)))); if (out.length > 1000000) throw new UsageError("too many numbers"); }
        const width = o.w ? Math.max(...out.map((t) => t.length)) : 0;
        const sep = o.s === undefined ? "\n" : unescape(o.s);
        c.out(out.map((t) => (width ? t.padStart(width, "0") : t)).join(sep) + (out.length ? "\n" : ""));
    });

    add("sed", "text", "edit lines: sed 's/old/new/g', sed -n '2,4p', sed '/pattern/d'", async (c) => {
        const args = c.args.slice(), scripts = [];
        let quiet = false, extended = false, inPlace = false;
        const files = [];
        for (let i = 0; i < args.length; i++) {
            const a = args[i];
            if (a === "-n") quiet = true;
            else if (a === "-E" || a === "-r") extended = true;
            else if (a === "-i") inPlace = true;
            else if (a === "-e") scripts.push(args[++i]);
            else if (!scripts.length && !args.includes("-e")) scripts.push(a);
            else files.push(a);
        }
        if (!scripts.length || scripts.includes(undefined)) throw new UsageError("usage: sed [-n] [-E] 's/PATTERN/REPLACEMENT/g' [FILE...]");
        const address = (text) => {
            if (text === undefined || text === "") return null;
            if (text === "$") return { last: true };
            if (/^\d+$/.test(text)) return { line: Number(text) };
            return { re: makeRegex(text.slice(1, -1), { extended, global: false }) };
        };
        const commands = [];
        for (const script of scripts.join("\n").split(/\n|;(?=\s*(?:\d|\/|\$|[sdpqy]))/)) {
            const text = script.trim();
            if (text === "") continue;
            const m = /^(\d+|\$|\/(?:[^/\\]|\\.)*\/)?(?:,(\d+|\$|\/(?:[^/\\]|\\.)*\/))?\s*(!)?\s*([sdpqy])(.*)$/s.exec(text);
            if (!m) throw new UsageError(`cannot read the command: ${text}`);
            const cmd = { from: address(m[1]), to: address(m[2]), not: !!m[3], op: m[4], active: false };
            if (cmd.op === "s" || cmd.op === "y") {
                const d = m[5][0];
                if (!d) throw new UsageError(`cannot read the command: ${text}`);
                const parts = [];
                let cur = "";
                for (let i = 1; i < m[5].length; i++) {
                    const ch = m[5][i];
                    if (ch === "\\" && i + 1 < m[5].length) { cur += m[5][i + 1] === d ? d : ch + m[5][i + 1]; i++; continue; }
                    if (ch === d && parts.length < 2) { parts.push(cur); cur = ""; continue; }
                    cur += ch;
                }
                if (parts.length < 2) throw new UsageError(`cannot read the command: ${text}`);
                if (cmd.op === "y") { cmd.map = new Map([...lit(parts[0])].map((ch, n) => [ch, lit(parts[1])[n]])); }
                else {
                    const flags = cur.trim();
                    cmd.re = makeRegex(parts[0], { extended, ignoreCase: /[iI]/.test(flags), global: flags.includes("g") });
                    cmd.rep = unescape(lit(parts[1]).replace(/\$/g, "$$$$").replace(/\\([1-9])/g, "$$$1").replace(/(^|[^\\])&/g, "$1$$&").replace(/\\&/g, "&"));
                    cmd.print = flags.includes("p");
                }
            }
            commands.push(cmd);
        }
        const run = (data) => {
            const list = lines(bin(data)), out = [];
            commands.forEach((cmd) => { cmd.active = false; });
            const hit = (addr, line, n) => (addr.last ? n === list.length : addr.line !== undefined ? n === addr.line : (addr.re.lastIndex = 0, addr.re.test(line)));
            for (let n = 1; n <= list.length; n++) {
                let line = list[n - 1], deleted = false, quit = false;
                for (const cmd of commands) {
                    let selected = true;
                    if (cmd.from && !cmd.to) selected = hit(cmd.from, line, n);
                    else if (cmd.from && cmd.to) {
                        if (cmd.active) { selected = true; if (cmd.to.line !== undefined ? n >= cmd.to.line : hit(cmd.to, line, n)) cmd.active = false; }
                        else if (hit(cmd.from, line, n)) { selected = true; cmd.active = !(cmd.to.line !== undefined && cmd.to.line <= n); }
                        else selected = false;
                    }
                    if (selected === cmd.not) continue;
                    if (cmd.op === "d") { deleted = true; break; }
                    if (cmd.op === "p") out.push(line);
                    if (cmd.op === "q") { quit = true; break; }
                    if (cmd.op === "y") line = [...line].map((ch) => (cmd.map.has(ch) ? cmd.map.get(ch) : ch)).join("");
                    if (cmd.op === "s") { cmd.re.lastIndex = 0; const next = line.replace(cmd.re, cmd.rep); if (next !== line || cmd.re.test(line)) { cmd.re.lastIndex = 0; if (cmd.print) out.push(next); } line = next; }
                }
                if (!deleted && !quiet) out.push(line);
                if (quit) break;
            }
            return unbin(out.join("\n") + (out.length ? "\n" : ""));
        };
        if (inPlace) { for (const name of files) fs.writeFile(c.path(name), run(fs.readFile(c.path(name)))); return; }
        c.out(run(concat((await inputs(c, files)).map((file) => file.data))));
    });

    add("awk", "text", "print fields: awk '{print $2}', awk -F: '/root/ {print $1, $3}'", async (c) => {
        const args = c.args.slice();
        let fsep = null;
        const vars = {};
        while (args.length && /^-[Fv]/.test(args[0])) {
            const flag = args.shift();
            const value = flag.length > 2 ? flag.slice(2) : args.shift();
            if (flag[1] === "F") fsep = value; else { const at = value.indexOf("="); vars[value.slice(0, at)] = value.slice(at + 1); }
        }
        const program = args.shift();
        if (program === undefined) throw new UsageError("usage: awk [-F SEP] 'PATTERN {print $1, $2}' [FILE...]");
        const sorry = () => new UsageError("this awk knows only patterns and print, such as: awk -F: '/text/ {print $1, $NF}', awk 'NR==2', awk '$3 > 10 {print $1}'");
        const rules = [];
        const ruleRe = /\s*(BEGIN|END|[^{}]*?)?\s*(?:\{([^{}]*)\})?\s*(?:;|\n|$)/gy;
        let pos = 0;
        while (pos < program.length) {
            ruleRe.lastIndex = pos;
            const m = ruleRe.exec(program);
            if (!m || m[0] === "") { if (program.slice(pos).trim() === "") break; throw sorry(); }
            pos = ruleRe.lastIndex;
            const pattern = (m[1] || "").trim();
            if (pattern === "" && m[2] === undefined) continue;
            rules.push({ pattern, action: m[2] === undefined ? "print" : m[2].trim() });
        }
        const split = (line) => (fsep === null || fsep === " " ? line.trim().split(/\s+/).filter((f) => f !== "") : fsep.length === 1 ? line.split(fsep) : line.split(new RegExp(fsep)));
        const state = { NR: 0, NF: 0, fields: [], line: "", vars };
        const term = (text) => {
            const t = text.trim();
            let m;
            if ((m = /^"((?:[^"\\]|\\.)*)"$/.exec(t))) return unescape(m[1]);
            if (/^-?\d+(\.\d+)?$/.test(t)) return t;
            if (t === "$0") return state.line;
            if (t === "NR") return String(state.NR);
            if (t === "NF") return String(state.NF);
            if (t === "$NF") return state.fields[state.NF - 1] || "";
            if ((m = /^\$\(NF-(\d+)\)$/.exec(t))) return state.fields[state.NF - 1 - Number(m[1])] || "";
            if ((m = /^\$(\d+)$/.exec(t))) return Number(m[1]) === 0 ? state.line : state.fields[Number(m[1]) - 1] || "";
            if ((m = /^length\((.*)\)$/.exec(t))) return String(term(m[1] || "$0").length);
            if ((m = /^(toupper|tolower)\((.*)\)$/.exec(t))) return m[1] === "toupper" ? term(m[2]).toUpperCase() : term(m[2]).toLowerCase();
            if (/^[A-Za-z_]\w*$/.test(t)) return state.vars[t] === undefined ? "" : String(state.vars[t]);
            throw sorry();
        };
        const pieces = (text, sepRe) => {
            const out = [];
            let cur = "", quote = false, depth = 0;
            for (let i = 0; i < text.length; i++) {
                const ch = text[i];
                if (quote) { cur += ch; if (ch === "\\") cur += text[++i] || ""; else if (ch === '"') quote = false; continue; }
                if (ch === '"') { quote = true; cur += ch; continue; }
                if (ch === "(") depth++;
                if (ch === ")") depth--;
                if (depth === 0 && sepRe.test(ch)) { if (cur.trim() !== "" || sepRe.source === ",") out.push(cur); cur = ""; continue; }
                cur += ch;
            }
            if (cur.trim() !== "") out.push(cur);
            return out;
        };
        const value = (expr) => pieces(expr, /\s/).map(term).join("");
        const matches = (pattern) => {
            if (pattern === "") return true;
            let m;
            if ((m = /^(!?)\/((?:[^/\\]|\\.)*)\/$/.exec(pattern))) return makeRegex(m[2], { global: false }).test(state.line) !== (m[1] === "!");
            if ((m = /^(.+?)\s*(!?~)\s*\/((?:[^/\\]|\\.)*)\/$/.exec(pattern))) return makeRegex(m[3], { global: false }).test(term(m[1])) !== (m[2] === "!~");
            if ((m = /^(.+?)\s*(==|!=|>=|<=|>|<)\s*(.+)$/.exec(pattern))) {
                const a = term(m[1]), b = term(m[3]);
                const numeric = /^-?\d+(\.\d+)?$/.test(a.trim()) && /^-?\d+(\.\d+)?$/.test(b.trim());
                const x = numeric ? Number(a) : a, y = numeric ? Number(b) : b;
                return { "==": x === y, "!=": x !== y, ">": x > y, "<": x < y, ">=": x >= y, "<=": x <= y }[m[2]];
            }
            throw sorry();
        };
        const out = [];
        const act = (action) => {
            for (const stmt of action.split(";")) {
                const s = stmt.trim();
                if (s === "") continue;
                const m = /^print\b(.*)$/s.exec(s);
                if (!m) throw sorry();
                out.push(m[1].trim() === "" ? state.line : pieces(m[1], /,/).map(value).join(" "));
            }
        };
        for (const rule of rules) if (rule.pattern === "BEGIN") act(rule.action);
        for (const file of await inputs(c, args)) {
            for (const line of lines(bin(file.data))) {
                state.NR++; state.line = line; state.fields = split(line); state.NF = state.fields.length;
                for (const rule of rules) if (rule.pattern !== "BEGIN" && rule.pattern !== "END" && matches(rule.pattern)) act(rule.action);
            }
        }
        for (const rule of rules) if (rule.pattern === "END") act(rule.action);
        c.out(unbin(out.join("\n") + (out.length ? "\n" : "")));
    });

    /* ----------------------------------------------------- bytes and hex */

    add("xxd", "bytes", "hex dump: xxd FILE, xxd -p (plain), xxd -r -p (hex back to bytes)", async (c) => {
        const { o, rest } = getopt(c.args, "pruibe", "lscg", { plain: "p", revert: "r", ps: "p", upper: "u", bits: "b", len: "l", seek: "s", cols: "c", groupsize: "g" });
        let data = rest[0] && rest[0] !== "-" ? fs.readFile(c.path(rest[0])) : await c.input();
        const write = (bytes) => { if (rest[1]) fs.writeFile(c.path(rest[1]), bytes); else c.out(bytes); };
        if (o.r) {
            const text = bin(data);
            let digits = "";
            if (o.p) digits = text.replace(/[^0-9a-fA-F]/g, "");
            else for (const line of text.split("\n")) { const m = /^\s*[0-9a-fA-F]+:\s?((?:[0-9a-fA-F]{2}\s?)+)/.exec(line); if (m) digits += m[1].replace(/\s/g, ""); }
            const bytes = new Uint8Array(digits.length >> 1);
            for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(digits.substr(i * 2, 2), 16);
            write(bytes);
            return;
        }
        const seek = o.s === undefined ? 0 : count(o.s, "offset");
        data = data.subarray(seek < 0 ? Math.max(data.length + seek, 0) : seek);
        if (o.l !== undefined) data = data.subarray(0, count(o.l, "length"));
        const up = (text) => (o.u ? text.toUpperCase() : text);
        if (o.p) {
            const cols = o.c === undefined ? 30 : count(o.c, "columns");
            let out = "";
            for (let at = 0; at < data.length; at += cols || data.length) out += up(hex(data.subarray(at, at + (cols || data.length)))) + "\n";
            write(enc(out));
            return;
        }
        if (o.i) {
            const name = (rest[0] || "stdin").replace(/[^A-Za-z0-9]/g, "_");
            const body = [];
            for (let at = 0; at < data.length; at += 12) body.push("  " + [...data.subarray(at, at + 12)].map((b) => "0x" + (b < 16 ? "0" : "") + b.toString(16)).join(", "));
            write(enc(`unsigned char ${name}[] = {\n${body.join(",\n")}\n};\nunsigned int ${name}_len = ${data.length};\n`));
            return;
        }
        const cols = o.c === undefined ? (o.b ? 6 : 16) : count(o.c, "columns");
        const group = o.g === undefined ? (o.b ? 1 : 2) : count(o.g, "group size");
        const cell = o.b ? 8 : 2;
        const width = cols * cell + (group ? Math.ceil(cols / group) : 1);
        let out = "";
        for (let at = 0; at < data.length; at += cols) {
            const row = data.subarray(at, at + cols);
            let left = "", right = "";
            row.forEach((b, n) => {
                left += (o.b ? b.toString(2).padStart(8, "0") : up((b < 16 ? "0" : "") + b.toString(16)));
                if (group && (n + 1) % group === 0) left += " ";
                right += b >= 32 && b < 127 ? String.fromCharCode(b) : ".";
            });
            out += (seek + at).toString(16).padStart(8, "0") + ": " + left.padEnd(width) + " " + right + "\n";
        }
        write(enc(out));
    });

    const hexdumpCmd = (forceCanonical) => async (c) => {
        const { o, rest } = getopt(c.args, "Cvx", "ns", { canonical: "C", length: "n", skip: "s" });
        let data = concat((await inputs(c, rest)).map((file) => file.data));
        const skip = o.s === undefined ? 0 : count(o.s, "offset");
        data = data.subarray(skip);
        if (o.n !== undefined) data = data.subarray(0, count(o.n, "length"));
        if (o.C || forceCanonical) { c.out(hexdump(data, skip)); return; }
        let out = "";
        for (let at = 0; at < data.length; at += 16) {
            const words = [];
            for (let i = at; i < Math.min(at + 16, data.length); i += 2) words.push(((data[i + 1] || 0) << 8 | data[i]).toString(16).padStart(4, "0"));
            out += (skip + at).toString(16).padStart(7, "0") + " " + words.join(" ") + "\n";
        }
        if (data.length) out += (skip + data.length).toString(16).padStart(7, "0") + "\n";
        c.out(out);
    };
    add("hexdump", "bytes", "hex dump: hexdump -C FILE", hexdumpCmd(false));
    add("hd", "bytes", "hex dump with text beside it", hexdumpCmd(true));

    add("strings", "bytes", "print the readable text inside a file: strings -n 6 FILE", async (c) => {
        const { o, rest } = getopt(c.args, "af", "nte", { bytes: "n", radix: "t", encoding: "e", all: "a" });
        const min = o.n === undefined ? 4 : count(o.n, "length");
        const wide = o.e === "l" || o.e === "b";
        const files = await inputs(c, rest);
        for (const file of files) {
            const data = file.data;
            let out = "", start = -1, cur = "";
            const flush = () => {
                if (cur.length >= min) out += (files.length > 1 && o.f ? file.name + ": " : "") + (o.t ? (o.t === "x" ? start.toString(16) : o.t === "o" ? start.toString(8) : String(start)).padStart(7) + " " : "") + cur + "\n";
                cur = ""; start = -1;
            };
            const step = wide ? 2 : 1;
            for (let i = 0; i + step - 1 < data.length; i += step) {
                const b = wide ? (o.e === "l" ? data[i] | data[i + 1] << 8 : data[i] << 8 | data[i + 1]) : data[i];
                if ((b >= 32 && b < 127) || b === 9) { if (start < 0) start = i; cur += String.fromCharCode(b); } else flush();
            }
            flush();
            c.out(out);
        }
    });

    add("base64", "bytes", "encode to Base64, or decode with -d", async (c) => {
        const { o, rest } = getopt(c.args, "di", "w", { decode: "d", "ignore-garbage": "i", wrap: "w" });
        const data = rest[0] && rest[0] !== "-" ? fs.readFile(c.path(rest[0])) : await c.input();
        if (o.d) {
            let text = bin(data).replace(/\s+/g, "");
            if (o.i) text = text.replace(/[^A-Za-z0-9+/=]/g, "");
            text = text.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
            if (/[^A-Za-z0-9+/]/.test(text) || text.length % 4 === 1) { c.err("base64: invalid input\n"); return 1; }
            c.out(unbin(atob(text)));
            return 0;
        }
        const wrap = o.w === undefined ? 76 : count(o.w, "width");
        const text = btoa(bin(data));
        if (!wrap) { c.out(text); return 0; }
        let out = "";
        for (let at = 0; at < text.length; at += wrap) out += text.slice(at, at + wrap) + "\n";
        c.out(out);
        return 0;
    });

    add("base32", "bytes", "encode to Base32, or decode with -d", async (c) => {
        const { o, rest } = getopt(c.args, "di", "w", { decode: "d", "ignore-garbage": "i", wrap: "w" });
        const data = rest[0] && rest[0] !== "-" ? fs.readFile(c.path(rest[0])) : await c.input();
        const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
        if (o.d) {
            const text = bin(data).replace(/\s+/g, "").replace(/=+$/, "").toUpperCase();
            const out = [];
            let bits = 0, value = 0;
            for (const ch of text) {
                const n = alphabet.indexOf(ch);
                if (n < 0) { if (o.i) continue; c.err("base32: invalid input\n"); return 1; }
                value = value << 5 | n; bits += 5;
                if (bits >= 8) { bits -= 8; out.push(value >> bits & 255); value &= (1 << bits) - 1; }
            }
            c.out(new Uint8Array(out));
            return 0;
        }
        let text = "", bits = 0, value = 0;
        for (const b of data) {
            value = value << 8 | b; bits += 8;
            while (bits >= 5) { bits -= 5; text += alphabet[value >> bits & 31]; value &= (1 << bits) - 1; }
        }
        if (bits) text += alphabet[value << 5 - bits & 31];
        while (text.length % 8) text += "=";
        const wrap = o.w === undefined ? 76 : count(o.w, "width");
        if (!wrap) { c.out(text); return 0; }
        let out = "";
        for (let at = 0; at < text.length; at += wrap) out += text.slice(at, at + wrap) + "\n";
        c.out(out);
        return 0;
    });

    /* ------------------------------------------------------------ files */

    add("ls", "files", "list files: ls -la", (c) => {
        const { o, rest } = getopt(c.args, "laAh1RtSrdFG", "", { all: "a", "almost-all": "A", "human-readable": "h", recursive: "R", reverse: "r", directory: "d", color: "G" });
        const targets = rest.length ? rest : ["."];
        const paint = (name, node) => { const col = c.tty ? colorOf(name, node) : ""; return (col ? col + name + COLOR.off : name) + (o.F && node.type === "dir" ? "/" : ""); };
        const order = (entries) => {
            entries.sort((a, b) => (o.t ? b.node.mtime - a.node.mtime : o.S ? (b.node.type === "file" ? b.node.data.length : 4096) - (a.node.type === "file" ? a.node.data.length : 4096) : 0) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
            if (o.r) entries.reverse();
            return entries;
        };
        const user = "kali";
        const show1 = (entries) => {
            if (o.l) {
                const sizes = entries.map((e) => { const n = e.node.type === "file" ? e.node.data.length : 4096; return o.h ? humanSize(n) : String(n); });
                const width = Math.max(...sizes.map((s) => s.length), 1);
                const now = Date.now();
                return entries.map((e, n) => {
                    const d = new Date(e.node.mtime);
                    const when = `${MONTHS[d.getMonth()]} ${String(d.getDate()).padStart(2)} ` + (Math.abs(now - e.node.mtime) > 15552000000 ? " " + d.getFullYear() : `${pad2(d.getHours())}:${pad2(d.getMinutes())}`);
                    return `${modeText(e.node)} ${e.node.type === "dir" ? Math.max(2, [...e.node.children.values()].filter((x) => x.type === "dir").length + 2) : 1} ${user} ${user} ${sizes[n].padStart(width)} ${when} ${paint(e.name, e.node)}`;
                }).join("\n") + (entries.length ? "\n" : "");
            }
            if (!c.tty || o["1"]) return entries.map((e) => paint(e.name, e.node)).join("\n") + (entries.length ? "\n" : "");
            const byName = new Map(entries.map((e) => [e.name, e.node]));
            return columns(entries.map((e) => e.name), c.cols, (s) => [...s].length + (o.F && byName.get(s).type === "dir" ? 1 : 0), (s) => paint(s, byName.get(s)));
        };
        const list = (abs) => {
            const node = fs.lookup(abs);
            const entries = [];
            if (o.a) { entries.push({ name: ".", node }, { name: "..", node: fs.lookup(VFS.split(abs)[0]) || node }); }
            for (const name of fs.readdir(abs)) if (o.a || o.A || !name.startsWith(".")) entries.push({ name, node: node.children.get(name) });
            return order(entries);
        };
        let status = 0;
        const files = [], dirs = [];
        for (const target of targets) {
            const abs = c.path(target), node = fs.lookup(abs);
            if (!node) { c.err(`ls: cannot access '${target}': No such file or directory\n`); status = 2; continue; }
            if (node.type === "dir" && !o.d) dirs.push({ target, abs }); else files.push({ name: target, node });
        }
        if (files.length) c.out(show1(order(files)));
        const walkDir = (target, abs, first) => {
            if (targets.length > 1 || o.R) c.out(`${first ? "" : "\n"}${target}:\n`);
            const entries = list(abs);
            if (o.l) c.out(`total ${entries.reduce((sum, e) => sum + (e.node.type === "file" ? Math.ceil(e.node.data.length / 4096) * 4 : 4), 0)}\n`);
            c.out(show1(entries));
            if (o.R) for (const e of entries) if (e.node.type === "dir" && e.name !== "." && e.name !== "..") walkDir(target.replace(/\/$/, "") + "/" + e.name, fs.resolve(e.name, abs), false);
        };
        dirs.forEach((d, n) => walkDir(d.target, d.abs, n === 0 && !files.length));
        return status;
    });

    add("mkdir", "files", "make a folder: mkdir -p a/b/c", (c) => {
        const { o, rest } = getopt(c.args, "pv", "", { parents: "p" });
        if (!rest.length) throw new UsageError("usage: mkdir [-p] FOLDER...");
        for (const name of rest) {
            try { fs.mkdir(c.path(name), { parents: !!o.p }); }
            catch (e) { if (e instanceof FsError) { c.err(`mkdir: cannot create directory '${name}': ${e.reason}\n`); return 1; } throw e; }
        }
        return 0;
    });

    add("rmdir", "files", "remove an empty folder", (c) => {
        for (const name of c.args) {
            const abs = c.path(name);
            if (!fs.isDir(abs)) { c.err(`rmdir: failed to remove '${name}': ${fs.exists(abs) ? "Not a directory" : "No such file or directory"}\n`); return 1; }
            try { fs.remove(abs); } catch (e) { c.err(`rmdir: failed to remove '${name}': ${e.reason || e.message}\n`); return 1; }
        }
        return 0;
    });

    add("rm", "files", "remove files: rm FILE, rm -r FOLDER", (c) => {
        const { o, rest } = getopt(c.args, "rRfvi", "", { recursive: "r", force: "f" });
        if (!rest.length && !o.f) throw new UsageError("usage: rm [-r] [-f] FILE...");
        let status = 0;
        for (const name of rest) {
            const abs = c.path(name);
            if (!fs.exists(abs)) { if (!o.f) { c.err(`rm: cannot remove '${name}': No such file or directory\n`); status = 1; } continue; }
            if (fs.isDir(abs) && !(o.r || o.R)) { c.err(`rm: cannot remove '${name}': Is a directory\n`); status = 1; continue; }
            if (abs === "/" || abs === sh.env.HOME) { c.err(`rm: refusing to remove '${name}'\n`); status = 1; continue; }
            fs.remove(abs, { recursive: true });
        }
        return status;
    });

    const copyMove = (move) => (c) => {
        const { o, rest } = getopt(c.args, "rRafvnp", "", { recursive: "r" });
        if (rest.length < 2) throw new UsageError(`usage: ${move ? "mv" : "cp [-r]"} SOURCE... TARGET`);
        const target = c.path(rest[rest.length - 1]);
        const sources = rest.slice(0, -1);
        const intoDir = fs.isDir(target);
        if (sources.length > 1 && !intoDir) { c.err(`${c.name}: target '${rest[rest.length - 1]}' is not a directory\n`); return 1; }
        let status = 0;
        for (const name of sources) {
            const from = c.path(name);
            if (!fs.exists(from)) { c.err(`${c.name}: cannot stat '${name}': No such file or directory\n`); status = 1; continue; }
            if (!move && fs.isDir(from) && !(o.r || o.R || o.a)) { c.err(`cp: -r not specified; omitting directory '${name}'\n`); status = 1; continue; }
            const to = intoDir ? fs.resolve(VFS.split(from)[1], target) : target;
            try { if (move) fs.rename(from, to); else fs.copy(from, to); }
            catch (e) { if (e instanceof FsError) { c.err(`${c.name}: cannot ${move ? "move" : "copy"} '${name}': ${e.reason}\n`); status = 1; } else throw e; }
        }
        return status;
    };
    add("cp", "files", "copy files: cp FILE COPY, cp -r FOLDER COPY", copyMove(false));
    add("mv", "files", "move or rename files", copyMove(true));

    add("touch", "files", "make an empty file, or update its time", (c) => { for (const name of c.args.filter((a) => !a.startsWith("-"))) fs.touch(c.path(name)); });

    add("chmod", "files", "change the mode of a file: chmod +x script.sh", (c) => {
        const [mode, ...names] = c.args.filter((a) => a !== "-R");
        if (mode === undefined || !names.length) throw new UsageError("usage: chmod MODE FILE...");
        for (const name of names) {
            const abs = c.path(name);
            const old = fs.stat(abs).mode;
            let next;
            if (/^[0-7]{3,4}$/.test(mode)) next = parseInt(mode, 8) & 0o777;
            else {
                next = old;
                for (const part of mode.split(",")) {
                    const m = /^([ugoa]*)([-+=])([rwx]*)$/.exec(part);
                    if (!m) throw new UsageError(`invalid mode: ${mode}`);
                    const who = m[1] === "" || m[1].includes("a") ? "ugo" : m[1];
                    let bits = 0;
                    for (const w of who) for (const p of m[3]) bits |= { r: 4, w: 2, x: 1 }[p] << { u: 6, g: 3, o: 0 }[w];
                    if (m[2] === "+") next |= bits; else if (m[2] === "-") next &= ~bits;
                    else { let clear = 0; for (const w of who) clear |= 7 << { u: 6, g: 3, o: 0 }[w]; next = next & ~clear | bits; }
                }
            }
            fs.chmod(abs, next);
        }
    });

    add("stat", "files", "show the size and time of a file", (c) => {
        for (const name of c.args) {
            const abs = c.path(name), s = fs.stat(abs);
            c.out(`  File: ${name}\n  Size: ${s.type === "file" ? s.size : 4096}\t${s.type === "dir" ? "directory" : "regular file"}\nAccess: (${s.mode.toString(8).padStart(4, "0")}/${modeText(fs.lookup(abs))})\nModify: ${strftime("%F %T %z", new Date(s.mtime), false)}\n`);
        }
    });

    add("find", "files", "find files: find . -name '*.txt', find . -type f -size +1k", async (c) => {
        const args = c.args.slice(), starts = [];
        while (args.length && !args[0].startsWith("-") && args[0] !== "(" && args[0] !== "!") starts.push(args.shift());
        if (!starts.length) starts.push(".");
        const tests = [];
        let maxDepth = Infinity, minDepth = 0, exec = null, remove = false;
        const globRe = (pattern, flags) => new RegExp("^" + pattern.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", flags);
        while (args.length) {
            const a = args.shift();
            if (a === "-name" || a === "-iname") { const re = globRe(args.shift() || "", a === "-iname" ? "i" : ""); tests.push((p, node, name) => re.test(name)); }
            else if (a === "-path") { const re = globRe(args.shift() || "", ""); tests.push((p) => re.test(p)); }
            else if (a === "-type") { const t = args.shift(); tests.push((p, node) => (t === "d" ? node.type === "dir" : t === "f" ? node.type === "file" : false)); }
            else if (a === "-maxdepth") maxDepth = count(args.shift(), "depth");
            else if (a === "-mindepth") minDepth = count(args.shift(), "depth");
            else if (a === "-empty") tests.push((p, node) => (node.type === "file" ? node.data.length === 0 : node.children.size === 0));
            else if (a === "-size") {
                const m = /^([+-]?)(\d+)([ckMG]?)$/.exec(args.shift() || "");
                if (!m) throw new UsageError("invalid size");
                const unit = { "": 512, c: 1, k: 1024, M: 1048576, G: 1073741824 }[m[3]], n = Number(m[2]);
                tests.push((p, node) => { if (node.type !== "file") return false; const blocks = Math.ceil(node.data.length / unit); return m[1] === "+" ? blocks > n : m[1] === "-" ? blocks < n : blocks === n; });
            }
            else if (a === "-print") continue;
            else if (a === "-delete") remove = true;
            else if (a === "-exec") { exec = []; while (args.length && args[0] !== ";" && args[0] !== "+") exec.push(args.shift()); args.shift(); }
            else throw new UsageError(`unknown test ${a}`);
        }
        let status = 0;
        for (const start of starts) {
            const base = c.path(start);
            if (!fs.exists(base)) { c.err(`find: '${start}': No such file or directory\n`); status = 1; continue; }
            const hits = [];
            for (const [path, node] of fs.walk(base)) {
                const relative = path === base ? "" : path.slice(base === "/" ? 1 : base.length + 1);
                const depth = relative === "" ? 0 : relative.split("/").length;
                if (depth > maxDepth || depth < minDepth) continue;
                const shown = relative === "" ? start : start.replace(/\/$/, "") + "/" + relative;
                if (tests.every((t) => t(shown, node, VFS.split(path)[1] || start))) hits.push({ shown, path });
            }
            for (const hit of remove ? hits.reverse() : hits) {
                if (remove) { if (fs.exists(hit.path) && hit.path !== "/") fs.remove(hit.path, { recursive: true }); }
                else if (exec) status = await sh.invoke(exec.map((arg) => arg.split("{}").join(hit.shown)), { stdin: new Stream(), out: c.io.out, err: c.io.err }) || status;
                else c.out(hit.shown + "\n");
            }
        }
        return status;
    });

    add("du", "files", "show how much space files use: du -sh FOLDER", (c) => {
        const { o, rest } = getopt(c.args, "sha", "", { summarize: "s", "human-readable": "h", all: "a" });
        const fmt = (n) => (o.h ? humanSize(n) : String(Math.ceil(n / 1024)));
        for (const target of rest.length ? rest : ["."]) {
            const base = c.path(target);
            const sizeOf = (abs) => { let total = 0; for (const [, node] of fs.walk(abs)) total += node.type === "file" ? node.data.length : 0; return total; };
            if (!fs.exists(base)) { c.err(`du: cannot access '${target}': No such file or directory\n`); return 1; }
            if (!o.s) {
                const rows = [];
                for (const [path, node] of fs.walk(base)) {
                    if (path === base) continue;
                    if (node.type === "dir" || o.a) rows.push(fmt(sizeOf(path)) + "\t" + target.replace(/\/$/, "") + "/" + path.slice(base === "/" ? 1 : base.length + 1));
                }
                if (rows.length) c.out(rows.reverse().join("\n") + "\n");
            }
            c.out(fmt(sizeOf(base)) + "\t" + target + "\n");
        }
        return 0;
    });

    add("df", "files", "show how much space the browser gives this terminal", async (c) => {
        const used = fs.totalBytes();
        let quota = null;
        try { quota = sh.host.storage ? await sh.host.storage() : null; } catch { quota = null; }
        c.out("Filesystem      Size  Used Avail Mounted on\n");
        c.out(`browser        ${(quota ? humanSize(quota.quota) : "?").padStart(5)} ${humanSize(used).padStart(5)} ${(quota ? humanSize(Math.max(quota.quota - quota.usage, 0)) : "?").padStart(5)} /\n`);
    });

    add("tree", "files", "show a folder as a tree", (c) => {
        const { o, rest } = getopt(c.args, "ad", "L", {});
        const depth = o.L === undefined ? Infinity : count(o.L, "level");
        let dirs = 0, files = 0;
        for (const target of rest.length ? rest : ["."]) {
            const base = c.path(target);
            if (!fs.isDir(base)) { c.err(`${target} [error opening dir]\n`); return 1; }
            c.out((c.tty ? COLOR.dir + target + COLOR.off : target) + "\n");
            const walk = (abs, prefix, level) => {
                if (level > depth) return;
                const node = fs.lookup(abs);
                const names = fs.readdir(abs).filter((name) => (o.a || !name.startsWith(".")) && (!o.d || node.children.get(name).type === "dir"));
                names.forEach((name, n) => {
                    const child = node.children.get(name), last = n === names.length - 1;
                    if (child.type === "dir") dirs++; else files++;
                    const col = c.tty ? colorOf(name, child) : "";
                    c.out(prefix + (last ? "└── " : "├── ") + (col ? col + name + COLOR.off : name) + "\n");
                    if (child.type === "dir") walk(fs.resolve(name, abs), prefix + (last ? "    " : "│   "), level + 1);
                });
            };
            walk(base, "", 1);
        }
        c.out(`\n${dirs} director${dirs === 1 ? "y" : "ies"}, ${files} file${files === 1 ? "" : "s"}\n`);
        return 0;
    });

    add("basename", "files", "print the last part of a path", (c) => {
        if (!c.args.length) throw new UsageError("usage: basename PATH [SUFFIX]");
        let name = c.args[0].replace(/\/+$/, "").split("/").pop() || "/";
        if (c.args[1] && name.endsWith(c.args[1]) && name !== c.args[1]) name = name.slice(0, -c.args[1].length);
        c.out(name + "\n");
    });
    add("dirname", "files", "print a path without its last part", (c) => {
        for (const arg of c.args) { const p = arg.replace(/\/+$/, ""); const at = p.lastIndexOf("/"); c.out((at < 0 ? "." : at === 0 ? "/" : p.slice(0, at)) + "\n"); }
    });
    add("realpath", "files", "print the full path of a file", (c) => { for (const arg of c.args) c.out(c.path(arg) + "\n"); });
    add("ln", "files", "links are not supported here", (c) => { c.err("ln: this file system has no links. Copy the file with cp.\n"); return 1; });

    /* ----------------------------------------------------------- system */

    add("clear", "system", "clear the screen", () => { if (sh.host.clear) sh.host.clear(); });
    add("reset", "system", "clear the screen", () => { if (sh.host.clear) sh.host.clear(); });
    add("whoami", "system", "print the user name", (c) => { c.out(sh.env.USER + "\n"); });
    add("id", "system", "print the user and group", (c) => {
        const root = sh.env.USER === "root";
        if (c.args.includes("-un") || c.args.includes("-nu")) c.out(sh.env.USER + "\n");
        else if (c.args.includes("-u") || c.args.includes("-g")) c.out(root ? "0\n" : "1000\n");
        else c.out(root ? "uid=0(root) gid=0(root) groups=0(root)\n" : "uid=1000(kali) gid=1000(kali) groups=1000(kali),27(sudo)\n");
    });
    add("hostname", "system", "print the name of this machine", (c) => { c.out(sh.env.HOSTNAME + "\n"); });
    add("uname", "system", "print what this system is", (c) => {
        const version = sh.host.version ? sh.host.version() : "";
        if (c.args.includes("-a")) c.out(`CTFTerminal ${sh.env.HOSTNAME} 1.0 ${version} JavaScript\n`);
        else if (c.args.includes("-r")) c.out("1.0\n");
        else if (c.args.includes("-n")) c.out(sh.env.HOSTNAME + "\n");
        else if (c.args.includes("-m")) c.out("JavaScript\n");
        else c.out("CTFTerminal\n");
    });
    add("env", "system", "list the variables", (c) => { for (const name of Object.keys(sh.env).sort()) c.out(`${name}=${sh.env[name]}\n`); });
    add("printenv", "system", "print variables", (c) => {
        if (!c.args.length) { for (const name of Object.keys(sh.env).sort()) c.out(`${name}=${sh.env[name]}\n`); return 0; }
        let status = 0;
        for (const name of c.args) { if (sh.env[name] === undefined) status = 1; else c.out(sh.env[name] + "\n"); }
        return status;
    });
    add("date", "system", "print the date: date -u, date +%s, date -d @1700000000", (c) => {
        const { o, rest } = getopt(c.args, "uR", "d", { utc: "u", date: "d" });
        let when = new Date();
        if (o.d !== undefined) {
            when = /^@-?\d+(\.\d+)?$/.test(o.d) ? new Date(Number(o.d.slice(1)) * 1000) : new Date(o.d);
            if (Number.isNaN(when.getTime())) { c.err(`date: invalid date '${o.d}'\n`); return 1; }
        }
        const format = rest[0] && rest[0].startsWith("+") ? rest[0].slice(1) : o.R ? "%a, %d %b %Y %H:%M:%S %z" : "%a %b %e %H:%M:%S %Z %Y";
        c.out(strftime(format, when, !!o.u) + "\n");
        return 0;
    });
    add("sleep", "system", "wait some seconds", async (c) => {
        const seconds = count(c.args[0], "time");
        const end = Date.now() + seconds * 1000;
        while (Date.now() < end) { sh.check(); await new Promise((resolve) => setTimeout(resolve, Math.min(100, end - Date.now()))); }
    });

    const fetchUrl = async (c, url, { method = "GET", headers = {}, body } = {}) => {
        if (!/^https?:\/\//i.test(url)) url = "https://" + url;
        try {
            const response = await fetch(url, { method, headers, body, redirect: "follow" });
            return { response, data: new Uint8Array(await response.arrayBuffer()), url };
        } catch (e) {
            c.err(`${c.name}: could not fetch ${url}\nThe browser blocks most requests to other websites, and this terminal has no network of its own.\nDownload the file in the browser, then use Send a file.\n`);
            return null;
        }
    };
    add("curl", "system", "fetch a web address, if the browser allows it: curl -o FILE URL", async (c) => {
        const { o, rest } = getopt(c.args, "sSLOIikfv", "oXHd", { output: "o", request: "X", header: "H", data: "d", silent: "s", location: "L", head: "I", "remote-name": "O" });
        if (!rest.length) throw new UsageError("usage: curl [-o FILE] URL");
        const headers = {};
        if (o.H) { const at = o.H.indexOf(":"); headers[o.H.slice(0, at).trim()] = o.H.slice(at + 1).trim(); }
        const got = await fetchUrl(c, rest[0], { method: o.X || (o.d !== undefined ? "POST" : o.I ? "HEAD" : "GET"), headers, body: o.d });
        if (!got) return 6;
        if (o.I) { c.out(`HTTP ${got.response.status} ${got.response.statusText}\n` + [...got.response.headers].map(([k, v]) => `${k}: ${v}`).join("\n") + "\n"); return 0; }
        const name = o.o !== undefined ? o.o : o.O ? decodeURIComponent(new URL(got.url).pathname.split("/").pop() || "index.html") : null;
        if (name) fs.writeFile(c.path(name), got.data); else c.out(got.data);
        return got.response.ok ? 0 : 22;
    });
    add("wget", "system", "save a web address as a file, if the browser allows it", async (c) => {
        const { o, rest } = getopt(c.args, "qc", "O", { quiet: "q", "output-document": "O" });
        if (!rest.length) throw new UsageError("usage: wget [-O FILE] URL");
        const got = await fetchUrl(c, rest[0]);
        if (!got) return 4;
        if (!got.response.ok) { c.err(`wget: server returned ${got.response.status}\n`); return 8; }
        if (o.O === "-") { c.out(got.data); return 0; }
        const name = o.O !== undefined ? o.O : decodeURIComponent(new URL(got.url).pathname.split("/").pop() || "index.html");
        fs.writeFile(c.path(name), got.data);
        if (!o.q) c.err(`saved ${name} (${got.data.length} bytes)\n`);
        return 0;
    });
}

export { strftime, lines, makeRegex, unescape, inputs };
export const quoteWord = quote;
