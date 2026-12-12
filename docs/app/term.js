/* The terminal on the page: reads keys from xterm.js, edits one line, keeps
   a history, completes names with Tab, and prints what commands write. */

import { show, looksBinary, hexdump } from "./bytes.js";

/** How many cells a character takes on the screen. */
function cellWidth(ch) {
    const c = ch.codePointAt(0);
    if (c < 32 || (c >= 0x7f && c < 0xa0)) return 0;
    if ((c >= 0x300 && c <= 0x36f) || c === 0x200b || c === 0x200d || (c >= 0xfe00 && c <= 0xfe0f)) return 0;
    if ((c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) ||
        (c >= 0xfe30 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff) || (c >= 0x20000 && c <= 0x3fffd)) return 2;
    return 1;
}
const widthOf = (chars) => chars.reduce((n, ch) => n + cellWidth(ch), 0);
const visible = (text) => text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

export class Term {
    constructor(xterm) {
        this.x = xterm;
        this.mode = "idle";              /* idle: a command runs. line: the user edits a line. */
        this.typeahead = "";
        this.history = [];
        this.col0 = true;
        this.onInterrupt = null;
        this.completer = null;
        this.reader = null;
        xterm.onData((data) => this.onData(data));
        xterm.onResize(() => { if (this.mode === "line") this.refresh(); });
    }

    cols() { return this.x.cols; }

    /** Print text. New lines need no carriage return. */
    write(text) {
        if (text === "") return;
        this.x.write(text.replace(/\r?\n/g, "\r\n"));
        const plain = visible(text);
        if (plain !== "") this.col0 = plain.endsWith("\n") || plain.endsWith("\r");
    }

    /** Print bytes a command wrote. Binary data is shown as a short hex dump. */
    print(bytes) {
        if (looksBinary(bytes)) {
            const shown = Math.min(bytes.length, 256);
            this.freshLine();
            this.write(`\x1b[2m[binary data, ${bytes.length} bytes. ${shown < bytes.length ? `The first ${shown} are below. ` : ""}Save it with > FILE, or see it all with | xxd]\x1b[0m\n` + hexdump(bytes.subarray(0, shown)));
            return;
        }
        this.write(show(bytes));
    }

    /** Start a new line if the last output did not end one. */
    freshLine() { if (!this.col0) { this.x.write("\r\n"); this.col0 = true; } }

    clear() { this.x.write("\x1b[H\x1b[2J\x1b[3J"); this.col0 = true; }

    /* ------------------------------------------------------------ keys */

    onData(data) {
        if (this.mode !== "line") {
            for (const ch of data) {
                if (ch === "\x03") { this.typeahead = ""; if (this.onInterrupt) this.onInterrupt(); }
                else this.typeahead += ch;
            }
            return;
        }
        this.feed(data);
    }

