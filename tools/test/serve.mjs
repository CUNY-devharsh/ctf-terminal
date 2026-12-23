/* A small web server for the tests. It serves the built site under
   /ctf-terminal/, the path GitHub Pages uses. */

import http from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname, normalize } from "node:path";

export const PREFIX = "/ctf-terminal/";
const TYPES = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".wasm": "application/wasm",
    ".txt": "text/plain; charset=utf-8", ".png": "image/png", ".ico": "image/x-icon", ".ttf": "font/ttf", ".woff2": "font/woff2",
};

/** Start the server. Gives { base, close }. A web address in place of a
    folder tests the site that is already published there. `pages` adds
    pages of a test to the same origin: { "/path/": "<html>…" }. */
export async function serve(site, pages = {}) {
    if (/^https?:\/\//.test(site)) return { base: site.endsWith("/") ? site : site + "/", close() {} };
    const server = http.createServer(async (req, res) => {
        try {
            let path = decodeURIComponent(new URL(req.url, "http://x").pathname);
            if (pages[path]) { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(pages[path]); return; }
            if (!path.startsWith(PREFIX)) { res.writeHead(404).end("not found"); return; }
            path = normalize(path.slice(PREFIX.length));
            if (path.startsWith("..")) { res.writeHead(403).end(); return; }
            if (path === "." || path === "" || path.endsWith("/")) path = join(path, "index.html");
            const data = await readFile(join(site, path));
            res.writeHead(200, { "Content-Type": TYPES[extname(path)] || "application/octet-stream", "Cache-Control": "no-store" }).end(data);
        } catch { res.writeHead(404).end("not found"); }
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { base: `http://127.0.0.1:${server.address().port}${PREFIX}`, close: () => server.close() };
}

/** Start Chrome. CHROME_PATH chooses the program, else the installed Chrome is used. */
export async function launch(chromium) {
    /* BROWSER=firefox|webkit|msedge runs the same tests in another browser */
    const which = process.env.BROWSER;
    if (which === "firefox" || which === "webkit") { const pw = await import("playwright-core"); return pw[which].launch({ headless: !process.env.HEADED, firefoxUserPrefs: which === "firefox" ? { "dom.events.testing.asyncClipboard": true } : undefined }); }
    if (which === "msedge") return chromium.launch({ channel: "msedge", args: ["--no-sandbox"] });
    return chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, channel: process.env.CHROME_PATH ? undefined : "chrome", args: ["--no-sandbox"] });
}
