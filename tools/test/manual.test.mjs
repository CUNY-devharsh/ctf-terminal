/* The manual against the code.
   For every everyday command: there is a page; the switches the code accepts are
   on the page; the switches on the page are accepted; the examples run.
   Run: node tools/test/manual.test.mjs
   (The commands that need CyberChef are checked the same way in browser.test.mjs.) */

import { VFS } from "../../docs/app/vfs.js";
import { Shell, Stream, Sink } from "../../docs/app/shell.js";
import { registerCore, getopt } from "../../docs/app/cmds-core.js";
import { registerExtra } from "../../docs/app/cmds-extra.js";
import { registerManual, PAGES, pageOf, flagsOf, manualPage } from "../../docs/app/manual.js";
import { SEED } from "../../docs/app/seed.js";
import { enc, show } from "../../docs/app/bytes.js";

process.env.TZ = "UTC";
let passed = 0, failed = 0;
const ok = (name, good, detail = "") => { if (good) passed++; else { failed++; console.log(`FAIL ${name}${detail ? "\n   " + detail : ""}`); } };

function fresh() {
    const fs = new VFS();
    fs.mkdir("/home/kali", { parents: true });
    fs.mkdir("/tmp", { parents: true });
    for (const [name, content] of SEED) {
        fs.mkdir(("/home/kali/" + name).replace(/\/[^/]*$/, ""), { parents: true });
        fs.writeFile("/home/kali/" + name, typeof content === "string" ? enc(content) : Uint8Array.from(atob(content.base64), (ch) => ch.charCodeAt(0)));
    }
    const sh = new Shell({ fs, host: {} });
    registerCore(sh);
    registerExtra(sh);
    registerManual(sh);
    sh.cwd = "/home/kali";
    return sh;
}
async function run(sh, source, stdin = "") {
    const out = new Sink(false), err = new Sink(false);
    let status;
    try { status = await Promise.race([sh.run(source, { stdin: new Stream(enc(stdin)), out, err }), new Promise((resolve) => setTimeout(() => resolve("timeout"), 4000))]); } catch (e) { status = "threw " + e.message; }
    return { out: show(out.bytes()), err: show(err.bytes()), status };
}

/* The commands that are present without CyberChef. The rest have pages too, and browser.test.mjs checks them. */
const sh0 = fresh();
const names = [...sh0.commands.keys()].sort();
const NEED_BROWSER = ["7z", "base58", "binwalk", "bunzip2", "bzcat", "bzip2", "exiftool", "file", "gunzip", "gzip", "hash-identifier", "hashid", "md5sum", "ndisasm", "qrencode", "readelf",
    "sha1sum", "sha224sum", "sha256sum", "sha384sum", "sha512sum", "shasum", "tesseract", "unzip", "zbarimg", "zcat", "zgrep", "zlib-flate",
    "apropos", "chef", "commands", "help", "man", "ops", "recipe", "upload", "download", "scp", "edit", "nano", "vi", "vim", "view", "cyberchef"];

/* 1. Every command has a page, and every page is a command. */
for (const name of names) ok(`${name} has a manual page`, !!pageOf(name));
for (const name of Object.keys(PAGES)) ok(`the page ${name} belongs to a command`, names.includes(name) || NEED_BROWSER.includes(name));
ok("200 pages", Object.keys(PAGES).length === 200, `there are ${Object.keys(PAGES).length}`);
for (const name of Object.keys(PAGES)) {
    const page = pageOf(name), text = manualPage(name, 80);
    ok(`${name}: the page has a line that says what it does, and a usage`, typeof page.does === "string" && page.does.length > 5 && Array.isArray(page.usage) && page.usage.length > 0);
    ok(`${name}: the page is text with NAME and USAGE`, typeof text === "string" && text.startsWith("NAME\n") && text.includes("\nUSAGE\n"));
    ok(`${name}: no line of the page is wider than the screen, but for usage and example lines`, text.split("\n").every((line) => line.length <= 80 || /^ {4}\S/.test(line)), text.split("\n").filter((line) => line.length > 80 && !/^ {4}\S/.test(line))[0]);
    for (const other of page.see || []) ok(`${name}: see also ${other} is a page or an operation`, !!pageOf(other) || /^[a-z0-9]+(-[a-z0-9]+)*$/.test(other));
    ok(`${name}: the page of another name points to a real page`, !PAGES[name].same || (!!PAGES[PAGES[name].same] && !PAGES[PAGES[name].same].same));
}

