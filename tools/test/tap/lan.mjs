/* For the tests of the lab network code: this computer as a real machine on the lab network.

   A tap device, labtap0, gets the address 10.0.0.1. What Linux sends to it comes out of relay.py as Ethernet frames
   on a UDP port, and frames sent to another UDP port go into Linux. So the TCP code of docs/app/net.js can be tried
   against the network code of Linux itself, in Node (tcp.test.mjs) and in a browser (web.test.mjs).

   Needs Linux, python3, the ip command, and root or sudo without a password. start() gives null where that is missing,
   and the tests then say that they were skipped. */
import { spawn, spawnSync } from "node:child_process"; import dgram from "node:dgram"; import http from "node:http"; import crypto from "node:crypto";
import path from "node:path"; import { fileURLToPath } from "node:url";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = process.getuid && process.getuid() === 0;
const sh = (line) => spawnSync("bash", ["-c", root ? line : "sudo -n " + line], { encoding: "utf8" });

export const BIG = Buffer.concat(Array(65536).fill(crypto.createHash("sha256").update("seed").digest()));    /* 2 MiB that is easy to check */

/** Put this computer on the lab network as 10.0.0.1. Gives { frames, send(frame), stop() } or null. */
export async function start() {
    if (process.platform !== "linux") return null;
    /* A computer that is on a real 10.0.0.x network must not get a second one. A line of "ip -4 -o addr show" reads "2: eth0    inet 10.0.0.5/24 …". */
    if ((sh("ip -4 -o addr show").stdout || "").split("\n").some((line) => /^\d+:\s+(?!labtap0\s)\S+\s+inet\s+10\.0\.0\.\d+\//.test(line))) return null;
    sh("ip link del labtap0 2>/dev/null");
    const user = root ? "" : " user " + (process.env.USER || "runner");
    if (sh(`ip tuntap add dev labtap0 mode tap${user}`).status !== 0) return null;
    if (sh("ip addr add 10.0.0.1/24 dev labtap0").status !== 0) { sh("ip link del labtap0"); return null; }
    const relay = spawn(root ? "python3" : "sudo", root ? [path.join(HERE, "relay.py")] : ["-n", "python3", path.join(HERE, "relay.py")], { stdio: ["ignore", "pipe", "ignore"] });
    const ready = await new Promise((resolve) => { relay.stdout.once("data", () => resolve(true)); relay.once("exit", () => resolve(false)); setTimeout(() => resolve(false), 8000); });
    if (!ready) { relay.kill(); sh("ip link del labtap0"); return null; }
    const rx = dgram.createSocket("udp4"), tx = dgram.createSocket("udp4");
    await new Promise((resolve) => rx.bind(47001, "127.0.0.1", resolve));
    let stopped = false;
    const lan = {
        onframe: null,
        send: (frame) => tx.send(frame, 47002, "127.0.0.1"),
        stop: () => { if (stopped) return; stopped = true; try { rx.close(); tx.close(); } catch (e) { /* closed */ } relay.kill(); sh("ip link del labtap0"); },
    };
    process.on("exit", lan.stop);                   /* also when a test ends on an error */
    rx.on("message", (m) => { if (lan.onframe) lan.onframe(new Uint8Array(m)); });
    return lan;
}

/** A web server on 10.0.0.1 with the kinds of answers and pages that the lab browser must cope with. Gives the server. */
export function webServer(port = 8088) {
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cfc0000003010100c9fe92ef0000000049454e44ae426082", "hex");
    const page = (title, body) => `<!doctype html><html><head><title>${title}</title><link rel="stylesheet" href="/site/style.css"><script src="/site/app.js"></script></head><body><h1>${title}</h1>${body}</body></html>`;
    const APP = `document.cookie = "js=1; path=/";
window.addEventListener("DOMContentLoaded", function () {
  var w = document.getElementById("where"); if (w) w.textContent = location.pathname;
  var a = document.getElementById("api"); if (a) fetch("/site/api?n=1").then(function (r) { return r.json(); }).then(function (j) { a.textContent = "api: " + j.ok + " " + j.cookie + " " + j.query; });
  var x = document.getElementById("xhr"); if (x) { var q = new XMLHttpRequest(); q.open("POST", "/site/api"); q.setRequestHeader("Content-Type", "application/json"); q.setRequestHeader("X-Test", "yes"); q.onload = function () { x.textContent = "xhr: " + q.status + " " + q.responseText; }; q.send(JSON.stringify({ a: 1 })); }
});`;
    const START = `<p id="rel"><a href="page2.html">relative</a></p><p><a id="abs" href="/site/abs.html">absolute</a></p>
<p><a id="full" href="http://10.0.0.1:${port}/site/full.html">full</a></p><p><a id="unq" href=/site/unquoted.html>unquoted</a></p>
<form id="f" method="post" action="/site/login"><input name="user" value="admin"><input name="pass" value="s3cret"><button id="send">Sign in</button></form>
<form id="g" method="get" action="/site/search"><input name="q" value="a b&c"><button id="find">Find</button></form>
<img id="img" src="/site/pixel.png" alt=""><button id="stray" onclick="location.href='/site/stray.html?x=1#top'">stray</button>
<button id="js-form" onclick="var f=document.createElement('form');f.method='post';f.action='/site/login';document.body.appendChild(f);f.submit()">js form</button>
<p id="api">api: waiting</p><p id="xhr">xhr: waiting</p><p id="where"></p>`;
    const server = http.createServer((req, res) => {
        const p = req.url.split("?")[0], query = req.url.includes("?") ? req.url.split("?")[1] : req.url, cookie = req.headers.cookie || "none";
        const send = (code, body, headers = {}) => { const b = Buffer.from(body); res.writeHead(code, { "Content-Length": b.length, ...headers }); res.end(req.method === "HEAD" ? undefined : b); };
        const html = (title, body, headers = {}) => send(200, page(title, body), { "Content-Type": "text/html; charset=utf-8", ...headers });
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
            const body = Buffer.concat(chunks);
            if (req.method === "POST") {
                if (p === "/site/login") { const ok = body.includes("user=admin") && body.includes("pass=s3cret"); res.writeHead(302, { Location: "/site/account", "Content-Length": 0, "Set-Cookie": [`session=${ok ? "ok" : "bad"}; Path=/site; HttpOnly`, "shown=yes; Path=/"] }); res.end(); return; }
                if (p === "/site/api") { send(200, `got ${body} ${req.headers["content-type"]} ${req.headers["x-test"]} origin=${req.headers.origin}`, { "Content-Type": "text/plain" }); return; }
                send(200, `${body.length} ${crypto.createHash("sha256").update(body).digest("hex")} ${req.headers["content-type"]}`, { "Content-Type": "text/plain" }); return;
            }
            if (p === "/small") { res.writeHead(200, { "Content-Type": "text/plain", "Content-Length": 22, "Set-Cookie": ["sid=abc123; Path=/; HttpOnly", "theme=dark; Path=/"] }); res.end(req.method === "HEAD" ? undefined : "hello from the server\n"); }
            else if (p === "/big") send(200, BIG, { "Content-Type": "application/octet-stream" });
            else if (p === "/chunked") { res.writeHead(200, { "Content-Type": "text/plain" }); res.write("first piece, "); setTimeout(() => { res.write("second piece, ".repeat(500)); setTimeout(() => res.end("last piece\n"), 50); }, 50); }
            else if (p === "/close") { res.shouldKeepAlive = false; res.useChunkedEncodingByDefault = false; res.writeHead(200, { "Content-Type": "text/plain", Connection: "close" }); res.end("no length, ".repeat(3000) + "then the end\n"); }
            else if (p === "/slow") setTimeout(() => send(200, "late\n", { "Content-Type": "text/plain" }), 3000);
            else if (p === "/redirect") { res.writeHead(302, { Location: "/small", "Content-Length": 0 }); res.end(); }
            else if (p === "/cookies") send(200, cookie, { "Content-Type": "text/plain" });
            else if (p === "/headers") send(200, req.rawHeaders.map((v, i) => (i % 2 ? v + "\n" : v + ": ")).join(""), { "Content-Type": "text/plain" });
            else if (p === "/site/") html("Start", START);
            else if (["/site/page2.html", "/site/abs.html", "/site/full.html", "/site/unquoted.html", "/site/stray.html"].includes(p)) html(p.split("/").pop(), `<p id="path">${req.url}</p><p id="ref">${req.headers.referer}</p><p id="cookie">${cookie}</p><a id="home" href="/site/">home</a>`);
            else if (p === "/site/account") html("Account", `<p id="cookie">${cookie}</p><p id="ref">${req.headers.referer}</p>`);
            else if (p === "/site/search") html("Search", `<p id="path">${req.url}</p>`);
            else if (p === "/site/refresh") send(200, `<html><head><meta http-equiv="refresh" content="0; url=/site/abs.html"></head><body>wait</body></html>`, { "Content-Type": "text/html" });
            else if (p === "/site/deny") html("Framed anyway", `<p id="ok">shown</p>`, { "X-Frame-Options": "DENY", "Content-Security-Policy": "frame-ancestors 'none'; default-src 'self' 'unsafe-inline'" });
            else if (p === "/site/style.css") send(200, "body { background: url(/site/bg.png); color: rgb(1, 2, 3); }", { "Content-Type": "text/css" });
            else if (p === "/site/app.js") send(200, APP, { "Content-Type": "text/javascript" });
            else if (p === "/site/api") send(200, JSON.stringify({ ok: true, cookie, query }), { "Content-Type": "application/json" });
            else if (p === "/site/fragment") send(401, "Not <b>allowed</b>.", { "Content-Type": "text/html; charset=utf-8" });       /* an error text for a script, labeled as HTML */
            else if (p === "/site/pixel.png" || p === "/site/bg.png") send(200, png, { "Content-Type": "image/png" });
            else if (p.startsWith("/site/")) send(404, `<html><body><p id="missing">no such page</p></body></html>`, { "Content-Type": "text/html" });
            else send(404, "not here\n", { "Content-Type": "text/plain" });
        });
    });
    return new Promise((resolve) => server.listen(port, "10.0.0.1", () => resolve(server)));
}

