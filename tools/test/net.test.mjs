/* Tests of the terminal on the lab network (docs/app/net.js, cmds-net.js), in a
   real browser. Two tabs hold a terminal each, and a third tab plays a lab
   machine: it sends raw Ethernet frames on the channel of the lab machines and
   reads what the terminals send.

   Run: node tools/test/net.test.mjs SITE_FOLDER
   Uses the Chrome installed on the computer. Set CHROME_PATH to choose one. */

import { chromium } from "playwright-core";
import { serve, launch } from "./serve.mjs";

const site = process.argv[2];
if (!site) { console.error("usage: node tools/test/net.test.mjs SITE_FOLDER"); process.exit(2); }
const { base, close } = await serve(site);

let failed = 0, passed = 0;
function check(name, got, want) {
    const ok = want instanceof RegExp ? want.test(String(got)) : JSON.stringify(got) === JSON.stringify(want);
    if (ok) { passed++; return; }
    failed++;
    console.log(`FAIL ${name}\n   got:  ${JSON.stringify(got).slice(0, 900)}\n   want: ${want instanceof RegExp ? want : JSON.stringify(want).slice(0, 900)}`);
}

const browser = await launch(chromium);
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const problems = [];
const open = async (label) => {
    const page = await context.newPage();
    page.on("pageerror", (e) => problems.push(`${label}: ${String(e).slice(0, 300)}`));
    await page.goto(base);
    await page.waitForFunction(() => window.ctf && window.ctf.ready, null, { timeout: 90000 });
    return page;
};
/* run a line; `tty` runs it as typed at the prompt (messages for a person show) */
const run = (page, source, tty = false) => page.evaluate(async ([s, t]) => {
    if (!t) return window.ctf.run(s, "");
    const { Stream, Sink } = await import("./app/shell.js");
    const o = new Sink(true), e = new Sink(true), text = (b) => new TextDecoder().decode(b);
    const status = await window.ctf.sh.run(s, { stdin: new Stream(new Uint8Array(0), true), out: o, err: e });
    return { out: text(o.bytes()), err: text(e.bytes()), status };
}, [source, tty]);

const a = await open("terminal A");

/* ----------------------------------------------------- before any network */
{
    check("the terminal is not on the network before it is asked", await a.evaluate(() => !!(window.ctf.host.net && window.ctf.host.net.joined)), false);
    check("no machine number is held", await a.evaluate(async () => (await navigator.locks.query()).held.filter((l) => l.name.startsWith("cyber-labs-machine-")).length), 0);
    let r = await run(a, "ipconfig");
    check("ipconfig points to the Linux names", [r.status, r.err], [127, "zsh: command not found: ipconfig\nThat is the Windows name. Here it is: ifconfig, or ip addr\n"]);
    r = await run(a, "type ping ifconfig ip");
    check("ping, ifconfig and ip are commands", r.out, /^ping is .*\nifconfig is .*\nip is .*\n$/);
    r = await run(a, "man ping | head -2; ping --help | grep -c -- '-c COUNT'; ifconfig --help | head -2 | tail -1; ip --help | sed -n 2p");
    check("they have manual pages", r.out, "NAME\n    ping - ask a lab machine in another tab whether it is there\n1\n    ifconfig - show the network cards of this terminal\n    ip - show addresses, cards, routes and neighbours\n");
    r = await run(a, "ping; ping a b; ping -c 0 x; ping -c x y; ping -s 2000 x; ip; ip nothing; ip -zz addr");
    check("wrong use is said so, before the network is joined", [r.status, r.err.split("\n").filter((line) => /^(ping|ip): /.test(line)).length, await a.evaluate(() => !!(window.ctf.host.net && window.ctf.host.net.joined))], [2, 8, false]);
}

