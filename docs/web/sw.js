/* The service worker of the lab browser.

   The lab browser shows the web pages of a lab machine in a frame. The frame
   asks this origin for them, at addresses like

       /ctf-terminal/web/go/SHELL/10.0.0.3:80/dvwa/login.php

   and no server has such pages. This worker catches each request of the frame
   and hands it to the page that holds the frame (SHELL names that page). The
   page fetches the real thing from the machine over the lab network, which
   lives in the tabs of this browser, and gives the answer back.

   A request of a framed page for an address that starts with "/" would go to
   the real web server of this origin. It is caught here too, because it comes
   from a framed page, and sent to the machine that the page came from. */

const SCOPE = new URL(self.registration.scope).pathname;        /* "/ctf-terminal/web/" */
const GO = SCOPE + "go/";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

/** "/…/go/SHELL/HOST:PORT/rest" -> { shell, host, port, path } or null */
function parse(pathname, search = "") {
    if (!pathname.startsWith(GO)) return null;
    const m = pathname.slice(GO.length).match(/^([A-Za-z0-9]+)\/(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?(\/.*)?$/);
    if (!m) return null;
    return { shell: m[1], host: m[2], port: Number(m[3] || 80), path: (m[4] || "/") + search };
}
/** The page that a request came from, as the machine knows it: "http://10.0.0.3/dvwa/". Empty when it was no framed page. */
function realReferrer(address) {
    if (!address) return "";
    let u;
    try { u = new URL(address); } catch (e) { return ""; }
    const was = u.origin === self.location.origin ? parse(u.pathname, u.search) : null;
    return was ? `http://${was.host}${was.port === 80 ? "" : ":" + was.port}${was.path}` : "";
}

/** Ask the page that holds the frame. */
async function askShell(target, request, referrer) {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const shells = windows.filter((c) => { const p = new URL(c.url).pathname; return p === SCOPE || p === SCOPE + "index.html"; });
    if (!shells.length) return { error: "The lab browser page is not open. Open it and load the address again." };
    const body = request.method === "GET" || request.method === "HEAD" ? null : await request.arrayBuffer();
    const headers = [];
    for (const [name, value] of request.headers) headers.push([name, value]);
    const message = { type: "lab-fetch", shell: target.shell, host: target.host, port: target.port, path: target.path, method: request.method, headers, body, referrer, navigation: request.mode === "navigate", destination: request.destination };
    /* Each open lab browser page gets the question with a line of its own for the answer. The one that SHELL names answers. */
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ error: "The lab browser page did not answer in time." }), 150000);
        for (const shell of shells) {
            const line = new MessageChannel();
            line.port1.onmessage = (event) => { clearTimeout(timer); resolve(event.data); };
            shell.postMessage(message, [line.port2]);
        }
    });
}

function explain(status, title, text) {
    const page = `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font: 16px/1.5 system-ui, sans-serif; margin: 2.5rem; max-width: 40rem; color: #1c2434"><h1 style="font-size: 1.3rem">${title}</h1><p>${text}</p></body>`;
    return new Response(page, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

async function proxy(event, target, referrer) {
    const said = await askShell(target, event.request, referrer);
    if (said.error) return explain(said.status || 502, "This page did not load", said.error.replace(/[<&]/g, (c) => (c === "<" ? "&lt;" : "&amp;")));
    const headers = new Headers();
    for (const [name, value] of said.headers) { try { headers.append(name, value); } catch (e) { /* a header a script may not set */ } }
    headers.set("Cache-Control", headers.get("Cache-Control") || "no-store");
    if (said.status >= 300 && said.status < 400 && said.location) {
        headers.set("Location", said.location);
        return new Response(null, { status: said.status, headers });
    }
    const empty = said.status === 204 || said.status === 205 || said.status === 304 || event.request.method === "HEAD";
    return new Response(empty ? null : said.body, { status: said.status, statusText: said.statusText, headers });
}

self.addEventListener("fetch", (event) => {
    const url = new URL(event.request.url);
    const same = url.origin === self.location.origin;
    /* An address of the frame itself. */
    const byAddress = same ? parse(url.pathname, url.search) : null;
    if (byAddress) {
        event.respondWith(proxy(event, byAddress, realReferrer(event.request.referrer)));
        return;
    }
    /* The files of the lab browser itself, and a move of a whole tab to another place: not for this worker. */
    if ((same && url.pathname.startsWith(SCOPE)) || event.request.mode === "navigate" || !event.clientId) return;
    /* Any other request: is it a framed page that asks? */
    event.respondWith((async () => {
        const from = await self.clients.get(event.clientId);
        const was = from ? parse(new URL(from.url).pathname, new URL(from.url).search) : null;
        if (!was || !same) return fetch(event.request);         /* the lab browser page itself, or an address out on the internet */
        return proxy(event, { shell: was.shell, host: was.host, port: was.port, path: url.pathname + url.search }, realReferrer(event.request.referrer) || realReferrer(from.url));
    })());
});
