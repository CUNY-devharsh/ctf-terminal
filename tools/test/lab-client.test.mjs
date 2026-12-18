/* Tests of the cyberchef command of the lab machines (docs/lab/cyberchef, in
   Perl) together with the page side (docs/lab/bridge.js and runner.js).

   The real command runs on this computer, and a folder of this computer stands
   for the folder that a lab machine shares with its page. The page side runs in
   Chrome and reaches the folder through this test.

   Run: node tools/test/lab-client.test.mjs SITE_FOLDER
   Needs perl and the script program (util-linux), as every Linux has them. */

import { mkdtemp, mkdir, readFile, writeFile, readdir, rm, symlink, chmod, copyFile, readlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chromium } from "playwright-core";
import { serve, launch } from "./serve.mjs";

const site = process.argv[2];
if (!site) { console.error("usage: node tools/test/lab-client.test.mjs SITE_FOLDER"); process.exit(2); }
const { base, close } = await serve(site);

let failed = 0, passed = 0;
function check(name, got, want) {
    const ok = want instanceof RegExp ? want.test(String(got)) : JSON.stringify(got) === JSON.stringify(want);
    if (ok) { passed++; return; }
    failed++;
    console.log(`FAIL ${name}\n   got:  ${JSON.stringify(got).slice(0, 700)}\n   want: ${want instanceof RegExp ? want : JSON.stringify(want).slice(0, 700)}`);
}

/* The machine: a root folder with the command, the names and a home. */
const root = await mkdtemp(join(tmpdir(), "lab-client-"));
const home = join(root, "home/kali"), labs = join(home, "labs"), dir = join(labs, ".cyberchef"), bin = join(root, "usr/local/bin"), links = join(root, "usr/local/games");
await mkdir(labs, { recursive: true });
await mkdir(bin, { recursive: true });
await mkdir(join(root, "usr/local/share/cyberchef"), { recursive: true });
await mkdir(join(root, "etc"), { recursive: true });
const program = join(bin, "cyberchef");
await copyFile(join(site, "lab/cyberchef"), program);
await chmod(program, 0o755);

const browser = await launch(chromium);
const page = await (await browser.newContext()).newPage();
const problems = [];
page.on("pageerror", (e) => problems.push("pageerror: " + String(e).slice(0, 300)));
await page.exposeFunction("folderList", async () => { try { return await readdir(dir); } catch { return null; } });
await page.exposeFunction("folderRead", async (name) => { try { return (await readFile(join(dir, name))).toString("base64"); } catch { return null; } });
await page.exposeFunction("folderWrite", async (name, data) => { await writeFile(join(dir, name), Buffer.from(data, "base64")); });
await page.exposeFunction("folderRemove", async (name) => { await rm(join(dir, name), { force: true }); });
await page.goto(base);
/* `tidy`: the page removes the files of a call, as with the 64-bit machines. Without it the command does, as in the 32-bit machine. */
const startBridge = (tidy = true) => page.evaluate(async (tidy) => {
    const { startBridge } = await import("./lab/bridge.js");
    const from = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    const to = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };
    const link = {
        list: () => window.folderList(),
        read: async (name) => { const data = await window.folderRead(name); return data === null ? null : from(data); },
        write: (name, bytes) => window.folderWrite(name, to(bytes)),
    };
    if (tidy) link.remove = (name) => window.folderRemove(name);
    if (window.bridge) window.bridge.stop();
    window.bridge = startBridge(link);
}, tidy);

/** Run a shell line in the machine. Gives { status, out, err } with the output as a Buffer and as text. */
const env = { ...process.env, HOME: home, CYBERCHEF_ROOT: root, PATH: `${bin}:${process.env.PATH}:${links}`, CYBERCHEF_WAIT: "20" };
const sh = (line, { stdin = null, cwd = home, extra = {}, signalAfter = 0 } = {}) => new Promise((resolve) => {
    const child = spawn("bash", ["-c", line], { cwd, env: { ...env, ...extra }, stdio: [stdin === null ? "ignore" : "pipe", "pipe", "pipe"] });
    const out = [], err = [];
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => err.push(d));
    if (stdin !== null) { child.stdin.on("error", () => {}); child.stdin.end(stdin); }
    if (signalAfter) setTimeout(() => { try { process.kill(-child.pid, "SIGINT"); } catch { child.kill("SIGINT"); } }, signalAfter);
    child.on("close", (status, signal) => resolve({ status: status === null ? signal : status, bytes: Buffer.concat(out), out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }));
});
/** What is in the folder of the calls, once the page has had a moment to clear up. */
const left = async () => {
    let names = [];
    for (let n = 0; n < 40; n++) { names = (await readdir(dir)).sort(); if (!names.some((name) => /^\d+-\d+-\d+\./.test(name))) break; await new Promise((resolve) => setTimeout(resolve, 50)); }
    return names;
};

