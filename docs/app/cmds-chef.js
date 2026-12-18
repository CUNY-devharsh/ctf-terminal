/* The commands that use CyberChef: one command per operation, plus chef,
   ops, man, magic output, recipe, and Unix-style commands (md5sum, gunzip,
   unzip, file) that hand the work to an operation. */

import { findOp, parseArgs, manPage, recipeToCommand, recipeToChef, parseRecipe, stepToCommand, TEXT_DISH } from "./chef-ops.js";
import { resultText, wrap } from "./html-text.js";
import { enc, bin, show, isUtf8, looksBinary, humanSize, concat } from "./bytes.js";
import { UsageError, Failure, Interrupt, quote } from "./shell.js";
import { Aborted, DISH } from "./chef-engine.js";
import { getopt } from "./cmds-core.js";
import { FsError, VFS } from "./vfs.js";

const RED = "\x1b[31m", DIM = "\x1b[2m", BOLD = "\x1b[1m", CYAN = "\x1b[36m", OFF = "\x1b[0m";
const paint = (c, color, text) => (c.tty ? color + text + OFF : text);
const clip = (text, width) => ([...text].length > width ? [...text].slice(0, Math.max(width - 3, 1)).join("") + "..." : text);
const printable = (text) => text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ".").replace(/[\n\t]/g, " ");

/** The kinds of command that are not CyberChef operations, with the title of each kind. */
export const GROUPS = [["shell", "The shell"], ["files", "Files"], ["text", "Text"], ["bytes", "Bytes"], ["wrappers", "Familiar tools"], ["chef-tools", "Help and recipes"], ["page", "This page"], ["system", "System"]];

/**
 * Every command of the terminal as one entry, in the order of the alphabet: the CyberChef operations and all the others.
 * The Commands panel and the command "commands" both list and search these, so they always agree.
 */
export function commandEntries(sh, registry) {
    const titles = new Map(GROUPS);
    const entries = [];
    for (const op of registry.list) {
        entries.push({ title: op.name, command: op.command || op.slug, summary: op.summary, more: op.description.toLowerCase(), operation: true, kind: "CyberChef operation", tags: op.categories.map((name) => "cat:" + name) });
    }
    for (const cmd of sh.commands.values()) {
        if (cmd.group === "chef") continue;
        const summary = cmd.summary ? cmd.summary[0].toUpperCase() + cmd.summary.slice(1) : "";
        const page = sh.pageOf ? sh.pageOf(cmd.name) : null;
        entries.push({ title: cmd.name, command: cmd.name, summary, more: page ? `${page.does || ""} ${page.about || ""}`.toLowerCase() : "", operation: false, kind: titles.get(cmd.group) || "Other", tags: ["group:" + cmd.group] });
    }
    /* The few names that are signs, such as [ and :, come last. */
    const key = (entry) => (/^[a-z0-9]/i.test(entry.title) ? "0" : "1") + entry.title.toLowerCase();
    entries.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    return entries;
}

/**
 * The entries that have every word: in the name, in the one-line description or in the longer text.
 * Those with every word in the name come first; named counts them.
 */
export function searchEntries(entries, text, chosen = () => true) {
    const words = String(text).toLowerCase().split(/\s+/).filter(Boolean);
    const inName = (entry, word) => entry.title.toLowerCase().includes(word) || entry.command.includes(word);
    const hits = entries.filter((entry) => chosen(entry) && words.every((word) => inName(entry, word) || entry.summary.toLowerCase().includes(word) || entry.more.includes(word)));
    if (!words.length) return { hits, named: hits.length };
    const first = hits.filter((entry) => words.every((word) => inName(entry, word)));
    return { hits: [...first, ...hits.filter((entry) => !first.includes(entry))], named: first.length };
}

export const HELP = `This terminal runs in your browser. Your files and commands stay on this computer.

It has two kinds of commands.

1. Everyday commands, as on Kali: ls cd cat echo grep sort uniq cut tr sed awk
   head tail wc xxd strings base64 find file diff dd tar zip and more. They take
   the usual switches: ls -la, grep -rn, sort -k 2n. Type: commands
   Some are made for capture the flag work: xortool, pngcheck, factor, zbarimg,
   tesseract, binwalk, exiftool, hashid, 7z.

2. Every CyberChef operation, as a command. From Base64 is from-base64,
   XOR Brute Force is xor-brute-force, AES Decrypt is aes-decrypt.

Find any command       commands WORD     commands -a     or the Commands panel
Find an operation      ops base64          ops -c hashing        ops -a
Read its help          man ls     ls --help     man from-base64     from-base64 --help
Run it on text         from-base64 -s 'aGVsbG8='
Run it on a file       from-base64 < secret.txt      from-base64 -i secret.txt
Chain operations       cat secret.txt | from-hex | gunzip | rot13
Same name twice        sort is the Linux command, chef-sort is the operation
Let CyberChef guess    magic -s 'aGVsbG8gd29ybGQ='
Save the result        from-base64 < in.txt > out.bin       or -o out.bin
Take a folder out      zip -r work.zip work, then: download work.zip
See the last recipe    recipe              open it in CyberChef: cyberchef

Options have the names CyberChef shows, in lower case with dashes:
    rot13 --amount 5            xor --key utf8:secret          aes-decrypt --help
A value without a name fills the first free option:  rot13 5
One letter is enough when only one option starts with it:  chef head -n 3

The newline at the end. Operations that take text ignore one newline at the end
of their input and give it back, so echo and cat work as you expect. Operations
that take bytes count every byte, as the tools on Linux do:
    echo hello | md5          the MD5 of hello and a newline, same as md5sum
    echo -n hello | md5       the MD5 of hello
Add --exact to an operation to keep the newline. Its man page says which kind
it is.

An operation that cannot use its input says why and sets the exit status to 1,
so && and || work.

Files: the toolbar sends a file to this terminal and gets one back. So do the
commands upload and download FILE. Files stay in this browser. Sample files
are in ~/samples. Edit a file with: edit FILE

The shell knows pipes, > and < redirection, variables, $(command), for and
while loops, if, functions, and Tab to complete names.

The lab network: Kali and Parrot machines of Cyber Labs that run in other tabs
of this browser are on a private network. ping, ifconfig and ip put this
terminal on it too:
    ifconfig                  the address of this terminal, 10.0.0.N
    ping -c 3 machine1        three packets to lab machine 1

Four commands contact a web address when you run them: curl, wget,
http-request and dns-over-https. Nothing else leaves this computer.
`;

