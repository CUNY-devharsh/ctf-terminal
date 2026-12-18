/* Carries the calls of the cyberchef command of a lab machine to the runner
   (runner.js) and the answers back.

   The command and this file meet in one folder, through a few small files. A
   file operation is slow in an emulated machine, so a call uses as few as it
   can. For a call R (a name the command makes up):

     the command writes   R.req    who calls, and its standard input
     this file writes     R.ack    at once: the page is listening
     when the command reads files the page does not have yet
     this file writes     R.nK     their paths (round K)
     the command writes   R.gK     those files
     this file writes     R.res    the exit status, the output, files to write
     the command removes  R.req    when it has its answer
     the command writes   R.stop   when it is stopped (Ctrl-C)

   Every file starts with one line: the words "cyberchef 1" and the lengths of
   its parts, in bytes. The parts follow. So a reader knows when a file is whole.

     R.req    head, input       head: name, folder, input (0 none, 1 here, 2 on
                                request), output is a screen, messages are a
                                screen, columns, count of words, the words
     R.nK     paths
     R.gK     notes, then the files one after the other
                                notes: for each path "f" or "e" (cannot be
                                read, the file is the reason), and its length
     R.res    notes, output, messages, then the files to write
                                notes: status, 1 when this side removes the
                                files of the call, count of folders, the
                                folders, count of files, for each file its
                                path, "w" or "a" (append), and its length

   A list is joined by NUL bytes. Where this side cannot remove files (the
   32-bit machine), the command removes them itself.

   The folder is reached through `link`, which differs with the kind of machine:
     list()              the names in the folder, or null while there is none
     read(name)          the bytes of a file, or null
     write(name, bytes)  make a file
     remove(name)        take a file away (not every kind of machine has this) */

const MAGIC = "cyberchef 1";
/* The word that stands for the standard input of the command where a path would be.
   runner.js has the same word. It is not taken from there, so that the page of a
   machine loads the runner only when the first call comes. */
const STDIN = "stdin:";
const enc = (text) => new TextEncoder().encode(text);
const dec = (bytes) => new TextDecoder().decode(bytes);
const EMPTY = new Uint8Array(0);
const ROUNDS = 6, TRIES = 400;

/** The parts of a file, or null while it is not whole. The bytes after the last part come as one more part. */
function parts(bytes) {
    if (!bytes) return null;
    const end = bytes.indexOf(10);
    if (end < 0 || end > 200) return null;
    const m = new RegExp(`^${MAGIC}((?: \\d+)+)$`).exec(dec(bytes.subarray(0, end)));
    if (!m) return null;
    const out = [];
    let at = end + 1;
    for (const size of m[1].trim().split(" ").map(Number)) {
        if (at + size > bytes.length) return null;
        out.push(bytes.subarray(at, at + size));
        at += size;
    }
    out.push(bytes.subarray(at));
    return out;
}

/** A file from its parts. `sized` parts are named in the first line, the rest follow. */
function file(sized, rest = []) {
    const head = enc(`${MAGIC} ${sized.map((part) => part.length).join(" ")}\n`);
    const all = [head, ...sized, ...rest];
    const bytes = new Uint8Array(all.reduce((n, part) => n + part.length, 0));
    let at = 0;
    for (const part of all) { bytes.set(part, at); at += part.length; }
    return bytes;
}

