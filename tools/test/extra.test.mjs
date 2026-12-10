/* Tests of the terminal's own extra tools: dd, cmp, diff, factor, ascii,
   crc32, pngcheck, xortool, less. The commands that hand their work to a
   CyberChef operation are tested in the browser.
   Run: node tools/test/extra.test.mjs */

import { deflateSync } from "node:zlib";
import { VFS } from "../../docs/app/vfs.js";
import { Shell, Stream, Sink } from "../../docs/app/shell.js";
import { registerCore } from "../../docs/app/cmds-core.js";
import { registerExtra, crc32, diffLines, isPrime, factorize } from "../../docs/app/cmds-extra.js";
import { enc, show } from "../../docs/app/bytes.js";

const fs = new VFS();
fs.mkdir("/home/kali", { parents: true });
fs.mkdir("/tmp", { parents: true });
const sh = new Shell({ fs });
registerCore(sh);
registerExtra(sh);

async function run(source, stdin) {
    const out = new Sink(false), err = new Sink(false);
    const status = await sh.run(source, { stdin: stdin === undefined ? new Stream(new Uint8Array(0), true) : new Stream(enc(stdin)), out, err });
    return { out: show(out.bytes()), err: show(err.bytes()), status };
}
let failed = 0, passed = 0;
function check(name, got, want) {
    const ok = want instanceof RegExp ? want.test(String(got)) : JSON.stringify(got) === JSON.stringify(want);
    if (ok) { passed++; return; }
    failed++;
    console.log(`FAIL ${name}\n   got:  ${JSON.stringify(got)}\n   want: ${want instanceof RegExp ? want : JSON.stringify(want)}`);
}

/* CRC-32: the standard check value, and a second known one */
check("crc32 of 123456789", crc32(enc("123456789")).toString(16), "cbf43926");
check("crc32 of hello", crc32(enc("hello")).toString(16), "3610a686");
check("crc32 command", (await run("printf hello | crc32")).out, "3610a686\n");

/* numbers */
check("isPrime", [2n, 97n, 561n, 7919n, 1000000007n, 1000000007n * 998244353n].map(isPrime), [true, true, false, true, true, false]);
check("factor 3233", (await run("factor 3233")).out, "3233: 53 61\n");
check("factor several", (await run("factor 1 2 97 360 600851475143")).out, "1:\n2: 2\n97: 97\n360: 2 2 2 3 3 5\n600851475143: 71 839 1471 6857\n");
check("factor 2^64+1", (await run("factor 18446744073709551617")).out, "18446744073709551617: 274177 67280421310721\n");
check("factor two large primes", (await run("factor 998244359987710471")).out, "998244359987710471: 998244353 1000000007\n");
check("factor a square of a prime", (await run("factor 1000000014000000049")).out, "1000000014000000049: 1000000007 1000000007\n");
check("factor from a pipe", (await run("echo 15 21 | factor")).out, "15: 3 5\n21: 3 7\n");
check("factor refuses words", (await run("factor ten")).status, 1);
{
    const { primes, left } = await factorize((2n ** 127n - 1n) * (2n ** 89n - 1n), { until: Date.now() + 300 });
    check("factor gives up in time and says what is left", [primes.length, left === (2n ** 127n - 1n) * (2n ** 89n - 1n)], [0, true]);
}

/* diff and cmp */
fs.writeFile("/home/kali/a", enc("one\ntwo\nthree\n"));
fs.writeFile("/home/kali/b", enc("one\n2\nthree\nfour\n"));
check("diffLines", diffLines(["a", "b", "c"], ["a", "c", "d"]).map(([kind, line]) => kind + line).join(","), " a,-b, c,+d");
check("diff", await run("diff a b"), { out: "2c2\n< two\n---\n> 2\n3a4\n> four\n", err: "", status: 1 });
check("diff -u", (await run("diff -u a b")).out, "--- a\n+++ b\n@@ -1,3 +1,4 @@\n one\n-two\n+2\n three\n+four\n");
check("diff of equal files", await run("diff a a"), { out: "", err: "", status: 0 });
check("diff -q", (await run("diff -q a b")).out, "Files a and b differ\n");
check("diff with a deleted line", (await run("printf 'x\\ny\\nz\\n' > c; printf 'x\\nz\\n' > d; diff c d")).out, "2d1\n< y\n");
check("diff from a pipe", (await run("printf 'one\\ntwo\\nthree\\n' | diff - a; echo $?")).out, "0\n");
check("cmp same", await run("cmp a a"), { out: "", err: "", status: 0 });
check("cmp different", await run("cmp a b"), { out: "a b differ: byte 5, line 2\n", err: "", status: 1 });
check("cmp -l", (await run("printf abc > e; printf abd > f; cmp -l e f")).out, "      3 143 144\n");
check("cmp of a shorter file", (await run("printf ab > g; cmp g e")).err, "cmp: EOF on g after byte 2\n");