/* ------------------------------------------------------------- one terminal */
{
    let r = await run(a, "ifconfig", true);
    check("ifconfig joins the network and says so once", r.err, "\x1b[2mThis terminal is now machine 1 on the lab network of this browser, at 10.0.0.1.\x1b[0m\n");
    check("ifconfig prints both cards", r.out, /^eth0: flags=4163<UP,BROADCAST,RUNNING,MULTICAST>  mtu 1500\n        inet 10\.0\.0\.1  netmask 255\.255\.255\.0  broadcast 10\.0\.0\.255\n        ether 52:54:00:4c:41:01  txqueuelen 1000  \(Ethernet\)\n        RX packets \d+  bytes \d+ \(\d+\.\d (B|KiB)\)\n        TX packets \d+  bytes \d+ \(\d+\.\d (B|KiB)\)\n\nlo: flags=73<UP,LOOPBACK,RUNNING>  mtu 65536\n        inet 127\.0\.0\.1  netmask 255\.0\.0\.0\n        loop  txqueuelen 1000  \(Local Loopback\)\n        RX packets 0  bytes 0 \(0\.0 B\)\n        TX packets 0  bytes 0 \(0\.0 B\)\n\n$/);
    r = await run(a, "ifconfig", true);
    check("the second time it says nothing more", r.err, "");
    check("the locks of the lab machines hold number 1 and its kind", await a.evaluate(async () => (await navigator.locks.query()).held.map((l) => l.name).filter((n) => n.startsWith("cyber-labs-machine-")).sort()), ["cyber-labs-machine-1", "cyber-labs-machine-1 CTF Terminal"]);
    r = await run(a, "ifconfig lo | head -1; ifconfig eth0 | head -1; ifconfig -a | grep -c flags; ifconfig wlan0; ifconfig eth0 up");
    check("ifconfig NAME", [r.out, r.err], ["lo: flags=73<UP,LOOPBACK,RUNNING>  mtu 65536\neth0: flags=4163<UP,BROADCAST,RUNNING,MULTICAST>  mtu 1500\n2\n", "wlan0: error fetching interface information: Device not found\nifconfig: the network card of this terminal is set by the page. It cannot be changed here.\n"]);
    r = await run(a, "ip addr");
    check("ip addr", r.out, "1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 qdisc noqueue state UNKNOWN group default qlen 1000\n    link/loopback 00:00:00:00:00:00 brd 00:00:00:00:00:00\n    inet 127.0.0.1/8 scope host lo\n       valid_lft forever preferred_lft forever\n2: eth0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc fq_codel state UP group default qlen 1000\n    link/ether 52:54:00:4c:41:01 brd ff:ff:ff:ff:ff:ff\n    inet 10.0.0.1/24 brd 10.0.0.255 scope global eth0\n       valid_lft forever preferred_lft forever\n");
    check("ip a, ip address show, ip addr show dev eth0, ip a s eth0", [(await run(a, "ip a")).out === r.out, (await run(a, "ip -4 address show")).out === r.out, (await run(a, "ip addr show dev eth0")).out, (await run(a, "ip a s eth0")).out === (await run(a, "ip addr show dev eth0")).out], [true, true, r.out.split("\n").slice(4).join("\n"), true]);
    r = await run(a, "ip -br a; ip -brief link; ip link show lo; ip route; ip r; ip neigh; ip addr show wlan0; echo \"[$?]\"; ip addr add 10.0.0.9/24 dev eth0; echo \"[$?]\"");
    check("brief, link, route, a card that is not there, a change", [r.out, r.err], [
        "lo               UNKNOWN        127.0.0.1/8 \neth0             UP             10.0.0.1/24 \n" +
        "lo               UNKNOWN        00:00:00:00:00:00 <LOOPBACK,UP,LOWER_UP> \neth0             UP             52:54:00:4c:41:01 <BROADCAST,MULTICAST,UP,LOWER_UP> \n" +
        "1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 qdisc noqueue state UNKNOWN mode DEFAULT group default qlen 1000\n    link/loopback 00:00:00:00:00:00 brd 00:00:00:00:00:00\n" +
        "10.0.0.0/24 dev eth0 proto kernel scope link src 10.0.0.1\n10.0.0.0/24 dev eth0 proto kernel scope link src 10.0.0.1\n[1]\n[2]\n",
        "Device \"wlan0\" does not exist.\nRTNETLINK answers: Operation not permitted\nip: the network card of this terminal is set by the page. It cannot be changed here.\n"]);

    r = await run(a, "ping -c 2 -i 0.2 localhost");
    check("ping localhost", JSON.stringify([r.status, r.out]), /^\[0,"PING localhost \(127\.0\.0\.1\) 56\(84\) bytes of data\.\\n64 bytes from localhost \(127\.0\.0\.1\): icmp_seq=1 ttl=64 time=0\.\d+ ms\\n64 bytes from localhost \(127\.0\.0\.1\): icmp_seq=2 ttl=64 time=0\.\d+ ms\\n\\n--- localhost ping statistics ---\\n2 packets transmitted, 2 received, 0% packet loss, time \d+ms\\nrtt min\/avg\/max\/mdev = 0\.\d+\/0\.\d+\/0\.\d+\/0\.\d+ ms\\n"\]$/);
    r = await run(a, "ping -c 1 machine1; ping -c 1 -n 10.0.0.1 | sed -n 2p; ping -q -c 1 ctf | wc -l");
    check("its own name and address answer too", r.out, /^PING machine1 \(10\.0\.0\.1\) 56\(84\) bytes of data\.\n64 bytes from machine1 \(10\.0\.0\.1\): icmp_seq=1 ttl=64 time=0\.\d+ ms\n[\s\S]*\n64 bytes from 10\.0\.0\.1: icmp_seq=1 ttl=64 time=0\.\d+ ms\n5\n$/);
    r = await run(a, "ping -c 2 -i 0.2 -W 0.3 machine7; echo \"[$?]\"");
    check("a machine that is not there", r.out, /^PING machine7 \(10\.0\.0\.7\) 56\(84\) bytes of data\.\nFrom 10\.0\.0\.1 icmp_seq=1 Destination Host Unreachable\nFrom 10\.0\.0\.1 icmp_seq=2 Destination Host Unreachable\n\n--- machine7 ping statistics ---\n2 packets transmitted, 0 received, \+2 errors, 100% packet loss, time \d+ms\n\[1\]\n$/);
    r = await run(a, "ping -c 1 8.8.8.8; echo \"[$?]\"; ping -c 1 example.com; echo \"[$?]\"; ping -c 1 machine99; echo \"[$?]\"");
    check("there is no internet", [r.out, r.err], ["[2]\n[2]\n[2]\n",
        "ping: connect: Network is unreachable\nThis terminal reaches only the lab machines in the tabs of this browser, at 10.0.0.1 to 10.0.0.254.\n" +
        "ping: example.com: Temporary failure in name resolution\nThere is no internet here. The lab machines in the tabs of this browser are machine1 to machine20.\n" +
        "ping: machine99: Temporary failure in name resolution\nThere is no internet here. The lab machines in the tabs of this browser are machine1 to machine20.\n"]);
}

