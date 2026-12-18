/* The manual of the everyday commands: what "man NAME" and "NAME --help" print.
   The pages are plain data in man-files.js, man-text.js, man-tools.js, man-shell.js and man-more.js.
   tools/test/manual.test.mjs compares every page with the code, so that a
   switch a command accepts is on its page, and a switch on a page is accepted. */

import { wrap } from "./html-text.js";
import FILES from "./man-files.js";
import TEXT from "./man-text.js";
import TOOLS from "./man-tools.js";
import SHELL from "./man-shell.js";
import MORE from "./man-more.js";
import NET from "./man-net.js";

export const PAGES = { ...FILES, ...TEXT, ...TOOLS, ...SHELL, ...MORE, ...NET };

/** The page of a command. A page with "same" is another name for a command and takes the rest of that page. */
export function pageOf(name) {
    const page = Object.prototype.hasOwnProperty.call(PAGES, name) ? PAGES[name] : null;
    if (!page) return null;
    return page.same ? { ...PAGES[page.same], ...page } : page;
}

/** The switches a page names, such as -a and --all, in the order of the page. */
export function flagsOf(name, { withNoEffect = true } = {}) {
    const page = pageOf(name);
    if (!page) return [];
    const flags = [];
    for (const [text] of [...(page.options || []), ...(withNoEffect ? page.noEffect || [] : [])]) {
        for (const m of text.matchAll(/(?:^|[\s,|[])(--?[A-Za-z0-9][A-Za-z0-9-]*)/g)) if (!flags.includes(m[1])) flags.push(m[1]);
    }
    return flags;
}

/** The page as text for a screen that is "width" characters wide. */
export function manualPage(name, width = 80) {
    const page = pageOf(name);
    if (!page) return null;
    const w = Math.max(Math.min(width, 96), 40), narrow = w < 64, out = [];
    const mine = (line) => (page.same ? line.replace(new RegExp(`(^|[\\s|;(])${page.same.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s|$)`, "g"), `$1${name}`) : line);
    const table = (rows, lead = 26) => {
        for (const [left, right] of rows) {
            if (narrow || left.length > lead - 6) { out.push("    " + mine(left), wrap(right, w, "        ")); continue; }
            const body = wrap(right, w - lead, "").split("\n");
            out.push(("    " + mine(left)).padEnd(lead) + body[0], ...body.slice(1).map((line) => " ".repeat(lead) + line));
        }
    };
    out.push("NAME", wrap(`${name} - ${page.does}`, w, "    "), "");
    if (page.same) out.push(wrap(page.note || `${name} is another name for ${page.same}.`, w, "    "), "");
    out.push("USAGE", ...page.usage.map((line) => "    " + mine(line)), "");
    if (page.about) out.push(wrap(page.about, w, "    "), "");
    if (page.options && page.options.length) { out.push("OPTIONS"); table(page.options); out.push(""); }
    if (page.noEffect && page.noEffect.length) { out.push("ACCEPTED, WITH NO EFFECT HERE"); table(page.noEffect); out.push(""); }
    for (const [title, rows] of page.more || []) {
        out.push(title.toUpperCase());
        if (typeof rows === "string") out.push(wrap(rows, w, "    ")); else table(rows, rows.lead || 26);
        out.push("");
    }
    if (page.examples && page.examples.length) {
        out.push("EXAMPLES");
        for (const [command, text] of page.examples) out.push("    " + command, wrap(text, w, "        "));
        out.push("");
    }
    if (page.see && page.see.length) out.push("SEE ALSO", wrap(page.see.join(", "), w, "    "), "");
    return out.join("\n");
}

/** Gives the shell its manual: "NAME --help" prints the page, and so do man and help. */
export function registerManual(sh) {
    sh.manual = (cmd, cols) => (cmd && cmd.group !== "chef" ? manualPage(cmd.name, cols) : null);
    /* A few commands take --help as plain text, as they do in a real shell: echo --help prints --help. */
    sh.helpSwitch = (cmd) => { const page = cmd && cmd.group !== "chef" ? pageOf(cmd.name) : null; return !!page && page.help !== false; };
    sh.flagsOf = (name) => flagsOf(name);
    sh.pageOf = (name) => pageOf(name);
}