/* dd */
check("dd carves bytes", await run("printf abcdefghij > h; dd if=h bs=1 skip=2 count=3"), { out: "cde", err: "3+0 records in\n3+0 records out\n3 bytes copied\n", status: 0 });
check("dd to a file", (await run("dd if=h of=i bs=4 skip=1 status=none; cat i")).out, "efghij");
check("dd from a pipe", (await run("printf abcdef | dd bs=1 skip=4 status=none")).out, "ef");
check("dd refuses odd words", (await run("dd foo")).status, 2);

/* ascii */
check("ascii of a letter", (await run("ascii A")).out, "Dec  Hex  Oct  Binary    Char\n 65  41  101  01000001  A\n");
check("ascii of a code", (await run("ascii 0x0a | tail -1")).out, " 10  0a  012  00001010  LF\n");
check("ascii table", (await run("ascii | wc -l")).out, "33\n");
check("ascii table row", (await run("ascii | grep -c ' 65  41 A'")).out, "1\n");

/* pngcheck, on a 2 x 2 picture made here */
const chunk = (type, body) => {
    const out = new Uint8Array(12 + body.length), view = new DataView(out.buffer);
    view.setUint32(0, body.length);
    out.set(enc(type), 4);
    out.set(body, 8);
    view.setUint32(8 + body.length, crc32(out, 4, 8 + body.length));
    return out;
};
const ihdr = new Uint8Array(13);
new DataView(ihdr.buffer).setUint32(0, 2); new DataView(ihdr.buffer).setUint32(4, 2);
ihdr[8] = 8; ihdr[9] = 2;
const parts = [Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("tEXt", enc("Comment\0flag{in_a_text_chunk}")), chunk("IDAT", new Uint8Array(deflateSync(new Uint8Array(14)))), chunk("IEND", new Uint8Array(0))];
const png = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
parts.reduce((at, p) => { png.set(p, at); return at + p.length; }, 0);
fs.writeFile("/home/kali/t.png", png);
check("pngcheck of a good file", await run("pngcheck t.png"), { out: `File: t.png (${png.length} bytes)\nNo errors detected in t.png (4 chunks, 2 x 2).\n`, err: "", status: 0 });
check("pngcheck -v shows the text chunk", (await run("pngcheck -v t.png")).out, /chunk IHDR at offset 0x00008, length 13: 2 x 2 image, 8-bit RGB, non-interlaced\n  chunk tEXt at offset 0x00021, length 29: Comment = flag\{in_a_text_chunk\}/);
const tall = png.slice();
tall[23] = 9;                                         /* the height, changed without the checksum */
fs.writeFile("/home/kali/tall.png", tall);
{
    const r = await run("pngcheck tall.png");
    check("pngcheck finds a changed size", [r.status, /CRC error in chunk IHDR/.test(r.out), /The checksum fits a size of 2 x 2/.test(r.out), /ERRORS DETECTED in tall.png/.test(r.out)], [2, true, true, true]);
    await run("pngcheck --fix=fixed.png tall.png");
    check("pngcheck --fix writes the right file", (await run("cmp fixed.png t.png; echo $?")).out, "0\n");
}
const longer = new Uint8Array(png.length + 5);
longer.set(png); longer.set(enc("extra"), png.length);
fs.writeFile("/home/kali/more.png", longer);
check("pngcheck sees data after the end", (await run("pngcheck more.png")).out, new RegExp(`additional data after the IEND chunk: 5 bytes at offset 0x${png.length.toString(16).padStart(5, "0")}`));
check("pngcheck of another file", (await run("pngcheck a")).status, 2);

/* xortool */
const text = "It was the best of times, it was the worst of times, it was the age of wisdom, it was the age of foolishness, it was the epoch of belief, it was the epoch of incredulity, it was the season of Light, it was the season of Darkness, it was the spring of hope, it was the winter of despair, we had everything before us, we had nothing before us. flag{repeating_key_xor}";
const key = enc("lemon");
fs.writeFile("/home/kali/x.bin", enc(text).map((b, i) => b ^ key[i % key.length]));
{
    const r = await run("xortool x.bin");
    check("xortool finds the key length and the key", [/Key length 5\./.test(r.out), /text  lemon/.test(r.out), /hex   6c656d6f6e/.test(r.out)], [true, true, true]);
    check("xortool writes the result", (await run("xortool -l 5 -o x.txt x.bin > /dev/null; grep -o 'flag{.*}' x.txt")).out, "flag{repeating_key_xor}\n");
    check("xortool reads hex", (await run("xxd -p x.bin | tr -d '\\n' | xortool -x | grep -c 'text  lemon'")).out, "1\n");
}

/* less in a pipe is cat */
check("less in a pipe", (await run("less a | head -1")).out, "one\n");

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