/* --------------------------------------------------- a lab machine in a tab */
/* The third tab is "machine 9": it holds that number as a lab machine does, and speaks in raw frames. */
const lab = await context.newPage();
await lab.goto(base + "favicon.svg");
await lab.evaluate(() => {
    navigator.locks.request("cyber-labs-machine-9", () => new Promise(() => {}));
    const wire = new BroadcastChannel("v86-inbrowser-0"), seen = [];
    wire.onmessage = (event) => seen.push([...event.data]);
    const MAC = [0x52, 0x54, 0x00, 0x4c, 0x41, 0x09], IP = [10, 0, 0, 9];
    const fold = (b, sum = 0) => { for (let i = 0; i + 1 < b.length; i += 2) sum += (b[i] << 8) | b[i + 1]; if (b.length & 1) sum += b[b.length - 1] << 8; while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16); return sum; };
    const sum = (b, extra = 0) => { const s = ~fold(b, extra) & 0xffff; return [s >> 8, s & 255]; };
    const ether = (to, type, payload) => new Uint8Array([...to, ...MAC, type >> 8, type & 255, ...payload]);
    const ip = (to, protocol, payload, { from = IP, ttl = 64, bad = false } = {}) => {
        const h = [0x45, 0, (20 + payload.length) >> 8, (20 + payload.length) & 255, 0, 7, 0x40, 0, ttl, protocol, 0, 0, ...from, ...to];
        const s = sum(h); h[10] = bad ? s[0] ^ 1 : s[0]; h[11] = s[1];
        return [...h, ...payload];
    };
    const icmp = (type, id, seq, data, bad = false) => { const p = [type, 0, 0, 0, id >> 8, id & 255, seq >> 8, seq & 255, ...data]; const s = sum(p); p[2] = bad ? s[0] ^ 1 : s[0]; p[3] = s[1]; return p; };
    window.m9 = {
        seen, MAC, IP, fold,
        send: (frame) => wire.postMessage(frame),
        arpAsk: (ipWanted) => wire.postMessage(ether([255, 255, 255, 255, 255, 255], 0x0806, [0, 1, 8, 0, 6, 4, 0, 1, ...MAC, ...IP, 0, 0, 0, 0, 0, 0, ...ipWanted])),
        ping: (toMac, toIp, id, seq, data, options) => wire.postMessage(ether(toMac, 0x0800, ip(toIp, 1, icmp(8, id, seq, data, options && options.badIcmp), options))),
        tcp: (toMac, toIp, flags, seq, ack, data = []) => {
            const t = [0x9c, 0x40, 0, 80, seq >>> 24, (seq >> 16) & 255, (seq >> 8) & 255, seq & 255, ack >>> 24, (ack >> 16) & 255, (ack >> 8) & 255, ack & 255, 0x50, flags, 0x72, 0x10, 0, 0, 0, 0, ...data];
            const s = sum(t, fold([...IP, ...toIp, 0, 6, t.length >> 8, t.length & 255])); t[16] = s[0]; t[17] = s[1];
            wire.postMessage(ether(toMac, 0x0800, ip(toIp, 6, t)));
        },
        udp: (toMac, toIp, data) => wire.postMessage(ether(toMac, 0x0800, ip(toIp, 17, [0x30, 0x39, 0, 53, 0, 8 + data.length, 0, 0, ...data]))),
        /* answer ARP for 10.0.0.9 and ping, as a machine does, when asked to */
        alive: false,
    };
    wire.addEventListener("message", (event) => {
        const f = event.data;
        if (!window.m9.alive) return;
        if (f[12] === 8 && f[13] === 6 && f[21] === 1 && f[38] === 10 && f[41] === 9) wire.postMessage(ether([...f.slice(22, 28)], 0x0806, [0, 1, 8, 0, 6, 4, 0, 2, ...MAC, ...IP, ...f.slice(22, 32)]));
        if (f[12] === 8 && f[13] === 0 && f[23] === 1 && f[34] === 8 && f[33] === 9) {
            const total = (f[16] << 8) | f[17], body = [...f.slice(34, 14 + total)];
            wire.postMessage(ether([...f.slice(6, 12)], 0x0800, ip([...f.slice(26, 30)], 1, icmp(0, (body[4] << 8) | body[5], (body[6] << 8) | body[7], body.slice(8)), { ttl: 61 })));
        }
    });
});
const m9 = (code) => lab.evaluate(code);
const settle = () => new Promise((resolve) => setTimeout(resolve, 500));
const T1 = [0x52, 0x54, 0x00, 0x4c, 0x41, 0x01];
{
    /* ARP */
    await m9(() => { window.m9.seen.length = 0; window.m9.arpAsk([10, 0, 0, 1]); });
    await settle();
    let seen = await m9(() => window.m9.seen);
    check("the terminal answers who has 10.0.0.1", seen.map((f) => [f.length, f.slice(0, 14), f.slice(14, 42)]), [[60, [0x52, 0x54, 0, 0x4c, 0x41, 9, ...T1, 8, 6], [0, 1, 8, 0, 6, 4, 0, 2, ...T1, 10, 0, 0, 1, 0x52, 0x54, 0, 0x4c, 0x41, 9, 10, 0, 0, 9]]]);
    await m9(() => { window.m9.seen.length = 0; window.m9.arpAsk([10, 0, 0, 3]); });
    await settle();
    check("and not for another address", await m9(() => window.m9.seen.length), 0);

    /* ping to the terminal */
    await m9(() => { window.m9.seen.length = 0; window.m9.ping([0x52, 0x54, 0, 0x4c, 0x41, 1], [10, 0, 0, 1], 0x1234, 7, [1, 2, 3, 4, 5, 6, 7, 8, 9]); });
    await settle();
    seen = await m9(() => window.m9.seen.map((f) => ({ to: f.slice(0, 6), type: f.slice(12, 14), ipOk: window.m9.fold(f.slice(14, 34)) === 0xffff, proto: f[23], from: f.slice(26, 30), dst: f.slice(30, 34), total: (f[16] << 8) | f[17], icmp: f.slice(34, 34 + 17), icmpOk: window.m9.fold(f.slice(34, 14 + ((f[16] << 8) | f[17]))) === 0xffff })));
    check("the terminal answers a ping", seen, [{ to: [0x52, 0x54, 0, 0x4c, 0x41, 9], type: [8, 0], ipOk: true, proto: 1, from: [10, 0, 0, 1], dst: [10, 0, 0, 9], total: 37, icmp: [0, 0, seen[0] && seen[0].icmp[2], seen[0] && seen[0].icmp[3], 0x12, 0x34, 0, 7, 1, 2, 3, 4, 5, 6, 7, 8, 9], icmpOk: true }]);
    await m9(() => { window.m9.seen.length = 0; window.m9.ping([0x52, 0x54, 0, 0x4c, 0x41, 1], [10, 0, 0, 1], 1, 1, [1, 2], { badIcmp: true }); window.m9.ping([0x52, 0x54, 0, 0x4c, 0x41, 1], [10, 0, 0, 1], 1, 2, [1, 2], { bad: true }); window.m9.ping([0x52, 0x54, 0, 0x4c, 0x41, 1], [10, 0, 0, 4], 1, 3, [1, 2]); window.m9.ping([0x52, 0x54, 0, 0x4c, 0x41, 5], [10, 0, 0, 1], 1, 4, [1, 2]); });
    await settle();
    check("but not a damaged one, nor one for another machine", await m9(() => window.m9.seen.length), 0);

    /* nothing listens: TCP gets a reset, UDP "port unreachable" */
    await m9(() => { window.m9.seen.length = 0; window.m9.tcp([0x52, 0x54, 0, 0x4c, 0x41, 1], [10, 0, 0, 1], 0x02, 1000, 0); });
    await settle();
    seen = await m9(() => window.m9.seen.map((f) => ({ proto: f[23], ports: f.slice(34, 38), seq: f.slice(38, 42), ack: f.slice(42, 46), flags: f[47], sumOk: window.m9.fold(f.slice(34, 54), window.m9.fold([10, 0, 0, 1, 10, 0, 0, 9, 0, 6, 0, 20])) === 0xffff })));
    check("a connection attempt is refused at once", seen, [{ proto: 6, ports: [0, 80, 0x9c, 0x40], seq: [0, 0, 0, 0], ack: [0, 0, 3, 233], flags: 0x14, sumOk: true }]);
    await m9(() => { window.m9.seen.length = 0; window.m9.tcp([0x52, 0x54, 0, 0x4c, 0x41, 1], [10, 0, 0, 1], 0x10, 5, 77); window.m9.tcp([0x52, 0x54, 0, 0x4c, 0x41, 1], [10, 0, 0, 1], 0x04, 5, 0); });
    await settle();
    seen = await m9(() => window.m9.seen.map((f) => ({ seq: f.slice(38, 42), flags: f[47] })));
    check("other TCP packets get a reset too, a reset gets nothing", seen, [{ seq: [0, 0, 0, 77], flags: 0x04 }]);
    await m9(() => { window.m9.seen.length = 0; window.m9.udp([0x52, 0x54, 0, 0x4c, 0x41, 1], [10, 0, 0, 1], [9, 9, 9, 9]); });
    await settle();
    seen = await m9(() => window.m9.seen.map((f) => ({ proto: f[23], type: f.slice(34, 36), sumOk: window.m9.fold(f.slice(34, 14 + ((f[16] << 8) | f[17]))) === 0xffff, quotedProto: f[42 + 9], quotedPorts: f.slice(42 + 20, 42 + 24) })));
    check("UDP gets port unreachable", seen, [{ proto: 1, type: [3, 3], sumOk: true, quotedProto: 17, quotedPorts: [0x30, 0x39, 0, 53] }]);

    /* the terminal pings the machine */
    let r = await run(a, "ping -c 2 -i 0.2 -W 0.4 machine9; echo \"[$?]\"");
    check("a machine that the terminal has heard from, but that does not answer", r.out, /^PING machine9 \(10\.0\.0\.9\) 56\(84\) bytes of data\.\n\n--- machine9 ping statistics ---\n2 packets transmitted, 0 received, 100% packet loss, time \d+ms\n\[1\]\n$/);
    await m9(() => { window.m9.alive = true; });
    r = await run(a, "ping -c 3 -i 0.2 machine9; echo \"[$?]\"");
    check("ping to a lab machine", r.out, /^PING machine9 \(10\.0\.0\.9\) 56\(84\) bytes of data\.\n64 bytes from machine9 \(10\.0\.0\.9\): icmp_seq=1 ttl=61 time=\d+(\.\d+)? ms\n64 bytes from machine9 \(10\.0\.0\.9\): icmp_seq=2 ttl=61 time=\d+(\.\d+)? ms\n64 bytes from machine9 \(10\.0\.0\.9\): icmp_seq=3 ttl=61 time=\d+(\.\d+)? ms\n\n--- machine9 ping statistics ---\n3 packets transmitted, 3 received, 0% packet loss, time \d+ms\nrtt min\/avg\/max\/mdev = [\d.]+\/[\d.]+\/[\d.]+\/[\d.]+ ms\n\[0\]\n$/);
    r = await run(a, "ping -c 1 -s 1000 -t 5 10.0.0.9 | sed -n 1,2p; ip neigh");
    check("size, ttl, and the neighbour is known", r.out, /^PING 10\.0\.0\.9 \(10\.0\.0\.9\) 1000\(1028\) bytes of data\.\n1008 bytes from 10\.0\.0\.9: icmp_seq=1 ttl=61 time=[\d.]+ ms\n10\.0\.0\.9 dev eth0 lladdr 52:54:00:4c:41:09 REACHABLE\n$/);
    const frame = await m9(() => { const f = window.m9.seen.filter((x) => x[23] === 1 && x[34] === 8).pop(); return { ttl: f[22], total: (f[16] << 8) | f[17], df: f[20] }; });
    check("the packet on the wire has that size and ttl", frame, { ttl: 5, total: 1028, df: 0x40 });

    /* Ctrl+C */
    const going = run(a, "ping -i 0.2 machine9; echo not-reached");
    await new Promise((resolve) => setTimeout(resolve, 900));
    await a.evaluate(() => window.ctf.sh.interrupt());
    r = await going;
    check("ping goes on until Ctrl+C, then prints the totals", [r.status, /icmp_seq=3/.test(r.out), /--- machine9 ping statistics ---\n\d+ packets transmitted, \d+ received, 0% packet loss/.test(r.out), /not-reached/.test(r.out)], [130, true, true, false]);
    check("and the terminal works after it", (await run(a, "echo ok")).out, "ok\n");
}

