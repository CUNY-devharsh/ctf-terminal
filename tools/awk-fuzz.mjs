/* Compares two parts of this terminal's awk with gawk on random cases:
     node tools/awk-fuzz.mjs patterns [SEED] [COUNT]   where match() finds a pattern, and how long the match is
     node tools/awk-fuzz.mjs formats  [SEED] [COUNT]   what printf prints for a number
   It needs gawk on the computer and writes nothing into the repository. The
   tests of the site do not run it: the cases that were looked at by hand are
   in tools/test/awk.test.mjs. Patterns with ^ or $ in the middle are left
   out, because gawk itself answers some of those in odd ways. */

import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { awkRegex } from "../docs/app/awk-regex.js";
import { sprintf } from "../docs/app/awk-format.js";

const mode = process.argv[2];
let seed = Number(process.argv[3] || 1);
const count = Number(process.argv[4] || 4000);
if (mode !== "patterns" && mode !== "formats") { console.log("usage: node tools/awk-fuzz.mjs patterns|formats [SEED] [COUNT]"); process.exit(2); }
const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (list) => list[Math.floor(rnd() * list.length)];
const dir = mkdtempSync(tmpdir() + "/awkfuzz-");
const file = dir + "/cases.tsv";
/* gawk gets the cases in chunks with a time limit: a few random patterns make its matcher very slow. */
function ask(program, rows) {
    const one = (part) => {
        writeFileSync(file, part.join("\n") + "\n");
        try { return execFileSync("gawk", ["-F", "\t", program, file], { encoding: "latin1", timeout: 4000, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 26 }).split("\n").slice(0, part.length); }
        catch { return null; }
    };
    const out = [];
    for (let k = 0; k < rows.length; k += 40) {
        const part = rows.slice(k, k + 40);
        const lines = one(part);
        if (lines && lines.length === part.length) { out.push(...lines); continue; }
        for (const row of part) { const l = one([row]); out.push(l ? l[0] : "SKIP"); }
    }
    return out;
}

