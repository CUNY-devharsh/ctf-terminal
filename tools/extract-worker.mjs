#!/usr/bin/env node
/* Pulls the CyberChef worker out of the official CyberChef web build.

   The official build keeps its workers inside assets/main.js as five long
   string constants. The page starts a worker from a string. This terminal
   needs the same worker as a file, so that it can start it by address and
   talk to it with the worker's own messages.

   This tool reads assets/main.js with a JavaScript tokenizer, finds the
   string that holds the worker that bakes recipes, and writes that string,
   unchanged, to ChefWorker.js.

   usage: node extract-worker.mjs CYBERCHEF_DIR
   writes CYBERCHEF_DIR/ChefWorker.js and prints one line of JSON. */

import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tokenizer } from "acorn";

const dir = process.argv[2];
if (!dir) {
    console.error("usage: node extract-worker.mjs CYBERCHEF_DIR");
    process.exit(2);
}

const main = readFileSync(join(dir, "assets", "main.js"), "utf8");
const found = [];
for (const token of tokenizer(main, { ecmaVersion: "latest", sourceType: "script" })) {
    if (token.type.label === "string" && token.value.length > 100000) found.push(token.value);
}

/* The worker that bakes recipes is the one that answers these messages. */
const marks = ["workerLoaded", "bakeComplete", "silentBakeComplete", "dishReturned", "docURL"];
const workers = found.filter((text) => marks.every((mark) => text.includes(mark)));
if (workers.length !== 1) {
    console.error(`Expected one recipe worker in assets/main.js, found ${workers.length} among ${found.length} long strings.`);
    process.exit(1);
}

const source = workers[0];
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
writeFileSync(join(dir, "ChefWorker.js"), source);
console.log(JSON.stringify({ longStrings: found.length, bytes: Buffer.byteLength(source), sha256: sha256(source) }));
