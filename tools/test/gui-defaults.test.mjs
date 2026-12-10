/* Checks the options of every operation against the CyberChef page itself.

   The CyberChef page builds each operation with the options it starts with.
   This test asks the page for those values and compares them with the values
   the terminal uses when you give no options. Same values, same results.

   Run: node tools/test/gui-defaults.test.mjs SITE_FOLDER */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { serve, launch } from "./serve.mjs";

const site = process.argv[2];
if (!site) { console.error("usage: node tools/test/gui-defaults.test.mjs SITE_FOLDER"); process.exit(2); }
const build = JSON.parse(await readFile(join(site, "cyberchef", "build.json"), "utf8"));
const { base, close } = await serve(site);
const browser = await launch(chromium);
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });

const terminal = await context.newPage();
await terminal.goto(base);
await terminal.waitForFunction(() => window.ctf && window.ctf.ready, null, { timeout: 90000 });
const mine = await terminal.evaluate(async () => {
    const { parseArgs } = await import("./app/chef-ops.js");
    const out = {};
    for (const op of window.ctf.registry.list) out[op.name] = { args: parseArgs(op, []).values, types: op.args.map((arg) => arg.type) };
    return out;
});

const gui = await context.newPage();
await gui.goto(`${base}cyberchef/${build.html}`);
await gui.waitForFunction(() => window.app && window.app.appLoaded && window.app.workerLoaded, null, { timeout: 120000 });
const theirs = await gui.evaluate((names) => {
    const app = window.app;
    app.autoBake_ = false;                       /* only the option values are wanted, nothing is baked */
    const out = {};
    for (const name of names) {
        try { app.setRecipeConfig([{ op: name, args: [] }]); out[name] = app.getRecipeConfig()[0].args.map((value) => (typeof value === "number" && Number.isNaN(value) ? "NaN" : value)); }
        catch (e) { out[name] = "error: " + String(e && e.message ? e.message : e); }
    }
    return out;
}, Object.keys(mine));

/* The page keeps every value as text in a form field. These differences are the same value written another way. */
const same = (a, b, type) => {
    if (JSON.stringify(a) === JSON.stringify(b)) return true;
    if (type === "label") return true;                                              /* a label has no value */
    if (typeof a === "number" && typeof b === "number") return a === b;
    if (typeof a === "number" || typeof b === "number") return String(a) === String(b);
    if (typeof a === "string" && typeof b === "string") return a.replace(/\r\n/g, "\n") === b.replace(/\r\n/g, "\n");
    return false;
};
/* Two operations where the CyberChef 11.7.0 page shows a broken value of its own, and the terminal uses the value that was meant. */
const KNOWN = {
    "Automated Validation Test Op": { 4: "the page shows [object Object] for a value that is an object" },
    "Rison Decode": { 0: "the page shows undefined, because the choices of this option are plain words" },
};
let different = 0, compared = 0, known = 0;
for (const [name, info] of Object.entries(mine)) {
    const page = theirs[name];
    if (!Array.isArray(page)) { different++; console.log(`DIFFERENT ${name}: the CyberChef page gave ${page}`); continue; }
    if (page.length !== info.args.length) { different++; console.log(`DIFFERENT ${name}: ${info.args.length} options here, ${page.length} on the CyberChef page`); continue; }
    info.args.forEach((value, n) => {
        compared++;
        if (!same(value, page[n], info.types[n]) && KNOWN[name] && KNOWN[name][n]) { known++; console.log(`known: ${name}, option ${n + 1}: ${KNOWN[name][n]}. Here ${JSON.stringify(value)}, page ${JSON.stringify(page[n])}`); return; }
        if (!same(value, page[n], info.types[n])) { different++; console.log(`DIFFERENT ${name}, option ${n + 1} (${info.types[n]}): here ${JSON.stringify(value)}, CyberChef page ${JSON.stringify(page[n])}`); }
    });
}
console.log(`${Object.keys(mine).length} operations, ${compared} options compared with the CyberChef ${build.version} page: ${compared - different - known} the same, ${known} known page faults, ${different} different`);
await browser.close();
close();
process.exit(different ? 1 : 0);