/* ------------------------------------------------------- before the set up */
{
    const r = await sh("cyberchef to-base64 -s hi");
    check("before the machine is set up", [r.status, r.out, r.err], [1, "", `cyberchef: this machine is not ready for cyberchef yet: there is no folder ${dir}.\nThe machine makes it while it starts. Try again in a moment.\n`]);
}

/* ------------------------------------------------------------------ set up */
await startBridge();
{
    /* the page gives the names; here they come from the runner the same way */
    const names = await page.evaluate(async () => (await window.bridge.runner()).names);
    await writeFile(join(root, "usr/local/share/cyberchef/names"), names.join("\n") + "\n");
    let r = await sh(`cyberchef --setup ${labs} v1`);
    check("set up", [r.status, r.out, r.err], [0, "", ""]);
    check("the folder for the calls", [(await readFile(join(root, "etc/cyberchef.dir"), "utf8")), (await readdir(labs))], [dir + "\ndirect\n", [".cyberchef"]]);
    const made = await readdir(links);
    check("a link for an operation", [made.includes("to-base64"), await readlink(join(links, "to-base64"))], [true, program]);
    check("links for chef, ops and recipe", ["chef", "ops", "recipe"].map((n) => made.includes(n)), [true, true, true]);
    check("no link where Linux has a program of that name", ["sort", "head", "tail", "gzip", "tar", "sleep", "strings"].filter((n) => made.includes(n)), []);
    check("but the CTF Terminal's name for it has one", made.includes("chef-sort"), true);
    check("most names have a link", made.length > 480 && made.length < names.length, true);
    check("the version is kept", await readFile(join(root, "usr/local/share/cyberchef/version"), "utf8"), "v1\n");
    /* again with fewer names: the links of the names that are gone go too */
    await symlink("/somewhere/else", join(links, "not-ours"));
    await writeFile(join(root, "usr/local/share/cyberchef/names"), "chef\nto-base64\n../evil\n");
    r = await sh(`cyberchef --setup ${labs} v2`);
    check("set up again with fewer names", [r.status, (await readdir(links)).sort()], [0, ["chef", "not-ours", "to-base64"]]);
    /* a new copy of the program and the names, as the page of the 32-bit machine sends them */
    const a = join(labs, ".cyberchef-new-1"), b = join(labs, ".cyberchef-names-1");
    await copyFile(join(site, "lab/cyberchef"), a);
    await writeFile(b, names.join("\n") + "\n");
    r = await sh(`perl ${a} --install ${a} ${b} ${labs} v3`);
    check("install", [r.status, r.err, (await readdir(labs)).sort(), await readFile(join(root, "usr/local/share/cyberchef/version"), "utf8")], [0, "", [".cyberchef"], "v3\n"]);
    check("the links are back", (await readdir(links)).length > 480, true);
    /* the links of a version are made once: the start of a machine finds them made and is quick */
    await rm(join(links, "to-hex"));
    r = await sh(`cyberchef --setup ${labs} v3`);
    check("set up with the same version leaves the links alone", [r.status, (await readdir(links)).includes("to-hex")], [0, false]);
    r = await sh(`cyberchef --setup ${labs} v4`);
    check("a new version makes them again", [r.status, (await readdir(links)).includes("to-hex")], [0, true]);
    r = await sh("to-base64 --install x y z w", { stdin: "" });
    check("an operation name never installs", [r.status, r.out], [2, ""]);
}

