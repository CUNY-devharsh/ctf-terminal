/* Runs the CyberChef commands of this terminal for a lab machine.

   A lab machine is a real Linux in a browser tab (Kali, Parrot OS), on a site
   beside this one. Its cyberchef command hands each call to the page that holds
   the machine, and the page runs it here: with the same command code and the
   same CyberChef that the CTF Terminal uses, so both give the same answers.
   lab-bridge.js carries the calls between the machine and this file.

   Nothing of the CTF Terminal page is used: no screen, no stored files. Each
   call gets an empty file system. A file that a command reads is asked from the
   machine, and a file that a command writes goes back to the machine. */

import { VFS, FsError } from "../app/vfs.js";
import { Shell, Stream, Sink, Interrupt } from "../app/shell.js";
import { registerCore } from "../app/cmds-core.js";
import { registerChef } from "../app/cmds-chef.js";
import { registerExtra } from "../app/cmds-extra.js";
import { buildRegistry, findOp, recipeToChef } from "../app/chef-ops.js";
import { ChefEngine } from "../app/chef-engine.js";
import { enc, bin } from "../app/bytes.js";

const SITE = new URL("..", import.meta.url).href;
const CHEF = new URL("../cyberchef", import.meta.url).href;

/* A lab machine has no network, and a program inside it must not get one
   through this page. The operations that fetch from the network are refused,
   and the CyberChef worker can only load files of this site. */
const NETWORK = new Set(["HTTP request", "DNS over HTTPS"]);
const NO_NETWORK = `this operation uses the network, and a lab machine has none. It works in the CTF Terminal: ${SITE}`;
const workerGuard = (origin) => `(() => {
    const here = ${JSON.stringify(origin)};
    const ok = (target) => {
        try {
            const url = new URL(String(target && target.url !== undefined ? target.url : target), here + "/");
            return url.origin === here || url.protocol === "data:" || url.protocol === "blob:";
        } catch (e) { return false; }
    };
    const refuse = () => new TypeError("A lab machine has no network.");
    const realFetch = self.fetch;
    self.fetch = function (target, options) { return ok(target) ? realFetch.call(self, target, options) : Promise.reject(refuse()); };
    if (self.XMLHttpRequest) {
        const open = self.XMLHttpRequest.prototype.open;
        self.XMLHttpRequest.prototype.open = function (method, target) { if (!ok(target)) throw refuse(); return open.apply(this, arguments); };
    }
    const load = self.importScripts;
    self.importScripts = function (...targets) { for (const target of targets) if (!ok(target)) throw refuse(); return load.apply(self, targets); };
    for (const name of ["WebSocket", "EventSource", "WebTransport", "RTCPeerConnection"]) {
        try { Object.defineProperty(self, name, { value: undefined, writable: false, configurable: false }); } catch (e) { /* not there */ }
    }
})();`;

/** Stands for the standard input of the command in the machine, where a path would be. */
export const STDIN = "stdin:";

const RICH_NOTE = "CyberChef draws this result as a picture or a table. A terminal shows its text. The CTF Terminal shows the drawing.";

/** Start the runner. It loads the list of operations now, and CyberChef itself with the first operation. */
export { workerGuard };

