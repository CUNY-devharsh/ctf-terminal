/* Talks to CyberChef. CyberChef runs as its own program in a worker: the file
   cyberchef/ChefWorker.js, started through chef-boot.js. This file sends it the
   messages the CyberChef page itself sends: docURL, bake and getDishAs. */

import { concat } from "./bytes.js";

export class Aborted extends Error { constructor() { super("stopped"); this.name = "Aborted"; } }

export const DISH = { BYTE_ARRAY: 0, STRING: 1, NUMBER: 2, HTML: 3, ARRAY_BUFFER: 4, BIG_NUMBER: 5, JSON: 6, FILE: 7, LIST_FILE: 8 };

export class ChefEngine {
    /** `base` is the address of the cyberchef folder, without a slash at the end. */
    constructor(base, { boot = null, onStatus = null } = {}) {
        this.base = base;
        this.boot = boot;
        this.onStatus = onStatus;
        this.worker = null;
        this.ready = null;
        this.queue = Promise.resolve();
        this.current = null;
        this.nextId = 1;
    }

    /** Start the worker. Safe to call more than once. */
    start() {
        if (this.ready) return this.ready;
        this.ready = new Promise((resolve, reject) => {
            let worker;
            try { worker = new Worker(this.boot ? this.boot + "#" + encodeURIComponent(this.base) : this.base + "/ChefWorker.js"); } catch (e) { reject(e); return; }
            this.worker = worker;
            let loaded = false;
            worker.addEventListener("message", (event) => {
                const message = event.data || {};
                if (message.action === "workerLoaded") {
                    loaded = true;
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
                if (!loaded) { this.ready = null; this.worker = null; reject(new Error("CyberChef could not start: " + error.message)); return; }
                const current = this.current;
                if (current) { this.current = null; current.reject(error); }
            });
        });
        return this.ready;
    }

    /** Stop what CyberChef is doing. The next request starts a fresh worker. */
    cancel() {
        if (this.worker) this.worker.terminate();
        this.worker = null;
        this.ready = null;
        const current = this.current;
        this.current = null;
        if (current) current.reject(new Aborted());
    }

    request(kind, message, transfer) {
        const run = async () => {
            await this.start();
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
        const out = { dish: data.dish, type: data.type, error: data.error ? String(data.error.displayStr || data.error) : null, progress: data.progress, duration: data.duration, html: null, bytes: null };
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