let differ = 0, skipped = 0;
if (mode === "patterns") {
    const atom = (d) => {
        const r = rnd();
        if (r < 0.45) return pick(["a", "b", "c", "a", "b"]);
        if (r < 0.52) return ".";
        if (r < 0.62) return pick(["[ab]", "[^a]", "[a-c]", "[bc]", "[^bc]", "[[:alpha:]]", "[a]", "[]a]", "[^]a]"]);
        if (r < 0.66) return "c";
        if (r < 0.70) return pick(["\\w", "\\W", "\\s"]);
        return d > 2 ? "a" : "(" + alt(d + 1) + ")";
    };
    const piece = (d) => {
        let p = atom(d);
        const r = rnd();
        if (r < 0.14) p += "*"; else if (r < 0.24) p += "+"; else if (r < 0.34) p += "?"; else if (r < 0.40) p += pick(["{2}", "{1,2}", "{0,1}", "{2,}", "{,2}", "{0}"]);
        if (rnd() < 0.03) p += pick(["*", "+", "?"]);
        return p;
    };
    const seq = (d) => {
        let s = "";
        const k = 1 + Math.floor(rnd() * 3.3);
        for (let i = 0; i < k; i++) s += piece(d);
        if (rnd() < 0.03) s = "";
        if (d === 0) { const r = rnd(); if (r < 0.12) s = "^" + s; else if (r < 0.24) s += "$"; else if (r < 0.28) s = "\\<" + s; else if (r < 0.32) s += "\\>"; else if (r < 0.35) s = "\\y" + s; }
        return s;
    };
    function alt(d) { let s = seq(d); const r = rnd(); if (r < 0.35) s += "|" + seq(d); if (r < 0.08) s += "|" + seq(d); return s; }
    const subject = () => { let s = ""; const k = Math.floor(rnd() * 9); for (let i = 0; i < k; i++) s += pick(["a", "b", "c", "a", "b", " ", "_"]); return s; };
    const cases = [];
    for (let i = 0; i < count; i++) cases.push([alt(0), subject()]);
    const theirs = ask('{ r = match($2, $1); print r " " RLENGTH }', cases.map(([r, s]) => r + "\t" + s + "\tX"));
    cases.forEach(([pattern, text], k) => {
        if (theirs[k] === "SKIP") { skipped++; return; }
        let mine;
        try { const re = awkRegex(pattern); mine = re.find(text, 0) ? (re.from + 1) + " " + (re.to - re.from) : "0 -1"; } catch (e) { mine = "error: " + e.message; }
        if (mine !== theirs[k] && differ++ < 15) console.log(JSON.stringify(pattern), "in", JSON.stringify(text), " gawk:", theirs[k], " here:", mine);
    });
} else {
    const view = new DataView(new ArrayBuffer(8));
    const value = () => {
        const r = rnd();
        if (r < 0.25) { view.setUint32(0, Math.floor(rnd() * 4294967296)); view.setUint32(4, Math.floor(rnd() * 4294967296)); const v = view.getFloat64(0); return Number.isFinite(v) ? v : 1.5; }
        if (r < 0.45) return (Math.floor(rnd() * 2000001) - 1000000) / pick([1, 2, 4, 8, 16, 1024, 10, 100, 1000, 3, 7]);
        if (r < 0.60) return pick([0.5, 1.5, 2.5, 0.125, 0.375, 0.0625, 2.675, 1.005, 0.1, 0.3, 1e21, 1e22, 123456789.5, 0.000123456, 999999.5, 9.9999995, 99999.95, 0.045, 1e-5, 5e-324, 1.7976931348623157e308, 4.35, 0.285, 1.45]) * pick([1, -1, 10, 0.1, 100]);
        if (r < 0.8) return Math.floor(rnd() * 1e6) * Math.pow(10, Math.floor(rnd() * 40) - 20);
        return (rnd() - 0.5) * Math.pow(2, Math.floor(rnd() * 200) - 100);
    };
    const format = () => {
        const conv = pick(["f", "e", "g", "f", "e", "g", "E", "G", "d", "i", "x", "o", "u", "X"]);
        let flags = "";
        for (const f of ["-", "+", " ", "#", "0"]) if (rnd() < 0.15) flags += f;
        return "%" + flags + (rnd() < 0.3 ? String(Math.floor(rnd() * 30)) : "") + (rnd() < 0.7 ? "." + Math.floor(rnd() * (conv === "f" ? 30 : 22)) : "") + conv;
    };
    const cases = [];
    for (let i = 0; i < count; i++) {
        let v = value();
        if (!Number.isFinite(v)) v = 2.5;
        const f = format();
        if (/[dixouX]$/.test(f)) { v = Math.trunc(v); if (Math.abs(v) > 1e25) v = Math.trunc(v / 1e300) || 5; }
        cases.push([f, v]);
    }
    const theirs = ask('{ printf "[" $1 "]\\n", $2 }', cases.map(([f, v]) => f + "\t" + v.toExponential(17)));
    const values = { num: (v) => Number(v), str: (v) => String(v), isString: (v) => typeof v === "string" };
    cases.forEach(([f, v], k) => {
        if (theirs[k] === "SKIP") { skipped++; return; }
        let mine;
        try { mine = "[" + sprintf(f, [v], values) + "]"; } catch (e) { mine = "error: " + e.message; }
        if (mine !== theirs[k] && differ++ < 15) console.log(f, "of", v, " gawk:", theirs[k], " here:", mine);
    });
}
rmSync(dir, { recursive: true, force: true });
console.log(`${mode}, seed ${process.argv[3] || 1}: ${count} cases, ${differ} differ from gawk${skipped ? `, ${skipped} skipped because gawk was too slow or refused them` : ""}`);
process.exit(differ ? 1 : 0);
