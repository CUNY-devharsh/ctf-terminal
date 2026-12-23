/* Tests of the runner that serves the lab machines (docs/lab/runner.js), in a
   real browser. The runner must answer as the CTF Terminal answers: every case
   runs in both and the two results are compared. Then every operation runs once
   in both.

   Run: node tools/test/lab.test.mjs SITE_FOLDER
   Uses the Chrome installed on the computer. Set CHROME_PATH to choose one. */

import { chromium } from "playwright-core";
import { serve, launch } from "./serve.mjs";

const site = process.argv[2];
if (!site) { console.error("usage: node tools/test/lab.test.mjs SITE_FOLDER"); process.exit(2); }
const { base, close } = await serve(site);

let failed = 0, passed = 0;
function check(name, got, want) {
    const ok = want instanceof RegExp ? want.test(String(got)) : JSON.stringify(got) === JSON.stringify(want);
    if (ok) { passed++; return; }
    failed++;
    console.log(`FAIL ${name}\n   got:  ${JSON.stringify(got).slice(0, 700)}\n   want: ${want instanceof RegExp ? want : JSON.stringify(want).slice(0, 700)}`);
}

const browser = await launch(chromium);
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const problems = [];
page.on("pageerror", (e) => problems.push("pageerror: " + String(e).slice(0, 300)));
await page.goto(base);
await page.waitForFunction(() => window.ctf && window.ctf.ready, null, { timeout: 90000 });

/* Both sides, inside the page. Bytes travel as arrays of numbers. */
await page.evaluate(async () => {
    const { createRunner, workerGuard } = await import("./lab/runner.js");
    const { Stream, Sink } = await import("./app/shell.js");
    const { ChefEngine } = await import("./app/chef-engine.js");
    const runner = await createRunner();
    const enc = (s) => new TextEncoder().encode(s), dec = (b) => new TextDecoder().decode(b);
    const bytes = (v) => (v === null || v === undefined ? null : typeof v === "string" ? enc(v) : new Uint8Array(v));
    const HOME = "/home/kali";
    window.t = {
        runner, workerGuard, ChefEngine,
        /** The machine's side of a call: answer the runner's requests for files from `disk`. */
        async lab(name, argv, { stdin = null, tty = false, cols = 100, disk = {}, cwd = HOME } = {}) {
            const files = new Map();
            for (let round = 0; round < 5; round++) {
                const r = await runner.run({ name, argv, cwd, stdin: bytes(stdin), outTty: tty, errTty: tty, cols, files });
                if (!r.need) return { status: r.status, out: dec(r.out), err: dec(r.err), outBytes: [...r.out], write: r.write.map((w) => [w.path, [...w.data], w.append]), mkdir: [...new Set(r.mkdir)] };
                for (const path of r.need) files.set(path, Object.prototype.hasOwnProperty.call(disk, path) ? { data: bytes(disk[path]) } : { error: "ENOENT" });
            }
            return { status: -1, out: "", err: "too many rounds" };
        },
        /** The same call in the CTF Terminal. Files of `disk` are put in its file system first. */
        async ctf(argv, { stdin = null, tty = false, disk = {}, cwd = HOME } = {}) {
            const { sh, fs } = window.ctf;
            for (const [path, data] of Object.entries(disk)) { fs.mkdir(path.replace(/\/[^/]*$/, "") || "/", { parents: true }); fs.writeFile(path, bytes(data)); }
            const before = new Map(fs.snapshot().files.map(([path, data]) => [path, data]));
            const o = new Sink(tty), e = new Sink(tty), keep = sh.cwd;
            sh.cwd = cwd;
            let status;
            try { status = await sh.invoke(argv, { stdin: stdin === null ? new Stream(new Uint8Array(0), true) : new Stream(bytes(stdin)), out: o, err: e }); }
            finally { sh.cwd = keep; }
            const write = fs.snapshot().files.filter(([path, data]) => before.get(path) !== data).map(([path, data]) => [path, [...data], false]);
            return { status, out: dec(o.bytes()), err: dec(e.bytes()), outBytes: [...o.bytes()], write };
        },
        cols: () => window.ctf.host.cols(),
    };
});
const lab = (name, argv, options) => page.evaluate(([n, a, o]) => window.t.lab(n, a, o), [name, argv, options || {}]);
const ctf = (argv, options) => page.evaluate(([a, o]) => window.t.ctf(a, o), [argv, options || {}]);
const cols = await page.evaluate(() => window.t.cols());