/* 2. The switches. getopt tells this test what a command accepts. */
const PLACEHOLDER = /^-[A-Z]{2,}$/;
for (const name of names) {
    const page = pageOf(name);
    if (!page) continue;
    let spec = null;
    getopt.trace = (given) => { if (!spec) spec = given; };
    await run(fresh(), `${name} --zz-probe-zz`);
    getopt.trace = null;
    const documented = flagsOf(name).filter((flag) => !PLACEHOLDER.test(flag));
    if (spec) {
        const letters = [...new Set((spec.bools + spec.values).split(""))].map((ch) => "-" + ch), longs = Object.keys(spec.longs).map((word) => "--" + word);
        const range = documented.includes("-1") && documented.includes("-9") ? "23456789".split("").map((d) => "-" + d) : [];
        for (const flag of [...letters, ...longs]) ok(`${name}: the switch ${flag} that the code accepts is on the page`, documented.includes(flag) || range.includes(flag));
        for (const flag of documented) {
            if (letters.includes(flag) || longs.includes(flag) || flag === "--help") continue;
            const r = await run(fresh(), `${name} ${flag} x`);
            ok(`${name}: the switch ${flag} of the page is accepted`, !/unknown option/.test(r.err), r.err.split("\n")[0]);
        }
    } else if (!["exit", "logout", "eval", "source", ".", "time", "sleep", "sudo", "command", "less", "more"].includes(name)) {
        for (const flag of documented) {
            const r = await run(fresh(), `${name} ${flag} x`);
            ok(`${name}: the switch ${flag} of the page is accepted`, !/unknown option|invalid option|unrecognized/.test(r.err) && r.status !== "timeout", `${r.status} ${r.err.split("\n")[0]}`);
        }
    }
}

/* 3. find and dd take words, not switches. Every word on their pages is known to them. */
{
    const words = (name) => pageOf(name).more.flatMap(([, rows]) => rows.map(([left]) => left));
    const NEEDS = { "-name": "x", "-iname": "x", "-path": "x", "-ipath": "x", "-wholename": "x", "-regex": "x", "-iregex": "x", "-type": "f", "-size": "1", "-mmin": "1", "-mtime": "1", "-amin": "1", "-atime": "1", "-cmin": "1", "-ctime": "1",
        "-newer": "README.txt", "-anewer": "README.txt", "-cnewer": "README.txt", "-perm": "644", "-user": "kali", "-group": "kali", "-uid": "1", "-gid": "1", "-inum": "1", "-links": "1", "-maxdepth": "1", "-mindepth": "1", "-printf": "x" };
    const primaries = new Set();
    for (const left of words("find")) for (const m of left.matchAll(/(?:^|[\s,(])(-[a-z0-9]+)/g)) primaries.add(m[1]);
    ok("find: the page names at least 35 tests and actions", primaries.size >= 35, String(primaries.size));
    for (const word of primaries) {
        if (["-exec", "-ok", "-execdir", "-o", "-or", "-a", "-and", "-not", "-delete", "-prune"].includes(word)) continue;
        const r = await run(fresh(), `find samples ${word}${NEEDS[word] ? " " + NEEDS[word] : ""} >/dev/null`);
        ok(`find: ${word} of the page is known`, r.status === 0 && r.err === "", r.err.split("\n")[0]);
    }
    let r = await run(fresh(), "find . -name '*.txt' -exec echo got {} \\; | wc -l; find . -name '*.txt' -exec echo {} + | wc -l; find . \\( -name '*.gz' -o -name '*.hex' \\) -a ! -name 's*' -print; find samples -name 'r*' -prune -o -type f -print | wc -l; touch gone.tmp; find . -name gone.tmp -delete; ls gone.tmp 2>&1 | wc -l");
    ok("find: the joining words and actions of the page work", r.out === "5\n1\n./samples/xor.hex\n7\n1\n" && r.status === 0, JSON.stringify(r.out) + r.err);
    for (const left of words("dd")) {
        const word = left.split("=")[0];
        r = await run(fresh(), `dd ${word}=${{ if: "README.txt", of: "/tmp/dd.out", conv: "notrunc", status: "none", iflag: "skip_bytes,count_bytes", oflag: "direct" }[word] || "1"} ${word === "if" ? "" : "if=README.txt"} ${word === "of" ? "" : "of=/tmp/dd.out"} status=none`);
        ok(`dd: ${word}= of the page is known`, r.status === 0, r.err.split("\n")[0]);
    }
}

/* 4. NAME --help prints the page; a few commands take --help as text, as in a real shell. */
for (const name of names) {
    const page = pageOf(name);
    if (!page) continue;
    const r = await run(fresh(), `${name} --help`);
    if (page.help === false) ok(`${name} --help is not taken as a request for help`, !r.out.startsWith("NAME\n"));
    else ok(`${name} --help prints the page`, r.status === 0 && r.out === manualPage(name, 80), `${r.status} ${JSON.stringify(r.out.slice(0, 60))} ${r.err.slice(0, 80)}`);
}
{
    const r = await run(fresh(), "echo --help; ls --bogus; echo $?");
    ok("echo --help prints --help, and an unknown switch points to --help", r.out === "--help\n2\n" && r.err === "ls: unknown option --bogus\nTry 'ls --help' for the options.\n", JSON.stringify(r));
}

/* 5. The examples run. They run in the order of the pages, in one home folder, as a reader would try them. */
{
    const sh = fresh();
    for (const name of Object.keys(PAGES)) {
        if (!names.includes(name)) continue;
        for (const [command, , expect] of pageOf(name).examples || []) {
            if (expect === "skip" || expect === "browser") continue;
            sh.cwd = "/home/kali";
            const r = await run(sh, command);
            ok(`${name}: the example runs: ${command}`, expect === "any" ? typeof r.status === "number" : r.status === (expect === undefined ? 0 : expect) && !/command not found/.test(r.err), `status ${r.status} ${r.err.split("\n")[0]}`);
        }
    }
}

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
