/* Makes a command out of every CyberChef operation.
   The list of operations and their arguments comes from CyberChef's own
   OperationConfig.json. Nothing here runs an operation: this file only
   names commands, reads their options and writes their help text. */

import { htmlToText, wrap } from "./html-text.js";

/* Names become words a keyboard can type: Vigenère is vigenere, the wheel names Χ, Ψ and Μ are chi, psi and mu. */
const GREEK = { "\u03a7": "chi", "\u03c7": "chi", "\u03a8": "psi", "\u03c8": "psi", "\u039c": "mu", "\u03bc": "mu" };
const plain = (text) => String(text).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[\u039c\u03a7\u03a8\u03bc\u03c7\u03c8]/g, (letter) => "-" + GREEK[letter] + "-");
export const slugOf = (name) => plain(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const norm = (text) => plain(text).toLowerCase().replace(/[^a-z0-9]+/g, "");
const isHeading = (item) => typeof item === "string" && /^\[[\s\S]*\]$/.test(item);
const TEXT_TYPES = new Set(["string", "shortString", "binaryString", "binaryShortString", "text"]);
const SKIPPED = new Set(["boolean", "label", "populateOption", "populateMultiOption"]);

export function quote(word) {
    if (word !== "" && /^[A-Za-z0-9_@%+=:,./-]+$/.test(word)) return word;
    return "'" + word.replace(/'/g, "'\\''") + "'";
}

/** Find one of a list of names from what the user typed. */
export function pick(choices, typed) {
    const exact = choices.find((choice) => String(choice).toLowerCase() === typed.toLowerCase());
    if (exact !== undefined) return exact;
    const key = norm(typed);
    if (key === "") return undefined;
    const same = choices.filter((choice) => norm(choice) === key);
    if (same.length === 1) return same[0];
    const starts = choices.filter((choice) => norm(choice).startsWith(key));
    if (starts.length === 1) return starts[0];
    const inside = choices.filter((choice) => norm(choice).includes(key));
    if (inside.length === 1) return inside[0];
    return undefined;
}

function argInfo(arg, index, used) {
    let flag = slugOf(arg.name) || `arg${index + 1}`;
    if (used.has(flag)) flag += "-" + (index + 1);
    used.add(flag);
    const info = { name: arg.name, flag, type: arg.type, index };
    const at = arg.defaultIndex === undefined ? 0 : arg.defaultIndex;
    switch (arg.type) {
        case "option": {
            info.choices = arg.value.filter((item) => !isHeading(item));
            const wanted = arg.value[at];
            info.def = wanted !== undefined && !isHeading(wanted) ? wanted : info.choices[0];
            break;
        }
        case "argSelector":
            info.choices = arg.value.map((item) => item.name);
            info.def = info.choices[at] === undefined ? "" : info.choices[at];
            break;
        case "editableOption":
        case "editableOptionShort":
            info.presets = arg.value.map((item) => (typeof item === "string" ? { name: item, value: item } : item));
            info.def = info.presets[at] ? info.presets[at].value : "";
            break;
        case "toggleString":
            info.toggles = arg.toggleValues.filter((item) => !isHeading(item));
            info.def = arg.value && typeof arg.value === "object"
                ? { option: arg.value.option || info.toggles[0], string: String(arg.value.string === undefined ? "" : arg.value.string) }
                : { option: info.toggles[0], string: arg.value || "" };
            break;
        case "populateOption":
        case "populateMultiOption":
            info.presets = arg.value.map((item) => (typeof item === "string" ? { name: item, value: item } : item));
            info.target = arg.target;
            info.def = arg.value[at] ? arg.value[at].name : "";
            break;
        case "boolean": info.def = !!arg.value; break;
        case "number": info.def = arg.value; info.min = arg.min; info.max = arg.max; break;
        case "label": info.def = arg.value === undefined ? "" : arg.value; break;
        default: info.def = arg.value === undefined || arg.value === null ? "" : arg.value;
    }
    return info;
}

/** All operations, by name and by command name. */
export function buildRegistry(config, categories = []) {
    const list = [], byName = new Map(), bySlug = new Map();
    for (const [name, op] of Object.entries(config)) {
        let slug = slugOf(name);
        if (bySlug.has(slug)) slug += "-" + (list.length + 1);
        const used = new Set();
        const info = {
            name, slug, module: op.module, description: op.description || "", infoURL: op.infoURL || null,
            inputType: op.inputType, outputType: op.outputType, flowControl: !!op.flowControl,
            args: (op.args || []).map((arg, index) => argInfo(arg, index, used)), categories: [],
        };
        /* When the CyberChef page opens an operation, a list of ready-made values
           fills in the options it belongs to. The same happens here. */
        for (const arg of info.args) {
            if (arg.type !== "populateOption" && arg.type !== "populateMultiOption") continue;
            const preset = arg.presets.find((item) => item.name === arg.def);
            if (!preset) continue;
            const many = Array.isArray(arg.target);
            (many ? arg.target : [arg.target]).forEach((target, n) => {
                const other = info.args[target];
                const value = many ? (Array.isArray(preset.value) ? preset.value[n] : undefined) : preset.value;
                if (!other || value === undefined || (!many && value === "")) return;
                other.def = other.type === "toggleString" ? { option: other.def.option, string: value } : value;
            });
        }
        info.flags = new Map(info.args.map((arg) => [arg.flag, arg]));
        info.summary = htmlToText(info.description).split(/(?<=[.!?])\s|\n/)[0].slice(0, 160);
        list.push(info); byName.set(name, info); bySlug.set(slug, info);
    }
    const cats = [];
    for (const cat of categories) {
        if (cat.name === "Favourites") continue;
        cats.push(cat.name);
        for (const name of cat.ops) { const info = byName.get(name); if (info && !info.categories.includes(cat.name)) info.categories.push(cat.name); }
    }
    list.sort((a, b) => (a.slug < b.slug ? -1 : 1));
    return { list, byName, bySlug, categories: cats };
}

/** The operation a user means by a command name, a full name or a part of one. */
export function findOp(registry, text) {
    const slug = slugOf(text);
    if (registry.bySlug.has(slug)) return { op: registry.bySlug.get(slug), others: [] };
    const byName = [...registry.byName.keys()].find((name) => name.toLowerCase() === text.toLowerCase());
    if (byName) return { op: registry.byName.get(byName), others: [] };
    const key = norm(text);
    if (key === "") return { op: null, others: [] };
    let others = registry.list.filter((op) => norm(op.name).startsWith(key));
    if (others.length !== 1) { const wider = registry.list.filter((op) => norm(op.name).includes(key)); if (!others.length) others = wider; }
    return others.length === 1 ? { op: others[0], others: [] } : { op: null, others };
}

const clone = (value) => (value && typeof value === "object" ? JSON.parse(JSON.stringify(value)) : value);

/** Read the options of an operation command. */
export function parseArgs(op, argv) {
    const values = op.args.map((arg) => clone(arg.def));
    const set = new Set(), errors = [], positional = [];
    const out = { values, errors, help: false, exact: false, inFile: null, inText: null, outFile: null, saveDir: null };
    const assign = (arg, text) => {
        const label = "--" + arg.flag;
        switch (arg.type) {
            case "number": {
                const n = Number(text);
                if (text.trim() === "" || Number.isNaN(n)) { errors.push(`${label}: ${text} is not a number`); return; }
                values[arg.index] = n;
                break;
            }
            case "boolean": values[arg.index] = !/^(false|0|no|off)$/i.test(text); break;
            case "option":
            case "argSelector": {
                const choice = pick(arg.choices, text);
                if (choice === undefined) { errors.push(`${label}: ${text} is not one of: ${arg.choices.join(", ")}`); return; }
                values[arg.index] = choice;
                break;
            }
            case "editableOption":
            case "editableOptionShort": {
                const name = pick(arg.presets.map((preset) => preset.name), text);
                values[arg.index] = name === undefined ? text : arg.presets.find((preset) => preset.name === name).value;
                break;
            }
            case "toggleString": {
                const m = /^([A-Za-z0-9]+):([\s\S]*)$/.exec(text);
                let toggle;
                if (m) {
                    const key = norm(m[1]);
                    toggle = arg.toggles.find((item) => norm(item) === key);
                    if (toggle === undefined && key.length >= 3) { const starts = arg.toggles.filter((item) => norm(item).startsWith(key)); if (starts.length === 1) toggle = starts[0]; }
                }
                values[arg.index] = toggle !== undefined ? { option: toggle, string: m[2] } : { option: arg.def.option, string: text };
                break;
            }
            case "populateOption":
            case "populateMultiOption": {
                const name = pick(arg.presets.map((preset) => preset.name), text);
                if (name === undefined) { errors.push(`${label}: ${text} is not one of: ${arg.presets.map((preset) => preset.name).join(", ")}`); return; }
                const preset = arg.presets.find((item) => item.name === name);
                values[arg.index] = name;
                const targets = Array.isArray(arg.target) ? arg.target : [arg.target];
                targets.forEach((target, n) => {
                    if (target === undefined || set.has(target) || !op.args[target]) return;
                    const value = Array.isArray(arg.target) ? preset.value[n] : preset.value;
                    if (value === undefined || (!Array.isArray(arg.target) && value === "")) return;
                    values[target] = op.args[target].type === "toggleString" ? { option: values[target].option, string: value } : value;
                });
                break;
            }
            case "label": return;
            default: values[arg.index] = text;
        }
        set.add(arg.index);
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === "-h" || a === "--help") { out.help = true; continue; }
        if (a === "-i" || a === "-s" || a === "-o" || a === "-x") {
            const value = argv[++i];
            if (value === undefined) { errors.push(`${a} needs a value`); continue; }
            if (a === "-i") out.inFile = value; else if (a === "-s") out.inText = value; else if (a === "-o") out.outFile = value; else out.saveDir = value;
            continue;
        }
        if (a === "--") { positional.push(...argv.slice(i + 1)); break; }
        if (a === "--exact" && !op.flags.has("exact")) { out.exact = true; continue; }
        if (/^-[A-Za-z]$/.test(a)) {
            /* One letter means the only option that starts with it: head -n 3. */
            const letter = a[1].toLowerCase();
            const starts = [...op.flags.keys()].filter((flag) => flag.startsWith(letter) && op.flags.get(flag).type !== "label");
            if (starts.length !== 1) {
                errors.push(starts.length ? `${a} can mean: ${starts.map((flag) => "--" + flag).join(", ")}. Write the full name.` : `unknown option ${a}`);
                continue;
            }
            const arg = op.flags.get(starts[0]);
            if (arg.type === "boolean") { values[arg.index] = true; set.add(arg.index); continue; }
            const value = argv[++i];
            if (value === undefined) { errors.push(`${a} (--${arg.flag}) needs a value`); continue; }
            assign(arg, value);
            continue;
        }
        if (a.startsWith("--") && a.length > 2) {
            const eq = a.indexOf("=");
            const key = (eq < 0 ? a.slice(2) : a.slice(2, eq)).toLowerCase();
            let value = eq < 0 ? undefined : a.slice(eq + 1);
            let arg = op.flags.get(key), negate = false;
            if (!arg && key.startsWith("no-")) { const yes = op.flags.get(key.slice(3)); if (yes && yes.type === "boolean") { arg = yes; negate = true; } }
            if (!arg) {
                const starts = [...op.flags.keys()].filter((flag) => flag.startsWith(key));
                const inside = starts.length ? starts : [...op.flags.keys()].filter((flag) => flag.includes(key));
                if (inside.length === 1) arg = op.flags.get(inside[0]);
                else {
                    errors.push(inside.length ? `--${key} can mean: ${inside.map((flag) => "--" + flag).join(", ")}` : `unknown option --${key}`);
                    continue;
                }
            }
            if (arg.type === "boolean") { values[arg.index] = negate ? false : value === undefined ? true : !/^(false|0|no|off)$/i.test(value); set.add(arg.index); continue; }
            if (arg.type === "label") continue;
            if (value === undefined) { value = argv[++i]; if (value === undefined) { errors.push(`--${arg.flag} needs a value`); continue; } }
            assign(arg, value);
            continue;
        }
        positional.push(a);
    }
    const slots = op.args.filter((arg) => !SKIPPED.has(arg.type) && !set.has(arg.index));
    positional.forEach((text, n) => {
        if (n < slots.length) assign(slots[n], text);
        else errors.push(`unexpected argument: ${text}`);
    });
    return out;
}

/** Kinds of input and output: bytes, and the kinds that are text when they travel through a pipe. */
export const BYTE_TYPES = new Set(["byteArray", "ArrayBuffer"]);
export const TEXT_DISH = new Set(["string", "number", "BigNumber", "JSON"]);
const INPUT_WORDS = { string: "Text", number: "A number, as text", BigNumber: "A whole number of any size, as text", JSON: "JSON text", File: "A file", "List<File>": "Files" };
const OUTPUT_WORDS = {
    string: "Text", byteArray: "Bytes", ArrayBuffer: "Bytes", number: "A number", BigNumber: "A whole number", JSON: "JSON text",
    html: "A table, a picture or marked text. The terminal prints it as text and the viewer beside the terminal shows it as CyberChef draws it. When the result is a set of files, -x FOLDER saves them",
    File: "A file. Save it with -o FILE", "List<File>": "Files. Save them with -x FOLDER",
};

/** One recipe step as the command a user would type. */
export function stepToCommand(registry, step) {
    const op = registry.byName.get(step.op);
    if (!op) return quote(step.op);
    const words = [op.command || op.slug];
    op.args.forEach((arg) => {
        const value = step.args ? step.args[arg.index] : undefined;
        if (value === undefined || value === null || arg.type === "label" || arg.type === "populateOption" || arg.type === "populateMultiOption") return;
        if (JSON.stringify(value) === JSON.stringify(arg.def)) return;
        if (arg.type === "boolean") { words.push((value ? "--" : "--no-") + arg.flag); return; }
        if (arg.type === "toggleString") { words.push("--" + arg.flag, quote(String(value.option).toLowerCase().replace(/[^a-z0-9]+.*$/, "") + ":" + value.string)); return; }
        words.push("--" + arg.flag, quote(String(value)));
    });
    return words.join(" ");
}

export const recipeToCommand = (registry, steps) => steps.map((step) => stepToCommand(registry, step)).join(" | ");

/** A recipe in the format the CyberChef page saves: Name(arg,arg) per step. */
export function recipeToChef(steps) {
    const value = (v) => JSON.stringify(v).replace(/'/g, "\\'").replace(/\\"/g, "\u0000").replace(/"([^"]*)"/g, "'$1'").replace(/\u0000/g, '"');
    return steps.map((step) => step.op.replace(/ /g, "_") + "(" + (step.args || []).map(value).join(",") + ")").join("\n");
}