/* ------------------------------------------------ the same answer in both */
/* [what, the words as typed in the machine, options]. The CTF Terminal runs
   the same words; a name it gives to an everyday command runs there as chef NAME. */
const same = async (what, words, options = {}, ctfWords = null) => {
    const a = await ctf(ctfWords || words, options), b = await lab(words[0], words.slice(1), { ...options, cols });
    check(`${what}: status`, b.status, a.status);
    check(`${what}: output`, b.outBytes, a.outBytes);
    check(`${what}: messages`, b.err, a.err);
    check(`${what}: files written`, b.write.map(([p, d]) => [p, d]), a.write.map(([p, d]) => [p, d]));
    return b;
};
{
    let r = await same("bytes in, text out", ["to-base64"], { stdin: "hello\n" });
    check("to-base64 of a line", r.out, "aGVsbG8K");
    r = await same("text given with -s", ["to-base64", "-s", "hello"]);
    check("to-base64 -s", r.out, "aGVsbG8=");
    await same("a text operation leaves the final newline alone", ["to-morse-code"], { stdin: "hello\n" });
    await same("--exact keeps it", ["to-morse-code", "--exact"], { stdin: "hello\n" });
    await same("CRLF at the end", ["to-upper-case"], { stdin: "hello\r\n" });
    await same("typed alone at the prompt", ["to-base64"], { stdin: null, tty: true });
    await same("on a screen", ["to-hex", "-s", "AB"], { tty: true });
    await same("options", ["to-hex", "--delimiter", "0x", "-s", "AB"]);
    await same("a wrong option", ["to-hex", "--nope", "-s", "AB"]);
    await same("an operation that refuses", ["from-base64", "--strict-mode", "-s", "!!!"]);
    await same("binary result", ["from-hex", "-s", "00ff80"]);
    await same("binary input", ["to-hex"], { stdin: [0, 255, 128, 10] });
    await same("hash", ["md5"], { stdin: "hello\n" });
    await same("magic to a pipe", ["magic"], { stdin: "aGVsbG8gd29ybGQ=\n" });
    await same("magic on a screen", ["magic"], { stdin: "aGVsbG8gd29ybGQ=\n", tty: true });
    await same("a result that is a table", ["frequency-distribution"], { stdin: "hello hello" });
    await same("JSON result", ["entropy"], { stdin: "hello" });
    await same("chef OPERATION", ["chef", "to-base64", "-s", "hi"]);
    await same("chef with a recipe", ["chef", "-r", "To_Base64('A-Za-z0-9+/=')|To_Hex('Space',0)", "-s", "hi"]);
    await same("chef with a JSON recipe", ["chef", "-r", '[{"op":"To Upper case","args":["All"]},{"op":"Reverse","args":["Character"]}]', "-s", "hello"]);
    await same("chef with an empty recipe", ["chef", "-r", "", "-s", "hi"]);
    await same("chef with an unknown name", ["chef", "rot"]);
    await same("chef -l", ["chef", "-l", "morse"]);
    await same("ops", ["ops"]);
    await same("ops WORDS", ["ops", "aes", "decrypt"]);
    await same("ops on a screen", ["ops", "base64"], { tty: true });
    await same("ops -c", ["ops", "-c", "hashing"]);
    await same("ops with no match", ["ops", "zzzznothing"]);
    await same("the help of an operation", ["xor", "--help"], { tty: true });
    await same("the name of an everyday command", ["sort"], { stdin: "b\na\nc\n" }, ["chef", "sort"]);
    await same("the name the CTF Terminal gives that operation", ["chef-sort"], { stdin: "b\na\nc\n" });

    /* files */
    const disk = { "/home/kali/notes.txt": "hello\n", "/home/kali/r.recipe": "To_Hex('Space',0)", "/home/kali/work/data.bin": [1, 2, 3] };
    await same("-i FILE", ["to-base64", "-i", "notes.txt"], { disk });
    await same("-i FILE by its full path", ["to-hex", "-i", "/home/kali/work/data.bin"], { disk });
    await same("-i FILE from another folder", ["to-hex", "-i", "../work/data.bin"], { disk, cwd: "/home/kali/work" });
    await same("-i with a file that is not there", ["to-base64", "-i", "nothing.txt"], { disk });
    await same("-f RECIPE FILE", ["chef", "-f", "r.recipe", "-s", "AB"], { disk });
    r = await same("-o FILE", ["to-hex", "-o", "out.hex", "-s", "AB"], { disk });
    check("-o gives the file to the machine", r.write.map(([p, d]) => [p, d.length]), [["/home/kali/out.hex", 5]]);
    r = await same("-i and -o together", ["to-base64", "-i", "notes.txt", "-o", "notes.b64"], { disk });
    check("the file from -i and -o", r.write.map(([p, d]) => [p, String.fromCharCode(...d)]), [["/home/kali/notes.b64", "aGVsbG8K"]]);

    /* archives: a zip made by one call is unpacked by the next */
    const zip = await lab("zip", ["--filename", "a.txt", "-s", "hello"]);
    check("zip gives bytes", zip.outBytes.slice(0, 2), [80, 75]);
    const zdisk = { "/home/kali/a.zip": zip.outBytes };
    await same("a result that is files, to a pipe", ["unzip"], { stdin: zip.outBytes }, ["chef", "unzip"]);
    await same("a result that is files, on a screen", ["unzip"], { stdin: zip.outBytes, tty: true }, ["chef", "unzip"]);
    r = await lab("unzip", ["-i", "a.zip", "-x", "unpacked"], { disk: zdisk });
    check("-x saves the files", [r.status, r.out, r.write.map(([p, d]) => [p, String.fromCharCode(...d)]), r.mkdir], [0, "  saved unpacked/a.txt\n", [["/home/kali/unpacked/a.txt", "hello"]], ["/home/kali/unpacked"]]);
    r = await lab("to-hex", ["-x", "d", "-s", "AB"]);
    check("-x on a result that is not files", [r.status, r.err], [1, "to-hex: this result is not a set of files, so -x has nothing to save. Use -o FILE.\n"]);
}

