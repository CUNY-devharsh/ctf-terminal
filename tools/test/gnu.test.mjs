/* The everyday commands against the GNU tools.
   tools/test/gnu-cases.json holds command lines and what they print. Each result
   in it was also printed by bash with the GNU tools for the same files when the
   file was made, so a pass here means: the same output as on a Linux system.
   A line without a result only runs, because later lines need the files it changes.
   Run: node tools/test/gnu.test.mjs */

import { readFileSync } from "node:fs";
import { VFS } from "../../docs/app/vfs.js";
import { Shell, Stream, Sink } from "../../docs/app/shell.js";
import { registerCore } from "../../docs/app/cmds-core.js";
import { bin } from "../../docs/app/bytes.js";

process.env.TZ = "UTC";
const data = JSON.parse(readFileSync(new URL("./gnu-cases.json", import.meta.url), "utf8"));
let passed = 0, failed = 0;
for (const group of data.groups) {
    /* Each group starts from the same files. The lines of a group run in order, and some of them change files. */
    const fs = new VFS();
    fs.mkdir("/home/kali", { parents: true });
    fs.mkdir("/tmp", { parents: true });
    for (const [name, text] of Object.entries(data.files)) {
        fs.mkdir(("/home/kali/" + name).replace(/\/[^/]*$/, ""), { parents: true });
        fs.writeFile("/home/kali/" + name, Uint8Array.from(text, (ch) => ch.charCodeAt(0)));
    }
    for (const [line, want, wantStatus] of group.cases) {
        const sh = new Shell({ fs, host: {} });
        registerCore(sh);
        sh.cwd = "/home/kali";
        const out = new Sink(false), err = new Sink(false);
        let status;
        try { status = await sh.run(line, { stdin: new Stream(new Uint8Array(0), true), out, err }); } catch (e) { status = "threw " + e.message; }
        if (want === undefined) continue;   /* a line that only runs, for the files it changes */
        const got = bin(out.bytes());
        if (got === want && status === wantStatus) { passed++; continue; }
        failed++;
        console.log(`FAIL (${group.name}) ${line}\n   got:  [${status}] ${JSON.stringify(got)}\n   want: [${wantStatus}] ${JSON.stringify(want)}`);
    }
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
