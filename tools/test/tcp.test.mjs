/* The TCP client of the lab network (docs/app/net.js) and the HTTP client of the lab browser (docs/web/http.js),
   against the network code of Linux itself. tap/lan.mjs makes this computer the machine 10.0.0.1; the code under
   test is 10.0.0.9. Needs Linux with root or sudo; where that is missing the test says so and passes.

   usage: node tools/test/tcp.test.mjs */
import crypto from "node:crypto";
import { start, webServer, BIG } from "./tap/lan.mjs";
import { LabNet } from "../../docs/app/net.js";
import { exchange } from "../../docs/web/http.js";

const lan = await start();
if (!lan) { console.log("skipped: this computer cannot make a tap device (it needs Linux with root or sudo, and no real 10.0.0.x network)\n0 passed, 0 failed"); process.exit(0); }
const server = await webServer(8088);
const net = new LabNet({ kind: "test" });
net.number = 9; net.mac = Uint8Array.of(0x52, 0x54, 0, 0x4c, 0x41, 9); net.ip = Uint8Array.of(10, 0, 0, 9);
net.wire = { postMessage: (frame) => lan.send(frame) };
net.joining = Promise.resolve(9);
lan.onframe = (frame) => { try { net.receive(frame); } catch (e) { console.log("receive threw", e); } };
let passed = 0, failed = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail !== "" ? "  [" + String(detail).slice(0, 200) + "]" : ""}`); ok ? passed++ : failed++; };
const HOST = [10, 0, 0, 1], PORT = 8088, text = (b) => Buffer.from(b).toString();
const get = (path, more = {}) => exchange(net, { host: HOST, port: PORT, method: "GET", path, headers: [["Accept", "*/*"]], ...more });
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
try {
    let t = Date.now(), r = await get("/small");
    check("a small page", r.status === 200 && text(r.body) === "hello from the server\n", `${r.status} ${text(r.body).trim()} in ${Date.now() - t} ms`);
    check("its two cookies come as two headers", r.headers.filter(([n]) => n.toLowerCase() === "set-cookie").length === 2);
    t = Date.now(); r = await get("/big");
    const want = sha(BIG);
    check("2 MiB arrive whole", r.body.length === 2097152 && sha(r.body) === want, `${r.body.length} bytes in ${Date.now() - t} ms`);
    r = await get("/chunked");
    check("an answer in pieces is put together", text(r.body).startsWith("first piece, second piece, ") && text(r.body).endsWith("last piece\n") && r.body.length === 13 + 14 * 500 + 11, r.body.length);
    r = await get("/close");
    check("an answer without a length ends when the server closes", r.body.length === 11 * 3000 + 13 && text(r.body).endsWith("then the end\n"), r.body.length);
    r = await get("/redirect");
    check("a redirect is given back, not followed", r.status === 302 && r.headers.some(([n, v]) => n === "Location" && v === "/small"), r.status);
    r = await get("/nothing");
    check("a page that is not there", r.status === 404 && text(r.body) === "not here\n", r.status);
    r = await exchange(net, { host: HOST, port: PORT, method: "HEAD", path: "/small", headers: [] });
    check("HEAD has no body", r.status === 200 && r.body.length === 0, r.body.length);
    const small = Buffer.from("user=admin&pass=secret");
    r = await exchange(net, { host: HOST, port: PORT, method: "POST", path: "/post", headers: [["Content-Type", "application/x-www-form-urlencoded"]], body: new Uint8Array(small) });
    check("a form is posted", text(r.body) === `${small.length} ${sha(small)} application/x-www-form-urlencoded`, text(r.body).slice(0, 60));
    const large = crypto.randomBytes(700000);
    t = Date.now(); r = await exchange(net, { host: HOST, port: PORT, method: "POST", path: "/post", headers: [["Content-Type", "application/octet-stream"]], body: new Uint8Array(large) });
    check("700 KB are posted whole", text(r.body).startsWith(`700000 ${sha(large)}`), `${text(r.body).slice(0, 30)} in ${Date.now() - t} ms`);
    r = await get("/cookies", { headers: [["Cookie", "sid=abc123; theme=dark"]] });
    check("a cookie header is sent", text(r.body) === "sid=abc123; theme=dark", text(r.body));
    r = await get("/headers");
    check("the request names the host and asks for a plain answer", /Host: 10\.0\.0\.1:8088/.test(text(r.body)) && /Accept-Encoding: identity/.test(text(r.body)) && /Connection: close/.test(text(r.body)), text(r.body).replace(/\n/g, " | "));
    t = Date.now(); r = await get("/slow");
    check("a slow answer is waited for", text(r.body) === "late\n" && Date.now() - t >= 2900, `${Date.now() - t} ms`);
    t = Date.now();
    const many = await Promise.all(Array.from({ length: 12 }, (_, i) => get(i % 3 === 0 ? "/big" : i % 3 === 1 ? "/chunked" : "/small")));
    check("12 requests at the same time", many.every((m) => m.status === 200) && many.filter((m) => m.body.length === 2097152).length === 4, `${Date.now() - t} ms`);
    let code = "";
    try { await exchange(net, { host: HOST, port: 8099, method: "GET", path: "/", headers: [] }); } catch (e) { code = e.code; }
    check("a port where nothing listens is refused", code === "ECONNREFUSED", code);
    code = ""; t = Date.now();
    try { await exchange(net, { host: [10, 0, 0, 77], port: 80, method: "GET", path: "/", headers: [] }); } catch (e) { code = e.code; }
    check("an address that no machine has", code === "EHOSTUNREACH", `${code} after ${Date.now() - t} ms`);
    await new Promise((r) => setTimeout(r, 6000));
    check("no connection is left open", net.links.size === 0, net.links.size);
} catch (e) { check("the test ran to its end", false, e && e.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : String(e)); }
console.log(`\n${passed} passed, ${failed} failed`);
server.close(); lan.stop();
process.exit(failed ? 1 : 0);