/* ---------------------------------------------------- only in the machines */
{
    let r = await lab("cyberchef", []);
    check("cyberchef alone explains itself", JSON.stringify([r.status, r.out]), /^\[0,"cyberchef runs the 506 operations of CyberChef 11\.7\.0 in this lab machine\./);
    check("the same with --help and as chef", [(await lab("cyberchef", ["--help"])).out, (await lab("chef", [])).out], [r.out, r.out]);
    check("cyberchef OPERATION", (await lab("cyberchef", ["to-base64", "-s", "hello"])).out, "aGVsbG8=");
    check("cyberchef ops", (await lab("cyberchef", ["ops", "morse"])).out, (await lab("ops", ["morse"])).out);
    r = await lab("cyberchef", ["man", "from-base64"]);
    check("cyberchef man OPERATION", [r.status, r.out.split("\n")[0]], [0, "From Base64"]);
    r = await lab("cyberchef", ["man", "qqqq"]);
    check("cyberchef man of something else", [r.status, r.err], [1, "cyberchef: no operation is called qqqq\nSearch with: cyberchef ops WORD. The manual pages of Linux are read with: man NAME\n"]);
    r = await lab("cyberchef", ["man", "ls"]);
    check("cyberchef man of a name that is close", [r.status, r.err], [1, "cyberchef: no operation is called ls\nDid you mean: ls47-decrypt, ls47-encrypt\n"]);
    check("cyberchef --version", (await lab("cyberchef", ["--version"])).out, "CyberChef 11.7.0, run by the CTF Terminal for this lab machine\n");
    const names = (await lab("cyberchef", ["--names"])).out.trim().split("\n");
    check("the names for the links", [names.length, names.includes("chef"), names.includes("ops"), names.includes("to-base64"), names.includes("sort"), names.includes("chef-sort"), names.every((n) => /^[a-z0-9][a-z0-9-]*$/.test(n))], [523, true, true, true, true, true, true]);

    /* recipe shows the last run of this page */
    await lab("to-base64", ["-s", "hello"]);
    r = await lab("recipe", []);
    check("recipe", JSON.stringify([r.status, r.out]), /^\[0,"As a command\\n  to-base64\\n\\nAs CyberChef saves it\\n  To_Base64\('A-Za-z0-9\+\/='\)\\n\\nRun a saved recipe with: chef -r 'RECIPE'\. Open this one on the CyberChef page, in a new browser tab:\\n  http:\/\/127\.0\.0\.1:\d+\/ctf-terminal\/cyberchef\/CyberChef_v11\.7\.0\.html#recipe=To_Base64\(/);
    check("recipe --command", (await lab("cyberchef", ["recipe", "--command"])).out, "to-base64\n");

    /* a picture: the bytes go to a pipe, a screen gets the note of the machines */
    r = await lab("generate-qr-code", ["-s", "hello"]);
    check("a picture to a pipe is the picture", r.outBytes.slice(0, 4), [137, 80, 78, 71]);
    r = await lab("generate-qr-code", ["-s", "hello"], { tty: true });
    check("a picture on a screen", r.out, /CyberChef draws this result as a picture or a table\. A terminal shows its text\. The CTF Terminal shows the drawing\./);
    check("and no word of a viewer", /viewer beside the terminal/.test(r.out), false);

    /* the network stays off */
    r = await lab("http-request", ["--url", base + "cyberchef/build.json"], { stdin: "" });
    check("http-request is refused", [r.status, r.out, r.err], [1, "", `http-request: this operation uses the network, and a lab machine has none. It works in the CTF Terminal: ${base}\n`]);
    r = await lab("dns-over-https", ["-s", "example.com"]);
    check("dns-over-https is refused", [r.status, /uses the network/.test(r.err)], [1, true]);
    r = await lab("chef", ["-r", "To_Base64('A-Za-z0-9+/=')|HTTP_request('GET','http://example.com','','Cross-Origin Resource Sharing',false)", "-s", "x"]);
    check("inside a recipe too", [r.status, /uses the network/.test(r.err)], [1, true]);
    r = await lab("chef", ["-r", '[{"op":"Fork","args":["\\\\n","\\\\n",false]},{"op":"DNS over HTTPS","args":["https://dns.google.com/resolve","A",false,false]}]', "-s", "a\nb"]);
    check("and behind Fork", [r.status, /uses the network/.test(r.err)], [1, true]);

    /* the worker itself: with the guard, CyberChef can load from this site and from nowhere else */
    const guard = await page.evaluate(async (site) => {
        const { workerGuard, ChefEngine } = window.t;
        const engine = new ChefEngine(new URL("cyberchef", site).href, { first: workerGuard(new URL(site).origin) });
        const get = async (url) => {
            try {
                const r = await engine.bake(new Uint8Array(0), [{ op: "HTTP request", args: ["GET", url, "", "Cross-Origin Resource Sharing", false] }]);
                return { error: r.error === null ? null : String(r.error), text: r.bytes ? new TextDecoder().decode(r.bytes).slice(0, 60) : "" };
            } catch (e) { return { thrown: String(e.message || e) }; }
        };
        const own = await get(new URL("cyberchef/build.json", site).href), other = await get("https://example.com/"), third = await get("http://127.0.0.1:9/x");
        engine.cancel();
        return { own, other, third };
    }, base);
    check("the worker reads a file of this site", /"version": ?"11\.7\.0"/.test(guard.own.text || ""), true);
    check("the worker refuses another site", JSON.stringify(guard.other), /A lab machine has no network/);
    check("and another port of this computer", JSON.stringify(guard.third), /A lab machine has no network/);

    /* stop */
    const slow = page.evaluate(() => window.t.lab("bcrypt", ["--rounds", "18", "-s", "x"]));
    await page.waitForTimeout(700);
    await page.evaluate(() => window.t.runner.stop());
    r = await slow;
    check("a call can be stopped", r.status, 130);
    check("and the next one works", (await lab("from-base64", ["-s", "aGVsbG8="])).out, "hello");

    /* a stop while CyberChef is still starting: the call ends at once, and CyberChef works afterwards */
    const early = await page.evaluate(async (site) => {
        const { ChefEngine } = window.t;
        const engine = new ChefEngine(new URL("cyberchef", site).href);
        const steps = [{ op: "To Base64", args: ["A-Za-z0-9+/="] }], t0 = performance.now();
        const first = engine.bake(new TextEncoder().encode("hi"), steps).then(() => "answered", (e) => e.name);
        await new Promise((resolve) => setTimeout(resolve, 30));       /* the worker has begun to load and is not ready yet */
        const loading = !!engine.worker && !engine.loaded;
        engine.cancel();
        const how = await Promise.race([first, new Promise((resolve) => setTimeout(() => resolve("still waiting after 20 s"), 20000))]);
        const next = await Promise.race([engine.bake(new TextEncoder().encode("hi"), steps).then((r) => new TextDecoder().decode(r.bytes), (e) => "failed: " + e.message), new Promise((resolve) => setTimeout(() => resolve("still waiting after 20 s"), 20000))]);
        engine.cancel();
        return { loading, how, next, quick: performance.now() - t0 < 20000 };
    }, base);
    check("a stop while CyberChef starts ends the call, and the next call works", early, { loading: true, how: "Aborted", next: "aGk=", quick: true });

    /* calls made at the same time run one after the other, each with its own files */
    const many = await page.evaluate(() => Promise.all([0, 1, 2, 3, 4, 5].map((n) => window.t.lab("to-base64", ["-i", "f.txt"], { disk: { "/home/kali/f.txt": "file " + n }, cwd: "/home/kali" }))));
    check("six calls at once", many.map((x) => atob(x.out)), [0, 1, 2, 3, 4, 5].map((n) => "file " + n));
}

/* ------------------------------------------- every operation, once in both */
{
    const t0 = Date.now();
    const rows = await page.evaluate(async () => {
        const { registry } = window.ctf;
        const sample = "Hello, World! 123\n";
        const rows = [];
        for (const op of registry.list) {
            if (op.name === "HTTP request" || op.name === "DNS over HTTPS") continue;
            const limit = (work) => Promise.race([work, new Promise((resolve) => setTimeout(() => resolve(null), 45000))]);
            const a = await limit(window.t.ctf(["chef", op.slug], { stdin: sample }));
            if (!a) { window.ctf.sh.interrupt(); window.ctf.engine.cancel(); rows.push({ slug: op.slug, skip: "slow in the CTF Terminal" }); await new Promise((r) => setTimeout(r, 300)); window.ctf.sh.interrupted = false; continue; }
            const b = await limit(window.t.lab(op.slug, [], { stdin: sample }));
            if (!b) { window.t.runner.stop(); rows.push({ slug: op.slug, bad: "slow in the runner only" }); continue; }
            const same = (x, y) => x.status === y.status && x.err === y.err && x.outBytes.length === y.outBytes.length && x.outBytes.every((v, i) => v === y.outBytes[i]);
            if (same(a, b)) { rows.push({ slug: op.slug, status: a.status }); continue; }
            /* An operation that answers differently each time (random numbers, the time) cannot be compared.
               One more try is not enough to see that: Numberwang picks one of a few sentences, and two picks can be the same. */
            let changing = false;
            for (let tries = 0; tries < 8 && !changing; tries++) {
                const again = await limit(window.t.ctf(["chef", op.slug], { stdin: sample }));
                if (again && !same(a, again)) changing = true;
            }
            if (changing && a.status === b.status) { rows.push({ slug: op.slug, status: a.status, changing: true }); continue; }
            rows.push({ slug: op.slug, bad: `status ${a.status} and ${b.status}; output ${JSON.stringify(a.out.slice(0, 80))} and ${JSON.stringify(b.out.slice(0, 80))}; messages ${JSON.stringify(a.err.slice(0, 120))} and ${JSON.stringify(b.err.slice(0, 120))}` });
        }
        return rows;
    });
    const bad = rows.filter((r) => r.bad), changing = rows.filter((r) => r.changing), skipped = rows.filter((r) => r.skip);
    console.log(`every operation once in both: ${rows.length} run in ${((Date.now() - t0) / 1000).toFixed(0)} s. ${rows.filter((r) => r.status === 0 && !r.changing).length} gave the same result, ${rows.filter((r) => r.status !== 0 && r.status !== undefined && !r.changing).length} refused the sample with the same message, ${changing.length} answer differently each time (${changing.map((r) => r.slug).join(", ")}), ${skipped.length} skipped (${skipped.map((r) => r.slug).join(", ")}).`);
    for (const r of bad) console.log(`   ${r.slug}: ${r.bad}`);
    check("no operation answers differently in the runner", bad.map((r) => r.slug), []);
    check("all operations but the two of the network were run", rows.length, 504);
}

check("no script errors on the page", problems, []);
console.log(`${passed} passed, ${failed} failed`);
await browser.close();
close();
process.exit(failed ? 1 : 0);
