/* Tests of the command layer over CyberChef's list of operations.
   Run: node tools/test/chef-ops.test.mjs PATH/OperationConfig.json PATH/Categories.json */

import { readFileSync } from "node:fs";
import { buildRegistry, parseArgs, findOp, manPage, recipeToCommand, recipeToChef, parseRecipe, stepToCommand } from "../../docs/app/chef-ops.js";
import { htmlToText } from "../../docs/app/html-text.js";
import { VFS } from "../../docs/app/vfs.js";
import { Shell } from "../../docs/app/shell.js";
import { registerCore } from "../../docs/app/cmds-core.js";
import { registerChef } from "../../docs/app/cmds-chef.js";

const config = JSON.parse(readFileSync(process.argv[2], "utf8"));
const categories = JSON.parse(readFileSync(process.argv[3], "utf8"));
const registry = buildRegistry(config, categories);

let failed = 0, passed = 0;
function check(name, got, want) {
    const a = JSON.stringify(got), b = JSON.stringify(want);
    if (a === b) { passed++; return; }
    failed++;
    console.log(`FAIL ${name}\n   got:  ${a}\n   want: ${b}`);
}

check("every operation has a command", registry.list.length, Object.keys(config).length);
check("command names are unique", new Set(registry.list.map((op) => op.slug)).size, registry.list.length);
check("command names are plain", registry.list.every((op) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(op.slug)), true);
check("every operation has a category", registry.list.filter((op) => !op.categories.length).map((op) => op.name), []);

