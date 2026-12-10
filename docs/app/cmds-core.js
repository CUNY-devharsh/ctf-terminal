/* The everyday commands: files and text. They are written in JavaScript and
   behave like the GNU tools for the common options. Text is handled as bytes,
   so no data is lost when it is not UTF-8. */

import { enc, dec, bin, unbin, lit, concat, isUtf8, show, hex, hexdump, humanSize } from "./bytes.js";
import { UsageError, Failure, Stream, quote } from "./shell.js";
import { FsError, VFS } from "./vfs.js";

/** Read options the usual way: -a -b, -ab, -n 5, -n5, --long, --long=value.
    A long name stands for a letter, or for a word of its own: "sort=" needs a
    value, "color?" may have one (--color=never), a plain word has none. A long
    name may be cut short when only one name starts that way. Also returned:
    order, each option with its value in the order typed, and many, every
    value of an option that was given more than once. */
export function getopt(args, bools = "", values = "", longs = {}) {
    if (getopt.trace) getopt.trace({ bools, values, longs });
    const o = {}, rest = [], order = [], many = {};
    const set = (key, value) => { o[key] = value; order.push([key, value]); (many[key] = many[key] || []).push(value); };
    const names = Object.keys(longs);
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "--") { rest.push(...args.slice(i + 1)); break; }
        if (a.startsWith("--") && a.length > 2) {
            const eq = a.indexOf("=");
            const typed = eq < 0 ? a.slice(2) : a.slice(2, eq);
            let name = typed;
            if (!names.includes(typed)) {
                const starts = typed ? names.filter((n) => n.startsWith(typed)) : [];
                if (!starts.length) throw new UsageError(`unknown option --${typed}`);
                if (new Set(starts.map((n) => longs[n])).size > 1) throw new UsageError(`option --${typed} can mean ${starts.map((n) => "--" + n).join(" or ")}`);
                name = starts[0];
            }
            const spec = longs[name];
            if (spec.length > 1 && spec.endsWith("=") || spec.length === 1 && values.includes(spec)) {
                const value = eq < 0 ? args[++i] : a.slice(eq + 1);
                if (value === undefined) throw new UsageError(`option --${name} needs a value`);
                set(spec.length > 1 ? spec.slice(0, -1) : spec, value);
            } else if (spec.length > 1 && spec.endsWith("?")) set(spec.slice(0, -1), eq < 0 ? true : a.slice(eq + 1));
            else set(spec, true);
            continue;
        }
        if (a[0] === "-" && a.length > 1) {
            for (let j = 1; j < a.length; j++) {
                const f = a[j];
                if (values.includes(f)) {
                    const value = j + 1 < a.length ? a.slice(j + 1) : args[++i];
                    if (value === undefined) throw new UsageError(`option -${f} needs a value`);
                    set(f, value);
                    break;
                } else if (bools.includes(f)) set(f, true);
                else throw new UsageError(`unknown option -${f}`);
            }
            continue;
        }
        rest.push(a);
    }
    return { o, rest, order, many };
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
        const set = { alpha: "A-Za-z", digit: "0-9", alnum: "0-9A-Za-z", upper: "A-Z", lower: "a-z", xdigit: "0-9A-Fa-f", space: " \t\n\r\f\v", blank: " \t", punct: "!-/:-@[-`{-~", print: " -~", graph: "!-~", cntrl: "\x00-\x1f\x7f" }[name];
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

