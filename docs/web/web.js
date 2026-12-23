/* The lab browser: a page that shows the web pages of a lab machine.

   The lab machines of this browser (Kali, Parrot OS, Metasploitable 2 on the
   sites beside this one) share a network that exists only between their tabs.
   The address bar of the browser cannot reach it. This page is one more
   machine on that network. It opens TCP connections to a machine
   (../app/net.js), speaks HTTP over them (http.js), and shows the answer in a
   frame. The frame loads its addresses from this origin, and a service worker
   (sw.js) hands each of its requests to this page. */

import { LabNet } from "../app/net.js";
import { exchange, bytesText, textBytes } from "./http.js";

const $ = (id) => document.getElementById(id);
const SCOPE = new URL("./", location.href).pathname;            /* "/ctf-terminal/web/" */
const GO = SCOPE + "go/";
const ID = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
const net = new LabNet({ kind: "Lab browser" });
const frame = $("view");
const jars = new Map();                                         /* "host:port" -> Map(name -> { value, path, httpOnly }) */
let current = null;                                             /* { host, port } of the page in the frame */
const counts = { asked: 0, answered: 0, failed: 0 };

const hostText = (host, port) => `${host}${port === 80 ? "" : ":" + port}`;
const prefixOf = (host, port) => `${GO}${ID}/${host}:${port}`;

/* ------------------------------------------------------------- addresses */

/** What someone types -> { host, port, path } or null. "10.0.0.3", "machine3:8080/x", "http://10.0.0.3/dvwa/". */
export function readAddress(text) {
    let t = String(text || "").trim();
    if (!t) return null;
    t = t.replace(/^http:\/\//i, "");
    if (/^[a-z]+:\/\//i.test(t)) return null;
    const m = t.match(/^(?:machine(\d{1,2})|(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}))(?::(\d{1,5}))?(\/.*)?$/i);
    if (!m) return null;
    const host = m[1] ? `10.0.0.${Number(m[1])}` : m[2];
    const parts = host.split(".").map(Number);
    if (parts.some((p) => p > 255) || parts[0] !== 10 || parts[1] !== 0 || parts[2] !== 0 || parts[3] < 1 || parts[3] > 254) return null;
    const port = Number(m[3] || 80);
    if (port < 1 || port > 65535) return null;
    return { host, port, path: m[4] || "/" };
}
/** The address inside the frame -> the address the machine knows, or null. */
function realAddress(href) {
    let u;
    try { u = new URL(href); } catch (e) { return null; }
    if (u.origin !== location.origin || !u.pathname.startsWith(`${GO}${ID}/`)) return null;
    const m = u.pathname.slice(`${GO}${ID}/`.length).match(/^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})(\/.*)?$/);
    if (!m) return null;
    return { host: m[1], port: Number(m[2]), path: (m[3] || "/") + u.search + u.hash };
}

/* --------------------------------------------------------------- cookies */

