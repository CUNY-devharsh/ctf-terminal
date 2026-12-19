/* Talks to CyberChef. CyberChef runs as its own program in a worker: the file
   cyberchef/ChefWorker.js, unchanged. This file sends it the messages the
   CyberChef page itself sends: docURL, bake and getDishAs. */

import { concat } from "./bytes.js";

export class Aborted extends Error { constructor() { super("stopped"); this.name = "Aborted"; } }

export const DISH = { BYTE_ARRAY: 0, STRING: 1, NUMBER: 2, HTML: 3, ARRAY_BUFFER: 4, BIG_NUMBER: 5, JSON: 6, FILE: 7, LIST_FILE: 8 };

/* The few lines that start the worker. The CyberChef page starts its worker
   from a blob address, and some operations build the addresses of the files
   they load in a way that only works there. So the worker starts the same way
   here. The lines also report a request that fails inside CyberChef without an
   answer, so the terminal never waits forever.

   And they set a limit (LIMIT_MB) for the size of one byte array. An operation that
   gets the wrong kind of input can loop and double its result without end: Raw
   Inflate does, on data that was never deflated. A browser gives up only after
   gigabytes, and the tab can die first. With the limit the operation ends in
   a few seconds and says why. */
export const LIMIT_MB = 512;
const bootCode = (base, first = "") => `self.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    self.postMessage({ action: "workerFailure", data: { error: String(reason && reason.message ? reason.message : reason) } });
});
self.Uint8Array = new Proxy(self.Uint8Array, { construct(target, args, newTarget) {
    if (typeof args[0] === "number" && args[0] > ${LIMIT_MB * 1048576}) throw new RangeError("the result grew past ${LIMIT_MB} MB. The input is probably not what this operation expects.");
    return Reflect.construct(target, args, newTarget);
} });
${first}
importScripts(${JSON.stringify(base + "/ChefWorker.js")});
`;

/* Firefox tells the file and the line of an error, and CyberChef then puts them
   before the message: "Raw Inflate - Error in ADDRESS on line 2.<br><br>Message: TEXT".
   The terminal says "Raw Inflate - TEXT", as in the other browsers. */
const plainError = (text) => text.replace(/ - \w+ in \S+ on line \d+\.(?:<br>|\n){2}Message: /, " - ");

export class ChefEngine {
    /** `base` is the address of the cyberchef folder, without a slash at the end.
        `first` is script text that the worker runs before CyberChef loads. The
        lab machines use it to keep CyberChef off the network (see lab/runner.js). */
    constructor(base, { onStatus = null, first = "" } = {}) {
        this.base = base;
        this.onStatus = onStatus;
        this.first = first;
        this.worker = null;
        this.ready = null;
        this.queue = Promise.resolve();
        this.current = null;
        this.nextId = 1;
        this.loaded = false;        /* the worker has said that it is ready */
        this.stops = 0;             /* counts the calls of cancel() */
    }

    /** Start the worker. Safe to call more than once. */
    start() {
        if (this.ready) return this.ready;
        this.ready = new Promise((resolve, reject) => {
            let worker;
            const address = URL.createObjectURL(new Blob([bootCode(this.base, this.first)], { type: "text/javascript" }));
            try { worker = new Worker(address); } catch (e) { URL.revokeObjectURL(address); reject(e); return; }
            this.worker = worker;
            let loaded = false;
            worker.addEventListener("message", (event) => {
                const message = event.data || {};
                if (message.action === "workerLoaded") {
                    loaded = true;
                    this.loaded = true;
                    URL.revokeObjectURL(address);
                    worker.postMessage({ action: "docURL", data: this.base });
                    resolve();
                    return;
                }
                if (message.action === "statusMessage") { if (this.onStatus) this.onStatus(message.data && message.data.message); return; }
                const current = this.current;
                if (!current) return;
                if (message.action === "workerFailure") { this.current = null; current.reject(new Error(String(message.data && message.data.error))); return; }
                if (current.kind === "bake" && message.action === "bakeComplete") { this.current = null; current.resolve(message.data); }
                else if (current.kind === "bake" && message.action === "bakeError") { this.current = null; current.reject(new Error(String(message.data && message.data.error))); }
                else if (current.kind === "dish" && message.action === "dishReturned") { this.current = null; current.resolve(message.data.value); }
            });
            worker.addEventListener("error", (event) => {
                if (event.preventDefault) event.preventDefault();
                const error = new Error(event.message || "CyberChef stopped with an error");
                if (!loaded) { this.ready = null; this.worker = null; this.loaded = false; reject(new Error("CyberChef could not start: " + error.message)); return; }
                const current = this.current;
                if (current) { this.current = null; current.reject(error); }
            });
        });
        return this.ready;
    }

    /** Stop what CyberChef is doing. The next request starts a fresh worker. */
    cancel() {
        this.stops++;
        /* A worker that is still starting is left to start: nothing runs in it yet,
           and a request that waits for it sees the stop when the worker is ready. */
        if (this.worker && !this.loaded) return;
        if (this.worker) this.worker.terminate();
        this.worker = null;
        this.ready = null;
        this.loaded = false;
        const current = this.current;
        this.current = null;
        if (current) current.reject(new Aborted());
    }

    request(kind, message, transfer) {
        const run = async () => {
            const stops = this.stops;
            await this.start();
            if (stops !== this.stops) throw new Aborted();        /* stopped while CyberChef was starting */
            return new Promise((resolve, reject) => {
                this.current = { kind, resolve, reject };
                this.worker.postMessage(message, transfer || []);
            });
        };
        const done = () => { if (this.onStatus) this.onStatus(null); };
        const result = this.queue.then(run, run);
        this.queue = result.then(done, done);
        return result;
    }

    /** Run a recipe on some bytes. */
    async bake(bytes, steps) {
        const input = bytes.slice().buffer;
        const id = this.nextId++;
        const data = await this.request("bake", { action: "bake", data: { input, recipeConfig: steps, options: {}, progress: 0, step: false, id } }, [input]);
        const out = { dish: data.dish, type: data.type, error: data.error ? plainError(String(data.error.displayStr || data.error)) : null, progress: data.progress, duration: data.duration, html: null, bytes: null };
        if (data.type === "html") out.html = String(data.result);
        else if (typeof data.result === "string") out.bytes = new TextEncoder().encode(data.result);
        else if (data.result instanceof ArrayBuffer) out.bytes = new Uint8Array(data.result);
        else if (ArrayBuffer.isView(data.result)) out.bytes = new Uint8Array(data.result.buffer);
        return out;
    }

    /** A dish in another form, such as "ArrayBuffer" or "string". */
    dishAs(dish, type) {
        return this.request("dish", { action: "getDishAs", data: { dish, type, id: this.nextId++ } });
    }

    /** A dish as bytes. */
    async dishBytes(dish) {
        if (!dish || dish.value === undefined || dish.value === null) return new Uint8Array(0);
        if (dish.type === DISH.FILE || dish.type === DISH.LIST_FILE) {
            /* The files are already on this side, so they are joined here.
               CyberChef 11.7.0 does not answer when asked to do it. */
            const files = dish.type === DISH.FILE ? [dish.value] : dish.value;
            const parts = [];
            for (const file of files) parts.push(new Uint8Array(await file.arrayBuffer()));
            return parts.length ? concat(parts) : new Uint8Array(0);
        }
        const value = await this.dishAs(dish, "ArrayBuffer");
        if (value instanceof ArrayBuffer) return new Uint8Array(value);
        if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        return new TextEncoder().encode(String(value));
    }
}