    feed(data) {
        let i = 0;
        while (i < data.length) {
            if (this.mode !== "line") { this.typeahead += data.slice(i); return; }
            let key;
            if (data[i] === "\x1b") {
                const m = /^\x1b(?:\[[0-9;?]*[A-Za-z~]|O[A-Za-z]|[^[O]?)/.exec(data.slice(i, i + 12));
                key = m ? m[0] : "\x1b";
            } else key = String.fromCodePoint(data.codePointAt(i));
            i += key.length;
            this.key(key);
        }
    }

    key(key) {
        const r = this.reader;
        if (r.search) { if (this.searchKey(key)) return; }
        switch (key) {
            case "\r": case "\n": this.finish({ line: r.buf.join("") }); return;
            case "\x03": this.finish({ interrupt: true }); return;
            case "\x04":
                if (r.buf.length === 0) this.finish({ eof: true });
                else if (r.pos < r.buf.length) { r.buf.splice(r.pos, 1); this.refresh(); }
                return;
            case "\x7f": case "\b": if (r.pos > 0) { r.buf.splice(--r.pos, 1); this.refresh(); } return;
            case "\x1b[3~": if (r.pos < r.buf.length) { r.buf.splice(r.pos, 1); this.refresh(); } return;
            case "\x1b[D": case "\x1bOD": case "\x02": if (r.pos > 0) { r.pos--; this.refresh(); } return;
            case "\x1b[C": case "\x1bOC": case "\x06": if (r.pos < r.buf.length) { r.pos++; this.refresh(); } return;
            case "\x1b[H": case "\x1b[1~": case "\x1bOH": case "\x01": r.pos = 0; this.refresh(); return;
            case "\x1b[F": case "\x1b[4~": case "\x1bOF": case "\x05": r.pos = r.buf.length; this.refresh(); return;
            case "\x1b[A": case "\x1bOA": case "\x10": this.recall(-1); return;
            case "\x1b[B": case "\x1bOB": case "\x0e": this.recall(1); return;
            case "\x0b": r.buf.length = r.pos; this.refresh(); return;
            case "\x15": r.buf.splice(0, r.pos); r.pos = 0; this.refresh(); return;
            case "\x17": case "\x1b\x7f": {
                let at = r.pos;
                while (at > 0 && r.buf[at - 1] === " ") at--;
                while (at > 0 && r.buf[at - 1] !== " ") at--;
                r.buf.splice(at, r.pos - at); r.pos = at; this.refresh(); return;
            }
            case "\x1b[1;5D": case "\x1bb": {
                while (r.pos > 0 && r.buf[r.pos - 1] === " ") r.pos--;
                while (r.pos > 0 && r.buf[r.pos - 1] !== " ") r.pos--;
                this.refresh(); return;
            }
            case "\x1b[1;5C": case "\x1bf": {
                while (r.pos < r.buf.length && r.buf[r.pos] === " ") r.pos++;
                while (r.pos < r.buf.length && r.buf[r.pos] !== " ") r.pos++;
                this.refresh(); return;
            }
            case "\x0c": this.clear(); if (r.head) this.x.write(r.head + "\r\n"); r.row = 0; this.refresh(); return;
            case "\x12": if (r.history) { r.search = { query: "", at: this.history.length, found: null }; this.refresh(); } return;
            case "\t": this.complete(); return;
            default:
                if (key[0] === "\x1b" || cellWidth(key) === 0) return;
                r.buf.splice(r.pos++, 0, key);
                r.tabbed = false;
                this.refresh();
        }
    }

    recall(step) {
        const r = this.reader;
        if (!r.history) return;
        const next = r.at + step;
        if (next < 0 || next > this.history.length) return;
        if (r.at === this.history.length) r.draft = r.buf.join("");
        r.at = next;
        r.buf = [...(next === this.history.length ? r.draft : this.history[next])];
        r.pos = r.buf.length;
        this.refresh();
    }

    /** Ctrl-R: look back through the history while typing. True when the key was used. */
    searchKey(key) {
        const r = this.reader, s = r.search;
        const look = (from) => {
            for (let n = from; n >= 0; n--) if (this.history[n].includes(s.query)) { s.at = n; s.found = this.history[n]; return; }
            s.found = s.query === "" ? null : s.found;
        };
        if (key === "\x12") { look(s.at - 1); this.refresh(); return true; }
        if (key === "\x7f" || key === "\b") { s.query = s.query.slice(0, -1); s.at = this.history.length; look(s.at - 1); this.refresh(); return true; }
        if (key === "\x03" || key === "\x07") { r.search = null; this.refresh(); return true; }
        if (key.length >= 1 && key[0] !== "\x1b" && key >= " " && key !== "\x7f") { s.query += key; look(Math.min(s.at, this.history.length - 1)); this.refresh(); return true; }
        if (s.found !== null) { r.buf = [...s.found]; r.pos = r.buf.length; }
        r.search = null;
        this.refresh();
        return key === "\x1b";
    }

    complete() {
        const r = this.reader;
        if (!this.completer) return;
        const line = r.buf.join(""), before = r.buf.slice(0, r.pos).join("");
        const found = this.completer(line, before.length);
        if (!found || !found.list.length) return;
        const start = [...line.slice(0, found.start)].length;
        const replace = (text) => { const chars = [...text]; r.buf.splice(start, r.pos - start, ...chars); r.pos = start + chars.length; };
        if (found.list.length === 1) { replace(found.list[0].text + found.list[0].suffix); r.tabbed = false; this.refresh(); return; }
        let common = found.list[0].text;
        for (const item of found.list) { let n = 0; while (n < common.length && n < item.text.length && common[n] === item.text[n]) n++; common = common.slice(0, n); }
        const typed = line.slice(found.start, before.length);
        if (common.length > typed.length) { replace(common); r.tabbed = false; this.refresh(); return; }
        if (!r.tabbed) { r.tabbed = true; return; }
        /* A second Tab shows the choices under the line. */
        const names = found.list.slice(0, 120).map((item) => item.show || item.text);
        const max = names.reduce((most, name) => Math.max(most, name.length), 0) + 2;
        const perRow = Math.max(Math.floor(this.x.cols / max), 1);
        let out = "";
        names.forEach((name, n) => { out += name.padEnd(max) + ((n + 1) % perRow === 0 ? "\r\n" : ""); });
        if (names.length % perRow) out += "\r\n";
        if (found.list.length > names.length) out += `... and ${found.list.length - names.length} more\r\n`;
        this.moveToEnd();
        this.x.write("\r\n" + out + (r.head ? r.head + "\r\n" : ""));
        r.row = 0;
        this.refresh();
    }

    /* ---------------------------------------------------------- drawing */

    moveToEnd() {
        const r = this.reader, cols = this.x.cols;
        const total = r.promptWidth + widthOf(r.buf);
        const down = Math.floor(total / cols) - r.row;
        if (down > 0) this.x.write(`\x1b[${down}B`);
        r.row = Math.floor(total / cols);
    }

    refresh() {
        const r = this.reader, cols = this.x.cols;
        let prompt = r.prompt, promptWidth = r.basePromptWidth, text = r.mask ? r.buf.map(() => "*") : r.buf, pos = r.pos;
        if (r.search) {
            prompt = `(search) \`${r.search.query}': `;
            promptWidth = prompt.length;
            text = [...(r.search.found === null ? "" : r.search.found)];
            pos = text.length;
        }
        r.promptWidth = promptWidth;
        let out = (r.row > 0 ? `\x1b[${r.row}A` : "") + "\r\x1b[J" + prompt + text.join("");
        const total = promptWidth + widthOf(text);
        const cursor = promptWidth + widthOf(text.slice(0, pos));
        if (total > 0 && total % cols === 0) out += " \r\x1b[K";
        const endRow = Math.floor(total / cols), row = Math.floor(cursor / cols), col = cursor % cols;
        if (endRow > row) out += `\x1b[${endRow - row}A`;
        out += "\r" + (col ? `\x1b[${col}C` : "");
        r.row = row;
        this.x.write(out);
    }

    /* ---------------------------------------------------------- reading */

    /** Let the user edit one line. Resolves with { line }, { eof } or { interrupt }. */
    readLine({ prompt = "", head = "", history = false, mask = false } = {}) {
        return new Promise((resolve) => {
            this.freshLine();
            if (head) this.x.write(head + "\r\n");
            this.reader = {
                resolve, prompt, head, history, mask, buf: [], pos: 0, row: 0, at: this.history.length, draft: "", tabbed: false, search: null,
                basePromptWidth: widthOf([...visible(prompt)]), promptWidth: 0,
            };
            this.mode = "line";
            this.refresh();
            if (this.typeahead !== "") { const data = this.typeahead; this.typeahead = ""; this.feed(data); }
        });
    }

    finish(result) {
        const r = this.reader;
        if (r.search) { r.search = null; this.refresh(); }
        this.moveToEnd();
        this.x.write((result.interrupt ? "^C" : "") + "\r\n");
        this.col0 = true;
        this.mode = "idle";
        this.reader = null;
        r.resolve(result);
    }

    /** Put text on the line being edited, as if typed. */
    insert(text) {
        if (this.mode !== "line") return false;
        const r = this.reader;
        const chars = [...text];
        r.buf.splice(r.pos, 0, ...chars);
        r.pos += chars.length;
        this.refresh();
        return true;
    }

    /** Run a command as if the user typed it and pressed Enter. */
    submit(text) {
        if (this.mode !== "line") return false;
        const r = this.reader;
        r.buf = [...text];
        r.pos = r.buf.length;
        this.refresh();
        this.finish({ line: text });
        return true;
    }

    focus() { this.x.focus(); }
}