function keepCookies(host, port, headers, requestPath) {
    const key = `${host}:${port}`, jar = jars.get(key) || new Map();
    jars.set(key, jar);
    for (const [name, value] of headers) {
        if (name.toLowerCase() !== "set-cookie") continue;
        const parts = value.split(";"), eq = parts[0].indexOf("=");
        if (eq < 1) continue;
        const cookieName = parts[0].slice(0, eq).trim(), cookieValue = parts[0].slice(eq + 1).trim();
        let path = requestPath.replace(/[?#].*$/, "").replace(/\/[^/]*$/, "") || "/", httpOnly = false, gone = false;
        for (const raw of parts.slice(1)) {
            const [k, v = ""] = raw.split("=").map((s) => s.trim());
            const low = k.toLowerCase();
            if (low === "path" && v.startsWith("/")) path = v;
            else if (low === "httponly") httpOnly = true;
            else if (low === "max-age" && Number(v) <= 0) gone = true;
            else if (low === "expires" && Date.parse(v) < Date.now()) gone = true;
        }
        if (gone || cookieValue === "deleted") jar.delete(cookieName); else jar.set(cookieName, { value: cookieValue, path, httpOnly });
        /* A page script may read a cookie that is not marked HttpOnly: give it to the document of the frame as well. */
        if (!httpOnly) {
            try {
                const doc = frame.contentDocument;
                if (doc && current && current.host === host && current.port === port) {
                    const base = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
                    base.set.call(doc, `${cookieName}=${gone ? "" : cookieValue}; path=${prefixOf(host, port)}${path}${gone ? "; max-age=0" : ""}`);
                }
            } catch (e) { /* the frame shows no page of this machine now */ }
        }
    }
}
function cookiesFor(host, port, path) {
    const out = new Map();
    /* what a script of the page set */
    try {
        const doc = frame.contentDocument;
        if (doc && current && current.host === host && current.port === port) {
            for (const piece of doc.cookie.split(";")) { const eq = piece.indexOf("="); if (eq > 0) out.set(piece.slice(0, eq).trim(), piece.slice(eq + 1).trim()); }
        }
    } catch (e) { /* no such document */ }
    /* what the machine set */
    const clean = path.replace(/[?#].*$/, "");
    for (const [name, c] of jars.get(`${host}:${port}`) || []) if (clean.startsWith(c.path.replace(/\/$/, "")) || c.path === "/") out.set(name, c.value);
    return [...out].map(([n, v]) => `${n}=${v}`).join("; ");
}

/* ------------------------------------------------------- changing a page */

/** Put the prefix before every address of the page that starts with "/", and let inject.js run first. */
export function rewriteHtml(bytes, host, port) {
    const prefix = prefixOf(host, port);
    let html = bytesText(bytes);
    html = html.replace(/(\s(?:href|src|action|formaction|background|poster)\s*=\s*)(["']?)(\/(?!\/)|http:\/\/(10\.0\.0\.\d{1,3})(?::(\d{1,5}))?(?=[\/"'\s>]))/gi,
        (all, before, quote, what, otherHost, otherPort) => before + quote + (what === "/" ? prefix + "/" : `${GO}${ID}/${otherHost}:${otherPort || 80}`));
    html = html.replace(/(<meta\b[^>]*\bcontent\s*=\s*["'][^"'>]*?url\s*=\s*)(\/(?!\/))/gi, (all, before) => before + prefix + "/");
    const tag = `<script src="${SCOPE}inject.js" data-prefix="${prefix}" data-host="${hostText(host, port)}"></script>`;
    const head = /<head\b[^>]*>/i.exec(html) || /<html\b[^>]*>/i.exec(html) || /<!doctype[^>]*>/i.exec(html);
    html = head ? html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length) : tag + html;
    return textBytes(html);
}

/* ------------------------------------------------------- one request */

/* "host:port" -> { busy, open, queue }. A browser keeps at most 6 connections to a server and queues the rest. Here a
   request that is still open after 3 seconds gives its place to the next one: a page that would use a WebSocket in a
   normal browser asks with long requests instead (the lab browser has no WebSockets), and each of those holds a
   connection for half a minute. Without this, six of them made every other request of the page wait. At most 24
   connections to one machine are open at a time. */
const lanes = new Map(), LANES = 6, SLOW_MS = 3000, MOST_OPEN = 24;
async function lane(key, work) {
    const l = lanes.get(key) || { busy: 0, open: 0, queue: [] };
    lanes.set(key, l);
    const pass = () => { if (l.busy < LANES && l.open < MOST_OPEN) { const next = l.queue.shift(); if (next) next(); } };
    if (l.busy >= LANES || l.open >= MOST_OPEN) await new Promise((resolve) => l.queue.push(resolve));
    l.busy++; l.open++;
    let counted = true;
    const leave = () => { if (counted) { counted = false; l.busy--; } pass(); };
    const slow = setTimeout(leave, SLOW_MS);
    try { return await work(); } finally { clearTimeout(slow); l.open--; leave(); }
}

const DROP_REQUEST = /^(host|cookie|origin|referer|connection|content-length|accept-encoding|upgrade-insecure-requests|service-worker|sec-.*|pragma|cache-control|priority|dnt)$/i;
const DROP_ANSWER = /^(set-cookie|content-length|content-encoding|transfer-encoding|connection|keep-alive|x-frame-options|strict-transport-security|location|alt-svc)$/i;

async function answerFetch(ask) {
    const host = ask.host.split(".").map(Number), base = `http://${hostText(ask.host, ask.port)}`;
    const headers = ask.headers.filter(([name]) => !DROP_REQUEST.test(name));
    if (ask.referrer) headers.push(["Referer", ask.referrer]);
    if (ask.method !== "GET" && ask.method !== "HEAD") headers.push(["Origin", base]);
    const cookie = cookiesFor(ask.host, ask.port, ask.path);
    if (cookie) headers.push(["Cookie", cookie]);
    counts.asked++;
    let got;
    try {
        got = await lane(`${ask.host}:${ask.port}`, () => exchange(net, { host, port: ask.port, method: ask.method, path: ask.path, headers, body: ask.body ? new Uint8Array(ask.body) : null }));
    } catch (e) {
        counts.failed++;
        const why = e.code === "EHOSTUNREACH" ? `No machine has the address ${ask.host} now. Is its tab open?`
            : e.code === "ECONNREFUSED" ? `The machine ${ask.host} is there, but nothing answers on its port ${ask.port}.`
            : e.code === "ETIMEDOUT" ? `The machine ${ask.host} did not answer in time.`
            : `${base}${ask.path} did not load: ${e.message}.`;
        return { error: why, status: e.code === "ETIMEDOUT" ? 504 : 502 };
    }
    counts.answered++;
    keepCookies(ask.host, ask.port, got.headers, ask.path);
    const get = (name) => { const h = got.headers.find(([n]) => n.toLowerCase() === name); return h ? h[1] : null; };
    let location = null;
    if (got.status >= 300 && got.status < 400 && get("location")) {
        try {
            const to = new URL(get("location"), base + ask.path);
            location = to.protocol === "http:" && /^10\.0\.0\.\d{1,3}$/.test(to.hostname) ? `${prefixOf(to.hostname, Number(to.port || 80))}${to.pathname}${to.search}${to.hash}` : to.href;
        } catch (e) { location = null; }
    }
    let body = got.body;
    const type = (get("content-type") || "").toLowerCase();
    /* Only a page gets its addresses changed and inject.js added. What a script of a page fetches is data, even when
       the machine labels it as HTML (an error text, a piece of a page): it must arrive as the machine sent it. */
    const page = ask.navigation || ["document", "iframe", "frame", "embed", "object"].includes(ask.destination);
    if (page && body.length && /^(text\/html|application\/xhtml\+xml)/.test(type)) body = rewriteHtml(body, ask.host, ask.port);
    const out = [];
    for (const [name, value] of got.headers) {
        if (DROP_ANSWER.test(name)) continue;
        if (/^content-security-policy/i.test(name)) { const rest = value.split(";").filter((d) => !/^\s*frame-ancestors\b/i.test(d)).join(";"); if (rest.trim()) out.push([name, rest]); continue; }
        out.push([name, value]);
    }
    const buffer = body.buffer.byteLength === body.length ? body.buffer : body.slice().buffer;
    return { status: got.status, statusText: got.statusText, headers: out, body: buffer, location };
}

/* ------------------------------------------------------------- the page */

function say(text, state) {
    $("status-text").textContent = text;
    $("status-dot").className = "vm-dot" + (state ? " " + state : "");
}
function showAddress() {
    let real = null;
    try { real = realAddress(frame.contentWindow.location.href); } catch (e) { /* another origin */ }
    if (real) { current = { host: real.host, port: real.port }; $("address").value = `http://${hostText(real.host, real.port)}${real.path}`; document.body.classList.add("has-page"); return; }
    /* The frame left the lab browser: a script of the page sent it to an address that starts with "/". Bring it back. */
    try {
        const at = frame.contentWindow.location;
        if (current && at.origin === location.origin && !at.pathname.startsWith(SCOPE)) frame.contentWindow.location.replace(prefixOf(current.host, current.port) + at.pathname + at.search + at.hash);
    } catch (e) { /* a page out on the internet: leave it */ }
}
export function go(text) {
    const to = readAddress(text);
    if (!to) { say("That is not an address of the lab network. Try 10.0.0.2, or 10.0.0.2:8080/path.", "failed"); $("address").focus(); return false; }
    current = { host: to.host, port: to.port };
    document.body.classList.add("has-page");
    frame.src = prefixOf(to.host, to.port) + to.path;
    return true;
}

const LINKS = {                                                 /* where a machine of each kind keeps its web pages */
    "Metasploitable 2": [["Start page", ""], ["DVWA", "/dvwa/"], ["Mutillidae", "/mutillidae/"], ["phpMyAdmin", "/phpMyAdmin/"], ["TWiki", "/twiki/"], ["Tomcat", ":8180/"]],
    "bWAPP": [["bWAPP", "/bWAPP/login.php"], ["Start page", ""], ["Drupal", "/drupal/"]],
    "Juice Shop": [["Juice Shop", ":3000/"]],
    "WebGoat": [["WebGoat", ":8080/WebGoat/"]],
    "Kali": [["Practice web target", ""]], "Parrot": [["Practice web target", ""]],
};
let listed = "";
async function showMachines() {
    const machines = await net.machines(), text = JSON.stringify(machines);
    if (text === listed) return;
    listed = text;
    const box = $("machines");
    box.textContent = "";
    const withPages = machines.filter((m) => m.kind !== "CTF Terminal" && m.kind !== "Lab browser");
    $("no-machines").hidden = withPages.length > 0;
    for (const m of withPages) {
        const row = document.createElement("li"), name = document.createElement("span");
        row.className = "vm-controls";
        name.className = "web-machine";
        name.textContent = `Machine ${m.number}${m.kind ? ", " + m.kind : ""} (10.0.0.${m.number})`;
        row.append(name);
        const links = Object.entries(LINKS).find(([kind]) => m.kind && m.kind.startsWith(kind));
        for (const [label, where] of links ? links[1] : [["Port 80", ""], ["Port 8080", ":8080/"]]) {
            const b = document.createElement("button");
            b.type = "button"; b.className = "quiet"; b.textContent = label;
            b.addEventListener("click", () => go(`10.0.0.${m.number}${where || "/"}`));
            row.append(b);
        }
        box.append(row);
    }
}

async function start() {
    if (!("serviceWorker" in navigator)) { say("This browser cannot run the lab browser here: it has no service workers for this page. A private window of Firefox is one such case.", "failed"); return; }
    try {
        const n = await net.join();
        await navigator.serviceWorker.register("sw.js", { scope: "./" });
        await navigator.serviceWorker.ready;
        navigator.serviceWorker.addEventListener("message", async (event) => {
            const ask = event.data || {};
            if (ask.type !== "lab-fetch" || ask.shell !== ID || !event.ports[0]) return;
            let answer;
            try { answer = await answerFetch(ask); } catch (e) { answer = { error: `The lab browser could not read the answer: ${e.message}`, status: 502 }; }
            event.ports[0].postMessage(answer, answer.body ? [answer.body] : []);
        });
        say(`Ready. This page is machine ${n} of the lab network, 10.0.0.${n}.`, "running");
        for (const id of ["address", "btn-go", "btn-back", "btn-forward", "btn-reload", "btn-full"]) $(id).disabled = false;
        showMachines();
        setInterval(showMachines, 2000);
        /* An address after "#" in the address of this page opens at once: …/web/#10.0.0.3/dvwa/ */
        const wanted = decodeURIComponent(location.hash.slice(1));
        if (readAddress(wanted)) { history.replaceState(null, "", location.pathname); go(wanted); }
    } catch (e) {
        say(`The lab browser could not start: ${e.message}`, "failed");
    }
}

$("go").addEventListener("submit", (event) => { event.preventDefault(); go($("address").value); });
$("btn-back").addEventListener("click", () => { try { frame.contentWindow.history.back(); } catch (e) { /* nothing to go back to */ } });
$("btn-forward").addEventListener("click", () => { try { frame.contentWindow.history.forward(); } catch (e) { /* nothing ahead */ } });
$("btn-reload").addEventListener("click", () => { try { frame.contentWindow.location.reload(); } catch (e) { if (current) go(hostText(current.host, current.port)); } });
$("btn-full").addEventListener("click", () => { const box = $("screen"); if (document.fullscreenElement) document.exitFullscreen(); else if (box.requestFullscreen) box.requestFullscreen(); });
frame.addEventListener("load", showAddress);

window.labBrowser = { id: ID, net, go, frame, jars, counts, readAddress, rewriteHtml, prefixOf, started: start() };