/** Read a recipe: JSON from CyberChef, or its Name(arg,arg) format. */
export function parseRecipe(text) {
    const source = text.trim();
    if (source === "") return [];
    if (source[0] === "[") {
        const list = JSON.parse(source);
        if (!Array.isArray(list)) throw new Error("a recipe is a list of steps");
        return list.map((step) => ({ op: String(step.op), args: Array.isArray(step.args) ? step.args : [], disabled: !!step.disabled }));
    }
    let i = 0;
    const steps = [];
    const fail = (what) => { throw new Error(`cannot read the recipe at character ${i + 1}: ${what}`); };
    const space = () => { while (i < source.length && /\s/.test(source[i])) i++; };
    const value = () => {
        space();
        const c = source[i];
        if (c === "'" || c === '"') {
            let raw = "";
            for (i++; ; i++) {
                if (i >= source.length) fail("a text does not end");
                if (source[i] === "\\") { raw += source[i + 1] === c ? c : source[i] + (source[i + 1] || ""); i++; continue; }
                if (source[i] === c) { i++; break; }
                raw += source[i];
            }
            try { return JSON.parse('"' + raw.replace(/"/g, '\\"').replace(/\n/g, "\\n") + '"'); } catch { return raw; }
        }
        if (c === "[") {
            const list = [];
            i++;
            for (;;) { space(); if (source[i] === "]") { i++; return list; } list.push(value()); space(); if (source[i] === ",") i++; else if (source[i] !== "]") fail("',' or ']' expected"); }
        }
        if (c === "{") {
            const object = {};
            i++;
            for (;;) {
                space();
                if (source[i] === "}") { i++; return object; }
                const key = value();
                space();
                if (source[i] !== ":") fail("':' expected");
                i++;
                object[key] = value();
                space();
                if (source[i] === ",") i++; else if (source[i] !== "}") fail("',' or '}' expected");
            }
        }
        const m = /^(true|false|null|-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)/.exec(source.slice(i, i + 40));
        if (!m) fail("a value expected");
        i += m[0].length;
        return JSON.parse(m[0]);
    };
    while (i < source.length) {
        space();
        if (i >= source.length) break;
        const open = source.indexOf("(", i);
        if (open < 0) fail("'(' expected after the name of an operation");
        const step = { op: source.slice(i, open).replace(/_/g, " ").trim(), args: [], disabled: false };
        i = open + 1;
        for (;;) {
            space();
            if (source[i] === ")") { i++; break; }
            if (source[i] === "/") { const end = source.indexOf(")", i); if (end < 0) fail("')' expected"); if (source.slice(i, end).includes("disabled")) step.disabled = true; i = end + 1; break; }
            step.args.push(value());
            space();
            if (source[i] === ",") i++;
            else if (source[i] !== ")" && source[i] !== "/") fail("',' or ')' expected");
        }
        steps.push(step);
    }
    return steps;
}

const show = (value) => (typeof value === "string" ? (value === "" ? "empty" : JSON.stringify(value).slice(1, -1)) : String(value));

/** The help text of an operation. */
export function manPage(op, width = 80) {
    const w = Math.max(Math.min(width, 100), 40);
    const out = [];
    out.push(`${op.name}`, `    CyberChef operation, in ${op.categories.length ? op.categories.join(", ") : "no category"}. Command: ${op.command || op.slug}`, "");
    out.push(wrap(htmlToText(op.description), w, "    "), "");
    const cmd = op.command || op.slug;
    out.push("USAGE", `    ${cmd} [options] < FILE`, `    COMMAND | ${cmd} [options]`, `    ${cmd} [options] -s 'text'      -i FILE reads a file, -o FILE writes one`, "");
    const real = op.args.filter((arg) => arg.type !== "label");
    if (real.length) {
        out.push("OPTIONS");
        const slots = op.args.filter((arg) => !SKIPPED.has(arg.type));
        if (slots.length) out.push(wrap(`Values without a name fill these options in order: ${slots.map((arg) => "--" + arg.flag).join(", ")}. One letter is enough when only one option starts with it, as in -${slots[0].flag[0]} for --${slots[0].flag}.`, w, "    "), "");
        for (const arg of real) {
            switch (arg.type) {
                case "boolean":
                    out.push(`    --${arg.flag}, --no-${arg.flag}`, `        ${arg.name}. Now: ${arg.def ? "on" : "off"}.`);
                    break;
                case "number":
                    out.push(`    --${arg.flag} NUMBER`, `        ${arg.name}. Now: ${arg.def}.`);
                    break;
                case "option":
                case "argSelector":
                    out.push(`    --${arg.flag} CHOICE`, wrap(`${arg.name}. Now: ${arg.def}. One of: ${arg.choices.join(", ")}.`, w, "        "));
                    break;
                case "editableOption":
                case "editableOptionShort":
                    out.push(`    --${arg.flag} TEXT`, wrap(`${arg.name}. Now: ${show(arg.def)}. Any text, or the name of one of these:`, w, "        "));
                    for (const preset of arg.presets) out.push(wrap(`${preset.name} = ${show(preset.value)}`, w, "          "));
                    break;
                case "toggleString":
                    out.push(`    --${arg.flag} [${arg.toggles.map((t) => norm(t.split(/[ (]/)[0])).join("|")}:]TEXT`,
                        wrap(`${arg.name}. Put the kind of text before it, as in ${norm(arg.toggles[0].split(/[ (]/)[0])}:... Without a kind, the text is read as ${arg.toggles[0]}.${arg.def.string ? " Now: " + show(arg.def.string) + "." : ""}`, w, "        "));
                    break;
                case "populateOption":
                case "populateMultiOption":
                    out.push(`    --${arg.flag} NAME`, wrap(`${arg.name}. Fills in another option with a ready value. One of: ${arg.presets.map((preset) => preset.name).join(", ")}.`, w, "        "));
                    break;
                default:
                    out.push(`    --${arg.flag} TEXT`, wrap(`${arg.name}.${arg.def !== "" ? " Now: " + show(arg.def) + "." : ""}`, w, "        "));
            }
        }
        out.push("");
    }
    out.push("INPUT");
    if (op.flowControl) out.push(wrap("This operation steers a recipe. It works together with the operations after it in the same pipe.", w, "    "));
    else if (TEXT_DISH.has(op.inputType)) out.push(wrap(`${INPUT_WORDS[op.inputType]}. One newline at the end of the input is ignored, and a text result gets it back, so echo and cat work as you expect. --exact turns that off.`, w, "    "));
    else if (BYTE_TYPES.has(op.inputType)) out.push(wrap("Bytes. Every byte counts, also a newline at the end. echo -n writes none.", w, "    "));
    else out.push(wrap(`${INPUT_WORDS[op.inputType] || op.inputType}.`, w, "    "));
    out.push("OUTPUT", wrap(`${OUTPUT_WORDS[op.outputType] || op.outputType}.`, w, "    "));
    if (op.infoURL) out.push("MORE", `    ${op.infoURL}`);
    return out.join("\n") + "\n";
}

export { TEXT_TYPES };
