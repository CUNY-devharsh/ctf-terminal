/* Starts the page: file system, shell, CyberChef, terminal and side panel. */

import { VFS } from "./vfs.js";
import { Shell, Stream, Sink, Incomplete, UsageError, quote } from "./shell.js";
import { parse, wordAt } from "./shell-parse.js";
import { registerCore, getopt } from "./cmds-core.js";
import { registerChef, GROUPS, commandEntries, searchEntries } from "./cmds-chef.js";
import { registerExtra } from "./cmds-extra.js";
import { registerManual, PAGES, pageOf, manualPage } from "./manual.js";
import { buildRegistry, recipeToChef, recipeToCommand } from "./chef-ops.js";
import { ChefEngine } from "./chef-engine.js";
import { Term } from "./term.js";
import { enc, dec, show, bin, looksBinary, humanSize } from "./bytes.js";
import { loadFiles, saveFiles, forgetFiles, storageEstimate } from "./store.js";
import { SEED } from "./seed.js";

const $ = (id) => document.getElementById(id);
const CHEF = new URL("../cyberchef", import.meta.url).href;
const HOME = "/home/kali";
const KALI_PAGE = "/cyber-labs/";

/* Programs people try that need a real Linux machine, or have a close match here. */
const REAL = "nmap nc ncat netcat ssh scp ftp telnet dig nslookup whois traceroute msfconsole msfvenom hydra john hashcat sqlmap gobuster dirb ffuf nikto wireshark tshark tcpdump gdb radare2 r2 objdump readelf ltrace strace gcc g++ make python python2 python3 pip pip3 perl ruby php node npm java javac go cargo docker git apt apt-get dpkg systemctl service netstat ss ps top htop kill mount su passwd openssl steghide zsteg stegsolve foremost volatility aircrack-ng burpsuite".split(" ");
const CLOSE = {
    ipconfig: "That is the Windows name. Here it is: ifconfig, or ip addr",
    arp: "Try: ip neigh",
    route: "Try: ip route",
    openssl: "Look for the operation instead: ops aes, ops rsa, ops x509, ops hmac",
    steghide: "Try: ops lsb, ops bit plane, ops exif, or binwalk FILE",
    zsteg: "Try: extract-lsb < IMAGE, view-bit-plane < IMAGE",
    stegsolve: "Try: view-bit-plane < IMAGE, split-colour-channels < IMAGE",
    foremost: "Try: binwalk -e FILE",
    objdump: "Try: ndisasm -b 64 FILE for raw machine code, and readelf -a FILE for the parts of a program file.",
    john: "Try: hashid HASH to name the hash. Cracking needs a real machine.",
    hashcat: "Try: hashid HASH to name the hash. Cracking needs a real machine.",
    python: "There is no Python here. Shell arithmetic handles big numbers: echo $((2**128 % 97))",
    python3: "There is no Python here. Shell arithmetic handles big numbers: echo $((2**128 % 97))",
    apt: "Nothing to install: every tool of this terminal is already here. Type help.",
    "apt-get": "Nothing to install: every tool of this terminal is already here. Type help.",
    git: "No network tools here. Send files with the Send a file button.",
};

function setStatus(text, state = "") {
    $("status-text").textContent = text;
    $("status-dot").className = "vm-dot" + (state ? " " + state : "");
}
function note(text, bad = false) {
    const el = $("note");
    el.textContent = text;
    el.className = "vm-note" + (bad ? " bad" : "");
}

