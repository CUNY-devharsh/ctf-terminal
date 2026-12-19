/* The page of a lab machine loads this file to give its machine the cyberchef
   command:

       <script type="module" src="../ctf-terminal/lab/lab-machine.js"></script>

   A lab machine is a real Linux in a browser tab (Kali, Parrot OS), on a site
   beside this one at the same web address. Its cyberchef command leaves each
   call in a folder of the machine that the page can reach. This file watches the
   folder and hands the calls to bridge.js, which runs them with the commands and
   the CyberChef of the CTF Terminal. CyberChef loads with the first call, so a
   machine that never runs cyberchef fetches almost nothing.

   The page tells about its machine through window.labMachine. There are two
   kinds. The 64-bit machines (QEMU) share a folder with the page: the folder
   labs in the home folder is /share on the page. The 32-bit machine (v86) keeps
   all its files where the page can reach them through the emulator. That
   machine was built before this command existed, so the page also puts the
   command into it: at the start, and again when a saved machine is loaded.

   A page can also bring the folder itself: window.labMachine.folderLink, with
   list, read, write and remove as bridge.js describes them. The Metasploitable
   machine does, because its folder travels over a serial port. */

import { startBridge } from "./bridge.js";

const enc = (text) => new TextEncoder().encode(text);
const dec = (bytes) => new TextDecoder().decode(bytes);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------------------------ 64-bit machines (QEMU) */
function sharedFolder(lm) {
    const DIR = "/share/.cyberchef";
    const fs = () => { const m = lm.instance(); return m && m.FS ? m.FS : null; };
    return {
        list() { try { const f = fs(); return f ? f.readdir(DIR).filter((name) => name !== "." && name !== "..") : null; } catch (e) { return null; } },
        async read(name) { try { return fs().readFile(`${DIR}/${name}`); } catch (e) { return null; } },
        async write(name, bytes) { fs().writeFile(`${DIR}/${name}`, bytes); },
        /* Taking a file away costs nothing here, and a tenth of a second in the machine. So the page does it. */
        async remove(name) { try { fs().unlink(`${DIR}/${name}`); } catch (e) { /* gone already */ } },
    };
}

/* -------------------------------------------------- 32-bit machine (v86) */
const LABS = "/home/kali/labs";
function emulatorFolder(lm) {
    const DIR = `${LABS}/.cyberchef`;
    const names = () => { try { const emu = lm.emulator(); return (emu && emu.fs9p && emu.fs9p.read_dir(DIR)) || null; } catch (e) { return null; } };
    return {
        list: names,
        /* A file that the machine is still writing reads as not found. bridge.js looks again then. */
        async read(name) { try { return (await lm.emulator().read_file(`${DIR}/${name}`)) || null; } catch (e) { return null; } },
        /* The emulator cannot write over a file. A file that is there already (a saved machine was loaded) stays. */
        async write(name, bytes) { if ((names() || []).includes(name)) return; await lm.emulator().create_file(`${DIR}/${name}`, bytes); },
    };
}

/** Keep the cyberchef command in the 32-bit machine: put it there when it is missing or old. */
async function keepInstalled(lm, bridge) {
    const program = await (async () => { const r = await fetch(new URL("./cyberchef", import.meta.url)); if (!r.ok) throw new Error(`cyberchef: ${r.status}`); return new Uint8Array(await r.arrayBuffer()); })();
    const names = enc((await bridge.runner()).names.join("\n") + "\n");
    const both = new Uint8Array(program.length + names.length);
    both.set(program); both.set(names, program.length);
    const version = [...new Uint8Array(await crypto.subtle.digest("SHA-256", both))].slice(0, 6).map((b) => b.toString(16).padStart(2, "0")).join("");
    const read = async (path) => { try { const b = await lm.emulator().read_file(path); return b ? dec(b) : null; } catch (e) { return null; } };
    const listed = (dir, name) => { try { return (lm.emulator().fs9p.read_dir(dir) || []).includes(name); } catch (e) { return false; } };
    const inPlace = async () => listed("/usr/local/bin", "cyberchef") && listed(LABS, ".cyberchef") && ((await read("/usr/local/share/cyberchef/version")) || "").trim() === version;
    /* For a look from the console of the page: window.labCyberchef.install */
    const state = bridge.install = { version, installs: 0, failures: 0, last: "" };
    for (;;) {
        await sleep(state.failures ? Math.min(4000 * state.failures, 30000) : 4000);
        if (!lm.isRunning() || !lm.emulator() || !lm.emulator().fs9p) continue;
        if (await inPlace()) { state.failures = 0; continue; }
        if (state.failures >= 8) continue;
        try {
            const tag = Date.now().toString(36);
            const a = `${LABS}/.cyberchef-new-${tag}`, b = `${LABS}/.cyberchef-names-${tag}`;
            await lm.emulator().create_file(a, program);
            await lm.emulator().create_file(b, names);
            const said = await lm.control(`perl ${a} --install ${a} ${b} ${LABS} ${version}`, 120);
            if (await inPlace()) { state.installs++; state.failures = 0; state.last = ""; }
            else { state.failures++; state.last = `not in place after the install: ${String(said && said.out !== undefined ? said.out : said).slice(-200)}`; }
        } catch (e) { state.failures++; state.last = String(e && e.message ? e.message : e).slice(0, 200); }
    }
}

/* ------------------------------------------------------------------ start */
(async () => {
    for (let waited = 0; ; waited += 500) {
        const lm = window.labMachine;
        if (lm && lm.isRunning && lm.isRunning()) break;
        if (waited > 30 * 60 * 1000) return;
        await sleep(500);
    }
    const lm = window.labMachine;
    if (lm.folderLink) window.labCyberchef = startBridge(lm.folderLink);
    else if (lm.instance) window.labCyberchef = startBridge(sharedFolder(lm));
    else if (lm.emulator && lm.control) {
        window.labCyberchef = startBridge(emulatorFolder(lm));
        keepInstalled(lm, window.labCyberchef).catch(() => {});
    }
})();