/** A number the way C prints it for %f, %e and %g. */
function cNumber(n, kind, flags = "", width, precision) {
    const exp = (value, p) => value.toExponential(p).replace(/e([+-])(\d)$/, "e$10$2");
    const lower = kind.toLowerCase();
    let text;
    if (!Number.isFinite(n)) text = Number.isNaN(n) ? "nan" : n < 0 ? "-inf" : "inf";
    else if (lower === "f") text = n.toFixed(precision === undefined ? 6 : Number(precision));
    else if (lower === "e") text = exp(n, precision === undefined ? 6 : Number(precision));
    else {
        const p = precision === undefined ? 6 : Math.max(Number(precision), 1);
        const x = n === 0 ? 0 : Number(n.toExponential(p - 1).split("e")[1]);
        text = x < -4 || x >= p ? exp(n, p - 1) : n.toFixed(Math.max(p - 1 - x, 0));
        if (!flags.includes("#")) text = text.includes("e") ? text.replace(/\.?0+e/, "e") : text.includes(".") ? text.replace(/\.?0+$/, "") : text;
    }
    if (kind === "E" || kind === "G") text = text.toUpperCase();
    if (!text.startsWith("-")) text = (flags.includes("+") ? "+" : flags.includes(" ") ? " " : "") + text;
    const w = width === undefined ? 0 : Number(width);
    if (text.length >= w) return text;
    if (flags.includes("-")) return text.padEnd(w);
    if (flags.includes("0") && Number.isFinite(n)) return /^[+ -]/.test(text) ? text[0] + text.slice(1).padStart(w - 1, "0") : text.padStart(w, "0");
    return text.padStart(w);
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
    const homeDir = sh.env.HOME;   /* the home folder as it was at the start, for the commands that refuse to remove it */
    const add = (name, group, summary, run) => sh.register(name, run, { summary, group });

    /* The order of ls -v and sort -V, as filevercmp of GNU does it: numbers by value,
       a tilde before everything, letters before other signs, and the
       ending of a name (.tar.gz) looked at last. */
    const rank = (s, pos, len) => { if (pos === len) return -1; const ch = s[pos]; return /\d/.test(ch) ? 0 : /[A-Za-z]/.test(ch) ? ch.charCodeAt(0) : ch === "~" ? -2 : ch.charCodeAt(0) + 256; };
    const digit = (s, pos, len) => pos < len && /\d/.test(s[pos]);
    const versions = (a, alen, b, blen) => {
        let i = 0, j = 0;
        while (i < alen || j < blen) {
            let firstDiff = 0;
            while ((i < alen && !digit(a, i, alen)) || (j < blen && !digit(b, j, blen))) {
                const x = rank(a, i, alen), y = rank(b, j, blen);
                if (x !== y) return x - y;
                i++; j++;
            }
            while (i < alen && a[i] === "0") i++;
            while (j < blen && b[j] === "0") j++;
            while (digit(a, i, alen) && digit(b, j, blen)) { if (!firstDiff) firstDiff = a.charCodeAt(i) - b.charCodeAt(j); i++; j++; }
            if (digit(a, i, alen)) return 1;
            if (digit(b, j, blen)) return -1;
            if (firstDiff) return firstDiff;
        }
        return 0;
    };
    const stem = (s) => { let keep = 0; for (let i = 0; i < s.length;) { i++; keep = i; while (i + 1 < s.length && s[i] === "." && /[A-Za-z~]/.test(s[i + 1])) for (i += 2; i < s.length && /[A-Za-z0-9~]/.test(s[i]); i++); } return keep; };
    const versionCompare = (a, b) => {
        if (a === "" || b === "") return a === b ? 0 : a === "" ? -1 : 1;
        if (a[0] === "." || b[0] === ".") {
            if (a[0] !== ".") return 1;
            if (b[0] !== ".") return -1;
            for (const dots of [".", ".."]) { if (a === dots) return b === dots ? 0 : -1; if (b === dots) return 1; }
        }
        const x = stem(a), y = stem(b);
        return versions(a, x, b, y) || (x === a.length && y === b.length ? 0 : versions(a, a.length, b, b.length));
    };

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
                    case "e": case "E": text = cNumber(number(arg), kind, "", undefined, precision); break;
                    default: text = cNumber(number(arg), kind, flags.includes("#") ? "#" : "", undefined, precision);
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

    add("cat", "text", "print files, or what is piped in: cat FILE, cat -n FILE, cat -A FILE", async (c) => {
        const { o, rest } = getopt(c.args, "nbsETvetAu", "", { number: "n", "number-nonblank": "b", "squeeze-blank": "s", "show-ends": "E", "show-tabs": "T", "show-nonprinting": "v", "show-all": "A" });
        const ends = o.A || o.E || o.e, tabs = o.A || o.T || o.t, marks = o.A || o.v || o.e || o.t;
        const visible = (line) => line.replace(/[\x00-\x08\x0b-\x1f\x7f-\xff]/g, (ch) => {
            let code = ch.charCodeAt(0), lead = "";
            if (code >= 128) { lead = "M-"; code -= 128; }
            return lead + (code < 32 ? "^" + String.fromCharCode(code + 64) : code === 127 ? "^?" : String.fromCharCode(code));
        });
        let n = 0, blank = false;
        for (const file of await inputs(c, rest)) {
            if (!o.n && !o.b && !o.s && !ends && !tabs && !marks) { c.out(file.data); continue; }
            const text = bin(file.data), ended = text.endsWith("\n"), list = lines(text), out = [];
            list.forEach((line, i) => {
                if (o.s && line === "" && blank) return;
                blank = line === "";
                let shown = marks ? visible(line) : line;
                if (tabs) shown = shown.replace(/\t/g, "^I");
                if (o.b ? line !== "" : o.n) shown = String(++n).padStart(6) + "\t" + shown;
                out.push(shown + (ends && (ended || i < list.length - 1) ? "$" : ""));
            });
            c.out(unbin(out.join("\n") + (out.length && ended ? "\n" : "")));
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

    add("nl", "text", "number the lines: nl FILE, nl -ba FILE", async (c) => {
        const { o, rest } = getopt(c.args, "", "bnwsvi", { "body-numbering": "b", "number-format": "n", "number-width": "w", "number-separator": "s", "starting-line-number": "v", "line-increment": "i" });
        const style = o.b === undefined ? "t" : o.b, format = o.n === undefined ? "rn" : o.n;
        if (!/^[atn]$/.test(style)) throw new UsageError(`invalid numbering style '${style}'. Use a (all lines), t (lines with text) or n (no lines)`);
        if (!["ln", "rn", "rz"].includes(format)) throw new UsageError(`invalid line numbering format '${format}'. Use ln, rn or rz`);
        const width = o.w === undefined ? 6 : count(o.w, "width"), sep = o.s === undefined ? "\t" : lit(o.s), step = o.i === undefined ? 1 : count(o.i, "increment");
        if (!Number.isInteger(width) || width < 1) throw new UsageError(`invalid line number field width: '${o.w}'`);
        let n = o.v === undefined ? 1 : count(o.v, "starting line number");
        for (const file of await inputs(c, rest)) {
            const list = lines(bin(file.data)).map((line) => {
                if (style === "n" || (style === "t" && line === "")) return " ".repeat(width + sep.length) + line;
                const number = format === "ln" ? String(n).padEnd(width) : format === "rz" ? (n < 0 ? "-" : "") + String(Math.abs(n)).padStart(width - (n < 0 ? 1 : 0), "0") : String(n).padStart(width);
                n += step;
                return number + sep + line;
            });
            c.out(unbin(list.join("\n") + (list.length ? "\n" : "")));
        }
    });

    /* A number of bytes or lines, as head and tail take it: 5, 2K, 1M, 3b. */
    const amount = (text, what) => {
        const m = /^(\d+)(b|kB|KB|K|KiB|MB|M|MiB|GB|G|GiB)?$/.exec(text);
        if (!m) throw new UsageError(`invalid ${what}: '${text}'`);
        return Number(m[1]) * ({ b: 512, kB: 1000, KB: 1000, K: 1024, KiB: 1024, MB: 1e6, M: 1048576, MiB: 1048576, GB: 1e9, G: 1073741824, GiB: 1073741824 }[m[2]] || 1);
    };
    const headTail = (tail) => async (c) => {
        /* -5 is short for -n 5, unless it is the value of the option before it. */
        const args = c.args.map((arg, i) => (/^-\d+$/.test(arg) && !/^(-[qvfF]*[nc]|--lines|--bytes)$/.test(c.args[i - 1] || "") ? "-n" + arg.slice(1) : arg));
        const { o, rest } = getopt(args, tail ? "qvfF" : "qv", "nc", { lines: "n", bytes: "c", quiet: "q", silent: "q", verbose: "v", ...(tail ? { follow: "f" } : {}) });
        if (o.f || o.F) c.err("tail: the files of this terminal change only when a command writes them, so -f prints the end once and stops\n");
        const files = await inputs(c, rest);
        files.forEach((file, index) => {
            if ((files.length > 1 || o.v) && !o.q) c.out(`${index ? "\n" : ""}==> ${file.name === "-" ? "standard input" : file.name} <==\n`);
            if (o.c !== undefined) {
                const n = amount(o.c.replace(/^[+-]/, ""), "number of bytes");
                if (tail) c.out(o.c.startsWith("+") ? file.data.subarray(Math.max(n - 1, 0)) : file.data.subarray(Math.max(file.data.length - n, 0)));
                else c.out(o.c.startsWith("-") ? file.data.subarray(0, Math.max(file.data.length - n, 0)) : file.data.subarray(0, n));
                return;
            }
            const spec = o.n === undefined ? "10" : o.n;
            const n = amount(spec.replace(/^[+-]/, ""), "number of lines");
            const list = lines(bin(file.data));
            let keep;
            if (tail) keep = spec.startsWith("+") ? list.slice(Math.max(n - 1, 0)) : list.slice(Math.max(list.length - n, 0));
            else keep = spec.startsWith("-") ? list.slice(0, Math.max(list.length - n, 0)) : list.slice(0, n);
            const ended = file.data.length && file.data[file.data.length - 1] === 10;
            const whole = keep.length && keep[keep.length - 1] === list[list.length - 1] && (tail || keep.length === list.length);
            c.out(unbin(keep.join("\n") + (keep.length && (ended || !whole) ? "\n" : "")));
        });
    };
    add("head", "text", "print the first lines: head FILE, head -n 5 FILE, head -c 16 FILE", headTail(false));
    add("tail", "text", "print the last lines: tail FILE, tail -n 5 FILE, tail -n +2 FILE", headTail(true));

    add("wc", "text", "count lines, words and bytes: wc FILE, wc -l FILE", async (c) => {
        const { o, rest } = getopt(c.args, "lwcmL", "", { lines: "l", words: "w", bytes: "c", chars: "m", "max-line-length": "L" });
        const all = !o.l && !o.w && !o.c && !o.m && !o.L;
        const files = await inputs(c, rest);
        const total = [0, 0, 0, 0, 0];
        const rows = files.map((file) => {
            const text = bin(file.data), utf8 = isUtf8(file.data);
            let newlines = 0;
            for (let i = 0; i < file.data.length; i++) if (file.data[i] === 10) newlines++;
            const longest = Math.max(0, ...(utf8 ? dec(file.data) : text).split("\n").map((line) => { let w = 0; for (const ch of line) w = ch === "\t" ? w + 8 - w % 8 : w + (/[\x00-\x1f\x7f]/.test(ch) ? 0 : 1); return w; }));
            const row = [newlines, (text.match(/[^\s]+/g) || []).length, utf8 ? [...dec(file.data)].length : file.data.length, file.data.length, longest];
            row.forEach((n, i) => { total[i] = i === 4 ? Math.max(total[i], n) : total[i] + n; });
            return { name: file.name, row };
        });
        /* The order of the counts and the width of the columns are those of GNU wc. */
        const shown = (row) => [all || o.l, all || o.w, o.m, all || o.c, o.L].map((yes, i) => (yes ? row[i] : null)).filter((n) => n !== null);
        const width = shown(total).length === 1 && files.length === 1 ? 1 : Math.max(files.some((file) => file.name === "-") ? 7 : 1, String(total[3]).length);
        const print = (row, name) => c.out(shown(row).map((n) => String(n).padStart(width)).join(" ") + (name === "-" ? "" : " " + name) + "\n");
        rows.forEach((r) => print(r.row, r.name));
        if (files.length > 1) print(total, "total");
    });

    add("grep", "text", "print the lines that match a pattern: grep -i flag FILE, grep -rn word .", async (c) => {
        const { o, rest, many } = getopt(c.args, "ivncoEFGPwxqlLHhrRasbUI", "mABCef", {
            "ignore-case": "i", "invert-match": "v", "line-number": "n", count: "c", "only-matching": "o", "extended-regexp": "E", "basic-regexp": "G",
            "fixed-strings": "F", "perl-regexp": "P", "word-regexp": "w", "line-regexp": "x", quiet: "q", silent: "q", "files-with-matches": "l",
            "files-without-match": "L", "with-filename": "H", "no-filename": "h", recursive: "r", "dereference-recursive": "R", text: "a", "no-messages": "s",
            "byte-offset": "b", binary: "U", regexp: "e", file: "f", color: "color?", colour: "color?", include: "include=", exclude: "exclude=",
            "exclude-dir": "exclude-dir=", "max-count": "m", "after-context": "A", "before-context": "B", context: "C",
        });
        const patterns = [...(many.e || [])];
        for (const name of many.f || []) patterns.push(...lines(bin(name === "-" ? await c.input() : fs.readFile(c.path(name)))));
        if (!many.e && !many.f) { if (!rest.length) throw new UsageError("usage: grep [OPTION]... PATTERN [FILE]..."); patterns.push(rest.shift()); }
        const test = patterns.length ? makeRegex(patterns.flatMap((p) => p.split("\n")), { fixed: !!o.F, extended: !!(o.E || o.P), ignoreCase: !!o.i, word: !!o.w, line: !!o.x }) : /(?!)/g;
        const glob = (pattern) => new RegExp("^" + pattern.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$");
        const include = (many.include || []).map(glob), exclude = (many.exclude || []).map(glob), excludeDir = (many["exclude-dir"] || []).map(glob);
        let files = [], trouble = false;
        if (o.r || o.R) {
            for (const start of rest.length ? rest : ["."]) {
                const top = c.path(start);
                if (!fs.exists(top)) { if (!o.s) c.err(`grep: ${start}: No such file or directory\n`); trouble = true; continue; }
                for (const [path, node] of fs.walk(top)) {
                    if (node.type !== "file") continue;
                    const inside = path.slice(top.length + 1).split("/"), base = inside.pop() || VFS.split(path)[1];
                    if (inside.some((dir) => excludeDir.some((re) => re.test(dir))) || exclude.some((re) => re.test(base)) || (include.length && !include.some((re) => re.test(base)))) continue;
                    files.push({ name: !rest.length ? path.slice(top.length + 1) || path : path === top ? start : start.replace(/\/$/, "") + path.slice(top.length), data: node.data });
                }
            }
        } else {
            for (const name of rest.length ? rest : ["-"]) {
                if (name === "-") { files.push({ name, data: await c.input() }); continue; }
                const abs = c.path(name);
                if (fs.isDir(abs)) { if (!o.s) c.err(`grep: ${name}: Is a directory\n`); trouble = true; continue; }
                if (!fs.exists(abs)) { if (!o.s) c.err(`grep: ${name}: No such file or directory\n`); trouble = true; continue; }
                files.push({ name, data: fs.readFile(abs) });
            }
        }
        const named = (o.H || files.length > 1 || rest.length > 1 || o.r || o.R) && !o.h;
        const before = o.C !== undefined ? count(o.C, "context") : o.B !== undefined ? count(o.B, "context") : 0;
        const after = o.C !== undefined ? count(o.C, "context") : o.A !== undefined ? count(o.A, "context") : 0;
        const max = o.m === undefined ? Infinity : count(o.m, "count");
        const when = o.color === undefined ? "auto" : o.color === true ? "always" : { always: "always", yes: "always", force: "always", never: "never", no: "never", none: "never", auto: "auto", tty: "auto", "if-tty": "auto" }[o.color];
        if (!when) throw new UsageError(`invalid argument '${o.color}' for '--color'. Use always, never or auto`);
        const color = when === "always" || (when === "auto" && c.tty);
        let any = false;
        for (const file of files) {
            const list = lines(bin(file.data));
            const binary = !o.a && file.data.includes(0);
            if (binary && o.I) continue;
            const label = file.name === "-" ? "(standard input)" : file.name;
            const starts = [];
            if (o.b) { let at = 0; for (const line of list) { starts.push(at); at += line.length + 1; } }
            const prefix = (n, sep, at) => (named ? (color ? `\x1b[35m${label}\x1b[36m${sep}\x1b[0m` : label + sep) : "") + (o.n ? (color ? `\x1b[32m${n + 1}\x1b[36m${sep}\x1b[0m` : n + 1 + sep) : "")
                + (o.b ? (color ? `\x1b[32m${at === undefined ? starts[n] : at}\x1b[36m${sep}\x1b[0m` : (at === undefined ? starts[n] : at) + sep) : "");
            let hits = 0, lastPrinted = -1;
            const out = [];
            for (let n = 0; n < list.length && hits < max; n++) {
                test.lastIndex = 0;
                const matched = test.test(list[n]) !== !!o.v;
                if (!matched) continue;
                hits++;
                if (o.q || o.l || o.L || o.c) continue;
                if (binary) break;
                if (o.o && !o.v) {
                    test.lastIndex = 0;
                    let m;
                    while ((m = test.exec(list[n]))) { if (m[0] === "") { test.lastIndex++; continue; } out.push(prefix(n, ":", o.b ? starts[n] + m.index : undefined) + (color ? `\x1b[01;31m${m[0]}\x1b[0m` : m[0])); }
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
            else if (binary) { if (hits) c.err(`grep: ${label}: binary file matches\n`); }
            else if (out.length) c.out(unbin(out.join("\n") + "\n"));
        }
        return trouble ? 2 : any ? 0 : 1;
    });

    add("sort", "text", "sort the lines: sort -n, sort -r, sort -u, sort -t , -k 2", async (c) => {
        const { o, rest, many } = getopt(c.args, "rnufRhbVgscdMm", "kto", {
            reverse: "r", "numeric-sort": "n", unique: "u", "ignore-case": "f", key: "k", "field-separator": "t", output: "o", stable: "s", check: "c",
            "general-numeric-sort": "g", "human-numeric-sort": "h", "version-sort": "V", "random-sort": "R", "ignore-leading-blanks": "b",
            "dictionary-order": "d", "month-sort": "M", merge: "m",
        });
        const named = await inputs(c, rest);
        let list = [];
        for (const file of named) list.push(...lines(bin(file.data)));
        const sep = o.t === undefined ? null : lit(o.t);
        if (sep !== null && sep.length !== 1) throw new UsageError(`the field separator must be one character: '${o.t}'`);
        /* A key is a part of the line: -k 2 is from field 2 to the end, -k 2,2 is field 2 alone, -k 2n,2 sorts it as a number. */
        const keys = (many.k || [null]).map((spec) => {
            if (spec === null) return { from: 0, to: Infinity, flags: "" };
            const m = /^(\d+)(\.\d+)?([bdfghMnRrV]*)(?:,(\d+)(\.\d+)?([bdfghMnRrV]*))?$/.exec(spec);
            if (!m || m[1] === "0") throw new UsageError(`invalid key '${spec}'. A key is FIELD or FIELD,LASTFIELD, with letters such as n or r after a number`);
            if (m[2] || m[5]) throw new UsageError(`a character position inside a field (${spec}) is not supported here. Use whole fields, as in -k 2,2`);
            return { from: Number(m[1]), to: m[4] === undefined ? Infinity : Number(m[4]) || Infinity, flags: m[3] + (m[6] || "") };
        });
        const globals = "bdfghMnrV".split("").filter((f) => o[f]).join("");
        const part = (line, key) => {
            if (!key.from) return line;
            if (sep !== null) return line.split(sep).slice(key.from - 1, key.to).join(sep);
            return (line.match(/[ \t]*[^ \t]+/g) || []).slice(key.from - 1, key.to).join("");
        };
        const MONTHS3 = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
        const number = (text) => { const m = /^[ \t]*(-?\d*\.?\d*)/.exec(text); const n = parseFloat(m[1]); return Number.isNaN(n) ? 0 : n; };
        const general = (text) => { const n = parseFloat(text); return Number.isNaN(n) ? -Infinity : n; };
        const size = (text) => { const m = /^[ \t]*(-?\d*\.?\d*)([KMGTPEkmgtpe]?)/.exec(text); const n = parseFloat(m[1]); return [m[2] ? " KMGTPE".indexOf(m[2].toUpperCase()) : 0, Number.isNaN(n) ? 0 : n]; };
        const byKey = (a, b, key) => {
            const flags = key.flags === "" ? globals : key.flags;
            let x = part(a, key), y = part(b, key);
            if (/[bnghM]/.test(flags)) { x = x.replace(/^[ \t]+/, ""); y = y.replace(/^[ \t]+/, ""); }
            if (flags.includes("d")) { x = x.replace(/[^ \tA-Za-z0-9]/g, ""); y = y.replace(/[^ \tA-Za-z0-9]/g, ""); }
            if (flags.includes("f")) { x = x.toUpperCase(); y = y.toUpperCase(); }
            let r;
            if (flags.includes("n")) r = number(x) - number(y);
            else if (flags.includes("g")) { const p = general(x), q = general(y); r = p === q ? 0 : p < q ? -1 : 1; }
            else if (flags.includes("h")) { const p = size(x), q = size(y); r = Math.sign(p[1]) - Math.sign(q[1]) || (p[1] < 0 ? q[0] - p[0] : p[0] - q[0]) || p[1] - q[1]; }
            else if (flags.includes("M")) r = MONTHS3.indexOf(x.slice(0, 3).toUpperCase()) - MONTHS3.indexOf(y.slice(0, 3).toUpperCase());
            else if (flags.includes("V")) r = versionCompare(x, y);
            else r = x < y ? -1 : x > y ? 1 : 0;
            return flags.includes("r") ? -r : r;
        };
        const keyed = (a, b) => { for (const key of keys) { const r = byKey(a, b, key); if (r) return r; } return 0; };
        const plainRule = !many.k && globals.replace("r", "") === "";
        const cmp = (a, b) => keyed(a, b) || (o.s || o.u || plainRule ? 0 : (o.r ? -1 : 1) * (a < b ? -1 : a > b ? 1 : 0));
        if (o.c) {
            for (let n = 1; n < list.length; n++) {
                const r = cmp(list[n - 1], list[n]);
                if (r > 0 || (o.u && r === 0)) { c.err(`sort: ${named.length && named[0].name !== "-" ? named[0].name : "-"}:${n + 1}: disorder: ${list[n]}\n`); return 1; }
            }
            return 0;
        }
        if (o.R) { for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; } }
        else list.sort(cmp);
        if (o.u) list = list.filter((line, n) => n === 0 || cmp(list[n - 1], line) !== 0);
        const out = unbin(list.join("\n") + (list.length ? "\n" : ""));
        if (o.o !== undefined) fs.writeFile(c.path(o.o), out); else c.out(out);
        return 0;
    });

    add("uniq", "text", "drop repeated lines that follow each other: sort FILE | uniq -c", async (c) => {
        const { o, rest } = getopt(c.args, "cduiD", "fsw", { count: "c", repeated: "d", unique: "u", "ignore-case": "i", "skip-fields": "f", "skip-chars": "s", "check-chars": "w", "all-repeated": "D" });
        if (rest.length > 2) throw new UsageError(`extra operand '${rest[2]}'. uniq takes one input file and one output file`);
        const list = lines(bin((await inputs(c, rest.slice(0, 1)))[0].data));
        const fields = o.f === undefined ? 0 : count(o.f, "number of fields"), chars = o.s === undefined ? 0 : count(o.s, "number of characters"), width = o.w === undefined ? Infinity : count(o.w, "number of characters");
        const key = (line) => {
            let k = line;
            for (let i = 0; i < fields; i++) k = k.replace(/^[ \t]*[^ \t]*/, "");
            k = k.slice(chars, width === Infinity ? undefined : chars + width);
            return o.i ? k.toLowerCase() : k;
        };
        const out = [];
        for (let n = 0; n < list.length;) {
            let m = n + 1;
            while (m < list.length && key(list[m]) === key(list[n])) m++;
            const times = m - n;
            if (o.D) { if (times > 1) out.push(...list.slice(n, m)); }
            else if ((!o.d || times > 1) && (!o.u || times === 1)) out.push((o.c ? String(times).padStart(7) + " " : "") + list[n]);
            n = m;
        }
        const text = unbin(out.join("\n") + (out.length ? "\n" : ""));
        if (rest[1] !== undefined && rest[1] !== "-") fs.writeFile(c.path(rest[1]), text); else c.out(text);
    });

    add("cut", "text", "print parts of every line: cut -d : -f 2, cut -c 1-8", async (c) => {
        const { o, rest } = getopt(c.args, "sn", "dfcb", { delimiter: "d", fields: "f", characters: "c", bytes: "b", "only-delimited": "s", complement: "X", "output-delimiter": "out=" });
        if (o.f === undefined && o.c === undefined && o.b === undefined) throw new UsageError("give a list of fields with -f, or of characters with -c");
        const pick = ranges(o.f !== undefined ? o.f : o.c !== undefined ? o.c : o.b);
        const want = (n) => pick(n) !== !!o.X;
        const sep = o.d === undefined ? "\t" : lit(o.d);
        if (sep.length !== 1) throw new UsageError("the delimiter must be a single character");
        const glue = o.out === undefined ? sep : lit(o.out);
        for (const file of await inputs(c, rest)) {
            const utf8 = o.c !== undefined && isUtf8(file.data);
            const out = [];
            for (const line of lines(utf8 ? dec(file.data) : bin(file.data))) {
                if (o.f !== undefined) {
                    if (!line.includes(sep)) { if (!o.s) out.push(line); continue; }
                    out.push(line.split(sep).filter((part, n) => want(n + 1)).join(glue));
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

    add("fold", "text", "wrap long lines: fold -w 40, fold -s -w 40", async (c) => {
        const { o, rest } = getopt(c.args, "sb", "w", { width: "w", spaces: "s", bytes: "b" });
        const width = o.w === undefined ? 80 : count(o.w, "width");
        if (!Number.isInteger(width) || width < 1) throw new UsageError(`invalid number of columns: '${o.w}'`);
        for (const file of await inputs(c, rest)) {
            const out = [];
            for (let line of lines(bin(file.data))) {
                if (line === "") out.push("");
                while (line.length > width) {
                    let cut = width;
                    if (o.s) { const at = Math.max(line.lastIndexOf(" ", width - 1), line.lastIndexOf("\t", width - 1)); if (at >= 0) cut = at + 1; }
                    out.push(line.slice(0, cut));
                    line = line.slice(cut);
                }
                if (line !== "") out.push(line);
            }
            c.out(unbin(out.join("\n") + (out.length ? "\n" : "")));
        }
    });

    add("paste", "text", "join lines: paste -s -d , joins all lines with commas", async (c) => {
        const { o, rest } = getopt(c.args, "s", "d", { serial: "s", delimiters: "d" });
        const sep = o.d === undefined ? "\t" : unescape(lit(o.d));
        /* Several - share what is piped in: paste - - puts two lines on each line. */
        const dashes = rest.filter((name) => name === "-").length;
        let files;
        if (dashes > 1 && !o.s) {
            const piped = lines(bin(await c.input()));
            let turn = 0;
            files = rest.map((name) => { if (name !== "-") return { name, data: fs.readFile(c.path(name)) }; const k = turn++; return { name, data: unbin(piped.filter((line, n) => n % dashes === k).map((line) => line + "\n").join("")) }; });
        } else files = await inputs(c, rest);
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

    add("seq", "text", "print a row of numbers: seq 5, seq 1 10, seq 0 5 100, seq -w 8 12", (c) => {
        const { o, rest } = getopt(c.args.map((a) => (/^-\.?\d/.test(a) ? " " + a : a)), "w", "sf", { separator: "s", "equal-width": "w", format: "f" });
        const nums = rest.map((a) => count(a.trim(), "number"));
        if (nums.length < 1 || nums.length > 3) throw new UsageError("usage: seq [FIRST [STEP]] LAST");
        const first = nums.length > 1 ? nums[0] : 1, step = nums.length > 2 ? nums[1] : 1, last = nums[nums.length - 1];
        if (step === 0) throw new UsageError("the step must not be 0");
        if (o.f !== undefined && !/^(?:[^%]|%%)*%[-+ 0#]*\d*(?:\.\d+)?[feEgG](?:[^%]|%%)*$/.test(o.f)) throw new UsageError(`the format '${o.f}' must hold one of %f, %g or %e`);
        const decimals = (a) => (a.trim().split(/[eE]/)[0].split(".")[1] || "").length;
        const places = Math.max(0, ...(nums.length > 1 ? [decimals(rest[0])] : []), ...(nums.length > 2 ? [decimals(rest[1])] : []));
        const steps = Math.floor((last - first) / step + 1e-9);
        if (steps > 1000000) throw new UsageError("too many numbers");
        const out = [];
        for (let k = 0; k <= steps; k++) {
            const n = first + k * step;
            out.push(o.f !== undefined ? o.f.replace(/%%|%([-+ 0#]*)(\d+)?(?:\.(\d+))?([feEgG])/g, (all, flags, width, precision, kind) => (all === "%%" ? "%" : cNumber(n, kind, flags, width, precision))) : n.toFixed(places));
        }
        const width = o.w && o.f === undefined ? Math.max(...out.map((t) => t.length)) : 0;
        const sep = o.s === undefined ? "\n" : unescape(o.s);
        c.out(out.map((t) => (width ? (t.startsWith("-") ? "-" + t.slice(1).padStart(width - 1, "0") : t.padStart(width, "0")) : t)).join(sep) + (out.length ? "\n" : ""));
    });

    add("sed", "text", "edit lines: sed 's/old/new/g', sed -n '2,4p', sed '/pattern/d'", async (c) => {
        /* -i.bak and -ni: what follows the i is the ending of a backup copy, as in GNU sed. */
        let inPlace = false, suffix = "";
        const args = [];
        for (const a of c.args) {
            const m = /^-([nErs]*)i(.*)$/.exec(a);
            if (!m || args.includes("--")) { args.push(a); continue; }
            inPlace = true; suffix = m[2];
            if (m[1]) args.push("-" + m[1]);
        }
        let parsed;
        try { parsed = getopt(args, "nErs", "ef", { quiet: "n", silent: "n", "regexp-extended": "E", expression: "e", file: "f", separate: "s", "in-place": "in-place?" }); }
        catch (e) { if (e instanceof UsageError) throw new Failure(e.message); throw e; }
        const { o, rest, many } = parsed;
        if (o["in-place"] !== undefined) { inPlace = true; suffix = o["in-place"] === true ? "" : o["in-place"]; }
        const quiet = !!o.n, extended = !!(o.E || o.r);
        const scripts = [...(many.e || [])];
        for (const name of many.f || []) scripts.push(dec(fs.readFile(c.path(name))));
        const files = rest.slice();
        if (!scripts.length) { if (!files.length) throw new Failure("usage: sed [-n] [-E] [-i] 's/PATTERN/REPLACEMENT/g' [FILE]..."); scripts.push(files.shift()); }
        /* Read the script one command at a time: [address[,address]][!]command. */
        const script = scripts.map((text) => lit(text)).join("\n");
        const sorry = (at, why) => new Failure(`${why}: ${show(unbin(script.slice(at, at + 40).split("\n")[0]))}`);
        let at = 0;
        const blanks = () => { while (at < script.length && (script[at] === " " || script[at] === "\t")) at++; };
        const delimited = (d) => {   /* text up to the next d that has no backslash before it */
            let out = "";
            for (; at < script.length && script[at] !== d; at++) {
                if (script[at] === "\n") break;
                if (script[at] === "\\" && at + 1 < script.length) { out += script[at + 1] === d ? d : script[at] + script[at + 1]; at++; } else out += script[at];
            }
            if (script[at] !== d) return null;
            at++;
            return out;
        };
        const address = () => {
            const start = at;
            if (script[at] === "$") { at++; return { last: true }; }
            const m = /^\d+(~\d+)?/.exec(script.slice(at));
            if (m) {
                at += m[0].length;
                if (m[1]) { const [first, step] = m[0].split("~").map(Number); return { first, step }; }
                return { line: Number(m[0]) };
            }
            if (script[at] === "/" || script[at] === "\\") {
                const d = script[at] === "\\" ? script[++at] : "/";
                at++;
                const pattern = delimited(d);
                if (pattern === null) throw sorry(start, "an address has no end");
                const insensitive = script[at] === "I";
                if (insensitive) at++;
                return { re: makeRegex(dec(unbin(pattern)), { extended, global: false, ignoreCase: insensitive }) };
            }
            return null;
        };
        const replacement = (text) => {   /* pieces: text, a group number (0 is the whole match), or a change of case */
            const parts = [];
            let cur = "";
            for (let i = 0; i < text.length; i++) {
                const ch = text[i];
                if (ch === "&") { parts.push(cur, 0); cur = ""; continue; }
                if (ch !== "\\" || i + 1 >= text.length) { cur += ch; continue; }
                const next = text[++i];
                if (/\d/.test(next)) { parts.push(cur, Number(next)); cur = ""; }
                else if ("ULEul".includes(next)) { parts.push(cur, { mode: next }); cur = ""; }
                else cur += { n: "\n", t: "\t", r: "\r", f: "\f", v: "\v", a: "\x07" }[next] || next;
            }
            parts.push(cur);
            return parts;
        };
        const block = (inner) => {
            const list = [];
            for (;;) {
                while (at < script.length && /[\s;]/.test(script[at])) at++;
                if (at >= script.length) { if (inner) throw sorry(script.length - 1, "a { has no }"); return list; }
                if (script[at] === "#") { while (at < script.length && script[at] !== "\n") at++; continue; }
                if (script[at] === "}") { if (!inner) throw sorry(at, "a } has no {"); at++; return list; }
                const start = at;
                const cmd = { from: address(), to: null, more: null, not: false, op: "", active: false, until: 0 };
                if (cmd.from && script[at] === ",") {
                    at++;
                    const m = /^\+(\d+)/.exec(script.slice(at));
                    if (m) { cmd.more = Number(m[1]); at += m[0].length; }
                    else { cmd.to = address(); if (!cmd.to) throw sorry(start, "there is no address after the comma"); }
                }
                blanks();
                if (script[at] === "!") { cmd.not = true; at++; blanks(); }
                cmd.op = script[at++] || "";
                if (cmd.op === "{") { cmd.body = block(true); list.push(cmd); continue; }
                if (cmd.op === "s" || cmd.op === "y") {
                    const d = script[at++];
                    const first = d === undefined || d === "\n" ? null : delimited(d), second = first === null ? null : delimited(d);
                    if (second === null) throw sorry(start, `the command ${cmd.op} needs three delimiters, as in ${cmd.op}/old/new/`);
                    if (cmd.op === "y") {
                        const from = [...unescape(first)], to = [...unescape(second)];
                        if (from.length !== to.length) throw sorry(start, "the two lists of y must have the same length");
                        cmd.map = new Map(from.map((ch, n) => [ch, to[n]]));
                    } else {
                        const flags = /^[gpiI\d]*/.exec(script.slice(at))[0];
                        at += flags.length;
                        cmd.nth = /\d+/.test(flags) ? Number(/\d+/.exec(flags)[0]) : 0;
                        cmd.all = flags.includes("g");
                        cmd.print = flags.includes("p");
                        cmd.re = makeRegex(dec(unbin(first)), { extended, ignoreCase: /[iI]/.test(flags), global: true });
                        cmd.rep = replacement(second);
                    }
                } else if (cmd.op === "a" || cmd.op === "i" || cmd.op === "c") {
                    blanks();
                    if (script[at] === "\\") { at++; if (script[at] === "\n") at++; }
                    let text = "";
                    for (; at < script.length && script[at] !== "\n"; at++) {
                        if (script[at] === "\\" && script[at + 1] === "\n") { text += "\n"; at++; } else text += script[at];
                    }
                    cmd.text = unescape(text);
                } else if (cmd.op === "q") {
                    const m = /^[ \t]*(\d+)/.exec(script.slice(at));
                    cmd.code = m ? Number(m[1]) : 0;
                    if (m) at += m[0].length;
                } else if (!"dp=hHgGx".includes(cmd.op) || cmd.op === "") throw sorry(start, "cannot read the command. This sed knows s d p q y a i c = h H g G x and { }, with addresses such as 3, $, /text/, 2,5 and 2,+3");
                blanks();
                if (at < script.length && !/[;\n#}]/.test(script[at])) throw sorry(start, `extra text after the command ${cmd.op}`);
                list.push(cmd);
            }
        };
        const commands = block(false);
        let exitCode = 0;
        const run = (data) => {
            const list = lines(bin(data)), out = [];
            const ended = !data.length || data[data.length - 1] === 10;
            const reset = (cmds) => cmds.forEach((cmd) => { cmd.active = false; if (cmd.body) reset(cmd.body); });
            reset(commands);
            const hit = (addr, line, n) => (addr.last ? n === list.length : addr.line !== undefined ? n === addr.line : addr.step !== undefined ? (addr.step ? n >= addr.first && (n - addr.first) % addr.step === 0 : n === addr.first) : (addr.re.lastIndex = 0, addr.re.test(line)));
            let hold = "", line = "", n = 0, after = [], bare = false;
            /* Runs a list of commands on the line. Returns "delete" or "quit" when the line is done early. */
            const apply = (cmds) => {
                for (const cmd of cmds) {
                    let selected = true;
                    if (cmd.from && !cmd.to && cmd.more === null) selected = hit(cmd.from, line, n);
                    else if (cmd.from) {
                        if (cmd.active) { selected = true; if (cmd.more !== null ? n >= cmd.until : cmd.to.line !== undefined ? n >= cmd.to.line : hit(cmd.to, line, n)) cmd.active = false; }
                        else if (hit(cmd.from, line, n)) { selected = true; cmd.until = n + (cmd.more || 0); cmd.active = cmd.more !== null ? cmd.more > 0 : !(cmd.to.line !== undefined && cmd.to.line <= n); }
                        else selected = false;
                    }
                    if (selected === cmd.not) continue;
                    switch (cmd.op) {
                        case "{": { const early = apply(cmd.body); if (early) return early; break; }
                        case "d": return "delete";
                        case "p": out.push(line); break;
                        case "=": out.push(String(n)); break;
                        case "q": exitCode = cmd.code; return "quit";
                        case "a": after.push(cmd.text); break;
                        case "i": out.push(cmd.text); break;
                        case "c": if (!cmd.active) out.push(cmd.text); return "delete";
                        case "h": hold = line; break;
                        case "H": hold += "\n" + line; break;
                        case "g": line = hold; break;
                        case "G": line += "\n" + hold; break;
                        case "x": [line, hold] = [hold, line]; break;
                        case "y": line = [...line].map((ch) => (cmd.map.has(ch) ? cmd.map.get(ch) : ch)).join(""); break;
                        default: {
                            let seen = 0, changed = false;
                            cmd.re.lastIndex = 0;
                            const next = line.replace(cmd.re, (...found) => {
                                seen++;
                                if (cmd.nth ? seen < cmd.nth || (seen > cmd.nth && !cmd.all) : seen > 1 && !cmd.all) return found[0];
                                changed = true;
                                const groups = found.slice(1, typeof found[found.length - 1] === "object" ? -3 : -2);
                                let text = "", mode = "", once = "";
                                for (const part of cmd.rep) {
                                    if (typeof part === "object") { if ("ul".includes(part.mode)) once = part.mode; else { mode = part.mode === "E" ? "" : part.mode; } continue; }
                                    let piece = typeof part === "number" ? (part === 0 ? found[0] : groups[part - 1] === undefined ? "" : groups[part - 1]) : part;
                                    if (mode) piece = mode === "U" ? piece.toUpperCase() : piece.toLowerCase();
                                    if (once && piece) { piece = (once === "u" ? piece[0].toUpperCase() : piece[0].toLowerCase()) + piece.slice(1); once = ""; }
                                    text += piece;
                                }
                                return text;
                            });
                            if (changed && cmd.print) out.push(next);
                            line = next;
                        }
                    }
                }
                return "";
            };
            for (n = 1; n <= list.length; n++) {
                line = list[n - 1];
                after = [];
                const before = out.length;
                const early = apply(commands);
                if (early !== "delete" && !quiet) out.push(line);
                bare = n === list.length && !ended && out.length > before && !after.length;
                out.push(...after);
                if (early === "quit") break;
            }
            return unbin(out.join("\n") + (out.length && !bare ? "\n" : ""));
        };
        if (inPlace) {
            if (!files.length) throw new Failure("no input files. With -i, name the files to change");
            for (const name of files) {
                const abs = c.path(name), data = fs.readFile(abs);
                if (suffix) fs.writeFile(suffix.includes("*") ? c.path(VFS.split(abs)[0] + "/" + suffix.replace(/\*/g, VFS.split(abs)[1])) : abs + suffix, data.slice());
                fs.writeFile(abs, run(data));
            }
            return exitCode;
        }
        if (o.s) { for (const file of await inputs(c, files)) c.out(run(file.data)); return exitCode; }
        c.out(run(concat((await inputs(c, files)).map((file) => file.data))));
        return exitCode;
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
        /* xxd writes its long options with one dash: -ps, -revert, -cols 8. */
        const LONG = ["ps", "postscript", "plain", "revert", "uppercase", "include", "bits", "len", "seek", "cols", "groupsize"];
        const { o, rest } = getopt(c.args.map((a) => (LONG.includes(a.slice(1)) ? "-" + a : a)), "pruibe", "lscg", { plain: "p", postscript: "p", ps: "p", revert: "r", uppercase: "u", include: "i", bits: "b", "little-endian": "e", len: "l", seek: "s", cols: "c", groupsize: "g" });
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
        const group = o.g === undefined ? (o.b ? 1 : o.e ? 4 : 2) : count(o.g, "group size");
        if (o.e && (o.b || ![1, 2, 4, 8].includes(group))) throw new UsageError("-e shows words of 1, 2, 4 or 8 bytes, and not together with -b");
        const cell = o.b ? 8 : 2;
        const width = cols * cell + (group ? Math.ceil(cols / group) : 1);
        let out = "";
        for (let at = 0; at < data.length; at += cols) {
            const row = data.subarray(at, at + cols);
            let left = "", right = "";
            row.forEach((b, n) => {
                if (!o.e) left += (o.b ? b.toString(2).padStart(8, "0") : up((b < 16 ? "0" : "") + b.toString(16)));
                else if (n % group === 0) left += [...row.subarray(n, n + group)].reverse().map((v) => up((v < 16 ? "0" : "") + v.toString(16))).join("").padStart(group * 2);
                if (group && (n + 1) % group === 0) left += " ";
                right += b >= 32 && b < 127 ? String.fromCharCode(b) : ".";
            });
            out += (seek + at).toString(16).padStart(8, "0") + ": " + left.padEnd(width) + " " + right + "\n";
        }
        write(enc(out));
    });

    /* Rows that repeat the row before them become one line with a star, as hexdump prints them. */
    const squeezeRows = (text, lead) => {
        const out = [];
        let prev = null, starred = false;
        for (const line of text.split("\n")) {
            const body = line.slice(lead);
            if (body !== "" && body === prev) { if (!starred) out.push("*"); starred = true; continue; }
            starred = false; prev = body; out.push(line);
        }
        return out.join("\n");
    };
    const hexdumpCmd = (forceCanonical) => async (c) => {
        const { o, rest } = getopt(c.args, "Cvx", "ns", { canonical: "C", "no-squeezing": "v", "two-bytes-hex": "x", length: "n", skip: "s" });
        let data = concat((await inputs(c, rest)).map((file) => file.data));
        const skip = o.s === undefined ? 0 : count(o.s, "offset");
        data = data.subarray(skip);
        if (o.n !== undefined) data = data.subarray(0, count(o.n, "length"));
        if ((o.C || forceCanonical) && !o.x) { const text = hexdump(data, skip); c.out(o.v ? text : squeezeRows(text, 8)); return; }
        let out = "";
        for (let at = 0; at < data.length; at += 16) {
            const words = [];
            for (let i = at; i < Math.min(at + 16, data.length); i += 2) words.push(((data[i + 1] || 0) << 8 | data[i]).toString(16).padStart(4, "0"));
            out += (skip + at).toString(16).padStart(7, "0") + (o.x ? words.map((w) => "    " + w).join("") : " " + words.join(" ")) + "\n";
        }
        if (data.length) out += (skip + data.length).toString(16).padStart(7, "0") + "\n";
        c.out(o.v ? out : squeezeRows(out, 7));
    };
    add("hexdump", "bytes", "hex dump: hexdump -C FILE", hexdumpCmd(false));
    add("hd", "bytes", "hex dump with text beside it", hexdumpCmd(true));

    add("strings", "bytes", "print the readable text inside a file: strings -n 6 FILE", async (c) => {
        const { o, rest } = getopt(c.args.map((a) => (/^-\d+$/.test(a) ? "-n" + a.slice(1) : a)), "af", "nte", { bytes: "n", radix: "t", encoding: "e", all: "a", "print-file-name": "f" });
        const min = o.n === undefined ? 4 : count(o.n, "length");
        if (!Number.isInteger(min) || min < 1) throw new UsageError(`invalid minimum string length ${o.n}`);
        if (o.t !== undefined && !["d", "o", "x"].includes(o.t)) throw new UsageError(`invalid radix ${o.t}. Use d, o or x`);
        if (o.e !== undefined && !["s", "S", "l", "b"].includes(o.e)) throw new UsageError(`invalid encoding ${o.e}. Use s (plain), l (16-bit little-endian) or b (16-bit big-endian)`);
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

    /* ls follows GNU ls. This file system has folders and plain files, one
       time for each and one owner, so a few options have nothing to change;
       the manual page of ls names them. */
    const inodes = new WeakMap();
    let lastInode = 2;
    const inodeOf = (node) => {
        if (node === fs.root) return 2;
        if (!inodes.has(node)) inodes.set(node, ++lastInode);
        return inodes.get(node);
    };
    const sizeOf = (node) => (node.type === "file" ? node.data.length : 4096);
    const blocksOf = (node) => (node.type === "file" ? Math.ceil(node.data.length / 4096) * 4 : 4);
    const pick = (what, value, choices) => {
        const exact = Object.keys(choices).find((word) => word === value);
        const starts = Object.keys(choices).filter((word) => word.startsWith(value));
        if (exact !== undefined) return choices[exact];
        if (value !== "" && starts.length && new Set(starts.map((word) => choices[word])).size === 1) return choices[starts[0]];
        throw new UsageError(`invalid argument '${value}' for '${what}'. Use one of: ${[...new Set(Object.keys(choices))].join(", ")}`);
    };

    add("ls", "files", "list files and folders: ls -la, ls -lhS, ls -R", (c) => {
        const { o, rest, order, many } = getopt(c.args, "aAbBcCdfFgGhHiklLmnNopqQrRsStuUvxX1", "IwT", {
            all: "a", "almost-all": "A", escape: "b", "ignore-backups": "B", directory: "d", classify: "classify?", "file-type": "file-type",
            format: "format=", "full-time": "full-time", "group-directories-first": "dirs-first", "no-group": "G", "human-readable": "h", si: "si",
            "dereference-command-line": "H", hide: "hide=", "indicator-style": "indicator=", inode: "i", ignore: "I", kibibytes: "k",
            dereference: "L", "numeric-uid-gid": "n", literal: "N", "hide-control-chars": "q", "show-control-chars": "show-control",
            "quote-name": "Q", "quoting-style": "quoting=", reverse: "r", recursive: "R", size: "s", sort: "sort=", time: "time=",
            "time-style": "time-style=", tabsize: "T", width: "w", color: "color?", colour: "color?",
        });
        const WHEN = { always: "always", yes: "always", force: "always", never: "never", no: "never", none: "never", auto: "auto", tty: "auto", "if-tty": "auto" };
        const STYLES = { literal: "literal", shell: "shell", "shell-always": "shell-always", "shell-escape": "shell-escape", "shell-escape-always": "shell-escape-always", c: "c", escape: "escape" };

        /* What the options ask for. The last option of a kind wins, as in GNU ls. */
        let format = c.tty ? "columns" : "single", sort = null, indicator = "none", color = "auto", hideControl = c.tty;
        let quoting = c.tty ? "shell-escape" : "literal";
        if (Object.keys(STYLES).includes(c.env.QUOTING_STYLE)) quoting = c.env.QUOTING_STYLE;
        let timeStyle = c.env.TIME_STYLE || "locale";
        for (const [key, value] of order) {
            switch (key) {
                case "l": case "g": case "o": case "n": format = "long"; break;
                case "full-time": format = "long"; timeStyle = "full-iso"; break;
                case "1": if (format !== "long") format = "single"; break;
                case "C": format = "columns"; break;
                case "x": format = "across"; break;
                case "m": format = "commas"; break;
                case "format": format = pick("--format", value, { across: "across", horizontal: "across", commas: "commas", long: "long", verbose: "long", "single-column": "single", vertical: "columns" }); break;
                case "S": sort = "size"; break;
                case "t": sort = "time"; break;
                case "U": case "f": sort = "none"; break;
                case "v": sort = "version"; break;
                case "X": sort = "extension"; break;
                case "sort": sort = pick("--sort", value, { none: "none", name: "name", size: "size", time: "time", version: "version", extension: "extension", width: "width" }); break;
                case "F": indicator = "classify"; break;
                case "classify": { const when = value === true ? "always" : pick("--classify", value, WHEN); indicator = when === "always" || (when === "auto" && c.tty) ? "classify" : "none"; break; }
                case "p": indicator = "slash"; break;
                case "file-type": indicator = "file-type"; break;
                case "indicator": indicator = pick("--indicator-style", value, { none: "none", slash: "slash", "file-type": "file-type", classify: "classify" }); break;
                case "N": quoting = "literal"; break;
                case "Q": quoting = "c"; break;
                case "b": quoting = "escape"; break;
                case "quoting": quoting = pick("--quoting-style", value, STYLES); break;
                case "q": hideControl = true; break;
                case "show-control": hideControl = false; break;
                case "color": color = value === true ? "always" : pick("--color", value, WHEN); break;
                case "time": pick("--time", value, { atime: 1, access: 1, use: 1, ctime: 1, status: 1, birth: 1, creation: 1, mtime: 1, modification: 1 }); break;
                case "time-style": timeStyle = value; break;
                default:
            }
        }
        timeStyle = timeStyle.replace(/^posix-/, "");
        if (!timeStyle.startsWith("+")) timeStyle = pick("--time-style", timeStyle, { "full-iso": "full-iso", "long-iso": "long-iso", iso: "iso", locale: "locale" });
        if (sort === null) sort = format !== "long" && (o.c || o.u || o.time !== undefined && !/^m/.test(o.time)) ? "time" : "name";
        const showAll = o.a || o.f, almostAll = !showAll && o.A;
        const useColor = color === "always" || (color === "auto" && c.tty);
        let width = c.tty ? c.cols : Number(c.env.COLUMNS) > 0 ? Number(c.env.COLUMNS) : 80;
        if (o.w !== undefined) { width = Number(o.w); if (o.w === "" || !Number.isInteger(width) || width < 0) throw new UsageError(`invalid line width: '${o.w}'`); }
        if (o.T !== undefined && !/^\d+$/.test(o.T)) throw new UsageError(`invalid tab size: '${o.T}'`);
        const globs = (list) => list.map((pattern) => { try { return new RegExp("^" + pattern.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".").replace(/\[!/g, "[^") + "$", "s"); } catch { throw new UsageError(`cannot read the pattern ${pattern}`); } });
        const ignored = globs([...(many.I || []), ...(o.B ? ["*~"] : [])]), hidden = globs(many.hide || []);

        /* How a name is written. */
        const special = (name) => name === "" || /[\s!"$&()*;<=>[^`|'?\\\x00-\x1f\x7f]/.test(name) || /^[#~]/.test(name) || name === "{" || name === "}";
        const cEscape = (ch, quoteChar) => {
            const known = { "\x07": "\\a", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t", "\v": "\\v", "\\": "\\\\" }[ch];
            if (known) return known;
            if (ch === quoteChar) return "\\" + ch;
            return /[\x00-\x1f\x7f]/.test(ch) ? "\\" + ch.charCodeAt(0).toString(8).padStart(3, "0") : ch;
        };
        const written = (name) => {
            const shown = (text) => (hideControl ? text.replace(/[\x00-\x1f\x7f]/g, "?") : text);
            switch (quoting) {
                case "literal": return { text: shown(name), quoted: false };
                case "c": return { text: '"' + [...name].map((ch) => cEscape(ch, '"')).join("") + '"', quoted: true };
                case "escape": return { text: [...name].map((ch) => (ch === " " ? "\\ " : cEscape(ch, ""))).join(""), quoted: false };
                default:
            }
            const always = quoting.endsWith("always"), escapes = quoting.startsWith("shell-escape");
            if (!always && !special(name)) return { text: name, quoted: false };
            if (name.includes("'") && /^[%+,\-./0-9:A-Z\]_a-z '#~{}]*$/.test(name)) return { text: '"' + name + '"', quoted: true };
            let text = "'", inEscape = false;
            for (const ch of name) {
                if (escapes && /[\x00-\x1f\x7f]/.test(ch)) {
                    if (!inEscape) { text += "'$'"; inEscape = true; }
                    text += cEscape(ch, "");
                    continue;
                }
                if (inEscape) { text += "''"; inEscape = false; }
                text += ch === "'" ? "'\\''" : shown(ch);
            }
            return { text: text + "'", quoted: true };
        };
        const seen = (shown) => [...shown.replace(/[\x00-\x1f\x7f]/g, "")].length;
        const mark = (node) => (node.type === "dir" ? (indicator === "none" ? "" : "/") : indicator === "classify" && node.mode & 0o111 ? "*" : "");

        /* Sizes and times. */
        const human = (n) => {
            const base = o.si ? 1000 : 1024, units = o.si ? "kMGTPE" : "KMGTPE";
            if (n < base) return String(n);
            let unit = base, i = 0;
            while (n >= unit * base && i < units.length - 1) { unit *= base; i++; }
            const tenths = Math.ceil(n * 10 / unit);
            if (tenths < 100) return (tenths / 10).toFixed(1) + units[i];
            const whole = Math.ceil(n / unit);
            return whole >= base && i < units.length - 1 ? "1.0" + units[i + 1] : whole + units[i];
        };
        const sizeText = (n) => (o.h || o.si ? human(n) : String(n));
        const blockText = (node) => (o.h || o.si ? human(blocksOf(node) * 1024) : String(blocksOf(node)));
        const now = Date.now();
        const timeText = (mtime) => {
            const d = new Date(mtime), recent = mtime <= now && now - mtime < 15778476000;
            switch (timeStyle) {
                case "full-iso": return strftime("%Y-%m-%d %H:%M:%S.%N %z", d, false);
                case "long-iso": return strftime("%Y-%m-%d %H:%M", d, false);
                case "iso": return strftime(recent ? "%m-%d %H:%M" : "%Y-%m-%d ", d, false);
                case "locale": return strftime(recent ? "%b %e %H:%M" : "%b %e  %Y", d, false);
                default: { const [old, fresh] = timeStyle.slice(1).split("\n"); return strftime(recent && fresh !== undefined ? fresh : old, d, false); }
            }
        };

        /* The order of the entries. */
        const text = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
        const ext = (name) => (name.lastIndexOf(".") < 0 ? "" : name.slice(name.lastIndexOf(".")));
        const compare = {
            name: (a, b) => text(a.name, b.name),
            size: (a, b) => sizeOf(b.node) - sizeOf(a.node) || text(a.name, b.name),
            time: (a, b) => b.node.mtime - a.node.mtime || text(a.name, b.name),
            version: (a, b) => versionCompare(a.name, b.name) || text(a.name, b.name),
            extension: (a, b) => text(ext(a.name), ext(b.name)) || text(a.name, b.name),
            width: (a, b) => seen(written(a.name).text) - seen(written(b.name).text) || text(a.name, b.name),
        }[sort];
        const arrange = (entries) => {
            if (!compare) return entries;
            const first = (e) => (o["dirs-first"] && e.node.type === "dir" ? 0 : 1);
            return entries.sort((a, b) => first(a) - first(b) || (o.r ? compare(b, a) : compare(a, b)));
        };

        /* One group of entries as text. */
        const render = (entries, isDir) => {
            const names = entries.map((e) => written(e.name));
            const pad = (quoting === "shell" || quoting === "shell-escape") && (format === "long" || (format === "columns" || format === "across") && width > 0) && names.some((n) => n.quoted);
            const inodeWidth = o.i ? Math.max(...entries.map((e) => String(inodeOf(e.node)).length), 1) : 0;
            const blocks = entries.map((e) => blockText(e.node));
            const blockWidth = o.s ? Math.max(...blocks.map((b) => b.length), 1) : 0;
            const cells = entries.map((e, n) => {
                const lead = (o.i ? String(inodeOf(e.node)).padStart(format === "commas" ? 0 : inodeWidth) + " " : "") + (o.s ? blocks[n].padStart(format === "commas" ? 0 : blockWidth) + " " : "");
                const gap = pad && !names[n].quoted ? " " : "";
                const paint = useColor ? colorOf(e.name, e.node) : "";
                const tail = mark(e.node);
                return { lead, text: lead + gap + (paint ? paint + names[n].text + COLOR.off : names[n].text) + tail, width: seen(lead + gap + names[n].text + tail) };
            });
            let out = isDir && (format === "long" || o.s) ? `total ${o.h || o.si ? human(entries.reduce((sum, e) => sum + blocksOf(e.node), 0) * 1024) : entries.reduce((sum, e) => sum + blocksOf(e.node), 0)}\n` : "";
            if (!entries.length) return out;
            if (format === "long") {
                const links = entries.map((e) => String(e.node.type === "dir" ? [...e.node.children.values()].filter((x) => x.type === "dir").length + 2 : 1));
                const sizes = entries.map((e) => sizeText(sizeOf(e.node)));
                const linkWidth = Math.max(...links.map((s) => s.length)), sizeWidth = Math.max(...sizes.map((s) => s.length));
                const who = o.n ? "1000" : "kali";
                entries.forEach((e, n) => {
                    out += `${cells[n].lead}${modeText(e.node)} ${links[n].padStart(linkWidth)} ${o.g ? "" : who + " "}${o.o || o.G ? "" : who + " "}${sizes[n].padStart(sizeWidth)} ${timeText(e.node.mtime)} ${cells[n].text.slice(cells[n].lead.length)}\n`;
                });
                return out;
            }
            if (format === "single") return out + cells.map((cell) => cell.text + "\n").join("");
            if (format === "commas") {
                let pos = 0;
                cells.forEach((cell, n) => {
                    if (n) { const stay = !width || pos + cell.width + 2 < width; out += stay ? ", " : ",\n"; pos = stay ? pos + 2 : 0; }
                    out += cell.text; pos += cell.width;
                });
                return out + "\n";
            }
            const across = format === "across", n = cells.length;
            let cols = width ? Math.max(Math.min(Math.floor(width / 3), n), 1) : n, widths = [], rows = 1;
            for (; cols >= 1; cols--) {
                rows = Math.ceil(n / cols);
                widths = new Array(cols).fill(0);
                cells.forEach((cell, i) => { const col = across ? i % cols : Math.floor(i / rows); widths[col] = Math.max(widths[col], cell.width + (col === cols - 1 ? 0 : 2)); });
                if (cols === 1 || !width || widths.reduce((a, b) => a + b, 0) < width) break;
            }
            for (let r = 0; r < rows; r++) {
                let line = "", owed = 0;
                for (let col = 0; col < cols; col++) {
                    const cell = cells[across ? r * cols + col : col * rows + r];
                    if (!cell) continue;
                    line += " ".repeat(owed) + cell.text;
                    owed = widths[col] - cell.width;
                }
                out += line + "\n";
            }
            return out;
        };

        const list = (abs) => {
            const node = fs.lookup(abs);
            const entries = [];
            const all = showAll ? [[".", node], ["..", fs.lookup(VFS.split(abs)[0]) || node]] : [];
            for (const name of sort === "none" ? [...node.children.keys()] : fs.readdir(abs)) all.push([name, node.children.get(name)]);
            for (const [name, child] of all) {
                if (name.startsWith(".") && !showAll && !almostAll) continue;
                if (ignored.some((re) => re.test(name)) || !showAll && !almostAll && hidden.some((re) => re.test(name))) continue;
                entries.push({ name, node: child });
            }
            return arrange(entries);
        };
        const targets = rest.length ? rest : ["."];
        let status = 0;
        const files = [], dirs = [];
        for (const target of targets) {
            const abs = c.path(target), node = fs.lookup(abs);
            if (!node) { c.err(`ls: cannot access '${target}': No such file or directory\n`); status = 2; continue; }
            if (node.type === "dir" && !o.d) dirs.push({ name: target, node, abs }); else files.push({ name: target, node });
        }
        if (files.length) c.out(render(arrange(files), false));
        const walkDir = (target, abs, first) => {
            if (targets.length > 1 || o.R) c.out(`${first ? "" : "\n"}${written(target).text}:\n`);
            const entries = list(abs);
            c.out(render(entries, true));
            if (o.R) for (const e of entries) if (e.node.type === "dir" && e.name !== "." && e.name !== "..") walkDir(target.replace(/\/$/, "") + "/" + e.name, fs.resolve(e.name, abs), false);
        };
        arrange(dirs).forEach((d, n) => walkDir(d.name, d.abs, n === 0 && !files.length));
        return status;
    });

    add("mkdir", "files", "make a folder: mkdir NAME, mkdir -p a/b/c", (c) => {
        const { o, rest } = getopt(c.args, "pv", "m", { parents: "p", verbose: "v", mode: "m" });
        if (!rest.length) throw new UsageError("missing operand. usage: mkdir [-p] [-v] [-m MODE] FOLDER...");
        if (o.m !== undefined && !/^[0-7]{1,4}$/.test(o.m)) throw new UsageError(`invalid mode '${o.m}'. Give it as digits, such as 700 or 755`);
        let status = 0;
        for (const name of rest) {
            /* With -p, make each missing folder on the way, so -v can name every one of them. */
            const parts = (name.replace(/\/+$/, "") || "/").split("/");
            const steps = o.p ? parts.map((part, n) => parts.slice(0, n + 1).join("/")).filter((step) => step !== "") : [name];
            try {
                for (const step of steps) {
                    const abs = c.path(step);
                    if (o.p && fs.isDir(abs)) continue;
                    fs.mkdir(abs);
                    if (o.m !== undefined && step === steps[steps.length - 1]) fs.chmod(abs, parseInt(o.m, 8) & 0o777);
                    if (o.v) c.out(`mkdir: created directory '${step}'\n`);
                }
            } catch (e) { if (e instanceof FsError) { c.err(`mkdir: cannot create directory '${name}': ${e.reason}\n`); status = 1; } else throw e; }
        }
        return status;
    });

    add("rmdir", "files", "remove an empty folder: rmdir NAME, rmdir -p a/b/c", (c) => {
        const { o, rest } = getopt(c.args, "pv", "", { parents: "p", verbose: "v", "ignore-fail-on-non-empty": "quiet" });
        if (!rest.length) throw new UsageError("missing operand. usage: rmdir [-p] [-v] FOLDER...");
        let status = 0;
        for (const name of rest) {
            let shown = name.replace(/(.)\/+$/, "$1");
            for (;;) {
                const abs = c.path(shown);
                if (o.v) c.out(`rmdir: removing directory, '${shown}'\n`);
                const why = !fs.exists(abs) ? "No such file or directory" : !fs.isDir(abs) ? "Not a directory" : fs.lookup(abs).children.size ? "Directory not empty" : abs === "/" ? "Device or resource busy" : "";
                if (why) { if (!(o.quiet && why === "Directory not empty")) { c.err(`rmdir: failed to remove '${shown}': ${why}\n`); status = 1; } break; }
                fs.remove(abs);
                if (!o.p || !shown.includes("/") || shown.lastIndexOf("/") === 0) break;
                shown = shown.slice(0, shown.lastIndexOf("/"));
            }
        }
        return status;
    });

    /* A yes or no question, as rm -i and cp -i ask it. Yes is an answer that starts with y. */
    const ask = async (c, question) => {
        let line;
        if (c.stdin.tty) line = sh.host.readLine ? await sh.host.readLine(question) : null;
        else { c.err(question); const bytes = c.stdin.line(); line = bytes === null ? null : show(bytes); }
        return line !== null && /^\s*y/i.test(line);
    };

    add("rm", "files", "remove files: rm FILE, rm -r FOLDER, rm -i FILE", async (c) => {
        const { o, rest, order } = getopt(c.args, "rRfvidI", "", { recursive: "r", force: "f", verbose: "v", dir: "d", interactive: "interactive?" });
        let prompt = "never";
        for (const [key, value] of order) {
            if (key === "f") prompt = "never";
            else if (key === "i") prompt = "always";
            else if (key === "I") prompt = "once";
            else if (key === "interactive") {
                prompt = { always: "always", yes: "always", once: "once", never: "never", no: "never", none: "never" }[value === true ? "always" : value];
                if (!prompt) throw new UsageError(`invalid argument '${value}' for '--interactive'. Use never, once or always`);
            }
        }
        if (!rest.length) { if (o.f) return 0; throw new UsageError("missing operand. usage: rm [-r] [-f] [-i] [-v] FILE..."); }
        const recursive = o.r || o.R;
        if (prompt === "once" && (rest.length > 3 || recursive) && !(await ask(c, `rm: remove ${rest.length} argument${rest.length === 1 ? "" : "s"}${recursive ? " recursively" : ""}? `))) return 0;
        const kind = (node) => (node.type === "dir" ? "directory" : node.data.length ? "regular file" : "regular empty file");
        const removeOne = async (abs, shown) => {   /* true when it is gone */
            const node = fs.lookup(abs);
            if (node.type === "dir" && node.children.size) {
                if (prompt === "always" && !(await ask(c, `rm: descend into directory '${shown}'? `))) return false;
                let all = true;
                for (const name of fs.readdir(abs)) all = (await removeOne(abs === "/" ? "/" + name : abs + "/" + name, shown.replace(/\/$/, "") + "/" + name)) && all;
                if (!all) return false;
            }
            if (prompt === "always" && !(await ask(c, `rm: remove ${kind(node)} '${shown}'? `))) return false;
            fs.remove(abs, { recursive: true });
            if (o.v) c.out(`removed ${node.type === "dir" ? "directory " : ""}'${shown}'\n`);
            return true;
        };
        let status = 0;
        for (const name of rest) {
            const abs = c.path(name), node = fs.lookup(abs);
            if (!node) { if (!o.f) { c.err(`rm: cannot remove '${name}': No such file or directory\n`); status = 1; } continue; }
            if (node.type === "dir" && !recursive && !o.d) { c.err(`rm: cannot remove '${name}': Is a directory\n`); status = 1; continue; }
            if (node.type === "dir" && !recursive && node.children.size) { c.err(`rm: cannot remove '${name}': Directory not empty\n`); status = 1; continue; }
            if (abs === "/" || abs === homeDir) { c.err(`rm: refusing to remove '${name}': this terminal needs it. To start again with fresh files, use the button Erase my files.\n`); status = 1; continue; }
            await removeOne(abs, name);
        }
        return status;
    });

    const copyMove = (move) => async (c) => {
        const { o, rest, order } = getopt(c.args, move ? "fivnuT" : "rRafivnupTd", "t", {
            ...(move ? {} : { recursive: "r", archive: "a", preserve: "preserve?", "no-dereference": "d" }),
            force: "f", interactive: "i", verbose: "v", "no-clobber": "n", update: "u", "target-directory": "t", "no-target-directory": "T",
        });
        let clobber = "yes";
        for (const [key] of order) { if (key === "f") clobber = "yes"; else if (key === "i") clobber = "ask"; else if (key === "n") clobber = "no"; }
        const sources = o.t !== undefined ? rest : rest.slice(0, -1), targetName = o.t !== undefined ? o.t : rest[rest.length - 1];
        if (!sources.length || targetName === undefined) throw new UsageError(`missing file operand. usage: ${c.name}${move ? "" : " [-r]"} [-i] [-n] [-v] SOURCE... TARGET`);
        const target = c.path(targetName), intoDir = !o.T && fs.isDir(target), deep = !move && (o.r || o.R || o.a), keep = !move && (o.p || o.a || o.preserve !== undefined);
        if (o.t !== undefined && !intoDir) { c.err(`${c.name}: target directory '${targetName}': ${fs.exists(target) ? "Not a directory" : "No such file or directory"}\n`); return 1; }
        if (sources.length > 1 && !intoDir) { c.err(`${c.name}: target '${targetName}' is not a directory\n`); return 1; }
        const copyTree = (from, to, shownFrom, shownTo) => {
            const node = fs.lookup(from);
            if (node.type === "file") {
                if (fs.isDir(to)) throw new Failure(`cannot overwrite directory '${shownTo}' with non-directory`);
                fs.writeFile(to, node.data.slice(), { mode: fs.exists(to) && !keep ? undefined : node.mode });
            } else {
                if (fs.isFile(to)) throw new Failure(`cannot overwrite non-directory '${shownTo}' with directory '${shownFrom}'`);
                if (!fs.exists(to)) { fs.mkdir(to); fs.chmod(to, node.mode); }
            }
            if (o.v) c.out(`'${shownFrom}' -> '${shownTo}'\n`);
            if (node.type === "dir") for (const name of fs.readdir(from)) copyTree(from + "/" + name, to + "/" + name, shownFrom + "/" + name, shownTo + "/" + name);
            if (keep) fs.lookup(to).mtime = node.mtime;
        };
        let status = 0;
        for (const name of sources) {
            const from = c.path(name), last = VFS.split(from)[1];
            if (!fs.exists(from)) { c.err(`${c.name}: cannot stat '${name}': No such file or directory\n`); status = 1; continue; }
            if (!move && fs.isDir(from) && !deep) { c.err(`cp: -r not specified; omitting directory '${name}'\n`); status = 1; continue; }
            const to = intoDir ? fs.resolve(last, target) : target, shownTo = intoDir ? targetName.replace(/\/+$/, "") + "/" + last : targetName;
            if (to === from) { c.err(`${c.name}: '${name}' and '${shownTo}' are the same file\n`); status = 1; continue; }
            if (to.startsWith(from + "/")) { c.err(`${c.name}: cannot ${move ? "move" : "copy"} a directory, '${name}', into itself, '${shownTo}'\n`); status = 1; continue; }
            if (fs.exists(to) && !(fs.isDir(to) && fs.isDir(from) && !move)) {
                if (clobber === "no") continue;
                if (o.u && fs.lookup(to).mtime >= fs.lookup(from).mtime) continue;
                if (clobber === "ask" && !(await ask(c, `${c.name}: overwrite '${shownTo}'? `))) continue;
            }
            try {
                if (move) { fs.rename(from, to); if (o.v) c.out(`renamed '${name}' -> '${shownTo}'\n`); }
                else copyTree(from, to, name.replace(/(.)\/+$/, "$1"), shownTo);
            } catch (e) {
                if (e instanceof FsError) c.err(`${c.name}: cannot ${move ? "move" : "copy"} '${name}' to '${shownTo}': ${e.reason}\n`);
                else if (e instanceof Failure) c.err(`${c.name}: ${e.message}\n`);
                else throw e;
                status = 1;
            }
        }
        fs.changed();
        return status;
    };
    add("cp", "files", "copy files: cp FILE COPY, cp -r FOLDER COPY, cp -i FILE COPY", copyMove(false));
    add("mv", "files", "move or rename files: mv OLD NEW, mv FILE... FOLDER", copyMove(true));

    /* A date as the user types it for date -d and touch -d. Returns milliseconds, or NaN. */
    const parseDate = (text, utc = false) => {
        const t = text.trim(), now = new Date();
        if (/^@-?\d+(\.\d+)?$/.test(t)) return Number(t.slice(1)) * 1000;
        const day = { now: 0, today: 0, yesterday: -86400000, tomorrow: 86400000 }[t.toLowerCase()];
        if (day !== undefined) return now.getTime() + day;
        const rel = /^(?:([+-]?\d+)|(next|last|an?))\s*(sec(?:ond)?|min(?:ute)?|hour|day|week|fortnight|month|year)s?(\s+ago)?$/i.exec(t);
        if (rel) {
            let n = rel[1] !== undefined ? Number(rel[1]) : /^last$/i.test(rel[2]) ? -1 : 1;
            if (rel[4]) n = -n;
            const unit = rel[3].toLowerCase(), d = new Date(now);
            if (unit === "month") d.setMonth(d.getMonth() + n);
            else if (unit === "year") d.setFullYear(d.getFullYear() + n);
            else d.setTime(d.getTime() + n * { sec: 1000, min: 60000, hou: 3600000, day: 86400000, wee: 604800000, for: 1209600000 }[unit.slice(0, 3)]);
            return d.getTime();
        }
        const iso = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:[.,](\d+))?)?)?\s*(Z|UTC|GMT|[+-]\d\d(?::?\d\d)?)?$/i.exec(t);
        if (iso) {
            const [, y, mo, d, h = "0", mi = "0", s = "0", frac = "0", zone] = iso;
            const ms = Math.floor(Number("0." + frac) * 1000);
            if (!zone && !utc) return new Date(+y, +mo - 1, +d, +h, +mi, +s, ms).getTime();
            const base = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s, ms);
            if (!zone || /^[zug]/i.test(zone)) return base;
            const digits = zone.replace(/\D/g, "").padEnd(4, "0");
            return base - (zone[0] === "-" ? -1 : 1) * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2))) * 60000;
        }
        return new Date(utc && !/(z|utc|gmt|[+-]\d\d:?\d\d)\s*$/i.test(t) ? t + " UTC" : t).getTime();
    };

    add("touch", "files", "make an empty file, or set the time of a file: touch FILE, touch -d '2024-01-15 10:00' FILE", (c) => {
        const { o, rest } = getopt(c.args, "acm", "dtr", { "no-create": "c", date: "d", reference: "r" });
        if (!rest.length) throw new UsageError("missing file operand. usage: touch [-c] [-d DATE] [-t STAMP] [-r FILE] FILE...");
        let when = Date.now();
        if (o.r !== undefined) when = fs.stat(c.path(o.r)).mtime;
        else if (o.d !== undefined) {
            when = parseDate(o.d);
            if (Number.isNaN(when)) throw new Failure(`invalid date format '${o.d}'. Try 2024-01-15, '2024-01-15 10:30', yesterday or '2 days ago'`);
        } else if (o.t !== undefined) {
            const m = /^(\d{4}|\d{2})?(\d\d)(\d\d)(\d\d)(\d\d)(?:\.(\d\d))?$/.exec(o.t);
            if (!m) throw new Failure(`invalid date format '${o.t}'. The stamp is [[CC]YY]MMDDhhmm[.ss], such as 202401151030`);
            const year = m[1] === undefined ? new Date().getFullYear() : m[1].length === 4 ? Number(m[1]) : Number(m[1]) + (Number(m[1]) >= 69 ? 1900 : 2000);
            when = new Date(year, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0)).getTime();
        }
        for (const name of rest) {
            const abs = c.path(name);
            if (!fs.exists(abs)) { if (o.c) continue; fs.writeFile(abs, new Uint8Array(0)); }
            fs.lookup(abs).mtime = when;
        }
        fs.changed();
    });

    add("chmod", "files", "change who may read, write or run a file: chmod +x script.sh, chmod 644 FILE", (c) => {
        /* A mode such as -x or -rw starts with a dash too, so the options are read by hand. */
        let recursive = false, verbose = false, changes = false, mode;
        const names = [];
        c.args.forEach((a, i) => {
            if (c.args.indexOf("--") >= 0 && i > c.args.indexOf("--")) { if (mode === undefined) mode = a; else names.push(a); }
            else if (a === "--") return;
            else if (a === "-R" || a === "--recursive") recursive = true;
            else if (a === "-v" || a === "--verbose") verbose = true;
            else if (a === "-c" || a === "--changes") changes = true;
            else if (a === "-f" || a === "--silent" || a === "--quiet") return;
            else if (/^-[Rvcf]{2,}$/.test(a)) { recursive = recursive || a.includes("R"); verbose = verbose || a.includes("v"); changes = changes || a.includes("c"); }
            else if (mode === undefined && (!a.startsWith("-") || /^-[rwxXstugo]+(,.*)?$/.test(a))) mode = a;
            else if (a.startsWith("-") && a.length > 1) throw new Failure(`unknown option ${a}`);
            else names.push(a);
        });
        if (mode === undefined || !names.length) throw new Failure("missing operand. usage: chmod [-R] [-v] MODE FILE...   MODE is digits such as 644, or letters such as u+x");
        const change = (old, isDir) => {
            if (/^[0-7]{1,4}$/.test(mode)) return parseInt(mode, 8) & 0o777;
            let next = old;
            for (const part of mode.split(",")) {
                const m = /^([ugoa]*)((?:[-+=][rwxXstugo]*)+)$/.exec(part);
                if (!m) throw new Failure(`invalid mode: '${mode}'. Use digits such as 755, or who, a sign and letters: u+x, go-w, a=r`);
                /* Without a who, the change is for everyone, but never gives group and others the right to write (the umask 022). */
                const who = m[1] === "" || m[1].includes("a") ? "ugo" : m[1], held = m[1] === "" ? 0o022 : 0;
                for (const [, sign, letters] of m[2].matchAll(/([-+=])([rwxXstugo]*)/g)) {
                    let rwx = 0;
                    for (const p of letters) {
                        if ("ugo".includes(p)) rwx |= next >> { u: 6, g: 3, o: 0 }[p] & 7;
                        else if (p === "X") rwx |= isDir || next & 0o111 ? 1 : 0;
                        else rwx |= { r: 4, w: 2, x: 1 }[p] || 0;
                    }
                    for (const w of who) {
                        const shift = { u: 6, g: 3, o: 0 }[w], bits = rwx << shift & ~held;
                        if (sign === "+") next |= bits;
                        else if (sign === "-") next &= ~bits;
                        else next = next & ~(7 << shift) | bits;
                    }
                }
            }
            return next & 0o777;
        };
        const text = (bits) => `${bits.toString(8).padStart(4, "0")} (${modeText({ type: "file", mode: bits }).slice(1)})`;
        let status = 0;
        const one = (abs, shown) => {
            const node = fs.lookup(abs), old = node.mode, next = change(old, node.type === "dir");
            fs.chmod(abs, next);
            if (next !== old ? verbose || changes : verbose) c.out(next !== old ? `mode of '${shown}' changed from ${text(old)} to ${text(next)}\n` : `mode of '${shown}' retained as ${text(old)}\n`);
            if (recursive && node.type === "dir") for (const name of fs.readdir(abs)) one(abs === "/" ? "/" + name : abs + "/" + name, shown.replace(/\/$/, "") + "/" + name);
        };
        for (const name of names) {
            const abs = c.path(name);
            if (!fs.exists(abs)) { c.err(`chmod: cannot access '${name}': No such file or directory\n`); status = 1; continue; }
            one(abs, name);
        }
        return status;
    });

    add("stat", "files", "show the size, mode and time of a file: stat FILE, stat -c '%s %n' FILE", (c) => {
        const { o, rest } = getopt(c.args, "tL", "c", { format: "c", printf: "printf=", terse: "t", dereference: "L" });
        if (!rest.length) throw new UsageError("missing operand. usage: stat [-c FORMAT] FILE...");
        let status = 0;
        for (const name of rest) {
            const abs = c.path(name), node = fs.lookup(abs);
            if (!node) { c.err(`stat: cannot statx '${name}': No such file or directory\n`); status = 1; continue; }
            const size = sizeOf(node), when = new Date(node.mtime), kind = node.type === "dir" ? "directory" : node.data.length ? "regular file" : "regular empty file";
            const links = node.type === "dir" ? [...node.children.values()].filter((x) => x.type === "dir").length + 2 : 1;
            const human = strftime("%Y-%m-%d %H:%M:%S.%N %z", when, false), epoch = String(Math.floor(node.mtime / 1000));
            const field = (k) => ({
                n: name, N: `'${name}'`, s: String(size), b: String(blocksOf(node) * 2), B: "512", o: "4096", f: ((node.type === "dir" ? 0o40000 : 0o100000) | node.mode).toString(16),
                a: node.mode.toString(8), A: modeText(node), u: "1000", U: "kali", g: "1000", G: "kali", i: String(inodeOf(node)), h: String(links), F: kind,
                x: human, y: human, z: human, w: "-", X: epoch, Y: epoch, Z: epoch, W: "0", "%": "%",
            }[k]);
            const fill = (format) => format.replace(/%([-0]?\d*)([a-zA-Z%])/g, (all, pad, k) => { const v = field(k); if (v === undefined) return all; const w = Math.abs(Number(pad) || 0); return pad.startsWith("-") ? v.padEnd(w) : v.padStart(w, pad.startsWith("0") ? "0" : " "); });
            if (o.printf !== undefined) c.out(unbin(unescape(lit(fill(o.printf)))));
            else if (o.c !== undefined) c.out(fill(o.c) + "\n");
            else if (o.t) c.out(fill("%n %s %b %f %u %g 0 %i %h 0 0 %X %Y %Z %W %o") + "\n");
            else c.out(`  File: ${name}\n  Size: ${String(size).padEnd(10)}\tBlocks: ${String(blocksOf(node) * 2).padEnd(10)} IO Block: 4096   ${kind}\n Inode: ${String(inodeOf(node)).padEnd(11)} Links: ${links}\nAccess: (${node.mode.toString(8).padStart(4, "0")}/${modeText(node)})  Uid: ( 1000/    kali)   Gid: ( 1000/    kali)\nModify: ${human}\n`);
        }
        return status;
    });

    add("find", "files", "find files: find . -name '*.txt', find . -type f -size +1k, find . -mmin -10", async (c) => {
        const args = c.args.slice(), starts = [];
        while (args.length && !args[0].startsWith("-") && args[0] !== "(" && args[0] !== "!") starts.push(args.shift());
        if (!starts.length) starts.push(".");
        let maxDepth = Infinity, minDepth = 0, childrenFirst = false, acts = false, quit = false, status = 0, at = 0;
        const batches = [];
        const glob = (pattern, flags) => { try { return new RegExp("^" + pattern.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".").replace(/\[!/g, "[^") + "$", flags + "s"); } catch { throw new Failure(`cannot read the pattern ${pattern}`); } };
        const need = (what) => { if (at >= args.length) throw new Failure(`${what} needs a value`); return args[at++]; };
        const compare = (what, text) => {
            const m = /^([+-]?)(\d+)$/.exec(text);
            if (!m) throw new Failure(`${what} needs a number, as in ${what} 3, ${what} +3 or ${what} -3`);
            const n = Number(m[2]);
            return (v) => (m[1] === "+" ? v > n : m[1] === "-" ? v < n : v === n);
        };
        const whenText = (node) => { const recent = node.mtime <= Date.now() && Date.now() - node.mtime < 15778476000; return strftime(recent ? "%b %e %H:%M" : "%b %e  %Y", new Date(node.mtime), false); };
        const links = (node) => (node.type === "dir" ? [...node.children.values()].filter((x) => x.type === "dir").length + 2 : 1);
        /* One test or action. Each is a function of a file that says true or false. */
        const primary = () => {
            if (at >= args.length) throw new Failure("a test is missing at the end");
            const a = args[at++];
            switch (a) {
                case "(": { const inner = either(); if (args[at++] !== ")") throw new Failure("a ( has no )"); return inner; }
                case "!": case "-not": { const inner = primary(); return async (f) => !(await inner(f)); }
                case "-true": return () => true;
                case "-false": return () => false;
                case "-name": case "-iname": { const re = glob(need(a), a === "-iname" ? "i" : ""); return (f) => re.test(f.name); }
                case "-path": case "-wholename": case "-ipath": case "-iwholename": { const re = glob(need(a), a.startsWith("-i") ? "i" : ""); return (f) => re.test(f.shown); }
                case "-regex": case "-iregex": { const text = need(a); let re; try { re = new RegExp("^(?:" + text + ")$", a === "-iregex" ? "i" : ""); } catch { throw new Failure(`cannot read the pattern ${text}`); } return (f) => re.test(f.shown); }
                case "-type": { const kinds = need(a).split(","); if (kinds.some((k) => !/^[fdlbcps]$/.test(k))) throw new Failure(`unknown argument to -type: ${kinds.join(",")}. Use f for files and d for folders`); return (f) => kinds.includes(f.node.type === "dir" ? "d" : "f"); }
                case "-empty": return (f) => (f.node.type === "file" ? f.node.data.length === 0 : f.node.children.size === 0);
                case "-size": {
                    const m = /^([+-]?)(\d+)([bcwkMG]?)$/.exec(need(a));
                    if (!m) throw new Failure("invalid size. Give a number and a unit: c bytes, k kibibytes, M mebibytes, G gibibytes; without a unit, blocks of 512 bytes");
                    const unit = { "": 512, b: 512, c: 1, w: 2, k: 1024, M: 1048576, G: 1073741824 }[m[3]], n = Number(m[2]);
                    return (f) => { const units = Math.ceil(sizeOf(f.node) / unit); return m[1] === "+" ? units > n : m[1] === "-" ? units < n : units === n; };
                }
                case "-mtime": case "-atime": case "-ctime": { const test = compare(a, need(a)); return (f) => test(Math.floor((Date.now() - f.node.mtime) / 86400000)); }
                case "-mmin": case "-amin": case "-cmin": { const test = compare(a, need(a)); return (f) => test(Math.floor((Date.now() - f.node.mtime) / 60000)); }
                case "-newer": case "-anewer": case "-cnewer": { const name = need(a), ref = fs.lookup(c.path(name)); if (!ref) throw new Failure(`'${name}': No such file or directory`); return (f) => f.node.mtime > ref.mtime; }
                case "-perm": {
                    const text = need(a), m = /^([-/]?)([0-7]{1,4})$/.exec(text);
                    if (!m) throw new Failure(`invalid mode '${text}'. Give digits: -perm 644 (exactly), -perm -111 (all of these bits), -perm /111 (any of them)`);
                    const bits = parseInt(m[2], 8) & 0o777;
                    return (f) => (m[1] === "-" ? (f.node.mode & bits) === bits : m[1] === "/" ? bits === 0 || (f.node.mode & bits) !== 0 : f.node.mode === bits);
                }
                case "-user": case "-group": { const who = need(a); return () => who === "kali" || who === "1000"; }
                case "-uid": case "-gid": { const test = compare(a, need(a)); return () => test(1000); }
                case "-nouser": case "-nogroup": return () => false;
                case "-readable": return (f) => (f.node.mode & 0o400) !== 0;
                case "-writable": return (f) => (f.node.mode & 0o200) !== 0;
                case "-executable": return (f) => (f.node.mode & 0o100) !== 0;
                case "-inum": { const test = compare(a, need(a)); return (f) => test(inodeOf(f.node)); }
                case "-links": { const test = compare(a, need(a)); return (f) => test(links(f.node)); }
                case "-maxdepth": maxDepth = count(need(a), "depth"); return () => true;
                case "-mindepth": minDepth = count(need(a), "depth"); return () => true;
                case "-depth": childrenFirst = true; return () => true;
                case "-mount": case "-xdev": case "-noleaf": return () => true;
                case "-print": acts = true; return (f) => { c.out(f.shown + "\n"); return true; };
                case "-print0": acts = true; return (f) => { c.out(f.shown + "\0"); return true; };
                case "-ls": acts = true; return (f) => { c.out(`${String(inodeOf(f.node)).padStart(9)} ${String(blocksOf(f.node)).padStart(6)} ${modeText(f.node)} ${String(links(f.node)).padStart(3)} kali     kali     ${String(sizeOf(f.node)).padStart(8)} ${whenText(f.node)} ${f.shown}\n`); return true; };
                case "-printf": {
                    acts = true;
                    const format = unescape(lit(need(a)));
                    return (f) => {
                        c.out(unbin(format.replace(/%(-?\d*)(T.|[a-zA-Z%@])/g, (all, pad, k) => {
                            const cut = f.shown.lastIndexOf("/"), when = new Date(f.node.mtime);
                            const v = k[0] === "T" ? (k[1] === "@" ? (f.node.mtime / 1000).toFixed(10) : strftime("%" + k[1], when, false)) : {
                                p: f.shown, f: f.name, h: cut < 0 ? "." : cut === 0 ? "/" : f.shown.slice(0, cut), P: f.shown === f.start ? "" : f.shown.slice(f.start.replace(/\/$/, "").length + 1),
                                s: String(sizeOf(f.node)), k: String(blocksOf(f.node)), b: String(blocksOf(f.node) * 2), m: f.node.mode.toString(8), M: modeText(f.node), u: "kali", g: "kali", U: "1000", G: "1000",
                                y: f.node.type === "dir" ? "d" : "f", d: String(f.depth), i: String(inodeOf(f.node)), n: String(links(f.node)), t: strftime("%a %b %e %H:%M:%S.%N %Y", when, false), "%": "%",
                            }[k];
                            if (v === undefined) return all;
                            const w = Math.abs(Number(pad) || 0);
                            return lit(pad.startsWith("-") ? v.padEnd(w) : v.padStart(w));
                        })));
                        return true;
                    };
                }
                case "-delete": acts = true; childrenFirst = true; return (f) => { if (f.path === "/" || f.path === homeDir) return false; if (f.node.type === "dir" && f.node.children.size) { c.err(`find: cannot delete '${f.shown}': Directory not empty\n`); status = 1; return false; } if (fs.exists(f.path)) fs.remove(f.path); return true; };
                case "-prune": return (f) => { f.pruned = true; return true; };
                case "-quit": acts = true; return () => { quit = true; return true; };
                case "-exec": case "-execdir": case "-ok": {
                    acts = true;
                    const words = [];
                    while (at < args.length && args[at] !== ";" && !(args[at] === "+" && words[words.length - 1] === "{}")) words.push(args[at++]);
                    if (at >= args.length) throw new Failure(`${a} needs an end: \\; to run the command for each file, or {} + to run it once with all of them`);
                    const all = args[at++] === "+";
                    if (!words.length) throw new Failure(`${a} needs a command`);
                    if (all) { const batch = { words, names: [] }; batches.push(batch); return (f) => { batch.names.push(f.shown); return true; }; }
                    return async (f) => {
                        if (a === "-ok" && !(await ask(c, `< ${words.join(" ").split("{}").join(f.shown)} > ? `))) return false;
                        return (await sh.invoke(words.map((word) => word.split("{}").join(f.shown)), { stdin: new Stream(), out: c.io.out, err: c.io.err })) === 0;
                    };
                }
                default: throw new Failure(a.startsWith("-") ? `unknown test or action ${a}. See: man find` : `paths must come before the tests: ${a}`);
            }
        };
        const both = () => {
            const list = [primary()];
            while (at < args.length && args[at] !== ")" && args[at] !== "-o" && args[at] !== "-or" && args[at] !== ",") { if (args[at] === "-a" || args[at] === "-and") at++; list.push(primary()); }
            return list.length === 1 ? list[0] : async (f) => { for (const test of list) if (!(await test(f))) return false; return true; };
        };
        function either() {
            const list = [both()];
            while (at < args.length && (args[at] === "-o" || args[at] === "-or")) { at++; list.push(both()); }
            return list.length === 1 ? list[0] : async (f) => { for (const test of list) if (await test(f)) return true; return false; };
        }
        let test = () => true;
        if (args.length) { test = either(); if (at < args.length) throw new Failure(args[at] === ")" ? "a ) has no (" : `cannot read the expression at ${args[at]}`); }
        const visit = async (path, shown, node, depth, start) => {
            const f = { path, shown, node, depth, start, name: path === "/" ? "/" : VFS.split(path)[1], pruned: false };
            if (depth === 0) f.name = start.replace(/(.)\/+$/, "$1").split("/").pop() || "/";
            const inside = async () => {
                if (node.type !== "dir" || depth >= maxDepth || f.pruned) return;
                for (const name of fs.readdir(path)) {
                    const child = node.children.get(name);
                    if (child) await visit(path === "/" ? "/" + name : path + "/" + name, shown.replace(/\/$/, "") + "/" + name, child, depth + 1, start);
                    if (quit) return;
                }
            };
            if (childrenFirst) await inside();
            if (quit) return;
            sh.check();
            if (depth >= minDepth && (await test(f)) && !acts) c.out(shown + "\n");
            if (!childrenFirst && !quit) await inside();
        };
        for (const start of starts) {
            const base = c.path(start), node = fs.lookup(base);
            if (!node) { c.err(`find: '${start}': No such file or directory\n`); status = 1; continue; }
            await visit(base, start, node, 0, start);
            if (quit) break;
        }
        for (const batch of batches) {
            if (!batch.names.length) continue;
            const words = batch.words.flatMap((word) => (word === "{}" ? batch.names : [word]));
            if ((await sh.invoke(words, { stdin: new Stream(), out: c.io.out, err: c.io.err })) !== 0) status = 1;
        }
        return status;
    });

    add("du", "files", "show how much space files use: du -sh FOLDER, du -ah, du -d 1", (c) => {
        const { o, rest } = getopt(c.args, "shackbmx", "d", { summarize: "s", "human-readable": "h", all: "a", total: "c", bytes: "b", "max-depth": "d", si: "si", "apparent-size": "apparent" });
        if (o.s && o.d !== undefined && Number(o.d) !== 0) throw new UsageError("-s and -d cannot be used together");
        const depth = o.s ? 0 : o.d === undefined ? Infinity : count(o.d, "depth");
        const apparent = o.b || o.apparent;
        const human = (n) => {
            const base = o.si ? 1000 : 1024, units = o.si ? "kMGTPE" : "KMGTPE";
            if (n < base) return String(n);
            let unit = base, i = 0;
            while (n >= unit * base && i < units.length - 1) { unit *= base; i++; }
            const tenths = Math.ceil(n * 10 / unit);
            if (tenths < 100) return (tenths / 10).toFixed(1) + units[i];
            const whole = Math.ceil(n / unit);
            return whole >= base && i < units.length - 1 ? "1.0" + units[i + 1] : whole + units[i];
        };
        const fmt = (bytes) => (o.h || o.si ? human(bytes) : o.b ? String(bytes) : o.m ? String(Math.ceil(bytes / 1048576)) : String(Math.ceil(bytes / 1024)));
        const own = (node) => (apparent ? (node.type === "file" ? node.data.length : 0) : blocksOf(node) * 1024);
        let grand = 0, status = 0;
        for (const target of rest.length ? rest : ["."]) {
            const base = c.path(target);
            if (!fs.exists(base)) { c.err(`du: cannot access '${target}': No such file or directory\n`); status = 1; continue; }
            const walk = (abs, shown, node, level) => {
                let total = own(node);
                if (node.type === "dir") for (const name of fs.readdir(abs)) total += walk(abs === "/" ? "/" + name : abs + "/" + name, shown.replace(/\/$/, "") + "/" + name, node.children.get(name), level + 1);
                if (level <= depth && (node.type === "dir" || o.a || level === 0)) c.out(fmt(total) + "\t" + shown + "\n");
                return total;
            };
            grand += walk(base, target, fs.lookup(base), 0);
        }
        if (o.c) c.out(fmt(grand) + "\ttotal\n");
        return status;
    });

    add("df", "files", "show how much space the browser gives this terminal: df -h", async (c) => {
        const { o } = getopt(c.args, "hkHTa", "", { "human-readable": "h", si: "H", "print-type": "T", all: "a" });
        const used = fs.totalBytes();
        let quota = null;
        try { quota = sh.host.storage ? await sh.host.storage() : null; } catch { quota = null; }
        const show1 = (n) => (n === null ? "?" : o.h || o.H ? humanSize(n) : String(Math.ceil(n / 1024)));
        const head = o.h || o.H ? ["Size", "Used", "Avail"] : ["1K-blocks", "Used", "Available"];
        const row = [show1(quota ? quota.quota : null), show1(used), show1(quota ? Math.max(quota.quota - quota.usage, 0) : null)];
        const w = head.map((text, n) => Math.max(text.length, row[n].length));
        c.out(`Filesystem     ${o.T ? "Type      " : ""}${head.map((text, n) => text.padStart(w[n])).join(" ")} Mounted on\n`);
        c.out(`browser        ${o.T ? "indexeddb " : ""}${row.map((text, n) => text.padStart(w[n])).join(" ")} /\n`);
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

    add("basename", "files", "print the last part of a path: basename /a/b/c.txt, basename -s .txt c.txt", (c) => {
        const { o, rest } = getopt(c.args, "az", "s", { multiple: "a", suffix: "s", zero: "z" });
        if (!rest.length) throw new UsageError("missing operand. usage: basename PATH [SUFFIX], or basename -s SUFFIX PATH...");
        const many = o.a || o.s !== undefined, suffix = o.s !== undefined ? o.s : many ? "" : rest[1] || "";
        if (!many && rest.length > 2) throw new UsageError(`extra operand '${rest[2]}'`);
        for (const path of many ? rest : rest.slice(0, 1)) {
            let name = path.replace(/\/+$/, "").split("/").pop() || (path.startsWith("/") ? "/" : "");
            if (suffix && name.endsWith(suffix) && name !== suffix) name = name.slice(0, -suffix.length);
            c.out(name + (o.z ? "\0" : "\n"));
        }
    });
    add("dirname", "files", "print a path without its last part", (c) => {
        for (const arg of c.args) { const p = arg.replace(/\/+$/, ""); const at = p.lastIndexOf("/"); c.out((p === "" && arg !== "" ? "/" : at < 0 ? "." : at === 0 ? "/" : p.slice(0, at).replace(/\/+$/, "") || "/") + "\n"); }
    });
    add("realpath", "files", "print the full path of a file", (c) => { for (const arg of c.args) c.out(c.path(arg) + "\n"); });
    add("ln", "files", "links are not supported here", (c) => { c.err("ln: this file system has no links. Copy the file with cp.\n"); return 1; });

    /* ----------------------------------------------------------- system */

    add("clear", "system", "clear the screen", () => { if (sh.host.clear) sh.host.clear(); });
    add("reset", "system", "clear the screen", () => { if (sh.host.clear) sh.host.clear(); });
    add("whoami", "system", "print the user name", (c) => { c.out((sh.env.USER || "kali") + "\n"); });
    add("id", "system", "print the user and the groups: id, id -u, id -un", (c) => {
        const { o, rest } = getopt(c.args, "ugGnr", "", { user: "u", group: "g", groups: "G", name: "n", real: "r" });
        const who = rest[0] || sh.env.USER;
        if (who !== "kali" && who !== "root") { c.err(`id: '${who}': no such user\n`); return 1; }
        const root = who === "root";
        if ([o.u, o.g, o.G].filter(Boolean).length > 1) throw new UsageError("cannot print \"only\" of more than one choice");
        if (o.n && !o.u && !o.g && !o.G) throw new UsageError("cannot print only names or real IDs in default format");
        if (o.u || o.g) c.out((o.n ? who : root ? "0" : "1000") + "\n");
        else if (o.G) c.out((root ? (o.n ? "root" : "0") : o.n ? "kali sudo" : "1000 27") + "\n");
        else c.out(root ? "uid=0(root) gid=0(root) groups=0(root)\n" : "uid=1000(kali) gid=1000(kali) groups=1000(kali),27(sudo)\n");
        return 0;
    });
    add("hostname", "system", "print the name of this machine", (c) => { c.out(sh.env.HOSTNAME + "\n"); });
    add("uname", "system", "print what this system is: uname, uname -a", (c) => {
        const { o } = getopt(c.args, "asnrvmpio", "", { all: "a", "kernel-name": "s", nodename: "n", "kernel-release": "r", "kernel-version": "v", machine: "m", processor: "p", "hardware-platform": "i", "operating-system": "o" });
        const version = sh.host.version ? sh.host.version() : "";
        const fields = [["s", "CTFTerminal"], ["n", sh.env.HOSTNAME], ["r", "1.0"], ["v", version || "unknown"], ["m", "JavaScript"], ["p", "unknown"], ["i", "unknown"], ["o", "Browser"]];
        const picked = o.a ? fields.filter(([k]) => k !== "p" && k !== "i") : fields.filter(([k]) => o[k]);
        c.out((picked.length ? picked : [fields[0]]).map(([, text]) => text).join(" ") + "\n");
    });
    add("env", "system", "list the variables, or run a command with other variables: env, env NAME=value COMMAND", async (c) => {
        const args = c.args.slice(), saved = { ...sh.env };
        let clean = false;
        const unset = [], set = [];
        while (args.length) {
            if (args[0] === "-i" || args[0] === "--ignore-environment" || args[0] === "-") { clean = true; args.shift(); }
            else if (args[0] === "-u" || args[0] === "--unset") { args.shift(); if (!args.length) throw new UsageError("option -u needs a name"); unset.push(args.shift()); }
            else if (args[0] === "--") { args.shift(); break; }
            else if (/^-/.test(args[0])) throw new UsageError(`unknown option ${args[0]}`);
            else if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(args[0])) set.push(args.shift());
            else break;
        }
        const env = clean ? {} : { ...sh.env };
        for (const name of unset) delete env[name];
        for (const pair of set) env[pair.slice(0, pair.indexOf("="))] = pair.slice(pair.indexOf("=") + 1);
        if (!args.length) { for (const name of Object.keys(env).sort()) c.out(`${name}=${env[name]}\n`); return 0; }
        for (const name of Object.keys(sh.env)) delete sh.env[name];
        Object.assign(sh.env, env);
        try { return await sh.invoke(args, c.io); }
        finally { for (const name of Object.keys(sh.env)) delete sh.env[name]; Object.assign(sh.env, saved); }
    });
    add("printenv", "system", "print variables", (c) => {
        if (!c.args.length) { for (const name of Object.keys(sh.env).sort()) c.out(`${name}=${sh.env[name]}\n`); return 0; }
        let status = 0;
        for (const name of c.args) { if (sh.env[name] === undefined) status = 1; else c.out(sh.env[name] + "\n"); }
        return status;
    });
    add("date", "system", "print the date: date, date -u, date +%s, date -d @1700000000, date -I", (c) => {
        /* -I may have its unit stuck to it, as in -Iseconds. */
        const args = c.args.map((a) => (/^-I/.test(a) ? "--iso-8601" + (a.length > 2 ? "=" + a.slice(2) : "") : a));
        const { o, rest } = getopt(args, "uR", "dr", { utc: "u", universal: "u", date: "d", reference: "r", "rfc-email": "R", "rfc-2822": "R", "iso-8601": "iso?", "rfc-3339": "rfc=" });
        const unit = (text, units) => units.find((word) => word.startsWith(text)) || text;
        const iso = o.iso === undefined ? undefined : o.iso === true ? "date" : unit(o.iso, ["date", "hours", "minutes", "seconds", "ns"]);
        let when = new Date();
        if (o.d !== undefined) { when = new Date(parseDate(o.d, !!o.u)); if (Number.isNaN(when.getTime())) { c.err(`date: invalid date '${o.d}'\n`); return 1; } }
        else if (o.r !== undefined) when = new Date(fs.stat(c.path(o.r)).mtime);
        const zone = (text) => text.replace(/([+-]\d\d)(\d\d)$/, "$1:$2");
        let format = "%a %b %e %H:%M:%S %Z %Y";
        if (rest.length > 1 || (rest.length === 1 && !rest[0].startsWith("+"))) throw new UsageError(`extra operand '${rest[rest.length - 1]}'. A format starts with a plus sign, as in date +%Y-%m-%d; setting the clock is not possible here`);
        if (rest.length) format = rest[0].slice(1);
        else if (o.R) format = "%a, %d %b %Y %H:%M:%S %z";
        else if (iso !== undefined) {
            format = { date: "%Y-%m-%d", hours: "%Y-%m-%dT%H%:z", minutes: "%Y-%m-%dT%H:%M%:z", seconds: "%Y-%m-%dT%H:%M:%S%:z", ns: "%Y-%m-%dT%H:%M:%S,%N%:z" }[iso];
            if (!format) throw new UsageError(`invalid argument '${iso}' for '--iso-8601'. Use date, hours, minutes, seconds or ns`);
        } else if (o.rfc !== undefined) {
            format = { date: "%Y-%m-%d", seconds: "%Y-%m-%d %H:%M:%S%:z", ns: "%Y-%m-%d %H:%M:%S.%N%:z" }[unit(o.rfc, ["date", "seconds", "ns"])];
            if (!format) throw new UsageError(`invalid argument '${o.rfc}' for '--rfc-3339'. Use date, seconds or ns`);
        }
        c.out(strftime(format.replace(/%:z/g, "\x01"), when, !!o.u).replace(/\x01/g, zone(strftime("%z", when, !!o.u))) + "\n");
        return 0;
    });
    add("sleep", "system", "wait: sleep 2, sleep 0.5, sleep 1m", async (c) => {
        if (!c.args.length) throw new UsageError("missing operand. usage: sleep NUMBER[s|m|h|d]...");
        let seconds = 0;
        for (const arg of c.args) {
            const m = /^(\d*\.?\d+)([smhd]?)$/.exec(arg);
            if (!m) throw new UsageError(`invalid time interval '${arg}'`);
            seconds += Number(m[1]) * { "": 1, s: 1, m: 60, h: 3600, d: 86400 }[m[2]];
        }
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
    add("curl", "system", "fetch a web address, if the browser allows it: curl URL, curl -o FILE URL, curl -I URL", async (c) => {
        const { o, rest, many } = getopt(c.args, "sSLOIikfvG", "oXHdAe", {
            output: "o", request: "X", header: "H", data: "d", "data-raw": "d", "data-binary": "d", silent: "s", "show-error": "S", location: "L", head: "I", include: "i",
            insecure: "k", fail: "f", verbose: "v", "remote-name": "O", "user-agent": "A", referer: "e", get: "G", json: "json=",
        });
        if (!rest.length) throw new UsageError("no URL. usage: curl [-o FILE] [-I] [-i] [-X METHOD] [-H 'Name: value'] [-d DATA] URL");
        const headers = {};
        for (const line of many.H || []) { const cut = line.indexOf(":"); if (cut > 0) headers[line.slice(0, cut).trim()] = line.slice(cut + 1).trim(); }
        if (o.e !== undefined) headers.Referer = o.e;
        if (o.A !== undefined) headers["User-Agent"] = o.A;
        let body = many.d ? many.d.map((d) => (d.startsWith("@") ? show(fs.readFile(c.path(d.slice(1)))) : d)).join("&") : undefined;
        if (o.json !== undefined) { body = o.json; headers["Content-Type"] = headers["Content-Type"] || "application/json"; headers.Accept = headers.Accept || "application/json"; }
        else if (body !== undefined && !o.G && !Object.keys(headers).some((name) => name.toLowerCase() === "content-type")) headers["Content-Type"] = "application/x-www-form-urlencoded";
        let status = 0;
        for (let url of rest) {
            if (o.G && body !== undefined) url += (url.includes("?") ? "&" : "?") + body;
            const method = o.X || (o.I ? "HEAD" : body !== undefined && !o.G ? "POST" : "GET");
            if (o.v) c.err(`> ${method} ${url}\n${Object.entries(headers).map(([k, v]) => `> ${k}: ${v}\n`).join("")}>\n`);
            const got = await fetchUrl(c, url, { method, headers, body: o.G || method === "GET" || method === "HEAD" ? undefined : body });
            if (!got) { status = 6; continue; }
            const head = `HTTP ${got.response.status} ${got.response.statusText}\n` + [...got.response.headers].map(([k, v]) => `${k}: ${v}`).join("\n") + "\n";
            if (o.v) c.err(head.split("\n").filter((line) => line !== "").map((line) => "< " + line + "\n").join("") + "<\n");
            if (o.f && !got.response.ok) { c.err(`curl: (22) The requested URL returned error: ${got.response.status}\n`); status = 22; continue; }
            if (o.I) { c.out(head); continue; }
            const name = o.o !== undefined ? o.o : o.O ? decodeURIComponent(new URL(got.url).pathname.split("/").pop() || "index.html") : null;
            const data = o.i ? concat([enc(head + "\n"), got.data]) : got.data;
            if (name && name !== "-") fs.writeFile(c.path(name), data); else c.out(data);
        }
        return status;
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