/* every operation: defaults parse, the help prints, flags are unique */
for (const op of registry.list) {
    const parsed = parseArgs(op, []);
    if (parsed.errors.length || parsed.values.length !== op.args.length || parsed.values.some((v) => v === undefined)) check(`defaults of ${op.name}`, parsed, "no errors");
    const page = manPage(op, 80);
    const options = page.slice(page.indexOf("\nUSAGE"));
    if (!page.includes(op.slug) || /\bundefined\b|\[object|NaN/.test(options)) check(`help of ${op.name}`, options.split("\n").filter((line) => /undefined|\[object|NaN/.test(line)), "a clean page");
    if (new Set(op.args.map((arg) => arg.flag)).size !== op.args.length) check(`flags of ${op.name}`, op.args.map((arg) => arg.flag), "unique");
    const round = parseArgs(op, stepToCommand(registry, { op: op.name, args: parsed.values }).split(" ").slice(1));
    if (JSON.stringify(round.values) !== JSON.stringify(parsed.values)) check(`default round trip of ${op.name}`, round.values, parsed.values);
}

const op = (name) => registry.byName.get(name);
check("slug", op("From Base64").slug, "from-base64");
check("slug 2", op("XOR Brute Force").slug, "xor-brute-force");
check("find by words", findOp(registry, "From Base64").op.name, "From Base64");
check("find by part", findOp(registry, "frombase64").op.name, "From Base64");
check("find many", findOp(registry, "base64").op, null);

let p = parseArgs(op("ROT13"), ["5"]);
check("positional number", p.values[3], 5);
p = parseArgs(op("ROT13"), ["--amount", "7", "--no-rotate-numbers", "--rotate-lower-case-chars=false"]);
check("named number and booleans", [p.values[0], p.values[3], p.errors], [false, 7, []]);
p = parseArgs(op("XOR"), ["utf8:secret"]);
check("toggle with a kind", p.values[0], { option: "UTF8", string: "secret" });
p = parseArgs(op("XOR"), ["--key", "deadbeef", "--scheme", "input diff"]);
check("toggle default and option", [p.values[0], p.values[1]], [{ option: "Hex", string: "deadbeef" }, "Input differential"]);
p = parseArgs(op("XOR"), ["--key", "x:1"]);
check("short prefix is not a kind", p.values[0], { option: "Hex", string: "x:1" });
p = parseArgs(op("From Base64"), ["--alphabet", "url safe"]);
check("preset by name", p.values[0], "A-Za-z0-9-_");
p = parseArgs(op("From Base64"), ["--alphabet", "ZYX"]);
check("preset free text", p.values[0], "ZYX");
p = parseArgs(op("AES Decrypt"), ["--key", "utf8:0123456789abcdef", "--iv", "utf8:0123456789abcdef", "--mode", "ecb", "--input", "raw", "--output", "hex"]);
check("aes options", [p.errors, p.values[3], p.values[4], p.values[5]], [[], "ECB", "Raw", "Hex"]);
p = parseArgs(op("SHA2"), ["--size", "256"]);
check("selector", p.values[0], "256");
p = parseArgs(op("ROT13"), ["--nope"]);
check("unknown option", p.errors.length, 1);
p = parseArgs(op("ROT13"), ["--amount", "abc"]);
check("bad number", p.errors.length, 1);
p = parseArgs(op("From Hex"), ["-s", "68 65", "-o", "out.bin"]);
check("input and output", [p.inText, p.outFile, p.errors], ["68 65", "out.bin", []]);
p = parseArgs(op("Regular expression"), ["--built-in-regexes", "ipv4"]);
check("preset fills another option", [p.errors, /\\d/.test(p.values[1])], [[], true]);
p = parseArgs(op("Find / Replace"), ["simple:a", "b"]);
check("find replace", [p.values[0], p.values[1]], [{ option: "Simple string", string: "a" }, "b"]);

const steps = [{ op: "From Base64", args: ["A-Za-z0-9+/=", true, false] }, { op: "XOR", args: [{ option: "UTF8", string: "it's" }, "Standard", false] }];
check("recipe as a command", recipeToCommand(registry, steps), "from-base64 | xor --key 'utf8:it'\\''s'");
check("recipe round trip", parseRecipe(recipeToChef(steps)).map((s) => ({ op: s.op, args: s.args })), steps);
check("recipe from CyberChef", parseRecipe("From_Base64('A-Za-z0-9+/=',true,false)\nROT13(true,true,false,13)"), [{ op: "From Base64", args: ["A-Za-z0-9+/=", true, false], disabled: false }, { op: "ROT13", args: [true, true, false, 13], disabled: false }]);
check("recipe json", parseRecipe('[{"op":"MD5","args":[]}]'), [{ op: "MD5", args: [], disabled: false }]);
check("recipe with object", parseRecipe("XOR({'option':'Hex','string':'41'},'Standard',false/disabled)")[0], { op: "XOR", args: [{ option: "Hex", string: "41" }, "Standard", false], disabled: true });
check("html to text", htmlToText("<b>Bold</b> and<br>line &amp; <code>x</code><ul><li>one</li><li>two</li></ul>"), "Bold and\nline & x\n\n- one\n- two");
check("html table", htmlToText("<table><tr><th>A</th><th>B</th></tr><tr><td>long cell</td><td>2</td></tr></table>"), "A          B\nlong cell  2");

/* the operations the Unix-style commands rely on must exist */
for (const name of ["MD5", "SHA1", "SHA2", "Detect File Type", "Gunzip", "Gzip", "Bzip2 Decompress", "Unzip", "Untar", "Extract EXIF", "Scan for Embedded Files", "Extract Files", "Analyse hash", "Magic", "To Base64", "From Hex", "To Hex", "URL Decode", "URL Encode", "ROT13", "ROT13 Brute Force"]) {
    check(`operation ${name} exists`, registry.byName.has(name), true);
}

/* registering on a shell: which operations give way to an everyday command */
const fs = new VFS();
fs.mkdir("/home/kali", { parents: true });
const sh = new Shell({ fs });
registerCore(sh);
const before = new Set(sh.commands.keys());
registerChef(sh, registry, { bake: async () => { throw new Error("no engine in this test"); } }, {});
const hidden = registry.list.filter((o) => before.has(o.slug)).map((o) => o.slug);
console.log(`${registry.list.length} operations, ${registry.categories.length} categories. Reached only through chef NAME: ${hidden.join(", ")}`);
const viaChef = registry.list.filter((o) => sh.commands.get(o.slug).group !== "chef").map((o) => o.slug);
console.log(`After the Unix-style commands are added, these operations are reached through chef NAME: ${viaChef.join(", ")}`);
check("every operation has a command or is reached through chef", registry.list.every((o) => sh.commands.has(o.slug)), true);

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