/* ------------------------------------------------------------------- calls */
{
    let r = await sh("echo hello | cyberchef to-base64");
    check("a pipe", [r.status, r.out, r.err], [0, "aGVsbG8K", ""]);
    r = await sh("to-base64 -s hello");
    check("an operation by its own name", [r.status, r.out, r.err], [0, "aGVsbG8=", ""]);
    r = await sh("echo hello | to-base64 | from-base64 | to-hex | from-hex | md5");
    check("a pipe of five operations", [r.status, r.out], [0, "b1946ac92492d2347c6235b4d2611184"]);
    r = await sh("echo aGVsbG8K | from-base64 | tr a-z A-Z | rev");
    check("mixed with Linux programs", r.out, "OLLEH\n");
    r = await sh("echo hello | sort; echo hello | cyberchef sort | chef-sort");
    check("the Linux program of the same name wins, and cyberchef NAME is the operation", [r.status, r.out], [0, "hello\nhello\n"]);
    check("nothing is left in the folder", await left(), []);

    /* every byte, both ways */
    const all = Buffer.from(Array.from({ length: 256 }, (_, n) => n));
    r = await sh("cyberchef to-hex --delimiter None | cyberchef from-hex", { stdin: all });
    check("all 256 bytes there and back", r.bytes.equals(all), true);
    const big = Buffer.alloc(3 * 1024 * 1024);
    for (let i = 0; i < big.length; i++) big[i] = (i * 31 + (i >> 8)) & 255;
    r = await sh("cyberchef md5", { stdin: big });
    check("three megabytes", r.out, createHash("md5").update(big).digest("hex"));
    r = await sh("cyberchef to-base64 | cyberchef from-base64 | md5sum | cut -c1-32", { stdin: big });
    check("three megabytes there and back", r.out.trim(), createHash("md5").update(big).digest("hex"));
    r = await sh("cyberchef to-hex < /dev/null; echo \"[$?]\"");
    check("empty input", r.out, "[0]\n");

    /* exit status and messages */
    r = await sh("cyberchef nothing-like-this -s x");
    check("unknown operation", [r.status, r.out, r.err], [127, "", "chef: no operation is called nothing-like-this\nSearch with: ops WORD\n"]);
    r = await sh("to-hex --nope -s x");
    check("wrong option", [r.status, r.out], [2, ""]);
    r = await sh("aes-decrypt -s x ; echo \"[$?]\"");
    check("an operation that refuses", [r.out, /^aes-decrypt: /.test(r.err)], ["[1]\n", true]);
    r = await sh("http-request -s x < /dev/null");
    check("the network is off", [r.status, /^http-request: this operation uses the network, and a lab machine has none\./.test(r.err)], [1, true]);
    r = await sh("cyberchef");
    check("cyberchef alone", [r.status, r.out.split("\n")[0]], [0, "cyberchef runs the 506 operations of CyberChef 11.7.0 in this lab machine."]);
    r = await sh("ops morse | head -3");
    check("ops through head", [r.status, r.out.split("\n").length], [0, 3]);

    /* files */
    await writeFile(join(home, "notes.txt"), "hello\n");
    await mkdir(join(home, "work"), { recursive: true });
    r = await sh("to-base64 -i notes.txt");
    check("-i FILE", [r.status, r.out], [0, "aGVsbG8K"]);
    r = await sh("to-base64 -i ../notes.txt", { cwd: join(home, "work") });
    check("-i FILE from another folder", [r.status, r.out], [0, "aGVsbG8K"]);
    r = await sh("to-base64 -i nothing.txt");
    check("-i with no such file", [r.status, r.out, r.err], [1, "", `to-base64: ${home}/nothing.txt: No such file or directory\n`]);
    r = await sh("to-base64 -i work");
    check("-i with a folder", [r.status, r.err], [1, `to-base64: ${home}/work: Is a directory\n`]);
    await writeFile(join(home, "secret.txt"), "x");
    await chmod(join(home, "secret.txt"), 0);
    r = await sh("to-base64 -i secret.txt");
    check("-i with a file that may not be read", process.getuid() === 0 ? "root reads everything" : [r.status, r.err], process.getuid() === 0 ? "root reads everything" : [1, `to-base64: ${home}/secret.txt: Permission denied\n`]);
    r = await sh("to-hex -o out.hex -s AB && cat out.hex");
    check("-o FILE", [r.status, r.out], [0, "41 42"]);
    r = await sh("to-hex -o no/such/folder/out.hex -s AB");
    check("-o in a folder that is not there", [r.status, r.out, r.err], [1, "", `to-hex: ${home}/no/such/folder/out.hex: No such file or directory\n`]);
    r = await sh("cyberchef zip --filename a.txt -s hello > a.zip && cyberchef unzip -i a.zip -x unpacked/deep && cat unpacked/deep/a.txt");
    check("-x FOLDER", [r.status, r.out], [0, "  saved unpacked/deep/a.txt\nhello"]);
    r = await sh("cyberchef generate-qr-code -s hello > qr.png && head -c 4 qr.png | od -An -c | tr -s ' '");
    check("a picture into a file", r.out.trim(), "211 P N G");
    r = await sh("echo \"To_Hex('Space',0)\" > r.recipe && cyberchef -f r.recipe -s AB");
    check("-f RECIPE FILE", [r.status, r.out], [0, "41 42"]);
    check("nothing is left in the folder after the file calls", await left(), []);

    /* the input of the shell */
    r = await sh("printf 'a\\nb\\nc\\n' | while read x; do to-hex -s \"$x\"; echo; done");
    check("a loop keeps its lines when the operation has -s", r.out, "61\n62\n63\n");
    r = await sh("printf 'a-sb' | find-replace --find -s --replace X");
    check("but the input is read when the operation wants it after all", [r.status, r.out, r.err], [0, "aXb", ""]);

    /* a screen */
    r = await sh("script -qfec 'to-base64' /dev/null < /dev/null | tr -d '\\r'");
    check("typed alone on a screen", r.out, /There was no input\. Give some with -s 'TEXT', with -i FILE or < FILE, or through a pipe\./);
    r = await sh("script -qfec \"stty cols 60; magic -s aGVsbG8gd29ybGQ=\" /dev/null < /dev/null | tr -d '\\r'");
    check("magic on a screen is a table", r.out, /#  Recipe +Result/);
    r = await sh("magic -s aGVsbG8gd29ybGQ= | head -1");
    check("magic in a pipe is lines", r.out, "from-base64\thello world\n");

    /* many at once */
    r = await sh("for n in 1 2 3 4 5 6 7 8; do (echo \"$(to-base64 -s \"call $n\" | from-base64)\") & done; wait");
    check("eight calls at once", r.out.trim().split("\n").sort(), [1, 2, 3, 4, 5, 6, 7, 8].map((n) => "call " + n));
    check("nothing is left in the folder after them", await left(), []);
}

/* ------------------------------------------------------------- stop, sweep */
{
    const t0 = Date.now();
    let r = await sh("exec cyberchef bcrypt --rounds 18 -s x", { signalAfter: 1500 });
    check("Ctrl-C stops the command", [r.status, r.out, Date.now() - t0 < 6000], [130, "", true]);
    const t1 = Date.now();
    r = await sh("to-base64 -s after");
    check("the next call works, and does not wait for the stopped one", [r.status, r.out, Date.now() - t1 < 5000], [0, "YWZ0ZXI=", true]);
    check("what the stopped one left is cleared", await left(), []);
    await writeFile(join(dir, "999999999-1-1.go"), "");
    await writeFile(join(dir, "other-file"), "");
    await sh("to-base64 -s x");
    check("files of a program that is gone are cleared, other files are not", await left(), ["other-file"]);
    await rm(join(dir, "other-file"));
}

/* ----------------------------- a page that cannot remove files (32-bit machine) */
{
    await startBridge(false);
    let r = await sh("echo hello | to-base64 | from-base64");
    check("the command clears up itself", [r.status, r.out, (await readdir(dir))], [0, "hello\n", []]);
    r = await sh("to-base64 -i notes.txt -o again.b64 && cat again.b64");
    check("with files too", [r.status, r.out, (await readdir(dir))], [0, "aGVsbG8K", []]);
    r = await sh("exec cyberchef bcrypt --rounds 18 -s x", { signalAfter: 1200 });
    check("a stopped call leaves its files there", [r.status, (await readdir(dir)).some((name) => name.endsWith(".stop"))], [130, true]);
    r = await sh("to-base64 -s x");
    check("and the next call clears them", [r.out, (await readdir(dir))], ["eA==", []]);
    await startBridge(true);
}

/* ------------------------------------------------------ a page that is gone */
{
    await page.evaluate(() => window.bridge.stop());
    const t0 = Date.now();
    const r = await sh("echo hi | cyberchef to-base64", { extra: { CYBERCHEF_WAIT: "2" } });
    check("no page", [r.status, r.out, r.err], [1, "", "cyberchef: the page of this lab machine did not answer.\nThe page runs CyberChef for this command. Save your work, load the page again and start the machine.\n"]);
    check("it gives up after the wait", Date.now() - t0 < 6000, true);
    check("and leaves nothing", await left(), []);
    await startBridge();
    check("a page that is back answers", (await sh("to-base64 -s back")).out, "YmFjaw==");
}

check("no script errors on the page", problems, []);
console.log(`${passed} passed, ${failed} failed`);
await browser.close();
close();
await rm(root, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