async function boot() {
    setStatus("Loading the list of operations.");
    const getJson = async (name) => { const r = await fetch(`${CHEF}/${name}`); if (!r.ok) throw new Error(`${name}: ${r.status}`); return r.json(); };
    const [config, categories, build] = await Promise.all([getJson("OperationConfig.json"), getJson("Categories.json"), getJson("build.json")]);
    const registry = buildRegistry(config, categories);

    /* ------------------------------------------------------ the files */
    const fs = new VFS();
    let stored = false, saveTimer = null;
    const seed = () => {
        fs.mkdir(HOME + "/samples", { parents: true });
        fs.mkdir("/tmp", { parents: true });
        for (const [name, content] of SEED) {
            const data = typeof content === "string" ? enc(content) : Uint8Array.from(atob(content.base64), (ch) => ch.charCodeAt(0));
            fs.writeFile(`${HOME}/${name}`, data);
        }
    };
    try {
        const saved = await loadFiles();
        if (saved && saved.version === 1) { fs.restore(saved); stored = true; }
    } catch (e) { stored = false; }
    if (!fs.isDir(HOME)) seed();
    if (!fs.isDir("/tmp")) fs.mkdir("/tmp", { parents: true });
    let storageWorks = true;
    const saveNow = async () => {
        saveTimer = null;
        try { await saveFiles(fs.snapshot()); storageWorks = true; $("saved").textContent = "Files are kept in this browser."; }
        catch (e) { if (storageWorks) $("saved").textContent = "This browser does not keep the files (a private window does that). Download what you need."; storageWorks = false; }
    };
    fs.onChange = () => { if (saveTimer) clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 700); };
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && saveTimer) { clearTimeout(saveTimer); saveNow(); } });
    saveNow();

    /* --------------------------------------------------- the terminal */
    const xterm = new window.Terminal({
        cursorBlink: true, fontSize: 15, lineHeight: 1.15, scrollback: 5000, convertEol: false, allowProposedApi: true, screenReaderMode: true,
        fontFamily: 'ui-monospace, "Cascadia Mono", "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", "Liberation Mono", monospace',
        theme: {
            background: "#23252e", foreground: "#ffffff", cursor: "#ffffff", selectionBackground: "#4a5a8a",
            black: "#1f2229", red: "#e04848", green: "#5ebdab", yellow: "#fea44c", blue: "#4a8df6", magenta: "#b07cd0", cyan: "#49aee6", white: "#e6e6e6",
            brightBlack: "#7e8597", brightRed: "#ff6b6b", brightGreen: "#47d4b9", brightYellow: "#ffb86c", brightBlue: "#5c9dff", brightMagenta: "#c792ea", brightCyan: "#56c8f5", brightWhite: "#ffffff",
        },
    });
    /* Ctrl+C copies when text is selected, and stops a command when nothing is.
       Ctrl+V pastes. On a Mac, Cmd+C and Cmd+V do this without help. */
    let toggleFull = () => {};
    xterm.attachCustomKeyEventHandler((event) => {
        /* Alt+Enter (Option+Enter on a Mac) switches full screen on and off. */
        if (event.key === "Enter" && event.altKey && !event.ctrlKey && !event.metaKey) { if (event.type === "keydown") toggleFull(); return false; }
        if (event.type !== "keydown" || !event.ctrlKey || event.altKey || event.metaKey) return true;
        const key = event.key.toLowerCase();
        if (key === "c" && (event.shiftKey || xterm.hasSelection())) { setTimeout(() => xterm.clearSelection(), 50); return false; }
        if (key === "v") return false;
        return true;
    });
    const fit = new window.FitAddon.FitAddon();
    xterm.loadAddon(fit);
    xterm.open($("terminal"));
    const refit = () => { try { fit.fit(); } catch (e) { /* the terminal is hidden */ } };
    refit();
    new ResizeObserver(refit).observe($("screen"));
    const term = new Term(xterm);
    try { term.history = JSON.parse(localStorage.getItem("ctf-terminal-history") || "[]").filter((line) => typeof line === "string").slice(-500); } catch (e) { term.history = []; }

    /* ------------------------------------------------------ CyberChef */
    /* CyberChef says what it is doing. Show that only when it takes a moment. */
    let statusTimer = null, started = false;
    const chefStatus = (text) => {
        if (statusTimer) { clearTimeout(statusTimer); statusTimer = null; }
        if (!started) return;
        if (text) statusTimer = setTimeout(() => setStatus(String(text).replace(/\.*$/, "") + "."), 300);
        else setStatus("Ready.", "running");
    };
    const engine = new ChefEngine(CHEF, { onStatus: chefStatus });
    const host = {
        lastBake: null,
        chefVersion: build.version,
        cols: () => term.cols(),
        clear: () => term.clear(),
        version: () => `CyberChef ${build.version}`,
        storage: storageEstimate,
        saveHistory: () => { try { localStorage.setItem("ctf-terminal-history", JSON.stringify(term.history.slice(-500))); } catch (e) { /* no storage */ } },
        hint(name) {
            if (CLOSE[name]) return CLOSE[name];
            if (REAL.includes(name)) return `${name} needs a real Linux machine. This terminal has the everyday commands and every CyberChef operation.\nReal Kali in a tab: ${location.origin}${KALI_PAGE}`;
            const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
            const near = key.length >= 3 ? registry.list.filter((op) => op.slug.replace(/-/g, "").includes(key)).slice(0, 8) : [];
            return near.length ? "Did you mean: " + near.map((op) => op.command || op.slug).join(", ") : "Type help, or find an operation with: ops WORD";
        },
        async readLine(prompt) { const r = await term.readLine({ prompt: prompt || "" }); if (r.interrupt) { sh.interrupt(); return null; } return r.eof ? null : r.line; },
        async readInput() {
            const parts = [];
            for (;;) { const r = await term.readLine({ prompt: "" }); if (r.interrupt) { sh.interrupt(); break; } if (r.eof) break; parts.push(r.line + "\n"); }
            return enc(parts.join(""));
        },
        onExit() { term.write("This terminal is the whole page, so there is nothing to exit to. Close the tab to leave. Your files stay in this browser.\n"); },
        view(html, title, open) { panel.showHtml(html, title, open); },
        text(text, title) { panel.showText(text, title); },
        rows: () => xterm.rows,
    };
    Object.defineProperty(host, "lastBake", { get() { return this._last || null; }, set(value) { this._last = value; panel.recipeChanged(); } });
    const sh = new Shell({ fs, home: HOME, host });
    sh.history = term.history;
    registerCore(sh);
    const chef = registerChef(sh, registry, engine, host);
    registerExtra(sh, registry, chef, host);
    chef.nameTheRest();
    registerManual(sh);
    sh.aliases.set("ll", "ls -l");
    sh.aliases.set("la", "ls -A");
    sh.aliases.set("l", "ls -CF");
    let interrupts = 0;         /* counts Ctrl+C, for what waits on the browser and not on the shell */
    term.onInterrupt = () => { interrupts++; sh.interrupt(); engine.cancel(); };

    /* ---------------------------------------------- commands of the page */
    const page = (name, summary, run) => sh.register(name, run, { summary, group: "page" });
    const download = (name, bytes) => {
        const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
        const a = document.createElement("a");
        a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    };
    /* Files from the computer land in dir. A file of a chosen folder keeps its place in that folder. */
    const takeFiles = async (files, dir) => {
        const names = [];
        for (const file of files) {
            const data = new Uint8Array(await file.arrayBuffer());
            const inFolder = file.webkitRelativePath && file.webkitRelativePath.includes("/") ? file.webkitRelativePath.split("/").filter((part) => part && part !== "." && part !== "..") : null;
            const abs = inFolder ? fs.resolve(inFolder.join("/"), dir) : fs.resolve(file.name.replace(/[/\\]/g, "_"), dir);
            if (inFolder) fs.mkdir(VFS.split(abs)[0], { parents: true });
            fs.writeFile(abs, data);
            names.push(inFolder ? inFolder.join("/") : file.name);
        }
        return names;
    };
    /* The file dialog of the browser: for files, or for one folder with all that is in it.
       Every call has an input of its own, so nothing of an earlier dialog is left over.
       Ctrl+C ends the wait with no files: a browser may not open its dialog, or may not
       say that it was closed, and then no event comes. */
    const pickFiles = (folder = false) => new Promise((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.hidden = true;
        input.webkitdirectory = folder;
        input.multiple = !folder;
        document.body.appendChild(input);
        const at = interrupts;
        let over = false;
        const done = (stopped) => {
            if (over) return;
            over = true;
            clearInterval(watch);
            const files = stopped ? [] : [...input.files];
            input.remove();
            resolve(files);
        };
        input.addEventListener("change", () => done(false));
        input.addEventListener("cancel", () => done(false));
        const watch = setInterval(() => { if (interrupts !== at) done(true); }, 100);
        input.click();
    });
    /* A folder leaves the terminal as one zip file, made by the zip command. */
    const zipOf = async (abs, io) => {
        const [parent, name] = VFS.split(abs);
        const temp = `/tmp/.send-${Date.now()}-${name}.zip`;
        const cwd = sh.cwd;
        let status;
        try { sh.cwd = parent; status = await sh.invoke(["zip", "-q", "-r", temp, name], { stdin: new Stream(new Uint8Array(0), true), out: new Sink(false), err: io.err }); }
        finally { sh.cwd = cwd; }
        if (status !== 0 || !fs.isFile(temp)) return null;
        const data = fs.readFile(temp);
        fs.remove(temp);
        return data;
    };
    page("upload", "send files from your computer to this folder; upload -r sends a whole folder", async (c) => {
        const { o } = getopt(c.args, "r", "", { recursive: "r" });
        const picked = await pickFiles(!!o.r);
        sh.check();
        const names = await takeFiles(picked, sh.cwd);
        if (!names.length) { c.err(`upload: no ${o.r ? "folder" : "file"} was chosen\n`); return 1; }
        c.out(names.map((name) => `received ${name}\n`).join(""));
        return 0;
    });
    page("download", "save a file or a folder of this terminal on your computer: download FILE", async (c) => {
        if (!c.args.length) throw new UsageError("usage: download FILE...");
        for (const name of c.args) {
            const abs = c.path(name);
            if (fs.isDir(abs)) {
                const data = await zipOf(abs, c.io);
                if (!data) { c.err(`download: ${name} could not be packed into a zip file\n`); return 1; }
                download((VFS.split(abs)[1] || "files") + ".zip", data);
                c.out(`sent the folder ${name} to your browser's downloads as ${(VFS.split(abs)[1] || "files")}.zip\n`);
                continue;
            }
            download(VFS.split(abs)[1], fs.readFile(abs));
            c.out(`sent ${name} to your browser's downloads\n`);
        }
        return 0;
    });
    /* scp: between this terminal and the computer it runs on. A web page cannot reach another machine. */
    const HERE = /^(?:[^@/:]+@)?(computer|local|host|pc):(.*)$/i, ELSEWHERE = /^[^/:]+:/;
    page("scp", "copy files between this terminal and your computer: scp FILE computer:   scp computer: .", async (c) => {
        const { o, rest } = getopt(c.args, "rpqvC346BOTR", "PiolcFJSDX", { recursive: "r" });
        if (rest.length < 2) throw new UsageError("usage: scp [-r] FILE... computer:     to your computer\n       scp [-r] computer: [FOLDER]      from your computer\ncomputer: is the machine you sit at. A web page cannot copy to other machines.");
        const target = rest[rest.length - 1], sources = rest.slice(0, -1);
        const said = (line) => { if (!o.q) c.out(line + "\n"); };
        const other = rest.find((word) => !HERE.test(word) && ELSEWHERE.test(word));
        if (other) {
            c.err(`scp: cannot reach ${other.split(":")[0]}: a web page cannot open a connection to another machine, so there is no SSH here.\nHere scp moves files between this terminal and your own computer:\n  scp notes.txt computer:      save a file in your downloads\n  scp -r work computer:        save a folder, as work.zip\n  scp computer: .              choose files on your computer and bring them here\nTo use the files on another machine, bring them to your computer first.\n`);
            return 255;
        }
        const toComputer = HERE.exec(target);
        const fromComputer = sources.filter((word) => HERE.test(word));
        if (toComputer && fromComputer.length) { c.err("scp: both ends are your computer. Name a file of this terminal on one side.\n"); return 1; }
        if (toComputer) {
            const wanted = toComputer[2].replace(/^.*\//, "");
            let status = 0;
            for (const name of sources) {
                const abs = c.path(name);
                if (!fs.exists(abs)) { c.err(`scp: ${name}: No such file or directory\n`); status = 1; continue; }
                const base = VFS.split(abs)[1] || "files";
                if (fs.isDir(abs)) {
                    if (!o.r) { c.err(`scp: ${name} is a folder. Add -r to send it with all that is in it.\n`); status = 1; continue; }
                    const data = await zipOf(abs, c.io);
                    if (!data) { c.err(`scp: ${name} could not be packed into a zip file\n`); status = 1; continue; }
                    const as = (sources.length === 1 && wanted ? wanted.replace(/\.zip$/i, "") : base) + ".zip";
                    download(as, data);
                    said(`${as.padEnd(30)} 100% ${humanSize(data.length).padStart(7)}   in your downloads (the folder ${name}, as a zip file)`);
                    continue;
                }
                const data = fs.readFile(abs), as = sources.length === 1 && wanted ? wanted : base;
                download(as, data);
                said(`${as.padEnd(30)} 100% ${humanSize(data.length).padStart(7)}   in your downloads`);
            }
            return status;
        }
        if (fromComputer.length) {
            if (fromComputer.length !== sources.length) { c.err("scp: name either files of your computer or files of this terminal before the target, not both.\n"); return 1; }
            const dest = c.path(target);
            const files = await pickFiles(!!o.r);
            sh.check();
            if (!files.length) { c.err(`scp: no ${o.r ? "folder" : "file"} was chosen\n`); return 1; }
            if (!fs.isDir(dest)) {
                if (o.r || files.length > 1) { c.err(`scp: ${target}: Not a directory\n`); return 1; }
                fs.writeFile(dest, new Uint8Array(await files[0].arrayBuffer()));
                said(`${files[0].name.padEnd(30)} 100% ${humanSize(files[0].size).padStart(7)}   saved as ${target}`);
                return 0;
            }
            const names = await takeFiles(files, dest);
            names.forEach((name, k) => said(`${name.padEnd(30)} 100% ${humanSize(files[k].size).padStart(7)}`));
            return 0;
        }
        /* No computer on either side: a copy inside the terminal, as scp does between two local paths. */
        return sh.invoke(["cp", ...(o.r ? ["-r"] : []), ...(o.p ? ["-p"] : []), ...rest], c.io);
    });
    const edit = (c) => {
        if (!c.args.length) throw new UsageError(`usage: ${c.name} FILE`);
        const abs = c.path(c.args[c.args.length - 1]);
        if (fs.isDir(abs)) { c.err(`${c.name}: ${c.args[0]} is a folder\n`); return 1; }
        if (fs.exists(abs) && looksBinary(fs.readFile(abs))) { c.err(`${c.name}: ${c.args[0]} is not text. Look at it with xxd.\n`); return 1; }
        panel.edit(abs);
        c.out(`${c.args[c.args.length - 1]} is open in the editor beside the terminal.\n`);
        return 0;
    };
    for (const name of ["edit", "nano", "vi", "vim"]) page(name, "edit a text file in the editor beside the terminal", edit);
    page("view", "show an image or a text file, or the last table or image result, beside the terminal", (c) => {
        if (!c.args.length) { if (!panel.hasHtml()) { c.err("view: nothing to show yet. Give a file: view FILE\n"); return 1; } panel.open("view"); return 0; }
        const abs = c.path(c.args[0]), data = fs.readFile(abs);
        const name = VFS.split(abs)[1];
        const type = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", webp: "image/webp", svg: "image/svg+xml", ico: "image/x-icon" }[name.split(".").pop().toLowerCase()];
        if (type) panel.showImage(data, type, name);
        else if (!looksBinary(data)) panel.showText(show(data), name);
        else { c.err(`view: ${c.args[0]} is neither an image nor text. Try: file ${quote(c.args[0])}\n`); return 1; }
        return 0;
    });
    page("cyberchef", "open the CyberChef page with the last recipe and input", (c) => {
        panel.open("ops");
        c.out(`${panel.chefLink()}\nThe CyberChef page button above the terminal opens the same address.\n`);
        return 0;
    });

    /* --------------------------------------------------- Tab completion */
    const commandNames = () => [...new Set([...sh.commands.keys(), ...sh.aliases.keys(), ...sh.functions.keys()])].sort();
    term.completer = (line, pos) => {
        const at = wordAt(line, pos);
        const text = at.text;
        if (/["'`$\\]/.test(text)) return null;
        const item = (word, suffix = " ", shown) => ({ text: word, suffix, show: shown });
        if (at.first && !text.includes("/")) return { start: at.start, list: commandNames().filter((name) => name.startsWith(text)).map((name) => item(name)) };
        const cmd = at.command ? sh.commands.get(sh.aliases.has(at.command) ? sh.aliases.get(at.command).split(" ")[0] : at.command) : null;
        if (!at.afterRedirect && text.startsWith("--")) {
            let op = cmd && cmd.op ? registry.byName.get(cmd.op) : null;
            if (!op && at.command === "chef") { const words = line.slice(0, at.start).trim().split(/\s+/); if (words[1]) op = registry.bySlug.get(words[1]) || null; }
            if (!op) {
                /* An everyday command: the long options its manual page names. */
                const known = cmd && sh.flagsOf ? sh.flagsOf(cmd.name).filter((flag) => flag.startsWith("--")) : [];
                if (!known.length) return null;
                if (!known.includes("--help") && sh.helpSwitch(cmd)) known.push("--help");
                return { start: at.start, list: known.filter((flag) => flag.startsWith(text)).map((flag) => item(flag)) };
            }
            const flags = [];
            for (const arg of op.args) { if (arg.type === "label") continue; flags.push("--" + arg.flag); if (arg.type === "boolean") flags.push("--no-" + arg.flag); }
            flags.push("--help");
            return { start: at.start, list: flags.filter((flag) => flag.startsWith(text)).map((flag) => item(flag)) };
        }
        if (!at.afterRedirect && (at.command === "man" || at.command === "help" || at.command === "chef" || at.command === "type" || at.command === "which") && !text.includes("/")) {
            const names = at.command === "chef" ? registry.list.map((op) => op.slug) : commandNames();
            return { start: at.start, list: names.filter((name) => name.startsWith(text)).map((name) => item(name)) };
        }
        const slash = text.lastIndexOf("/");
        const dirText = slash < 0 ? "" : text.slice(0, slash + 1), base = text.slice(slash + 1);
        const dir = fs.resolve(dirText === "" ? "." : dirText.replace(/^~(?=\/)/, HOME), sh.cwd);
        if (!fs.isDir(dir)) return null;
        const list = [];
        for (const name of fs.readdir(dir)) {
            if (!name.startsWith(base) || (name.startsWith(".") && !base.startsWith("."))) continue;
            const isDir = fs.isDir(fs.resolve(name, dir));
            list.push(item(dirText + name.replace(/([ '"$&;()<>|*?[\]\\])/g, "\\$1"), isDir ? "/" : " ", name + (isDir ? "/" : "")));
        }
        return { start: at.start, list };
    };

    /* ----------------------------------------------------- side panel */
    const panel = makePanel({ registry, term, fs, sh, host, build });

    /* --------------------------------------------------------- toolbar */
    $("btn-send").addEventListener("click", async () => {
        const names = await takeFiles(await pickFiles(), sh.cwd);
        if (names.length) note(`Received ${names.join(", ")} in ${sh.cwd.replace(HOME, "~")}.`);
        term.focus();
    });
    $("screen").addEventListener("dragover", (event) => { event.preventDefault(); });
    $("screen").addEventListener("drop", async (event) => {
        event.preventDefault();
        const names = await takeFiles([...event.dataTransfer.files], sh.cwd);
        if (names.length) note(`Received ${names.join(", ")} in ${sh.cwd.replace(HOME, "~")}.`);
    });
    $("btn-get").addEventListener("click", () => {
        const dialog = $("get-dialog"), input = $("get-path");
        $("get-error").textContent = "";
        dialog.returnValue = "";
        dialog.showModal();
        input.focus(); input.select();
        dialog.addEventListener("close", () => {
            if (dialog.returnValue !== "ok" || input.value.trim() === "") { term.focus(); return; }
            const abs = fs.resolve(input.value.trim().replace(/^~(?=\/|$)/, HOME), sh.cwd);
            if (!fs.isFile(abs)) note(`There is no file ${input.value.trim()}.`, true);
            else { download(VFS.split(abs)[1], fs.readFile(abs)); note(`Sent ${input.value.trim()} to your downloads.`); }
            term.focus();
        }, { once: true });
    });
    $("btn-ops").addEventListener("click", () => { panel.toggle(); refit(); term.focus(); });

    /* Full screen: the terminal takes the whole window, and the whole screen where the browser allows that.
       The button, Alt+Enter and ?full in the address switch it on; the button, Alt+Enter and Esc (which ends
       the full screen of the browser) switch it off. The side panel steps aside and comes back when a command
       needs it, or with the Commands button. */
    const fullButton = $("btn-full");
    let panelWasOpen = true, wholeScreen = false;
    const setFull = (on, useScreen) => {
        const was = document.body.classList.contains("full");
        if (on === was) return;
        document.body.classList.toggle("full", on);
        fullButton.setAttribute("aria-pressed", on ? "true" : "false");
        fullButton.textContent = on ? "Leave full screen" : "Full screen";
        const open = !$("work").classList.contains("panel-closed");
        if (on) { panelWasOpen = open; if (open) panel.toggle(); }
        else if (panelWasOpen && !open) panel.toggle();
        try {
            const url = new URL(location.href);
            if (on) url.searchParams.set("full", "1"); else url.searchParams.delete("full");
            history.replaceState(null, "", url);
        } catch (e) { /* the address stays as it is */ }
        if (useScreen && on && document.documentElement.requestFullscreen && !document.fullscreenElement) {
            wholeScreen = true;
            document.documentElement.requestFullscreen().catch(() => { wholeScreen = false; });
        }
        if (!on && document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
        if (!on) wholeScreen = false;
        refit();
        term.focus();
    };
    toggleFull = () => setFull(!document.body.classList.contains("full"), true);
    fullButton.addEventListener("click", toggleFull);
    document.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && event.altKey && !event.ctrlKey && !event.metaKey && !event.target.closest("#terminal")) { event.preventDefault(); toggleFull(); }
    });
    document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && wholeScreen) setFull(false, false); });
    if (new URLSearchParams(location.search).has("full")) setFull(true, false);
    $("btn-help").addEventListener("click", () => { if (!term.submit("help")) note("Wait for the running command to finish, or press Ctrl+C."); term.focus(); });
    $("btn-reset").addEventListener("click", () => {
        const dialog = $("reset-dialog");
        dialog.returnValue = "";
        dialog.showModal();
        dialog.addEventListener("close", async () => {
            if (dialog.returnValue !== "ok") { term.focus(); return; }
            fs.onChange = null;
            if (saveTimer) clearTimeout(saveTimer);
            try { await forgetFiles(); localStorage.removeItem("ctf-terminal-history"); } catch (e) { /* nothing was stored */ }
            location.reload();
        }, { once: true });
    });
    for (const id of ["btn-send", "btn-get", "btn-ops", "btn-help", "btn-reset"]) $(id).disabled = false;

    /* For tests, and for the curious: the parts of the page, on window.ctf. */
    window.ctf = {
        sh, fs, term, engine, registry, host, panel, build,
        async run(source, stdin) {
            const o = new Sink(false), e = new Sink(false);
            const status = await sh.run(source, { stdin: stdin === undefined ? new Stream(new Uint8Array(0), true) : new Stream(enc(stdin)), out: o, err: e });
            return { out: show(o.bytes()), err: show(e.bytes()), status };
        },
        selectAll() { xterm.selectAll(); },
        manual: { PAGES, pageOf, manualPage },
        /** The switches a command accepts, as its code tells the option reader. Null when it reads its arguments by hand. */
        async spec(name) {
            let spec = null;
            getopt.trace = (given) => { if (!spec) spec = given; };
            try { await this.run(`${name} --zz-probe-zz`, ""); } finally { getopt.trace = null; }
            return spec;
        },
        screen() {
            const buffer = xterm.buffer.active, lines = [];
            for (let n = 0; n < buffer.length; n++) lines.push(buffer.getLine(n).translateToString(true));
            return lines.join("\n").replace(/\n+$/, "");
        },
    };

    /* ------------------------------------------------------- the loop */
    const out = new Sink(true, (bytes) => term.print(bytes));
    const err = new Sink(true, (bytes) => term.print(bytes));
    const head = () => {
        const where = sh.cwd === HOME ? "~" : sh.cwd.startsWith(HOME + "/") ? "~" + sh.cwd.slice(HOME.length) : sh.cwd;
        return `\x1b[32m┌──(\x1b[1;34m${sh.env.USER}㉿${sh.env.HOSTNAME}\x1b[0;32m)-[\x1b[1;37m${where}\x1b[0;32m]\x1b[0m`;
    };
    const TAIL = "\x1b[32m└─\x1b[1;34m$\x1b[0m ";

    const tips = [["help", "how it works"], ["ops base64", "find an operation"], ["magic < samples/layers.txt", "let CyberChef guess an encoding"], ["cat samples/README.txt", "practice files with flags"]];
    const wide = term.cols() >= 64;
    term.write(`\x1b[1mCTF Terminal\x1b[0m${wide ? "  " : "\n"}${sh.commands.size} commands${wide ? " in your browser" : ""}. ${registry.list.length} of them are the operations of CyberChef ${build.version}.\n\n` +
        tips.map(([command, what]) => (wide ? `  \x1b[36m${command.padEnd(28)}\x1b[0m${what}\n` : `\x1b[36m${command}\x1b[0m\n  ${what}\n`)).join("") + "\n" +
        (stored ? "Your files from last time are here.\n" : ""));
    setStatus("Starting CyberChef.");
    $("fact-version").textContent = build.version;
    engine.start().then(() => { started = true; setStatus("Ready.", "running"); window.ctf.ready = true; }, (e) => { setStatus("CyberChef did not start. The everyday commands still work.", "failed"); note(String(e.message || e), true); });
    term.focus();

    for (;;) {
        let source = "", first = true;
        for (;;) {
            const r = await term.readLine(first ? { head: head(), prompt: TAIL, history: true } : { prompt: "\x1b[2m>\x1b[0m ", history: false });
            first = false;
            if (r.interrupt) { source = ""; break; }
            if (r.eof) { if (source === "") host.onExit(); source = ""; break; }
            source += (source ? "\n" : "") + r.line;
            try { parse(source); break; } catch (e) { if (e instanceof Incomplete) continue; break; }
        }
        if (source.trim() === "") continue;
        if (term.history[term.history.length - 1] !== source) { term.history.push(source); host.saveHistory(); }
        note("");
        try { await sh.run(source, { stdin: new Stream(new Uint8Array(0), true), out, err }); }
        catch (e) { term.write(`\nzsh: ${e && e.message ? e.message : e}\n`); }
    }
}

/* ------------------------------------------------------------ side panel */

function makePanel({ registry, term, fs, sh, host, build }) {
    const tabs = { ops: $("tab-ops"), view: $("tab-view"), edit: $("tab-edit") };
    const panes = { ops: $("pane-ops"), view: $("pane-view"), edit: $("pane-edit") };
    const work = $("work");
    let lastHtml = null, editing = null;

    const open = (name) => {
        work.classList.remove("panel-closed");
        $("btn-ops").setAttribute("aria-expanded", "true");
        for (const key of Object.keys(tabs)) {
            tabs[key].setAttribute("aria-selected", key === name ? "true" : "false");
            tabs[key].tabIndex = key === name ? 0 : -1;
            panes[key].hidden = key !== name;
        }
    };
    for (const key of Object.keys(tabs)) tabs[key].addEventListener("click", () => open(key));
    $("tabs").addEventListener("keydown", (event) => {
        const keys = Object.keys(tabs), at = keys.findIndex((key) => tabs[key].getAttribute("aria-selected") === "true");
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        const next = keys[(at + (event.key === "ArrowRight" ? 1 : keys.length - 1)) % keys.length];
        open(next); tabs[next].focus();
    });
    const toggle = () => {
        const closed = work.classList.toggle("panel-closed");
        $("btn-ops").setAttribute("aria-expanded", closed ? "false" : "true");
    };

    /* Every command of the terminal: the CyberChef operations and all the others. */
    const list = $("op-list"), search = $("op-search"), category = $("op-category"), count = $("op-count");
    const entries = commandEntries(sh, registry);
    const operations = entries.filter((entry) => entry.operation).length;
    const option = (parent, value, text) => { const el = document.createElement("option"); el.value = value; el.textContent = text; parent.appendChild(el); };
    const section = (label) => { const el = document.createElement("optgroup"); el.label = label; category.appendChild(el); return el; };
    category.textContent = "";
    option(category, "", `All ${entries.length} commands`);
    const chefSection = section("CyberChef operations");
    option(chefSection, "kind:operation", `All ${operations} operations`);
    for (const name of registry.categories) option(chefSection, "cat:" + name, name);
    const otherSection = section("Other commands");
    option(otherSection, "kind:command", `All ${entries.length - operations} other commands`);
    for (const [group, title] of GROUPS) if (entries.some((entry) => entry.tags.includes("group:" + group))) option(otherSection, "group:" + group, title);
    const render = () => {
        const pick = category.value;
        const chosen = (entry) => pick === "" || (pick === "kind:operation" ? entry.operation : pick === "kind:command" ? !entry.operation : entry.tags.includes(pick));
        /* The same search as the command: commands WORD. A match in the name comes before a match in the description. */
        const { hits } = searchEntries(entries, search.value, chosen);
        count.textContent = `${hits.length} of ${entries.length} commands` + (hits.length ? "" : ". Try another word.");
        list.textContent = "";
        const frag = document.createDocumentFragment();
        for (const entry of hits) {
            const li = document.createElement("li");
            const use = document.createElement("button");
            use.type = "button"; use.className = "op-use"; use.dataset.cmd = entry.command;
            const name = document.createElement("span"); name.className = entry.operation ? "op-name" : "op-name op-plain"; name.textContent = entry.title;
            const second = document.createElement(entry.operation ? "code" : "span");
            if (entry.operation) second.textContent = entry.command; else { second.className = "op-kind"; second.textContent = entry.kind; }
            const sum = document.createElement("span"); sum.className = "op-sum"; sum.textContent = entry.summary;
            use.append(name, second, sum);
            const help = document.createElement("button");
            help.type = "button"; help.className = "op-help"; help.dataset.man = entry.command; help.textContent = "Help"; help.setAttribute("aria-label", `Help for ${entry.title}`);
            li.append(use, help);
            frag.appendChild(li);
        }
        list.appendChild(frag);
    };
    search.addEventListener("input", render);
    category.addEventListener("change", render);
    list.addEventListener("click", (event) => {
        const use = event.target.closest(".op-use"), help = event.target.closest(".op-help");
        if (use) { if (!term.insert(use.dataset.cmd + " ")) $("note").textContent = "Wait for the running command to finish, or press Ctrl+C."; term.focus(); }
        else if (help) { if (!term.submit("man " + help.dataset.man)) $("note").textContent = "Wait for the running command to finish, or press Ctrl+C."; term.focus(); }
    });
    render();

    /* CyberChef page link */
    const chefPage = `${CHEF}/${build.html}`;
    const chefLink = () => {
        const last = host.lastBake;
        if (!last) return chefPage;
        let url = chefPage + "#recipe=" + encodeURIComponent(recipeToChef(last.steps));
        if (last.input && last.input.length && last.input.length <= 20000) url += "&input=" + encodeURIComponent(btoa(bin(last.input)).replace(/=+$/, ""));
        return url;
    };
    const recipeChanged = () => {
        const last = host.lastBake;
        $("btn-chef").href = chefLink();
        $("last-recipe").textContent = last ? recipeToCommand(registry, last.steps) : "";
        $("last-recipe-row").hidden = !last;
    };
    $("btn-chef").href = chefPage;

    /* viewer */
    const frame = $("view-frame"), viewTitle = $("view-title"), viewEmpty = $("view-empty");
    const STYLE = "<style>body{font:14px/1.45 system-ui,sans-serif;color:#16213a;margin:12px;overflow-wrap:anywhere}table{border-collapse:collapse;max-width:100%}td,th{border:1px solid #c5cede;padding:4px 8px;text-align:left;vertical-align:top}th{background:#eef2f9}img,svg,canvas{max-width:100%;height:auto}pre,code{font-family:ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap}a{color:#1846c9}.card{border:1px solid #c5cede;border-radius:6px;margin:0 0 8px;padding:6px 8px}.hl1{background:#ffe08a}.hl2{background:#a8e6cf}.hl3{background:#ffc2c2}.hl4{background:#c9d6ff}.hl5{background:#e3c9ff}body.result{font:13px/1.45 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap}</style>";
    const CSP = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:\">";
    const showDoc = (body, title, doOpen, result = false) => {
        frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8">${CSP}${STYLE}</head><body${result ? ' class="result"' : ""}>${body}</body></html>`;
        frame.hidden = false; viewEmpty.hidden = true;
        viewTitle.textContent = title;
        if (doOpen) open("view");
    };
    const escape = (text) => text.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));

    /* editor */
    const area = $("edit-area"), editName = $("edit-name"), editState = $("edit-state");
    const save = () => {
        if (!editing) return;
        try { fs.writeFile(editing, enc(area.value)); editState.textContent = `Saved ${new Date().toLocaleTimeString()}.`; }
        catch (e) { editState.textContent = `Not saved: ${e.message}`; }
    };
    $("edit-save").addEventListener("click", save);
    $("edit-close").addEventListener("click", () => { editing = null; area.value = ""; area.disabled = true; editName.textContent = "No file is open. Type: edit FILE"; editState.textContent = ""; term.focus(); });
    area.addEventListener("keydown", (event) => { if ((event.ctrlKey || event.metaKey) && event.key === "s") { event.preventDefault(); save(); } });
    area.addEventListener("input", () => { editState.textContent = "Changed. Press Save, or Ctrl+S."; });

    return {
        open, toggle, chefLink, recipeChanged,
        hasHtml: () => lastHtml !== null,
        showHtml(html, title, doOpen) { lastHtml = html; showDoc(html, `Result of ${title}`, doOpen, true); },
        showText(text, title) { lastHtml = `<pre>${escape(text)}</pre>`; showDoc(lastHtml, title, true); },
        showImage(data, type, title) {
            lastHtml = `<img alt="${escape(title)}" src="data:${type};base64,${btoa(bin(data))}">`;
            showDoc(lastHtml, title, true);
        },
        edit(abs) {
            editing = abs;
            area.disabled = false;
            area.value = fs.exists(abs) ? dec(fs.readFile(abs)) : "";
            editName.textContent = abs.replace(sh.env.HOME, "~");
            editState.textContent = fs.exists(abs) ? "" : "New file. It is created when you save.";
            open("edit");
            area.focus();
        },
    };
}

boot().catch((e) => {
    setStatus("The terminal could not start.", "failed");
    note(String(e && e.message ? e.message : e), true);
});