/** A WebSocket server for one page, by hand: binary frames in both directions. onmessage(bytes); gives { send(bytes), close() }. */
export function pageSocket(port, onmessage) {
    let socket = null;
    const server = http.createServer();
    server.on("upgrade", (req, s) => {
        const accept = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
        s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
        socket = s;
        let held = Buffer.alloc(0);
        s.on("data", (d) => {
            held = Buffer.concat([held, d]);
            for (;;) {
                if (held.length < 2) return;
                let n = held[1] & 127, at = 2;
                if (n === 126) { if (held.length < 4) return; n = held.readUInt16BE(2); at = 4; } else if (n === 127) { if (held.length < 10) return; n = Number(held.readBigUInt64BE(2)); at = 10; }
                const masked = held[1] & 128, total = at + (masked ? 4 : 0) + n;
                if (held.length < total) return;
                const mask = masked ? held.subarray(at, at + 4) : null, data = Buffer.from(held.subarray(at + (masked ? 4 : 0), total));
                if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
                if ((held[0] & 15) === 2) onmessage(data); else if ((held[0] & 15) === 8) s.end();
                held = held.subarray(total);
            }
        });
        s.on("close", () => { if (socket === s) socket = null; });
        s.on("error", () => {});
    });
    return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({
        send(bytes) { if (!socket) return; const n = bytes.length, head = n < 126 ? Buffer.from([0x82, n]) : Buffer.from([0x82, 126, n >> 8, n & 255]); socket.write(Buffer.concat([head, Buffer.from(bytes)])); },
        close() { if (socket) socket.destroy(); server.close(); },
    })));
}

/** The page that carries frames between the tab network and pageSocket. It holds machine number 1. */
export const BRIDGE_PAGE = (wsPort) => `<!doctype html><meta charset="utf-8"><title>tap bridge</title><p>bridge</p><script>
const wire = new BroadcastChannel("v86-inbrowser-0"), peers = new BroadcastChannel("cyber-labs-machines");
navigator.locks.request("cyber-labs-machine-1", () => new Promise(() => {}));
navigator.locks.request("cyber-labs-machine-1 Test host", { mode: "shared" }, () => new Promise(() => {}));
peers.onmessage = (e) => { const d = e.data || {}; if (d.hello && d.machine !== 1) peers.postMessage({ here: true, machine: 1 }); };
const ws = new WebSocket("ws://127.0.0.1:${wsPort}"); ws.binaryType = "arraybuffer";
window.bridge = { up: false };
ws.onopen = () => { window.bridge.up = true; };
ws.onmessage = (e) => wire.postMessage(new Uint8Array(e.data));
wire.onmessage = (e) => { if (e.data instanceof Uint8Array && ws.readyState === 1) ws.send(e.data); };
</script>`;
