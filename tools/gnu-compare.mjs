/* Makes tools/test/gnu-cases.json: runs command lines in this terminal's shell and
   in bash with the GNU tools of the computer, on the same files, and keeps what
   they print. A line on which the two agree becomes a test case. A line on which
   they differ is kept without a result, so that it still runs for the files it
   changes; it is printed here, to be looked at.

   Run it on a Linux system with GNU coreutils, grep, sed, findutils and gawk (awk
   in the lines means gawk here, whatever awk is on the system; set AWK=mawk to
   see where another awk differs):
     node tools/gnu-compare.mjs                 all groups of tools/test/gnu-lines/, and write the file
     node tools/gnu-compare.mjs 'ls -la' ...    compare the lines given, and write nothing
     node tools/gnu-compare.mjs --zsh 'print -l a b' ...    the same, with zsh as the other side

   The lines of the group zsh are about the shell itself (typeset, print, getopts,
   case, arithmetic ...), so the other side for them is zsh (zsh -f -c LINE), which
   is the shell this terminal follows. zsh has to be installed for that group.

   The lines of a group run in order and some change files, so each group starts
   from the same files. Results that depend on the clock or on the user that runs
   the tools are not kept as cases. */

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, rmSync, mkdtempSync, symlinkSync } from "node:fs";
import { VFS } from "../docs/app/vfs.js";
import { Shell, Stream, Sink } from "../docs/app/shell.js";
import { registerCore } from "../docs/app/cmds-core.js";
import { show, bin } from "../docs/app/bytes.js";

process.env.TZ = "UTC";
const HERE = new URL(".", import.meta.url).pathname;
const GROUPS = ["text1", "text2", "sed", "files", "more", "more2", "awk", "zsh"];
const FILES = {
    "f.txt": "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\ntwelve\n",
    "n.txt": "10\n9\n100\n1.5\n-3\n 7\nabc\n\n2\n",
    "csv.txt": "name,age,city\nbob,25,Paris\nalice,30,Rome\ncarol,25,Oslo\ndave,9,Paris\n",
    "sp.txt": "b 2 x\na 10 y\nc 9 z\na 2 w\n  d 1 q\n",
    "dup.txt": "a\na\nb\nB\nb\nc\nc\nc\na\n",
    "blank.txt": "one\n\n\ntwo\n\n\n\nthree\n",
    "tabs.txt": "a\tb\tc\n1\t2\t3\n",
    "noeol.txt": "first\nlast",
    "long.txt": "The quick brown fox jumps over the lazy dog and keeps running far away\nshort\n" + "x".repeat(100) + "\n",
    "ctl.txt": "bell\x07 esc\x1b del\x7f hi\xe9 tab\there\r\n",
    "sizes.txt": "1K\n20\n3M\n500\n2G\n1.5K\n",
    "ver.txt": "v1.10\nv1.9\nv1.2\nfile10\nfile2\nfile1\n",
    "mon.txt": "Mar\njan\nDEC\nfeb\nxyz\n",
    "pw.txt": "root:x:0:0:root:/root:/bin/bash\nkali:x:1000:1000:Kali,,,:/home/kali:/usr/bin/zsh\nwww-data:x:33:33:www-data:/var/www:/usr/sbin/nologin\n",
    "log.txt": "GET /index.html 200\nPOST /login 302\nGET /admin 403\nGET /flag.txt 404\nGET /index.html 200\nerror: disk full\nERROR: again\n",
    "pat.txt": "two\nten\n",
    "empty.txt": "",
    "sub/deep.txt": "deep one\nneedle here\n",
    "sub/other.log": "nothing\nneedle too\n",
    "bin.dat": "abc\x00def needle\x00\n",
};

const version = (tool) => { try { return execFileSync(tool, ["--version"], { encoding: "utf8" }).split("\n")[0]; } catch { return tool + ": not found"; } };

