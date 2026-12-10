/* Turns HTML into plain text for the terminal. CyberChef describes its
   operations in HTML, and some operations answer with HTML. */

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "...", ndash: "-", mdash: "-", copy: "(c)", times: "x", rarr: "->", larr: "<-" };

export function decodeEntities(text) {
    return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (all, name) => {
        if (name[0] === "#") {
            const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
            try { return String.fromCodePoint(code); } catch { return all; }
        }
        return Object.prototype.hasOwnProperty.call(ENTITIES, name) ? ENTITIES[name] : all;
    });
}

/** Tables keep their columns: cells of a row are lined up under each other. */
function alignTables(text) {
    const lines = text.split("\n");
    const out = [];
    for (let i = 0; i < lines.length;) {
        if (!lines[i].includes("\u0001")) { out.push(lines[i++]); continue; }
        let j = i;
        while (j < lines.length && lines[j].includes("\u0001")) j++;
        const rows = lines.slice(i, j).map((line) => line.split("\u0001").map((cell) => cell.trim()).filter((cell, n, all) => n < all.length - 1 || cell !== ""));
        const widths = [];
        for (const row of rows) row.forEach((cell, n) => { widths[n] = Math.min(Math.max(widths[n] || 0, [...cell].length), 60); });
        for (const row of rows) out.push(row.map((cell, n) => (n === row.length - 1 ? cell : cell + " ".repeat(Math.max(widths[n] - [...cell].length, 0) + 2))).join("").trimEnd());
        i = j;
    }
    return out.join("\n");
}

/** HTML as plain text. With `pre`, line breaks and spaces in the HTML count,
    which is how CyberChef shows the results of its operations. Without it they
    do not, which is right for the descriptions of the operations. */
export function htmlToText(html, { pre = false } = {}) {
    let text = String(html)
        .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
        .replace(/<!--[\s\S]*?-->/g, "");
    if (pre) {
        text = text.replace(/\r\n?/g, "\n").replace(/(<\/?(?:table|thead|tbody|tfoot|tr|td|th)\b[^>]*>)\s+(?=<\/?(?:table|thead|tbody|tfoot|tr|td|th)\b)/gi, "$1");
    } else {
        text = text.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre\s*>/gi, (all, inner) => "\n" + inner.replace(/\n/g, "\u0002") + "\n").replace(/[\r\n\t ]+/g, " ");
    }
    text = text
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(td|th)\s*>/gi, "\u0001")
        .replace(/<\/(p|div|h[1-6]|tr|table|ul|ol|dt|dd|section|blockquote)\s*>/gi, "\n")
        .replace(/<(p|div|h[1-6]|table|ul|ol|section|blockquote)\b[^>]*>/gi, "\n")
        .replace(/<li\b[^>]*>/gi, "\n- ")
        .replace(/<[^>]*>/g, "");
    text = decodeEntities(text).replace(/\u0002/g, "\n");
    text = text.split("\n").map((line) => (pre ? line.replace(/[ \t]+$/, "") : line.replace(/[ \t]+$/, "").replace(/^ (?! )/, ""))).join("\n");
    text = alignTables(text);
    if (!pre) text = text.replace(/\n{3,}/g, "\n\n");
    return text.replace(/^\n+|\n+$/g, "");
}

/** The result of an operation as text. */
export const resultText = (html) => htmlToText(html, { pre: true });

/** Wrap text at spaces so that it fits the screen. */
export function wrap(text, width, indent = "") {
    const out = [];
    for (const paragraph of text.split("\n")) {
        if (paragraph.trim() === "") { out.push(""); continue; }
        let line = indent;
        for (const word of paragraph.split(/ +/)) {
            if (word === "") continue;
            if (line.length > indent.length && line.length + 1 + word.length > width) { out.push(line); line = indent + word; }
            else line += (line.length > indent.length ? " " : "") + word;
        }
        out.push(line);
    }
    return out.join("\n");
}
