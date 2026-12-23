/* The lab browser (docs/web) in a real browser. tap/lan.mjs makes this computer the machine 10.0.0.1 of the lab
   network with a small web site on port 8088, and a bridge page carries the frames between the tap device and the
   tabs. The lab browser then opens that site as it opens the pages of a lab machine.

   usage: node tools/test/web.test.mjs SITE_FOLDER      BROWSER=firefox|webkit|msedge runs it in another browser
   Needs Linux with root or sudo; where that is missing the test says so and passes. */
import { chromium } from "playwright-core";
import { serve, launch } from "./serve.mjs";
import { start, webServer, pageSocket, BRIDGE_PAGE } from "./tap/lan.mjs";

const site = process.argv[2];
if (!site) { console.error("usage: node tools/test/web.test.mjs SITE_FOLDER"); process.exit(2); }
const lan = await start();
if (!lan) { console.log("skipped: this computer cannot make a tap device (it needs Linux with root or sudo, and no real 10.0.0.x network)\n0 passed, 0 failed"); process.exit(0); }
const target = await webServer(8088);
const socket = await pageSocket(47010, (bytes) => lan.send(bytes));
lan.onframe = (frame) => socket.send(frame);
/* The bridge page comes from the same server as the site: the tabs of one origin share the lab network. */
const { base, close } = await serve(site, { "/tapbridge/": BRIDGE_PAGE(47010) });
const ORIGIN = new URL(base).origin, name = process.env.BROWSER || "chrome";
const browser = await launch(chromium);
const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
const errors = [];
let passed = 0, failed = 0;
const check = (label, ok, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail !== "" ? "  [" + String(detail).replace(/\s+/g, " ").slice(0, 260) + "]" : ""}`); ok ? passed++ : failed++; };
const bridge = await context.newPage(); await bridge.goto(ORIGIN + "/tapbridge/");
await bridge.waitForFunction(() => window.bridge && window.bridge.up, null, { timeout: 15000 });
const shell = await context.newPage();
shell.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
await shell.goto(base + "web/");
await shell.evaluate(() => window.labBrowser.started);
check("the lab browser joins the network as machine 2", /machine 2 of the lab network, 10\.0\.0\.2/.test(await shell.textContent("#status-text")), await shell.textContent("#status-text"));
await shell.waitForFunction(() => document.querySelectorAll("#machines li").length === 1, null, { timeout: 8000 }).catch(() => {});
check("it lists the other machine", /Machine 1, Test host \(10\.0\.0\.1\)/.test(await shell.textContent("#machines")), await shell.textContent("#machines"));
const BASE = "http://10.0.0.1:8088";
const view = () => shell.frames().find((f) => f !== shell.mainFrame());
const address = () => shell.inputValue("#address");
const arrived = async (path, ms = 10000) => { await shell.waitForFunction((want) => document.getElementById("address").value === want, BASE + path, { timeout: ms }).catch(() => {}); await view().waitForLoadState("load").catch(() => {}); return (await address()) === BASE + path; };
const text = (sel) => view().locator(sel).textContent({ timeout: 5000 }).catch((e) => "(none: " + String(e).slice(0, 60) + ")");

await shell.fill("#address", "10.0.0.1:8088/site/"); await shell.click("#btn-go");
check("an address typed without http opens", await arrived("/site/") && (await text("h1")) === "Start", await address());
check("the style sheet and the script of the page load", (await view().evaluate(() => getComputedStyle(document.body).color)) === "rgb(1, 2, 3)" && (await text("#where")).endsWith("/10.0.0.1:8088/site/"));
await view().waitForFunction(() => /^api: true/.test(document.getElementById("api").textContent) && /^xhr: 200/.test(document.getElementById("xhr").textContent), null, { timeout: 8000 }).catch(() => {});
check("fetch of an address that starts with / reaches the machine, with the cookie the script set", /^api: true .*js=1.* n=1$/.test(await text("#api")), await text("#api"));
check("XMLHttpRequest posts JSON with its own header and the right Origin", (await text("#xhr")) === 'xhr: 200 got {"a":1} application/json yes origin=http://10.0.0.1:8088', await text("#xhr"));
{ const got = await view().evaluate(() => fetch("/site/fragment").then(async (r) => `${r.status} ${await r.text()}`));
  check("what a script fetches arrives as the machine sent it, also when it is labeled as HTML", got === "401 Not <b>allowed</b>.", got); }
check("an image with such an address loads", await view().evaluate(() => { const i = document.getElementById("img"); return i.complete && i.naturalWidth === 1; }));

await view().click("#rel a");
check("a relative link", await arrived("/site/page2.html") && (await text("#ref")) === BASE + "/site/", `${await address()} ref ${await text("#ref")}`);
await view().click("#home");
check("a link that starts with /", await arrived("/site/"));
await view().click("#abs"); check("another one, and the machine sees its own path", await arrived("/site/abs.html") && (await text("#path")) === "/site/abs.html", await text("#path"));
await shell.click("#btn-back"); check("Back", await arrived("/site/"));
await shell.click("#btn-forward"); check("Forward", await arrived("/site/abs.html"));
await shell.click("#btn-back"); await arrived("/site/");
await view().click("#full"); check("a link written in full, with http://10.0.0.1:8088", await arrived("/site/full.html"));
await shell.fill("#address", "http://10.0.0.1:8088/site/"); await shell.press("#address", "Enter"); await arrived("/site/");
await view().click("#unq"); check("a link without quotes", await arrived("/site/unquoted.html"));
await shell.fill("#address", "http://10.0.0.1:8088/site/"); await shell.press("#address", "Enter"); await arrived("/site/");
await view().click("#find"); check("a form sent with GET keeps its fields", await arrived("/site/search?q=a+b%26c") && (await text("#path")) === "/site/search?q=a+b%26c", await address());
await shell.fill("#address", "http://10.0.0.1:8088/site/"); await shell.press("#address", "Enter"); await arrived("/site/");
await view().click("#send");
check("a sign-in form: POST, redirect, and the cookie of the answer comes back to the machine", await arrived("/site/account") && /session=ok/.test(await text("#cookie")) && /shown=yes/.test(await text("#cookie")) && /js=1/.test(await text("#cookie")), await text("#cookie"));
check("a script of the page reads the cookie that is not HttpOnly, and not the one that is", await view().evaluate(() => /shown=yes/.test(document.cookie) && !/session=/.test(document.cookie)), await view().evaluate(() => document.cookie));
await shell.fill("#address", "http://10.0.0.1:8088/site/"); await shell.press("#address", "Enter"); await arrived("/site/");
await view().click("#js-form"); check("a form that a script builds and sends", await arrived("/site/account"));
await shell.fill("#address", "http://10.0.0.1:8088/site/"); await shell.press("#address", "Enter"); await arrived("/site/");
await view().click("#stray"); check("a script that sets location to an address that starts with / is brought back", await arrived("/site/stray.html?x=1#top", 15000) && (await text("#path")) === "/site/stray.html?x=1", `${await address()} ${await text("#path")}`);
await shell.fill("#address", "10.0.0.1:8088/site/refresh"); await shell.press("#address", "Enter");
check("a page that refreshes to another address", await arrived("/site/abs.html", 15000), await address());
await shell.fill("#address", "10.0.0.1:8088/redirect"); await shell.press("#address", "Enter");
{ const ok = await arrived("/small"); const seen = await view().evaluate(() => document.body.innerText).catch((e) => "(threw " + String(e).slice(0, 80) + ")"); check("a redirect of the machine is followed", ok && /hello from the server/.test(seen), `${await address()} | ${seen}`); }
await shell.fill("#address", "10.0.0.1:8088/site/deny"); await shell.press("#address", "Enter");
check("a page that forbids frames is shown, because the frame is the whole browser here", await arrived("/site/deny") && (await text("#ok")) === "shown");
await shell.fill("#address", "10.0.0.1:8088/site/nothing"); await shell.press("#address", "Enter");
check("a page that is not there shows the machine's own 404 page", await arrived("/site/nothing") && (await text("#missing")) === "no such page");
await shell.fill("#address", "10.0.0.1:8099/"); await shell.press("#address", "Enter"); await shell.waitForTimeout(2500);
check("a port with no server gives a plain explanation", /nothing answers on its port 8099/.test(await view().evaluate(() => document.body.innerText)), await view().evaluate(() => document.body.innerText));
await shell.fill("#address", "10.0.0.9/"); await shell.press("#address", "Enter"); await shell.waitForTimeout(4500);
check("an address that no machine has gives a plain explanation", /No machine has the address 10\.0\.0\.9/.test(await view().evaluate(() => document.body.innerText)), await view().evaluate(() => document.body.innerText));
await shell.fill("#address", "https://example.com/"); await shell.press("#address", "Enter");
check("an address outside the lab network is refused with a hint", /not an address of the lab network/.test(await shell.textContent("#status-text")), await shell.textContent("#status-text"));
const big = await shell.evaluate(async () => { const t0 = performance.now(); const r = await fetch(window.labBrowser.prefixOf("10.0.0.1", 8088) + "/big"); const b = new Uint8Array(await r.arrayBuffer()); const h = [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join(""); return { n: b.length, h, ms: Math.round(performance.now() - t0) }; });
check("2 MiB through the service worker arrive whole", big.n === 2097152, JSON.stringify(big));
check("no script errors on the lab browser page", errors.length === 0, errors.join(" ; "));
console.log(`\n${passed} passed, ${failed} failed, ${name}`);
await browser.close(); close(); socket.close(); target.close(); lan.stop();
process.exit(failed ? 1 : 0);