async function compare(lines, verbose, zsh = false) {
    const top = mkdtempSync("/tmp/gnucmp-"), real = top + "/home/kali";
    mkdirSync(top + "/bin");
    try { symlinkSync(execFileSync("bash", ["-c", "command -v " + (process.env.AWK || "gawk")], { encoding: "utf8" }).trim(), top + "/bin/awk"); } catch { /* no gawk: awk is what the system has */ }
    const fs = new VFS();
    fs.mkdir("/home/kali", { parents: true });
    fs.mkdir("/tmp", { parents: true });
    for (const [name, text] of Object.entries(FILES)) {
        const data = Uint8Array.from(text, (ch) => ch.charCodeAt(0));
        mkdirSync((real + "/" + name).replace(/\/[^/]*$/, ""), { recursive: true });
        writeFileSync(real + "/" + name, data);
        fs.mkdir(("/home/kali/" + name).replace(/\/[^/]*$/, ""), { parents: true });
        fs.writeFile("/home/kali/" + name, data);
    }
    const cases = [];
    let same = 0;
    for (const line of lines) {
        const sh = new Shell({ fs, host: {} });
        registerCore(sh);
        sh.cwd = "/home/kali";
        const o = new Sink(false), e = new Sink(false);
        let st;
        try { st = await sh.run(line, { stdin: new Stream(new Uint8Array(0), true), out: o, err: e }); } catch (x) { st = "threw " + x.message; }
        const mine = { out: bin(o.bytes()), err: show(e.bytes()), st };
        let theirs;
        try { theirs = { out: execFileSync(zsh ? "zsh" : "bash", zsh ? ["-f", "-c", line] : ["-c", line], { cwd: real, env: { PATH: top + "/bin:" + process.env.PATH, LC_ALL: "C", TZ: "UTC", HOME: real }, encoding: "latin1", stdio: ["ignore", "pipe", "pipe"], input: "" }), err: "", st: 0 }; }
        catch (x) { theirs = { out: x.stdout || "", err: x.stderr || "", st: x.status }; }
        const agree = mine.out === theirs.out && mine.st === theirs.st && !/-newer f\.txt/.test(line);
        if (agree) same++;
        cases.push(agree ? [line, mine.out, mine.st] : [line]);
        if (!agree || verbose) console.log(`${agree ? "same" : "DIFF"}  ${line}\n   here [${mine.st}] ${JSON.stringify(mine.out.slice(0, 300))}${mine.err ? "  err: " + JSON.stringify(mine.err.slice(0, 160)) : ""}\n   GNU  [${theirs.st}] ${JSON.stringify(theirs.out.slice(0, 300))}${theirs.err ? "  err: " + JSON.stringify(theirs.err.slice(0, 160)) : ""}`);
    }
    rmSync(top, { recursive: true, force: true });
    return { cases, same };
}

const withZsh = process.argv[2] === "--zsh";
const given = process.argv.slice(withZsh ? 3 : 2);
if (given.length) {
    const { same } = await compare(given, true, withZsh);
    console.log(`\n${same} of ${given.length} the same`);
} else {
    const tools = ["ls", "grep", "sed", "find", "xargs", "gawk", "zsh"].map(version);
    const all = { note: `Command lines and what they print. Every result here is also what bash with the GNU tools printed for the same files when this file was made; for the group zsh it is what zsh printed. The tools: ${tools.join("; ")}. Made by tools/gnu-compare.mjs from the lines in tools/test/gnu-lines/.`, files: FILES, groups: [] };
    for (const name of GROUPS) {
        const lines = readFileSync(`${HERE}test/gnu-lines/${name}.txt`, "utf8").split("\n").filter((line) => line.trim() && !line.startsWith("#"));
        const { cases, same } = await compare(lines, false, name === "zsh");
        all.groups.push({ name, cases });
        console.log(`== ${name}: ${same} of ${lines.length} lines agree with ${name === "zsh" ? "zsh" : "the GNU tools"}\n`);
    }
    writeFileSync(`${HERE}test/gnu-cases.json`, JSON.stringify(all, null, 0).replace(/\],\[/g, "],\n[") + "\n");
    console.log(`wrote tools/test/gnu-cases.json with ${all.groups.reduce((n, g) => n + g.cases.filter((c) => c.length > 1).length, 0)} cases`);
}