export function startBridge(link, { every = 25 } = {}) {
    let runner = null, ready = false;
    /** The runner, loaded with the first call. A failed load is tried again with the next call. */
    const getRunner = () => {
        if (!runner) runner = import("./runner.js").then((m) => m.createRunner()).then((r) => { ready = true; return r; }, (e) => { runner = null; throw e; });
        return runner;
    };

    const calls = new Map();        /* id -> { request, paths, tries } */
    const busy = new Set(), told = new Set();
    let current = null, line = Promise.resolve();

    const finish = async (id, result) => {
        const dirs = [...new Set(result.mkdir || [])], writes = result.write || [];
        const notes = [result.status, link.remove ? 1 : 0, dirs.length, ...dirs, writes.length, ...writes.flatMap((w) => [w.path, w.append ? "a" : "w", w.data.length])];
        await link.write(`${id}.res`, file([enc(notes.join("\0")), result.out || EMPTY, result.err || EMPTY], writes.map((w) => w.data)));
        calls.delete(id);
    };
    const refuse = (id, text) => finish(id, { status: 1, err: enc(`cyberchef: ${text}\n`) });
    /** The file is not whole yet: look again on the next pass, but not for ever. */
    const later = (id) => {
        const call = calls.get(id) || {};
        call.tries = (call.tries || 0) + 1;
        calls.set(id, call);
        return call.tries > TRIES ? refuse(id, "the page could not read this call") : null;
    };

    /** One step of a call: its start (round 0) or the files it sent in a later round. */
    const step = async (id, round) => {
        let call = calls.get(id);
        if (round === 0) {
            const p = parts(await link.read(`${id}.req`));
            if (!p || p.length !== 3) return later(id);
            const f = dec(p[0]).split("\0");
            const [name, cwd, input, outTty, errTty, cols, count] = f;
            const argv = f.slice(7);
            if (f.length < 7 || argv.length !== Number(count)) return refuse(id, "the page could not read the words of this call");
            const stdin = input === "1" ? p[1].slice() : input === "2" ? STDIN : null;
            call = { request: { name, argv, cwd, stdin, outTty: outTty === "1", errTty: errTty === "1", cols: Number(cols) || 80, files: new Map() }, paths: [] };
            calls.set(id, call);
        } else {
            if (!call || !call.request) return refuse(id, "the page lost this call. Run it again.");
            const p = parts(await link.read(`${id}.g${round}`));
            if (!p || p.length !== 2) return later(id);
            const notes = p[0].length ? dec(p[0]).split("\0") : [];
            let at = 0;
            for (let k = 0; k < call.paths.length; k++) {
                const kind = notes[2 * k], size = Number(notes[2 * k + 1]) || 0, path = call.paths[k];
                if (at + size > p[1].length) return later(id);
                const body = p[1].slice(at, at + size);
                at += size;
                if (path === STDIN) call.request.stdin = kind === "f" ? body : EMPTY;
                else call.request.files.set(path, kind === "f" ? { data: body } : { error: dec(body) || "ENOENT" });
            }
        }
        /* One call at a time, in the order they came. */
        const turn = line.then(async () => {
            if (calls.get(id) !== call) return null;        /* the command went away while this call waited its turn */
            const r = await getRunner();
            current = { id, runner: r };
            try { return await r.run(call.request); } finally { current = null; }
        });
        line = turn.catch(() => {});
        let result;
        try { result = await turn; }
        catch (e) { return refuse(id, `CyberChef did not start on this page: ${e && e.message ? e.message : e}`); }
        if (!result) return null;
        if (!result.need) return finish(id, result);
        if (round >= ROUNDS) return refuse(id, "this call asks for files again and again");
        call.paths = result.need;
        return link.write(`${id}.n${round + 1}`, file([enc(result.need.join("\0"))]));
    };

    const forget = (id, endings) => {
        calls.delete(id);
        told.delete(id);
        if (link.remove) for (const ending of endings) Promise.resolve(link.remove(`${id}.${ending}`)).catch(() => {});
    };

    let passing = false;
    const pass = async () => {
        if (passing) return;
        passing = true;
        try {
            const names = await link.list();
            if (!names) return;
            const found = new Map();        /* id -> the endings of its files */
            for (const name of names) {
                const m = /^(\d+-\d+-\d+)\.(.+)$/.exec(name);
                if (!m) continue;
                if (!found.has(m[1])) found.set(m[1], new Set());
                found.get(m[1]).add(m[2]);
            }
            /* A call whose request is gone has no reader any more: its command was stopped or killed,
               and its files were cleared (by the next command, if not by this side). Stop working on it. */
            if (current && !(found.has(current.id) && found.get(current.id).has("req"))) current.runner.stop();
            for (const [id, has] of found) {
                if (has.has("stop")) {
                    /* The command was stopped and is gone. */
                    if (current && current.id === id) current.runner.stop();
                    else if (!busy.has(id)) forget(id, has);
                    continue;
                }
                if (!has.has("req")) {
                    /* The command has its answer and is gone, or it gave up. */
                    if (!busy.has(id)) forget(id, has);
                    continue;
                }
                if (has.has("res") || busy.has(id)) continue;
                let round = 0;
                while (has.has(`g${round + 1}`)) round++;
                if (has.has(`n${round + 1}`)) continue;         /* the command has not sent those files yet */
                busy.add(id);
                if (!told.has(id) && !has.has("ack")) { told.add(id); Promise.resolve(link.write(`${id}.ack`, enc(ready ? "ready" : "starting"))).catch(() => {}); }
                step(id, round)
                    .catch((e) => refuse(id, `the page failed: ${e && e.message ? e.message : e}`).catch(() => {}))
                    .then(() => busy.delete(id));
            }
            for (const id of told) if (!found.has(id)) told.delete(id);
            for (const id of calls.keys()) if (!found.has(id)) calls.delete(id);
        } catch (e) { /* the next pass tries again */ } finally { passing = false; }
    };

    /* A worker keeps time, because the timers of a page slow down when its tab is hidden. */
    let stop;
    try {
        const address = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${every});`], { type: "text/javascript" }));
        const clock = new Worker(address);
        clock.onmessage = pass;
        stop = () => clock.terminate();
    } catch (e) {
        const timer = setInterval(pass, every);
        stop = () => clearInterval(timer);
    }
    /** What this side is doing, for a look from the console of the page: window.labCyberchef.state() */
    const state = () => ({ ready, current: current ? current.id : null, busy: [...busy], calls: [...calls].map(([id, call]) => ({ id, round: call.paths ? call.paths.length : null, tries: call.tries || 0, argv: call.request ? call.request.argv : null })) });
    return { stop, runner: getRunner, state };
}