export async function createRunner() {
    const getJson = async (name) => {
        const r = await fetch(`${CHEF}/${name}`);
        if (!r.ok) throw new Error(`${name}: ${r.status}`);
        return r.json();
    };
    const [config, categories, build] = await Promise.all([getJson("OperationConfig.json"), getJson("Categories.json"), getJson("build.json")]);
    const registry = buildRegistry(config, categories);

    const engine = new ChefEngine(CHEF, { first: workerGuard(new URL(SITE).origin) });
    const realBake = engine.bake.bind(engine);
    engine.bake = (data, steps) => (steps.some((step) => NETWORK.has(step.op)) ? Promise.reject(new Error(NO_NETWORK)) : realBake(data, steps));

    let cols = 80, last = null;
    const chefPage = `${CHEF}/${build.html}`;
    const host = {
        chefVersion: build.version,
        cols: () => cols,
        richNote: RICH_NOTE,
        openHint() {
            if (!last) return "";
            let url = chefPage + "#recipe=" + encodeURIComponent(recipeToChef(last.steps));
            if (last.input && last.input.length && last.input.length <= 2000) url += "&input=" + encodeURIComponent(btoa(bin(last.input)).replace(/=+$/, ""));
            return `Open this one on the CyberChef page, in a new browser tab:\n  ${url}`;
        },
    };
    Object.defineProperty(host, "lastBake", { get: () => last, set: (value) => { last = value; } });

    const fs = new VFS();
    const sh = new Shell({ fs, home: "/", host });
    registerCore(sh);
    const chef = registerChef(sh, registry, engine, host);
    registerExtra(sh, registry, chef, host);
    chef.nameTheRest();

    /* The file system belongs to one call at a time. */
    const readFile = fs.readFile.bind(fs), writeFile = fs.writeFile.bind(fs), mkdir = fs.mkdir.bind(fs);
    let job = null;
    fs.readFile = (abs) => {
        if (fs.lookup(abs)) return readFile(abs);
        const given = job.files.get(abs);
        if (given && given.error) throw new FsError(given.error, abs);
        job.need.add(abs);
        throw new FsError("ENOENT", abs);
    };
    fs.writeFile = (abs, data, options = {}) => {
        mkdir(VFS.split(abs)[0], { parents: true });
        const bytes = typeof data === "string" ? enc(data) : data;
        const done = writeFile(abs, bytes, options);
        job.write.push({ path: abs, data: bytes.slice(), append: !!options.append });
        return done;
    };
    fs.mkdir = (abs, options = {}) => {
        job.mkdir.push(abs);
        return mkdir(abs, { ...options, parents: true });
    };

    /* The names a lab machine links to its cyberchef command: every operation,
       under its plain name and under the name the CTF Terminal gives it. */
    const names = [...new Set(["chef", "ops", "recipe", ...registry.list.flatMap((op) => [op.slug, op.command || op.slug])])].sort();

    const help = () => `cyberchef runs the ${registry.list.length} operations of CyberChef ${build.version} in this lab machine.
The page that holds the machine does the work, so nothing leaves the browser.

  cyberchef OPERATION [options]    run one operation       echo hello | cyberchef to-base64
  cyberchef ops WORDS              find an operation       cyberchef ops aes decrypt
  cyberchef OPERATION --help       the options of one operation
  cyberchef -r 'RECIPE'            run a recipe copied from CyberChef (its text or JSON form)
  cyberchef -f FILE                run a recipe kept in a file
  cyberchef recipe                 show the last recipe, as a command and as CyberChef saves it

The input comes from a pipe, from < FILE, from -i FILE or from -s 'TEXT'.
-o FILE keeps the result, -x FOLDER saves file results, --exact keeps a final newline of the input.

Every operation is also a command of its own: to-base64, from-hex, magic, xor.
When Linux has a program of the same name, the Linux program runs: gzip is Linux,
and cyberchef gzip is CyberChef. The operations that use the network are turned off here.
`;

    const opHelp = (words, io) => {
        if (!words.length) { io.err.write("cyberchef: name an operation. For example: cyberchef man from-base64\n"); return 1; }
        const found = findOp(registry, words.join(" "));
        if (found.op) return sh.invoke(["chef", found.op.slug, "--help"], io);
        io.err.write(`cyberchef: no operation is called ${words.join(" ")}\n`);
        if (found.others.length) io.err.write("Did you mean: " + found.others.slice(0, 12).map((op) => op.slug).join(", ") + (found.others.length > 12 ? ", ..." : "") + "\n");
        else io.err.write("Search with: cyberchef ops WORD. The manual pages of Linux are read with: man NAME\n");
        return 1;
    };

    const dispatch = (name, argv, io) => {
        if (name === "cyberchef" || name === "chef") {
            const a = argv[0];
            if (a === undefined || a === "-h" || a === "--help" || (a === "help" && argv.length === 1)) { io.out.write(help()); return 0; }
            if (a === "--version" || a === "version") { io.out.write(`CyberChef ${build.version}, run by the CTF Terminal for this lab machine\n`); return 0; }
            if (a === "--names") { io.out.write(names.join("\n") + "\n"); return 0; }
            if (a === "ops" || a === "recipe") return sh.invoke([a, ...argv.slice(1)], io);
            if (a === "man" || a === "help") return opHelp(argv.slice(1), io);
            return sh.invoke(["chef", ...argv], io);
        }
        if (name === "ops" || name === "recipe") return sh.invoke([name, ...argv], io);
        const own = sh.commands.get(name);
        if (own && own.group === "chef" && own.op) return sh.invoke([name, ...argv], io);
        return sh.invoke(["chef", name, ...argv], io);
    };

    let queue = Promise.resolve(), running = false;

    /** Run one call. `request`: { name, argv, cwd, stdin, outTty, errTty, cols,
        files (Map: path -> { data } or { error }) }. `stdin` is bytes, or null
        when nothing is piped in, or STDIN when the machine will read it only if
        the command wants it. Gives { need: [paths] } when the command reads
        files the machine has not sent yet (STDIN among them for its standard
        input): send them and run the call again. Else gives
        { status, out, err, mkdir: [paths], write: [{ path, data, append }] }. */
    const run = (request) => {
        const turn = queue.then(async () => {
            job = { files: request.files || new Map(), need: new Set(), write: [], mkdir: [] };
            const cwd = fs.resolve(request.cwd || "/", "/");
            fs.restore({ version: 1, dirs: [], files: [] });
            mkdir(cwd, { parents: true });
            for (const [path, item] of job.files) {
                if (!item.data) continue;
                mkdir(VFS.split(path)[0], { parents: true });
                writeFile(path, item.data);
            }
            sh.cwd = cwd;
            sh.interrupted = false;
            cols = Math.min(Math.max(Number(request.cols) || 80, 20), 500);
            let stdin;
            if (request.stdin === STDIN) {
                /* The machine has not read its standard input yet. It does when the command wants it. */
                stdin = new Stream(new Uint8Array(0), false);
                stdin.rest = () => { job.need.add(STDIN); return new Uint8Array(0); };
                stdin.line = () => { job.need.add(STDIN); return null; };
            } else stdin = request.stdin ? new Stream(request.stdin, false) : new Stream(new Uint8Array(0), true);
            const io = {
                stdin,
                out: new Sink(!!request.outTty),
                err: new Sink(!!request.errTty),
            };
            let status;
            running = true;
            try { status = await dispatch(String(request.name || "cyberchef").replace(/^.*\//, ""), (request.argv || []).map(String), io); }
            catch (e) {
                if (e instanceof Interrupt) status = 130;
                else { io.err.write(`cyberchef: ${e && e.message ? e.message : e}\n`); status = 1; }
            }
            running = false;
            if (job.need.size && status !== 130) return { need: [...job.need] };
            return { status: typeof status === "number" ? status : 0, out: io.out.bytes(), err: io.err.bytes(), mkdir: job.mkdir, write: job.write };
        });
        queue = turn.catch(() => {});
        return turn;
    };

    /** Stop the call that is running now. */
    const stop = () => { if (running) { sh.interrupt(); engine.cancel(); } };

    return { run, stop, names, version: build.version, operations: registry.list.length, site: SITE, text: (value) => enc(value) };
}