/* ------------------------------------------------------------ two terminals */
{
    const b = await open("terminal B");
    let r = await run(b, "ip -br a | tail -1", true);
    check("a second terminal takes the next number", [r.out, r.err], ["eth0             UP             10.0.0.2/24 \n", "\x1b[2mThis terminal is now machine 2 on the lab network of this browser, at 10.0.0.2.\x1b[0m\n"]);
    r = await run(b, "ping -c 2 -i 0.2 machine1; echo \"[$?]\"");
    check("it pings the first one", r.out, /64 bytes from machine1 \(10\.0\.0\.1\): icmp_seq=1 ttl=64 time=[\d.]+ ms\n64 bytes from machine1 \(10\.0\.0\.1\): icmp_seq=2 ttl=64 time=[\d.]+ ms\n\n--- machine1 ping statistics ---\n2 packets transmitted, 2 received, 0% packet loss[\s\S]*\[0\]\n$/);
    r = await run(a, "ping -c 1 10.0.0.2 | sed -n 2p; ip n");
    check("and the first one pings back and knows both neighbours", r.out, /^64 bytes from 10\.0\.0\.2: icmp_seq=1 ttl=64 time=[\d.]+ ms\n10\.0\.0\.2 dev eth0 lladdr 52:54:00:4c:41:02 (REACHABLE|STALE)\n10\.0\.0\.9 dev eth0 lladdr 52:54:00:4c:41:09 (REACHABLE|STALE)\n$/);
    check("the pages of the lab machines can list them", await lab.evaluate(async () => (await navigator.locks.query()).held.map((l) => l.name).filter((n) => / /.test(n)).sort()), ["cyber-labs-machine-1 CTF Terminal", "cyber-labs-machine-2 CTF Terminal"]);
    /* a new machine says hello: the terminals answer, so the page of a lab machine knows it is not alone */
    const here = await lab.evaluate(() => new Promise((resolve) => { const peers = new BroadcastChannel("cyber-labs-machines"), got = []; peers.onmessage = (event) => got.push(event.data); peers.postMessage({ hello: true, machine: 9 }); setTimeout(() => resolve(got.sort((x, y) => x.machine - y.machine)), 400); }));
    check("the terminals answer the hello of a lab machine", here, [{ here: true, machine: 1 }, { here: true, machine: 2 }]);
    await b.close();
    await new Promise((resolve) => setTimeout(resolve, 500));
    check("a closed terminal gives its number back", await a.evaluate(async () => (await navigator.locks.query()).held.map((l) => l.name).filter((n) => /^cyber-labs-machine-\d+$/.test(n)).sort()), ["cyber-labs-machine-1", "cyber-labs-machine-9"]);
}

check("no script errors on the pages", problems, []);
console.log(`${passed} passed, ${failed} failed`);
await browser.close();
close();
process.exit(failed ? 1 : 0);
