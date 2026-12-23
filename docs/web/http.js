/* One HTTP request to a lab machine, over a TCP connection of the lab network
   (../app/net.js). It is HTTP/1.1 with "Connection: close": one request, one
   connection. It asks for an answer that is not compressed, and it reads the
   whole answer before it gives it back. No TLS: the address is http only. */

const enc = new TextEncoder();
const CRLF2 = [13, 10, 13, 10];

function join(chunks, total) {
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.length; }
    return out;
}
function find(bytes, what, from = 0) {
    outer: for (let i = from; i + what.length <= bytes.length; i++) {
        for (let k = 0; k < what.length; k++) if (bytes[i + k] !== what[k]) continue outer;
        return i;
    }
    return -1;
}
/** The bytes as text, one character for each byte. Header lines are ASCII, and what is not stays readable. */
export const bytesText = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)); return s; };
export const textBytes = (text) => { const b = new Uint8Array(text.length); for (let i = 0; i < text.length; i++) b[i] = text.charCodeAt(i) & 255; return b; };

/** A reader that gives exact pieces of what a TcpLink sends. */
class Stream {
    constructor(link) { this.link = link; this.held = new Uint8Array(0); this.ended = false; }
    async more() {
        if (this.ended) return false;
        const next = await this.link.read();
        if (next === null) { this.ended = true; return false; }
        const joined = new Uint8Array(this.held.length + next.length);
        joined.set(this.held); joined.set(next, this.held.length);
        this.held = joined;
        return true;
    }
    /** Bytes up to and with `mark`, or null when the stream ends before it. */
    async until(mark, most = 262144) {
        let from = 0;
        for (;;) {
            const at = find(this.held, mark, from);
            if (at >= 0) { const out = this.held.subarray(0, at + mark.length); this.held = this.held.subarray(at + mark.length); return out; }
            from = Math.max(0, this.held.length - mark.length);
            if (this.held.length > most) throw new Error("the header of the answer is too long");
            if (!(await this.more())) return null;
        }
    }
    async exactly(n) {
        while (this.held.length < n) if (!(await this.more())) throw new Error("the answer stopped early");
        const out = this.held.subarray(0, n); this.held = this.held.subarray(n);
        return out;
    }
    async rest() { while (await this.more()); const out = this.held; this.held = new Uint8Array(0); return out; }
}

/** Send one request and read the answer.
    ask: { host: [a,b,c,d], port, method, path, headers: [[name, value]], body: Uint8Array | null }
    Gives { status, statusText, headers: [[name, value]], body: Uint8Array }. Throws an Error with a code when the machine cannot be reached. */
export async function exchange(net, ask, { timeout = 120000 } = {}) {
    const link = await net.connect(ask.host, ask.port, { timeout: 8000 });
    const giveUp = setTimeout(() => link.reset(), timeout);
    try {
        const method = (ask.method || "GET").toUpperCase();
        const body = ask.body && ask.body.length ? ask.body : null;
        const skip = new Set(["host", "connection", "accept-encoding", "content-length", "transfer-encoding", "keep-alive", "upgrade", "te", "proxy-connection"]);
        let head = `${method} ${ask.path || "/"} HTTP/1.1\r\nHost: ${ask.host.join(".")}${ask.port === 80 ? "" : ":" + ask.port}\r\n`;
        for (const [name, value] of ask.headers || []) if (!skip.has(name.toLowerCase()) && !/[\r\n]/.test(name + value)) head += `${name}: ${value}\r\n`;
        head += "Accept-Encoding: identity\r\nConnection: close\r\n";
        if (body || method === "POST" || method === "PUT" || method === "PATCH") head += `Content-Length: ${body ? body.length : 0}\r\n`;
        const first = enc.encode(head + "\r\n");
        link.write(body ? join([first, body], first.length + body.length) : first);

        const stream = new Stream(link);
        let top = await stream.until(CRLF2);
        if (!top) throw Object.assign(new Error("the machine closed the connection without an answer"), { code: "EPROTO" });
        let lines = bytesText(top).split("\r\n"), status = lines[0].match(/^HTTP\/1\.[01] (\d{3})(?: (.*))?$/);
        while (status && status[1] === "100") {                 /* "go on": the real answer follows */
            top = await stream.until(CRLF2);
            if (!top) throw Object.assign(new Error("the machine closed the connection without an answer"), { code: "EPROTO" });
            lines = bytesText(top).split("\r\n"); status = lines[0].match(/^HTTP\/1\.[01] (\d{3})(?: (.*))?$/);
        }
        if (!status) throw Object.assign(new Error("the answer is not HTTP: " + lines[0].slice(0, 60)), { code: "EPROTO" });
        const headers = [];
        for (const line of lines.slice(1)) {
            const colon = line.indexOf(":");
            if (colon > 0) headers.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
        }
        const get = (name) => { const h = headers.find(([n]) => n.toLowerCase() === name); return h ? h[1] : null; };
        const code = Number(status[1]);
        let answer;
        if (method === "HEAD" || code === 204 || code === 304 || code < 200) answer = new Uint8Array(0);
        else if (/\bchunked\b/i.test(get("transfer-encoding") || "")) {
            const parts = []; let total = 0;
            for (;;) {
                const sizeLine = await stream.until([13, 10], 1024);
                if (!sizeLine) throw new Error("the answer stopped early");
                const size = parseInt(bytesText(sizeLine), 16);
                if (!(size >= 0)) throw new Error("the answer has a piece without a size");
                if (size === 0) { await stream.until([13, 10], 65536); break; }      /* the trailer: at least the empty line */
                parts.push((await stream.exactly(size)).slice()); total += size;
                await stream.exactly(2);
            }
            answer = join(parts, total);
        } else if (get("content-length") !== null && /^\d+$/.test(get("content-length"))) answer = (await stream.exactly(Number(get("content-length")))).slice();
        else answer = (await stream.rest()).slice();
        return { status: code, statusText: status[2] || "", headers, body: answer };
    } finally {
        clearTimeout(giveUp);
        link.close();
    }
}
