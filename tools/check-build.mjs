#!/usr/bin/env node
/* Checks that the worker and the list of operations belong together, then
   writes build.json (read by the page) and SOURCE.txt (read by people).

   usage: node check-build.mjs CYBERCHEF_DIR VERSION ASSET ZIP_SHA256 WORKER_JSON */

import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const [dir, version, asset, zipSha, workerJson] = process.argv.slice(2);
const config = JSON.parse(readFileSync(join(dir, "OperationConfig.json"), "utf8"));
const worker = readFileSync(join(dir, "ChefWorker.js"), "utf8");
const workerInfo = JSON.parse(readFileSync(workerJson, "utf8"));

const names = Object.keys(config);
const missing = names.filter((name) => !worker.includes(JSON.stringify(name)));
if (missing.length) {
    console.error(`The worker does not know ${missing.length} of the ${names.length} operations in the list: ${missing.slice(0, 10).join(", ")}`);
    process.exit(1);
}
const modules = [...new Set(names.map((name) => config[name].module))].filter((name) => name !== "Default");
const files = new Set(readdirSync(join(dir, "modules")));
const absent = modules.filter((name) => !files.has(name + ".js"));
if (absent.length) { console.error(`The build has no file for these modules: ${absent.join(", ")}`); process.exit(1); }
const html = readdirSync(dir).find((name) => /^CyberChef_v.*\.html$/.test(name));
if (!html) { console.error("The build has no CyberChef_v*.html page."); process.exit(1); }
if (!html.includes(version)) { console.error(`The page ${html} is not version ${version}.`); process.exit(1); }

/* Files that operations load while they run. */
const needed = ["assets/tesseract/worker.min.js", "assets/tesseract/tesseract-core.wasm.js", "assets/tesseract/lang-data/eng.traineddata.gz", "assets/forge/prime.worker.min.js"];
const lost = needed.filter((name) => !existsSync(join(dir, name)));
if (lost.length) { console.error(`The build lacks files that operations load when they run: ${lost.join(", ")}`); process.exit(1); }

const build = { version, html, operations: names.length, zip: asset, zipSha256: zipSha, worker: workerInfo, built: new Date().toISOString().slice(0, 10) };
writeFileSync(join(dir, "build.json"), JSON.stringify(build, null, 1) + "\n");
writeFileSync(join(dir, "SOURCE.txt"), `CyberChef ${version}, by GCHQ. Apache License 2.0, Crown Copyright. See LICENSE-CyberChef.txt.

This folder is the official web build of CyberChef ${version}:
  https://github.com/gchq/CyberChef/releases/download/v${version}/${asset}
  SHA-256 ${zipSha}
The source code of this version is at https://github.com/gchq/CyberChef/tree/v${version}

What was done to it for this site:
  - The files ending in .br and .gz that are packed copies of other files were left out.
    The language data of the text recognition operation, a .gz file of its own, is kept.
  - ChefWorker.js was added. It is the worker that bakes recipes, copied unchanged out of
    assets/main.js, where the official build keeps it as a text constant.
    SHA-256 ${workerInfo.sha256}
  - OperationConfig.json and Categories.json were added. They come unchanged from the
    npm package cyberchef@${version} and list the operations and their arguments.
  - LICENSE-CyberChef.txt was added. It is the LICENSE file of the same npm package.
  - build.json and this file were added.
Nothing else was changed. The files named *.LICENSE.txt list the licenses of the libraries inside the build.
`);
console.log(`CyberChef ${version}: ${names.length} operations, ${modules.length + 1} modules, page ${html}`);
