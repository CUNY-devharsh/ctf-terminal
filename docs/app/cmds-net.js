/* ping, ifconfig and ip: the terminal on the lab network of this browser.
   net.js is the network itself. The terminal joins it when one of these
   commands runs for the first time. */

import { UsageError, Interrupt } from "./shell.js";
import { LabNet, macText } from "./net.js";

const DIM = "\x1b[2m", OFF = "\x1b[0m";
const MOST = 20;

const human = (n) => {
    if (n < 1024) return `${n}.0 B`;
    const units = ["KiB", "MiB", "GiB"];
    let value = n / 1024, unit = 0;
    while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
    return `${value.toFixed(1)} ${units[unit]}`;
};

/** `getopt` is the option reader of cmds-core.js, which calls this. */
export function registerNetCommands(sh, { getopt }) {
    const add = (name, summary, run) => sh.register(name, run, { summary, group: "system" });
    const net = () => sh.host.net || (sh.host.net = new LabNet());

    /** Put the terminal on the network. Says so the first time, and says why when it cannot. */
    const up = async (c) => {
        const lab = net(), first = !lab.joined;
        try { await lab.join(); } catch (e) { c.err(`${c.name}: ${e.message}\n`); return null; }
        if (first && c.io.err.tty) c.err(`${DIM}This terminal is now machine ${lab.number} on the lab network of this browser, at 10.0.0.${lab.number}.${OFF}\n`);
        return lab;
    };

    /** A name or an address as four numbers, with the name to show. Null when it is neither. */
    const resolve = (text, lab) => {
        const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
        if (m) { const ip = m.slice(1).map(Number); return ip.every((n) => n <= 255) ? { ip, name: text } : null; }
        const machine = /^machine(\d{1,3})$/i.exec(text);
        if (machine && Number(machine[1]) >= 1 && Number(machine[1]) <= MOST) return { ip: [10, 0, 0, Number(machine[1])], name: text.toLowerCase() };
        if (text === "localhost") return { ip: [127, 0, 0, 1], name: "localhost" };
        if (text === sh.env.HOSTNAME) return { ip: [10, 0, 0, lab.number], name: text };
        return null;
    };
    add("ping", "ask a lab machine in another tab whether it is there: ping -c 3 machine1", async (c) => {
        const { o, rest } = getopt(c.args, "qn4", "ciWst");
        if (rest.length !== 1) throw new UsageError("usage: ping [-c COUNT] [-i SECONDS] [-W SECONDS] [-s SIZE] [-t TTL] [-q] [-n] HOST");
        const number = (flag, low, high, whole) => {
            if (o[flag] === undefined) return undefined;
            const value = Number(o[flag]);
            if (!/^\d*\.?\d+$/.test(o[flag]) || (whole && !Number.isInteger(value)) || value < low || value > high) throw new UsageError(`invalid argument: '${o[flag]}': out of range: ${low} <= value <= ${high}`);
            return value;
        };
        const or = (value, other) => (value === undefined ? other : value);
        const count = number("c", 1, 1000000, true), interval = or(number("i", 0.002, 3600, false), 1), timeout = or(number("W", 0.1, 3600, false), 1);
        const size = or(number("s", 0, 1472, true), 56), ttl = or(number("t", 1, 255, true), 64);
        const lab = await up(c);
        if (!lab) return 2;
        const target = resolve(rest[0], lab);
        if (!target) {
            c.err(`ping: ${rest[0]}: Temporary failure in name resolution\nThere is no internet here. The lab machines in the tabs of this browser are machine1 to machine${MOST}.\n`);
            return 2;
        }
        const { ip } = target, local = ip[0] === 127 || (ip[0] === 10 && ip[1] === 0 && ip[2] === 0);
        if (!local) {
            c.err(`ping: connect: Network is unreachable\nThis terminal reaches only the lab machines in the tabs of this browser, at 10.0.0.1 to 10.0.0.254.\n`);
            return 2;
        }
        const address = ip.join("."), named = !o.n && target.name !== address;
        const who = named ? `${target.name} (${address})` : address;
        c.out(`PING ${target.name} (${address}) ${size}(${size + 28}) bytes of data.\n`);
        const id = lab.newPingId(), times = [], started = performance.now();
        let sent = 0, received = 0, errors = 0, stopped = null;
        try {
            for (let seq = 1; count === undefined || seq <= count; seq++) {
                sh.check();
                const began = performance.now();
                sent++;
                const got = await lab.echo(ip, { id, seq, size, ttl, timeout: timeout * 1000 });
                if (got.ms !== undefined) {
                    received++;
                    times.push(got.ms);
                    if (!o.q) c.out(`${got.bytes} bytes from ${who}: icmp_seq=${seq} ttl=${got.ttl} time=${got.ms < 0.1 ? got.ms.toFixed(3) : got.ms < 10 ? got.ms.toFixed(2) : got.ms < 100 ? got.ms.toFixed(1) : got.ms.toFixed(0)} ms\n`);
                } else if (got.unreachable || got.refused) {
                    errors++;
                    if (!o.q) c.out(`From ${got.from ? got.from.join(".") : `10.0.0.${lab.number}`} icmp_seq=${seq} ${got.refused || "Destination Host Unreachable"}\n`);
                }
                if (count !== undefined && seq >= count) break;
                /* wait for the rest of the interval, in short steps so that Ctrl+C is heard at once */
                const until = began + interval * 1000;
                while (performance.now() < until) { sh.check(); await new Promise((r) => setTimeout(r, Math.min(100, Math.max(until - performance.now(), 0)))); }
            }
        } catch (e) {
            if (!(e instanceof Interrupt)) throw e;
            stopped = e;                    /* Ctrl+C ends the pings; the totals are still printed, as ping does */
        }
        const loss = sent ? Math.round(((sent - received) / sent) * 100) : 0;
        c.out(`\n--- ${target.name} ping statistics ---\n${sent} packets transmitted, ${received} received, ${errors ? `+${errors} errors, ` : ""}${loss}% packet loss, time ${Math.round(performance.now() - started)}ms\n`);
        if (times.length) {
            const min = Math.min(...times), max = Math.max(...times), avg = times.reduce((a, b) => a + b, 0) / times.length;
            const mdev = Math.sqrt(times.reduce((a, b) => a + (b - avg) ** 2, 0) / times.length);
            c.out(`rtt min/avg/max/mdev = ${min.toFixed(3)}/${avg.toFixed(3)}/${max.toFixed(3)}/${mdev.toFixed(3)} ms\n`);
        }
        if (stopped) throw stopped;
        return received ? 0 : 1;
    });

    /* What the cards look like, for ifconfig and ip. */
    const cards = (lab) => [
        { name: "lo", index: 1, loop: true, mac: new Uint8Array(6), ip: "127.0.0.1", bits: 8, mask: "255.0.0.0", mtu: 65536 },
        { name: "eth0", index: 2, mac: lab.mac, ip: `10.0.0.${lab.number}`, bits: 24, mask: "255.255.255.0", brd: "10.0.0.255", mtu: 1500 },
    ];
    const NO_CHANGE = "the network card of this terminal is set by the page. It cannot be changed here.";

    add("ifconfig", "show the network cards of this terminal and its address on the lab network", async (c) => {
        const { rest } = getopt(c.args, "a");
        if (rest.length > 1) { c.err(`ifconfig: ${NO_CHANGE}\n`); return 1; }
        const lab = await up(c);
        if (!lab) return 1;
        const shown = cards(lab).filter((card) => !rest.length || card.name === rest[0]);
        if (!shown.length) { c.err(`${rest[0]}: error fetching interface information: Device not found\n`); return 1; }
        /* eth0 first, as ifconfig prints them */
        for (const card of shown.sort((a, b) => b.index - a.index)) {
            const n = lab.counts;
            if (card.loop) {
                c.out(`lo: flags=73<UP,LOOPBACK,RUNNING>  mtu ${card.mtu}\n        inet 127.0.0.1  netmask 255.0.0.0\n        loop  txqueuelen 1000  (Local Loopback)\n        RX packets 0  bytes 0 (0.0 B)\n        TX packets 0  bytes 0 (0.0 B)\n\n`);
            } else {
                c.out(`eth0: flags=4163<UP,BROADCAST,RUNNING,MULTICAST>  mtu ${card.mtu}\n        inet ${card.ip}  netmask ${card.mask}  broadcast ${card.brd}\n        ether ${macText(card.mac)}  txqueuelen 1000  (Ethernet)\n` +
                    `        RX packets ${n.rxPackets}  bytes ${n.rxBytes} (${human(n.rxBytes)})\n        TX packets ${n.txPackets}  bytes ${n.txBytes} (${human(n.txBytes)})\n\n`);
            }
        }
        return 0;
    });

    add("ip", "show addresses, cards, routes and neighbours: ip addr, ip link, ip route, ip neigh", async (c) => {
        const args = [...c.args];
        let brief = false;
        while (args.length && args[0].startsWith("-")) {
            const flag = args.shift();
            if (flag === "-br" || flag === "-brief") brief = true;
            else if (flag === "-4" || flag === "-c" || flag === "-color") continue;
            else throw new UsageError(`unknown option ${flag}`);
        }
        const OBJECTS = { address: "addr", link: "link", route: "route", neighbour: "neigh", neighbor: "neigh", neigh: "neigh" };
        const word = args.shift();
        if (word === undefined) throw new UsageError("usage: ip [-br] OBJECT [show [dev NAME]]\nOBJECT is one of: addr, link, route, neigh");
        const object = Object.keys(OBJECTS).find((name) => name.startsWith(word));
        if (!object) throw new UsageError(`Object "${word}" is unknown, try "ip addr", "ip link", "ip route" or "ip neigh".`);
        const what = OBJECTS[object];
        let dev = null;
        if (["show", "sh", "s", "list", "lst", "ls", "l"].includes(args[0])) args.shift();
        if (args[0] === "dev") { args.shift(); dev = args.shift(); if (dev === undefined) throw new UsageError('Command line is not complete. Try option "help"'); }
        else if (args.length === 1 && what !== "route" && what !== "neigh" && !["add", "del", "delete", "set", "flush", "change", "replace"].includes(args[0])) dev = args.shift();
        if (args.length) { c.err("RTNETLINK answers: Operation not permitted\n" + `ip: ${NO_CHANGE}\n`); return 2; }
        const lab = await up(c);
        if (!lab) return 1;
        const shown = cards(lab).filter((card) => dev === null || card.name === dev);
        if (dev !== null && !shown.length) { c.err(`Device "${dev}" does not exist.\n`); return 1; }
        const flags = (card) => (card.loop ? "<LOOPBACK,UP,LOWER_UP>" : "<BROADCAST,MULTICAST,UP,LOWER_UP>");
        const state = (card) => (card.loop ? "UNKNOWN" : "UP");
        if (what === "addr" || what === "link") {
            for (const card of shown) {
                if (brief) {
                    c.out(`${card.name.padEnd(16)} ${state(card).padEnd(14)} ${what === "addr" ? `${card.ip}/${card.bits} ` : `${macText(card.mac)} ${flags(card)} `}\n`);
                    continue;
                }
                c.out(`${card.index}: ${card.name}: ${flags(card)} mtu ${card.mtu} qdisc ${card.loop ? "noqueue" : "fq_codel"} state ${state(card)} ${what === "link" ? "mode DEFAULT " : ""}group default qlen 1000\n`);
                c.out(`    link/${card.loop ? "loopback" : "ether"} ${macText(card.mac)} brd ${card.loop ? "00:00:00:00:00:00" : "ff:ff:ff:ff:ff:ff"}\n`);
                if (what === "addr") c.out(`    inet ${card.ip}/${card.bits}${card.brd ? ` brd ${card.brd}` : ""} scope ${card.loop ? "host" : "global"} ${card.name}\n       valid_lft forever preferred_lft forever\n`);
            }
            return 0;
        }
        if (what === "route") {
            if (dev === null || dev === "eth0") c.out(`10.0.0.0/24 dev eth0 proto kernel scope link src 10.0.0.${lab.number}\n`);
            return 0;
        }
        /* neighbours: the machines this terminal has heard from */
        if (dev === null || dev === "eth0") {
            for (const [n, seen] of [...lab.neighbours].sort((a, b) => a[0] - b[0])) c.out(`10.0.0.${n} dev eth0 lladdr ${macText(seen.mac)} ${Date.now() - seen.heard < 15000 ? "REACHABLE" : "STALE"}\n`);
        }
        return 0;
    });
}