export function registerChef(sh, registry, engine, host) {
    const fs = sh.fs;

    const infoOf = (step) => registry.byName.get(step.op);
    const BYTES_OUT = new Set(["string", "byteArray", "ArrayBuffer"]);
    const NEWLINE = enc("\n"), CRLF = enc("\r\n");
    /* The kinds of result that are text. CyberChef's answer names the kind after
       it has been turned into bytes, so the kind is read from the result itself. */
    const TEXT_RAW = new Set([DISH.STRING, DISH.NUMBER, DISH.BIG_NUMBER, DISH.JSON]);

    /** Split steps into the parts that each run as one CyberChef recipe.
        Text and bytes move from part to part the way a pipe moves them. A result
        that is more than bytes (JSON, files, a number) stays inside CyberChef for
        the next operation, and so does everything when an operation steers the
        recipe (Fork, Jump, Register). */
    const partsOf = (steps) => {
        if (steps.some((step) => infoOf(step).flowControl)) return [steps];
        const parts = [];
        let part = [];
        for (const step of steps) {
            part.push(step);
            if (BYTES_OUT.has(infoOf(step).outputType)) { parts.push(part); part = []; }
        }
        if (part.length) parts.push(part);
        return parts;
    };

    /** The newline at the end of `data` that a text operation ignores, or null. */
    const finalNewline = (data, step) => {
        if (step.exact || !data.length || data[data.length - 1] !== 10) return null;
        const op = infoOf(step);
        if (!(TEXT_DISH.has(op.inputType) || (op.name === "Magic" && !looksBinary(data)))) return null;
        return data.length > 1 && data[data.length - 2] === 13 ? CRLF : NEWLINE;
    };

    /** The bytes of a result, for a pipe or a file. */
    const outBytes = async (run) => {
        if (run.bytes !== null && run.bytes !== undefined) return run.bytes;
        const raw = run.dish || {};
        if (raw.type === DISH.HTML) {
            const text = resultText(String(raw.value));
            return enc(text === "" ? "" : text.replace(/\n*$/, "\n"));
        }
        return engine.dishBytes(raw);
    };

    /** Run steps on bytes. Never prints. Gives { failed, at, message } when an
        operation refuses, else { bytes, dish, html }. `input` is what the
        CyberChef page should get to show the same thing. */
    async function runSteps(input, steps) {
        const parts = partsOf(steps);
        let data = input, shown = input, done = 0, givenBack = false, result = null;
        for (let n = 0; n < parts.length; n++) {
            const part = parts[n];
            const cut = finalNewline(data, part[0]);
            if (cut) { data = data.subarray(0, data.length - cut.length); if (n === 0) shown = data; }
            else if (givenBack) shown = input;
            try { result = await engine.bake(data, part.map((step) => ({ op: step.op, args: step.args }))); }
            catch (e) {
                if (e instanceof Aborted) throw new Interrupt();
                return { failed: true, at: done, message: String(e && e.message ? e.message : e), input: shown };
            }
            const stopped = typeof result.progress === "number" && result.progress < part.length;
            if (result.error !== null || stopped) {
                const at = done + Math.min(Math.max(result.progress || 0, 0), part.length - 1);
                const message = result.error !== null ? resultText(result.error) : result.bytes !== null ? show(result.bytes) : resultText(result.html || "");
                return { failed: true, at, message: message.trim() || "the operation did not work", input: shown };
            }
            done += part.length;
            givenBack = cut !== null && result.html === null && !!result.dish && TEXT_RAW.has(result.dish.type);
            if (givenBack) result.bytes = concat([await outBytes(result), cut]);
            if (n < parts.length - 1) data = await outBytes(result);
        }
        return { failed: false, bytes: result.bytes, dish: result.dish, html: result.html, input: shown };
    }

    /** Bake a recipe for the shell. Returns the exit status. */
    async function bake({ steps, first, last, io, sh: shell, names }) {
        const label = names[0];
        let input;
        try {
            if (first.inText !== null && first.inText !== undefined) input = enc(first.inText);
            else if (first.inFile !== null && first.inFile !== undefined) input = fs.readFile(fs.resolve(first.inFile, shell.cwd));
            else input = io.stdin.tty ? new Uint8Array(0) : io.stdin.rest();
        } catch (e) {
            if (e instanceof FsError) { io.err.write(`${label}: ${e.message}\n`); return 1; }
            throw e;
        }
        const run = await runSteps(input, steps);
        host.lastBake = { steps: steps.map((step) => ({ op: step.op, args: step.args })), input: run.input.length <= 100000 ? run.input : null };
        /* Typed alone at the prompt, an operation gets no input. Say so when nothing useful came out. */
        const alone = io.stdin.tty && (first.inText === null || first.inText === undefined) && (first.inFile === null || first.inFile === undefined);
        const hint = () => { if (alone) io.err.write(paint({ tty: io.err.tty }, DIM, "There was no input. Give some with -s 'TEXT', with -i FILE or < FILE, or through a pipe.") + "\n"); };
        if (run.failed) {
            const op = infoOf(steps[run.at]);
            io.err.write(paint({ tty: io.err.tty }, RED, `${op ? op.command || op.slug : label}: ${run.message}`) + "\n");
            hint();
            return 1;
        }
        const raw = run.dish || {};
        const files = raw.type === DISH.FILE ? [raw.value] : raw.type === DISH.LIST_FILE ? raw.value : null;
        const saveDir = last.saveDir === undefined ? null : last.saveDir;
        const outFile = last.outFile === undefined ? null : last.outFile;
        const lastOp = steps[steps.length - 1].op;
        const isMagic = lastOp === "Magic" && raw.type === DISH.JSON && Array.isArray(raw.value);
        if (saveDir !== null) {
            if (!files) { io.err.write(`${label}: this result is not a set of files, so -x has nothing to save. Use -o FILE.\n`); return 1; }
            const dir = fs.resolve(saveDir, shell.cwd);
            fs.mkdir(dir, { parents: true });
            for (const file of files) {
                const name = String(file.name || "file").replace(/^\/+/, "");
                const path = fs.resolve(name, dir);
                if (path !== dir && !path.startsWith(dir === "/" ? "/" : dir + "/")) { io.err.write(`${label}: skipped ${name}\n`); continue; }
                if (name.endsWith("/")) { fs.mkdir(path, { parents: true }); continue; }
                fs.mkdir(VFS.split(path)[0], { parents: true });
                fs.writeFile(path, new Uint8Array(await file.arrayBuffer()));
                io.out.write(`  saved ${saveDir.replace(/\/$/, "")}/${name}\n`);
            }
            return 0;
        }
        const plain = async () => (isMagic ? enc(magicLines(raw.value)) : outBytes(run));
        if (outFile !== null) {
            try { fs.writeFile(fs.resolve(outFile, shell.cwd), await plain()); }
            catch (e) { if (e instanceof FsError) { io.err.write(`${label}: ${e.message}\n`); return 1; } throw e; }
            return 0;
        }
        if (!io.out.tty) { io.out.write(await plain()); return 0; }
        if (isMagic) { io.out.write(magicTable(raw.value, shell.host.cols ? shell.host.cols() : 80)); return 0; }
        if (files && files.length) {
            io.out.write(`${files.length} file${files.length === 1 ? "" : "s"}:\n` + files.map((file) => `  ${file.name}  ${DIM}${humanSize(file.size)}${OFF}`).join("\n") + `\nSave ${files.length === 1 ? "it" : "them"} to a folder: add -x FOLDER\n`);
            if (run.html !== null && host.view) host.view(run.html, lastOp, false);
            return 0;
        }
        if (run.html !== null) {
            const text = resultText(run.html);
            if (text !== "") io.out.write(text + "\n");
            const rich = /<(img|svg|canvas|table)\b/i.test(run.html);
            if (host.view) host.view(run.html, lastOp, rich);
            if (rich) io.out.write(`${DIM}${host.richNote || "The viewer beside the terminal shows this result as CyberChef draws it."}${OFF}\n`);
            return 0;
        }
        io.out.write(run.bytes);
        if (!run.bytes.length) hint();
        return 0;
    }
    sh.host.bake = bake;

    const magicRecipe = (option) => (option.recipe && option.recipe.length ? recipeToCommand(registry, option.recipe) : "(no change)");
    /** Magic's guesses for a pipe or a file: one line each, the recipe, a tab, the result. */
    function magicLines(options) {
        return options.map((option) => `${magicRecipe(option)}\t${printable(String(option.data === undefined ? "" : option.data))}\n`).join("");
    }

    function magicTable(options, cols) {
        if (!options.length) return "Nothing matched. Try: magic --intensive-mode, or give a crib with --crib 'flag{'\n";
        const rows = options.map((option, n) => {
            const recipe = magicRecipe(option);
            const props = [];
            if (option.fileType) props.push(`file type ${option.fileType.name || option.fileType.mime || option.fileType.ext || "found"}`);
            if (option.matchesCrib) props.push("matches the crib");
            if (option.isUTF8) props.push("valid UTF-8");
            if (typeof option.entropy === "number") props.push(`entropy ${option.entropy.toFixed(2)}`);
            return { n: String(n + 1), recipe, data: printable(String(option.data === undefined ? "" : option.data)), props: props.join(", ") };
        });
        const recipeWidth = Math.min(Math.max(...rows.map((r) => r.recipe.length), 6), Math.max(Math.floor(cols * 0.42), 20));
        const dataWidth = Math.max(cols - recipeWidth - 8, 16);
        let out = `${BOLD} #  ${"Recipe".padEnd(recipeWidth)}  Result${OFF}\n`;
        for (const row of rows) {
            out += `${row.n.padStart(2)}  ${CYAN}${clip(row.recipe, recipeWidth).padEnd(recipeWidth)}${OFF}  ${clip(row.data, dataWidth)}\n`;
            if (row.recipe.length > recipeWidth) out += `    ${DIM}${row.recipe}${OFF}\n`;
            if (row.props) out += `    ${DIM}${row.props}${OFF}\n`;
        }
        return out + `${DIM}Copy a recipe and run it on your data, for example: cat FILE | ${rows[0].recipe === "(no change)" ? "from-base64" : clip(rows[0].recipe, 50)}${OFF}\n`;
    }

    /* ---------------------------------------- one command per operation */

    const specOf = (op) => (argv) => {
        const parsed = parseArgs(op, argv);
        if (parsed.help || parsed.errors.length) return null;
        return { steps: [{ op: op.name, args: parsed.values, exact: parsed.exact }], inFile: parsed.inFile, inText: parsed.inText, outFile: parsed.outFile, saveDir: parsed.saveDir,
            ownInput: parsed.inFile !== null || parsed.inText !== null, ownOutput: parsed.outFile !== null || parsed.saveDir !== null };
    };
    const runOp = async (op, c, argv) => {
        const parsed = parseArgs(op, argv);
        if (parsed.help) { c.out(manPage(op, c.cols)); return 0; }
        if (parsed.errors.length) { c.err(parsed.errors.map((e) => `${op.command || op.slug}: ${e}`).join("\n") + `\nSee the options with: ${op.command || op.slug} --help\n`); return 2; }
        const spec = specOf(op)(argv);
        return bake({ steps: spec.steps, first: spec, last: spec, io: c.io, sh, names: [c.name] });
    };
    for (const op of registry.list) {
        if (sh.commands.has(op.slug)) continue;
        sh.register(op.slug, (c) => runOp(op, c, c.args), { summary: op.summary, group: "chef", chef: specOf(op), op: op.name });
    }

    /** A recipe step for an operation with some options, for the wrappers below. */
    const step = (name, argv = []) => {
        const op = registry.byName.get(name);
        if (!op) throw new UsageError(`this CyberChef has no operation ${name}`);
        const parsed = parseArgs(op, argv);
        if (parsed.errors.length) throw new UsageError(parsed.errors.join("; "));
        return { op: name, args: parsed.values };
    };
    /** Run steps on bytes and get the result back. An operation that refuses ends the command. */
    const chefRun = async (bytes, steps) => {
        const run = await runSteps(bytes, steps);
        if (run.failed) throw new Failure(run.message);
        return run;
    };
    const chefBytes = async (bytes, steps) => outBytes(await chefRun(bytes, steps));
    const chefText = async (bytes, steps) => show(await chefBytes(bytes, steps));
    const dataOf = async (c, name) => (name === undefined || name === "-" ? c.input() : fs.readFile(c.path(name)));

    /* ------------------------------------------------------------- chef */

    const recipeSteps = (text) => {
        const steps = [];
        for (const item of parseRecipe(text)) {
            if (item.disabled) continue;
            const found = registry.byName.get(item.op) || findOp(registry, item.op).op;
            if (!found) throw new UsageError(`the recipe names an operation this CyberChef does not have: ${item.op}`);
            steps.push({ op: found.name, args: item.args });
        }
        if (!steps.length) throw new UsageError("the recipe is empty");
        return steps;
    };
    const chefSpec = (argv) => {
        if (!argv.length) return null;
        const a = argv[0];
        if (a === "-r" || a === "--recipe" || a === "-f" || a === "--recipe-file") {
            if (argv[1] === undefined) return null;
            let steps;
            try { steps = recipeSteps(a === "-r" || a === "--recipe" ? argv[1] : show(fs.readFile(fs.resolve(argv[1], sh.cwd)))); } catch { return null; }
            const more = argv.slice(2).filter((word) => word !== "--exact");
            if (more.length !== argv.length - 2) steps.forEach((step) => { step.exact = true; });
            const { o, rest } = (() => { try { return getopt(more, "", "isox"); } catch { return { o: null, rest: [] }; } })();
            if (!o || rest.length) return null;
            return { steps, inFile: o.i === undefined ? null : o.i, inText: o.s === undefined ? null : o.s, outFile: o.o === undefined ? null : o.o, saveDir: o.x === undefined ? null : o.x,
                ownInput: o.i !== undefined || o.s !== undefined, ownOutput: o.o !== undefined || o.x !== undefined };
        }
        if (a.startsWith("-")) return null;
        const found = findOp(registry, a);
        return found.op ? specOf(found.op)(argv.slice(1)) : null;
    };
    sh.register("chef", async (c) => {
        const a = c.args[0];
        if (a === undefined || a === "-h" || a === "--help") {
            c.out(`chef runs CyberChef ${host.chefVersion || ""} operations.\n\n  chef OPERATION [options]     run one operation, for example: chef from-base64\n  chef -l [WORDS]              list operations, same as: ops\n  chef -r 'RECIPE'             run a recipe copied from CyberChef (its text or JSON form)\n  chef -f FILE                 run a recipe kept in a file\n\nAfter a recipe: -s TEXT or -i FILE gives the input, -o FILE keeps the result,\n-x FOLDER saves file results, --exact keeps a final newline of the input.\n\nEvery operation is also a command of its own. Read: help\n`);
            return 0;
        }
        if (a === "-l" || a === "--list") return sh.invoke(["ops", ...c.args.slice(1)], c.io);
        if (a === "-r" || a === "--recipe" || a === "-f" || a === "--recipe-file") {
            if (c.args[1] === undefined) throw new UsageError(`${a} needs a recipe`);
            const steps = recipeSteps(a === "-r" || a === "--recipe" ? c.args[1] : show(fs.readFile(c.path(c.args[1]))));
            const more = c.args.slice(2).filter((word) => word !== "--exact");
            if (more.length !== c.args.length - 2) steps.forEach((step) => { step.exact = true; });
            const { o, rest } = getopt(more, "", "isox");
            if (rest.length) throw new UsageError(`unexpected argument: ${rest[0]}`);
            const spec = { inFile: o.i === undefined ? null : o.i, inText: o.s === undefined ? null : o.s, outFile: o.o === undefined ? null : o.o, saveDir: o.x === undefined ? null : o.x };
            return bake({ steps, first: spec, last: spec, io: c.io, sh, names: ["chef"] });
        }
        const found = findOp(registry, a);
        if (!found.op) {
            c.err(`chef: no operation is called ${a}\n`);
            if (found.others.length) c.err("Did you mean: " + found.others.slice(0, 12).map((op) => op.slug).join(", ") + (found.others.length > 12 ? ", ..." : "") + "\n");
            else c.err("Search with: ops WORD\n");
            return 127;
        }
        return runOp(found.op, c, c.args.slice(1));
    }, { summary: "run a CyberChef operation or a whole recipe", group: "chef-tools", chef: chefSpec });

    /* -------------------------------------------------- finding and help */

    const listOps = (c, ops) => {
        const width = Math.min(Math.max(...ops.map((op) => (op.command || op.slug).length), 4), 34);
        for (const op of ops) c.out(`${paint(c, CYAN, (op.command || op.slug).padEnd(width))}  ${clip(op.summary, Math.max(c.cols - width - 3, 20))}\n`);
    };
    sh.register("ops", (c) => {
        const last = c.args[c.args.length - 1];
        const { o, rest } = getopt(last === "-c" || last === "--category" ? c.args.slice(0, -1) : c.args, "a", "c", { all: "a", category: "c" });
        if (o.c !== undefined) {
            const key = o.c.toLowerCase();
            const cat = registry.categories.find((name) => name.toLowerCase() === key) || registry.categories.find((name) => name.toLowerCase().includes(key));
            if (!cat) { c.err(`ops: no category matches ${o.c}. The categories are:\n  ${registry.categories.join("\n  ")}\n`); return 1; }
            const ops = registry.list.filter((op) => op.categories.includes(cat));
            c.out(paint(c, BOLD, `${cat}: ${ops.length} operations`) + "\n");
            listOps(c, ops);
            return 0;
        }
        if (!rest.length && !o.a) {
            c.out(`${registry.list.length} CyberChef operations, in these categories:\n\n`);
            for (const cat of registry.categories) c.out(`  ${String(registry.list.filter((op) => op.categories.includes(cat)).length).padStart(3)}  ${cat}\n`);
            c.out(`\nList a category    ops -c hashing\nSearch             ops base64        ops aes decrypt\nList everything    ops -a\n`);
            return 0;
        }
        const words = rest.map((word) => word.toLowerCase());
        const inName = (op) => words.every((word) => op.name.toLowerCase().includes(word) || op.slug.includes(word));
        const inText = (op) => words.every((word) => (op.name + " " + op.slug + " " + op.description).toLowerCase().includes(word));
        const first = registry.list.filter(inName);
        const more = registry.list.filter((op) => !first.includes(op) && inText(op));
        if (!first.length && !more.length) { c.err(`ops: nothing matches ${rest.join(" ")}\n`); return 1; }
        listOps(c, first);
        if (more.length && words.length) { c.out(paint(c, DIM, `\nAlso mentioned in the description of ${more.length} more:`) + "\n"); listOps(c, more.slice(0, 15)); if (more.length > 15) c.out(paint(c, DIM, `... and ${more.length - 15} more`) + "\n"); }
        else listOps(c, more);
        return 0;
    }, { summary: "find CyberChef operations: ops base64, ops -c hashing", group: "chef-tools" });

    let entryCache = null;
    const allEntries = () => {
        if (!entryCache || entryCache.size !== sh.commands.size) entryCache = { size: sh.commands.size, list: commandEntries(sh, registry) };
        return entryCache.list;
    };
    const listEntries = (c, list) => {
        const width = Math.min(Math.max(...list.map((entry) => entry.command.length), 4), 34);
        for (const entry of list) c.out(`  ${paint(c, CYAN, entry.command.padEnd(width))}  ${clip(entry.summary, Math.max(c.cols - width - 5, 20))}\n`);
    };
    /** Search every command for the words: commands WORD, apropos WORD and man -k WORD all end here. */
    const searchAll = (c, words, namesOnly) => {
        const entries = allEntries();
        const { hits, named } = searchEntries(entries, words.join(" "));
        if (!hits.length) { c.err(`${c.name}: no command matches ${words.join(" ")}. Try another word, or list them all: commands -a\n`); return 1; }
        if (namesOnly) { for (const entry of hits) c.out(entry.command + "\n"); return 0; }
        if (named) { c.out(paint(c, BOLD, `With ${words.join(" and ")} in the name: ${named}`) + "\n"); listEntries(c, hits.slice(0, named)); }
        if (hits.length > named) { c.out((named ? "\n" : "") + paint(c, BOLD, `With ${words.join(" and ")} in the description: ${hits.length - named}`) + "\n"); listEntries(c, hits.slice(named)); }
        c.out(`\n${hits.length} of ${entries.length} commands. Read about one with: man NAME\n`);
        return 0;
    };
    sh.register("commands", (c) => {
        const { o, rest } = getopt(c.args, "an", "", { all: "a", names: "n" });
        if (rest.length) return searchAll(c, rest, !!o.n);
        const entries = allEntries();
        if (o.n) { for (const entry of entries) c.out(entry.command + "\n"); return 0; }
        const everyday = [...sh.commands.values()].filter((cmd) => cmd.group !== "chef");
        for (const [group, title] of GROUPS) {
            const list = everyday.filter((cmd) => cmd.group === group).sort((x, y) => (x.name < y.name ? -1 : 1));
            if (!list.length) continue;
            c.out(paint(c, BOLD, title) + "\n");
            const width = Math.max(...list.map((cmd) => cmd.name.length));
            for (const cmd of list) c.out(`  ${paint(c, CYAN, cmd.name.padEnd(width))}  ${clip(cmd.summary, Math.max(c.cols - width - 5, 20))}\n`);
            c.out("\n");
        }
        const all = sh.commands.size, ops = all - everyday.length;
        if (o.a) {
            c.out(paint(c, BOLD, `CyberChef operations`) + "\n");
            listEntries(c, entries.filter((entry) => entry.operation));
            c.out(`\nThese are all ${all} commands: ${all - ops} everyday commands and ${ops} CyberChef operations. Search them with: commands WORD\n`);
            return 0;
        }
        c.out(`These are ${all - ops} commands. With the ${ops} CyberChef operations, this terminal has ${all} commands.\nSearch all of them with: commands WORD    List all of them with: commands -a    List the operations with: ops\n`);
        return 0;
    }, { summary: "list the commands, or search all of them: commands base64, commands -a", group: "chef-tools" });

    const manual = (c, name) => {
        const cmd = sh.commands.get(name);
        if (cmd && cmd.op && registry.byName.has(cmd.op)) { c.out(manPage(registry.byName.get(cmd.op), c.cols)); return 0; }
        if (cmd && cmd.group !== "chef") {
            c.out((sh.manual && sh.manual(cmd, c.cols)) || `${name}\n    ${cmd.summary}\n`);
            if (registry.bySlug.has(name)) c.out(`CyberChef also has an operation with this name. It is the command chef-${name}. Its help: man chef-${name}\n`);
            return 0;
        }
        const found = findOp(registry, name);
        if (found.op) { c.out(manPage(found.op, c.cols)); return 0; }
        c.err(`No manual entry for ${name}\n`);
        if (found.others.length) c.err("Did you mean: " + found.others.slice(0, 12).map((op) => op.command || op.slug).join(", ") + "\n");
        return 1;
    };
    sh.register("man", (c) => {
        if (c.args[0] === "-k" || c.args[0] === "--apropos") {
            if (c.args.length < 2) { c.err("man: -k needs a word to search for. For example: man -k base64\n"); return 1; }
            return searchAll(c, c.args.slice(1), false);
        }
        if (!c.args.length) { c.err("What manual page do you want? For example: man from-base64\n"); return 1; }
        return manual(c, c.args.join(" "));
    }, { summary: "read the help of a command: man xor. Search: man -k WORD", group: "chef-tools" });
    sh.register("help", (c) => {
        if (c.args.length) return manual(c, c.args.join(" "));
        c.out(HELP);
        return 0;
    }, { summary: "how this terminal works", group: "chef-tools" });
    sh.register("apropos", (c) => {
        if (!c.args.length) throw new UsageError("usage: apropos WORD...");
        return searchAll(c, c.args, false);
    }, { summary: "search all commands by a word, as commands WORD does", group: "chef-tools" });

    sh.register("recipe", (c) => {
        const last = host.lastBake;
        if (!last) { c.err("No operation has run yet. Try: from-base64 -s 'aGVsbG8='\n"); return 1; }
        if (c.args[0] === "--json") { c.out(JSON.stringify(last.steps) + "\n"); return 0; }
        if (c.args[0] === "--chef") { c.out(recipeToChef(last.steps) + "\n"); return 0; }
        if (c.args[0] === "--command") { c.out(recipeToCommand(registry, last.steps) + "\n"); return 0; }
        c.out(`${paint(c, BOLD, "As a command")}\n  ${recipeToCommand(registry, last.steps)}\n\n${paint(c, BOLD, "As CyberChef saves it")}\n${recipeToChef(last.steps).split("\n").map((line) => "  " + line).join("\n")}\n\nRun a saved recipe with: chef -r 'RECIPE'. ${host.openHint ? host.openHint() : "Open this one in CyberChef with: cyberchef"}\n`);
        return 0;
    }, { summary: "show the last recipe, as a command and as CyberChef saves it", group: "chef-tools" });

    /* --------------------------------------- familiar tools on operations */

    const wrap1 = (name, summary, run) => sh.register(name, run, { summary, group: "wrappers" });

    const sum = (name, opName, argv, label) => wrap1(name, `${label} checksum of files or of what is piped in: ${name} FILE, ${name} -c LIST`, async (c) => {
        const { o, rest } = getopt(c.args, "cbtw", "", { check: "c", binary: "b", text: "t", tag: "tag", quiet: "quiet", status: "status", warn: "w", "ignore-missing": "missing", strict: "strict" });
        const hashOf = async (data) => (await chefText(data, [step(opName, argv)])).trim();
        let status = 0;
        if (o.c) {
            /* Check a list: each line is a checksum, two spaces and a file name, as this command prints them. */
            let bad = 0, unread = 0, lines = 0, malformed = 0;
            for (const list of rest.length ? rest : ["-"]) {
                let text;
                try { text = bin(await dataOf(c, list)); } catch (e) { if (e instanceof FsError) { c.err(`${name}: ${list}: ${e.reason}\n`); status = 1; continue; } throw e; }
                for (const line of text.split("\n")) {
                    if (line.trim() === "" || line.startsWith("#")) continue;
                    const std = /^([0-9a-fA-F]+) [ *](.+)$/.exec(line), bsd = std ? null : /^[A-Z0-9-]+ \((.+)\) = ([0-9a-fA-F]+)$/.exec(line);
                    if (!std && !bsd) { malformed++; continue; }
                    const want = (std ? std[1] : bsd[2]).toLowerCase(), file = std ? std[2] : bsd[1];
                    lines++;
                    let data;
                    try { data = fs.readFile(c.path(file)); } catch (e) { if (!(e instanceof FsError)) throw e; if (o.missing) continue; unread++; if (!o.status) { c.err(`${name}: ${file}: ${e.reason}\n`); c.out(`${file}: FAILED open or read\n`); } continue; }
                    const ok = (await hashOf(data)) === want;
                    if (!ok) bad++;
                    if (!o.status && !(ok && o.quiet)) c.out(`${file}: ${ok ? "OK" : "FAILED"}\n`);
                }
            }
            if (!lines && !malformed) { c.err(`${name}: no properly formatted checksum lines found\n`); return 1; }
            if (!o.status) {
                if (malformed) c.err(`${name}: WARNING: ${malformed} line${malformed === 1 ? " is" : "s are"} improperly formatted\n`);
                if (unread) c.err(`${name}: WARNING: ${unread} listed file${unread === 1 ? "" : "s"} could not be read\n`);
                if (bad) c.err(`${name}: WARNING: ${bad} computed checksum${bad === 1 ? "" : "s"} did NOT match\n`);
            }
            return bad || unread || (o.strict && malformed) || status ? 1 : 0;
        }
        for (const file of rest.length ? rest : ["-"]) {
            let data;
            try { data = await dataOf(c, file); } catch (e) { if (e instanceof FsError) { c.err(`${name}: ${file}: ${e.reason}\n`); status = 1; continue; } throw e; }
            const hash = await hashOf(data);
            c.out(o.tag ? `${label.replace("-", "")} (${file}) = ${hash}\n` : `${hash} ${o.b ? "*" : " "}${file}\n`);
        }
        return status;
    });
    sum("md5sum", "MD5", [], "MD5");
    sum("sha1sum", "SHA1", [], "SHA-1");
    sum("sha224sum", "SHA2", ["--size", "224"], "SHA-224");
    sum("sha256sum", "SHA2", ["--size", "256"], "SHA-256");
    sum("sha384sum", "SHA2", ["--size", "384"], "SHA-384");
    sum("sha512sum", "SHA2", ["--size", "512"], "SHA-512");
    /* cksum -a md5 and its like (cmds-more.js) ask here for a digest as hex */
    const DIGESTS = { md5: ["MD5", []], sha1: ["SHA1", []], sha224: ["SHA2", ["--size", "224"]], sha256: ["SHA2", ["--size", "256"]], sha384: ["SHA2", ["--size", "384"]], sha512: ["SHA2", ["--size", "512"]], sm3: ["SM3", []] };
    sh.digest = async (kind, data) => (await chefText(data, [step(...DIGESTS[kind])])).trim();

    wrap1("file", "say what kind of data a file holds: file FILE, file -b FILE, file -i FILE", async (c) => {
        /* A lone - is what is piped in, so it is kept away from the options. */
        const { o, rest } = getopt(c.args.map((arg) => (arg === "-" ? " -" : arg)), "bi", "", { brief: "b", mime: "i", "mime-type": "mime-type" });
        const names = rest.map((arg) => (arg === " -" ? "-" : arg));
        if (!names.length) throw new UsageError("usage: file [-b] [-i] FILE...   (file - reads what is piped in)");
        let status = 0;
        for (let name of names) {
            let data;
            if (name === "-") { data = await c.input(); name = "/dev/stdin"; }
            const say = (kind, mime) => c.out(`${o.b ? "" : name + ": "}${o.i || o["mime-type"] ? mime : kind}\n`);
            if (data === undefined) {
                const abs = c.path(name);
                if (!fs.exists(abs)) { c.out(`${o.b ? "" : name + ": "}cannot open (No such file or directory)\n`); status = 1; continue; }
                if (fs.isDir(abs)) { say("directory", "inode/directory"); continue; }
                data = fs.readFile(abs);
            }
            if (!data.length) { say("empty", "inode/x-empty"); continue; }
            const text = await chefText(data.subarray(0, 65536), [step("Detect File Type")]);
            const type = /File type:\s*(.+)/.exec(text), mime = /MIME type:\s*(.+)/.exec(text), ext = /Extension:\s*(.+)/.exec(text);
            if (type) { say(`${type[1].trim()}${ext || mime ? " (" + [ext && ext[1].trim(), mime && mime[1].trim()].filter(Boolean).join(", ") + ")" : ""}`, mime ? mime[1].trim() : "application/octet-stream"); continue; }
            if (!looksBinary(data) && isUtf8(data)) {
                const sample = bin(data.subarray(0, 4096)), wide = /[\x80-\xff]/.test(bin(data));
                let kind = wide ? "UTF-8 text" : "ASCII text";
                if (/^#!/.test(sample)) kind = "script, " + kind;
                else if (/^\s*[{[]/.test(sample)) { try { JSON.parse(show(data)); kind = "JSON data"; } catch { /* plain text */ } }
                say(`${kind}${sample.includes("\r\n") ? ", with CRLF line terminators" : ""}`, `${kind === "JSON data" ? "application/json" : "text/plain"}${o["mime-type"] ? "" : "; charset=" + (wide ? "utf-8" : "us-ascii")}`);
                continue;
            }
            say("data", `application/octet-stream${o["mime-type"] ? "" : "; charset=binary"}`);
        }
        return status;
    });

    const unpack = (name, summary, steps, strip) => wrap1(name, summary, async (c) => {
        const { o, rest } = getopt(c.args, "ckfdv", "", { stdout: "c", keep: "k", decompress: "d" });
        if (!rest.length) { c.out(await chefBytes(await c.input(), steps())); return 0; }
        let status = 0;
        for (const file of rest) {
            let data;
            try { data = fs.readFile(c.path(file)); } catch (e) { if (e instanceof FsError) { c.err(`${name}: ${file}: ${e.reason}\n`); status = 1; continue; } throw e; }
            let out;
            try { out = await chefBytes(data, steps()); } catch (e) { if (e instanceof Failure || e instanceof UsageError) { c.err(`${name}: ${file}: ${e.message}\n`); status = 1; continue; } throw e; }
            if (o.c) { c.out(out); continue; }
            const target = strip.test(file) ? file.replace(strip, "") : file + ".out";
            fs.writeFile(c.path(target), out);
            if (!o.k) fs.remove(c.path(file));
        }
        return status;
    });
    const has = (name) => registry.byName.has(name);
    if (has("Gunzip")) {
        unpack("gunzip", "unpack .gz files: gunzip FILE.gz, or -c to print", () => [step("Gunzip")], /\.gz$|\.tgz$/i);
        wrap1("zcat", "print a .gz file unpacked", async (c) => { for (const file of c.args.length ? c.args : ["-"]) c.out(await chefBytes(await dataOf(c, file), [step("Gunzip")])); });
    }
    if (has("Bzip2 Decompress")) {
        unpack("bunzip2", "unpack .bz2 files", () => [step("Bzip2 Decompress")], /\.bz2$/i);
        wrap1("bzcat", "print a .bz2 file unpacked", async (c) => { for (const file of c.args.length ? c.args : ["-"]) c.out(await chefBytes(await dataOf(c, file), [step("Bzip2 Decompress")])); });
    }
    if (has("Gzip")) {
        wrap1("gzip", "pack a file as .gz, or unpack with -d", async (c) => {
            const { o, rest } = getopt(c.args, "ckdfv123456789", "", { stdout: "c", keep: "k", decompress: "d" });
            if (o.d) return sh.invoke(["gunzip", ...c.args.filter((arg) => arg !== "-d" && arg !== "--decompress")], c.io);
            if (!rest.length) { c.out(await chefBytes(await c.input(), [step("Gzip")])); return 0; }
            for (const file of rest) {
                const out = await chefBytes(fs.readFile(c.path(file)), [step("Gzip", ["--filename", VFS.split(c.path(file))[1]])]);
                if (o.c) { c.out(out); continue; }
                fs.writeFile(c.path(file + ".gz"), out);
                if (!o.k) fs.remove(c.path(file));
            }
            return 0;
        });
    }
    const saveFiles = async (c, files, dir, quiet) => {
        const base = c.path(dir);
        fs.mkdir(base, { parents: true });
        for (const file of files) {
            const name = String(file.name || "file").replace(/^\/+/, "");
            const path = fs.resolve(name, base);
            if (path !== base && !path.startsWith(base === "/" ? "/" : base + "/")) continue;
            if (name.endsWith("/")) { fs.mkdir(path, { parents: true }); continue; }
            fs.mkdir(VFS.split(path)[0], { parents: true });
            fs.writeFile(path, new Uint8Array(await file.arrayBuffer()));
            if (!quiet) c.out(`  inflating: ${dir === "." ? "" : dir.replace(/\/$/, "") + "/"}${name}\n`);
        }
    };
    const filesFrom = async (data, steps) => {
        const result = await chefRun(data, steps);
        const raw = result.dish || {};
        return raw.type === DISH.LIST_FILE ? raw.value : raw.type === DISH.FILE ? [raw.value] : [];
    };
    if (has("Unzip")) {
        wrap1("unzip", "unpack a .zip file: unzip FILE.zip, -l lists, -d FOLDER, -P PASSWORD", async (c) => {
            const { o, rest } = getopt(c.args, "lpqo", "dP", {});
            if (!rest.length) throw new UsageError("usage: unzip [-l] [-p] [-q] [-d FOLDER] [-P PASSWORD] FILE.zip [NAME]...");
            let files = await filesFrom(fs.readFile(c.path(rest[0])), [step("Unzip", o.P === undefined ? [] : ["--password", o.P])]);
            if (rest.length > 1) {
                /* Names after the archive pick the files to list or unpack. A * stands for any text. */
                const wanted = rest.slice(1).map((name) => new RegExp("^" + name.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$"));
                files = files.filter((file) => wanted.some((re) => re.test(file.name)));
                if (!files.length) { c.err(`unzip: no file in ${rest[0]} is called ${rest.slice(1).join(" or ")}\n`); return 11; }
            }
            if (o.l) {
                c.out("  Length  Name\n--------  ----\n" + files.map((file) => String(file.size).padStart(8) + "  " + file.name).join("\n") + `\n--------  -------\n${String(files.reduce((n, f) => n + f.size, 0)).padStart(8)}  ${files.length} file${files.length === 1 ? "" : "s"}\n`);
                return 0;
            }
            if (o.p) { for (const file of files) c.out(new Uint8Array(await file.arrayBuffer())); return 0; }
            if (!o.q) c.out(`Archive:  ${rest[0]}\n`);
            await saveFiles(c, files, o.d === undefined ? "." : o.d, !!o.q);
            return 0;
        });
    }
    if (has("Extract EXIF")) wrap1("exiftool", "show the EXIF data of an image file", async (c) => { if (!c.args.length) throw new UsageError("usage: exiftool FILE"); c.out((await chefText(fs.readFile(c.path(c.args[c.args.length - 1])), [step("Extract EXIF")])).replace(/\n?$/, "\n")); });
    if (has("Scan for Embedded Files")) wrap1("binwalk", "look for files hidden inside a file: binwalk FILE, -e extracts them", async (c) => {
        const { o, rest } = getopt(c.args, "e", "", { extract: "e" });
        if (!rest.length) throw new UsageError("usage: binwalk [-e] FILE");
        const data = fs.readFile(c.path(rest[0]));
        c.out((await chefText(data, [step("Scan for Embedded Files")])).replace(/\n?$/, "\n"));
        if (o.e && has("Extract Files")) {
            const dir = "_" + VFS.split(c.path(rest[0]))[1] + ".extracted";
            const files = await filesFrom(data, [step("Extract Files")]);
            await saveFiles(c, files, dir, true);
            c.out(`${files.length} file${files.length === 1 ? "" : "s"} saved in ${dir}\n`);
        }
        return 0;
    });
    if (has("Analyse hash")) {
        const hashid = async (c) => { c.out((await chefText(c.args.length ? enc(c.args.join("\n")) : await c.input(), [step("Analyse hash")])).replace(/\n?$/, "\n")); };
        wrap1("hashid", "say what kind of hash a text can be: hashid HASH", hashid);
        wrap1("hash-identifier", "say what kind of hash a text can be", hashid);
    }

    const shortcut = (name, slug) => { if (registry.bySlug.has(slug) && !sh.commands.has(name)) sh.aliases.set(name, slug); };
    shortcut("b64d", "from-base64"); shortcut("b64e", "to-base64"); shortcut("unhex", "from-hex"); shortcut("tohex", "to-hex");
    shortcut("urldecode", "url-decode"); shortcut("urlencode", "url-encode"); shortcut("rot", "rot13"); shortcut("caesar", "rot13-brute-force");

    /** Every operation is a command. An operation whose name an everyday command
        has gets the name chef-NAME, as in chef-sort. Call this once all other
        commands are registered. */
    const nameTheRest = () => {
        const named = [];
        for (const op of registry.list) {
            const cmd = sh.commands.get(op.slug);
            if (cmd && cmd.op === op.name) { op.command = op.slug; continue; }
            op.command = "chef-" + op.slug;
            sh.register(op.command, (c) => runOp(op, c, c.args), { summary: op.summary, group: "chef", chef: specOf(op), op: op.name });
            named.push(op.command);
        }
        return named;
    };

    return { bake, chefBytes, chefText, step, filesFrom, saveFiles, nameTheRest };
}

export { quote, wrap };
