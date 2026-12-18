/* The lab network of this browser, for the terminal.

   The lab machines that run in tabs of this browser (Kali, Parrot OS, on the
   cyber-labs sites beside this one) share a private network, 10.0.0.0/24.
   Their Ethernet frames travel between the tabs on a BroadcastChannel. No
   packet leaves the computer and no server is involved. Each tab holds a
   browser lock for its machine number while it is open: machine N has the
   address 10.0.0.N.

   This file puts the terminal on that network as one more machine. It is not a
   Linux network stack. It answers ARP and ping, sends pings, and tells every
   other packet that nothing listens here. That is what ping, ifconfig and ip
   need (cmds-net.js), and what a lab machine sees when it looks at this one.

   The other side of these names is in the pages of the lab machines
   (vm.js and vm64.js of cyber-labs and parrot-in-browser). */

const WIRE = "v86-inbrowser-0", PEERS = "cyber-labs-machines", LOCK = "cyber-labs-machine-", KIND = "CTF Terminal", MOST = 20;
const ARP = 0x0806, IPV4 = 0x0800, ICMP = 1, TCP = 6, UDP = 17;
const FRESH = 15000;        /* ms a neighbour is trusted without hearing from it */

/** The Internet checksum of bytes[start, end), on top of `sum`. */
function fold(bytes, start, end, sum = 0) {
    for (let i = start; i + 1 < end; i += 2) sum += (bytes[i] << 8) | bytes[i + 1];
    if ((end - start) & 1) sum += bytes[end - 1] << 8;
    while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
    return sum;
}
const checksum = (bytes, start, end, sum = 0) => ~fold(bytes, start, end, sum) & 0xffff;
const same = (a, at, b) => { for (let i = 0; i < b.length; i++) if (a[at + i] !== b[i]) return false; return true; };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const macText = (mac) => [...mac].map((b) => b.toString(16).padStart(2, "0")).join(":");

export class LabNet {
    constructor() {
        this.number = 0;                /* 0: not on the network */
        this.mac = null;
        this.ip = null;
        this.wire = null;
        this.peers = null;
        this.neighbours = new Map();    /* last number of the address -> { mac, heard } */
        this.asking = new Map();        /* last number of the address -> the waiting resolvers */
        this.echoes = new Map();        /* "id:seq" -> resolver */
        this.counts = { rxPackets: 0, rxBytes: 0, txPackets: 0, txBytes: 0 };
        this.joining = null;
        this.packetId = Math.floor(Math.random() * 65536);
        this.pingId = Math.floor(Math.random() * 65536);
    }

    get joined() { return this.number > 0; }

    /** Take a machine number and go on the wire. Safe to call again. Gives the number. */
    join() {
        if (!this.joining) this.joining = this.start().catch((e) => { this.joining = null; throw e; });
        return this.joining;
    }

    async start() {
        if (typeof navigator === "undefined" || !navigator.locks || !navigator.locks.request || typeof BroadcastChannel === "undefined") {
            throw new Error("this browser cannot join the lab network");
        }
        /* The lowest free number, kept until the tab closes. The lab machines take theirs the same way. */
        const n = await new Promise((resolve) => {
            const attempt = (k) => {
                if (k > MOST) { resolve(0); return; }
                let held;
                try {
                    held = navigator.locks.request(LOCK + k, { ifAvailable: true }, (lock) => {
                        if (!lock) { attempt(k + 1); return undefined; }
                        resolve(k);
                        return new Promise(() => {});
                    });
                } catch (e) { resolve(0); return; }
                held.catch(() => resolve(0));
            };
            attempt(1);
        });
        if (!n) throw new Error(`all ${MOST} machine numbers of the lab network are taken in this browser`);
        /* A second lock tells the pages of the lab machines what kind of machine has this number. */
        try { navigator.locks.request(`${LOCK}${n} ${KIND}`, { mode: "shared" }, () => new Promise(() => {})).catch(() => {}); } catch (e) { /* they list the number without its kind */ }
        this.mac = Uint8Array.of(0x52, 0x54, 0x00, 0x4c, 0x41, n);
        this.ip = Uint8Array.of(10, 0, 0, n);
        this.wire = new BroadcastChannel(WIRE);
        this.wire.onmessage = (event) => { try { this.receive(event.data); } catch (e) { /* a frame this file cannot read */ } };
        /* The tabs tell each other that they are there: a new machine says hello and the open ones answer. */
        this.peers = new BroadcastChannel(PEERS);
        this.peers.onmessage = (event) => {
            const said = event.data || {};
            if (said.hello && said.machine && said.machine !== n) { try { this.peers.postMessage({ here: true, machine: n }); } catch (e) { /* closed */ } }
        };
        this.number = n;
        this.peers.postMessage({ hello: true, machine: n });
        this.send(this.frame(null, ARP, this.arp(1, new Uint8Array(6), this.ip)));       /* say who has this address now */
        return n;
    }

    /* ------------------------------------------------------------ frames */

    frame(to, type, payload) {
        const bytes = new Uint8Array(Math.max(14 + payload.length, 60));
        if (to) bytes.set(to, 0); else bytes.fill(255, 0, 6);
        bytes.set(this.mac, 6);
        bytes[12] = type >> 8; bytes[13] = type & 255;
        bytes.set(payload, 14);
        return bytes;
    }

    arp(what, theirMac, theirIp) {
        const p = new Uint8Array(28);
        p.set([0, 1, 8, 0, 6, 4, 0, what]);
        p.set(this.mac, 8); p.set(this.ip, 14); p.set(theirMac, 18); p.set(theirIp, 24);
        return p;
    }

    packet(to, protocol, payload, ttl = 64) {
        const p = new Uint8Array(20 + payload.length), id = this.packetId = (this.packetId + 1) & 0xffff;
        p.set([0x45, 0, p.length >> 8, p.length & 255, id >> 8, id & 255, 0x40, 0, ttl, protocol, 0, 0]);
        p.set(this.ip, 12); p.set(to, 16);
        const sum = checksum(p, 0, 20);
        p[10] = sum >> 8; p[11] = sum & 255;
        p.set(payload, 20);
        return p;
    }

    send(frame) {
        this.counts.txPackets++; this.counts.txBytes += frame.length;
        try { this.wire.postMessage(frame); } catch (e) { /* the channel is closed */ }
    }

    receive(frame) {
        if (!(frame instanceof Uint8Array) || frame.length < 14) return;
        const mine = same(frame, 0, this.mac), all = same(frame, 0, [255, 255, 255, 255, 255, 255]);
        if (!mine && !all) return;
        this.counts.rxPackets++; this.counts.rxBytes += frame.length;
        const type = (frame[12] << 8) | frame[13];
        if (type === ARP) this.receiveArp(frame);
        else if (type === IPV4 && mine) this.receiveIp(frame);
    }

    hear(lastNumber, mac) {
        if (lastNumber < 1 || lastNumber > 254 || lastNumber === this.number) return;
        this.neighbours.set(lastNumber, { mac: mac.slice(), heard: Date.now() });
        const waiting = this.asking.get(lastNumber);
        if (waiting) { this.asking.delete(lastNumber); for (const resolve of waiting) resolve(mac.slice()); }
    }

    receiveArp(frame) {
        if (frame.length < 42 || !same(frame, 14, [0, 1, 8, 0, 6, 4])) return;
        const what = frame[21], theirMac = frame.subarray(22, 28), theirIp = frame.subarray(28, 32), wanted = frame.subarray(38, 42);
        if (same(theirIp, 0, [10, 0, 0]) && !same(theirMac, 0, this.mac)) this.hear(theirIp[3], theirMac);
        if (what === 1 && same(wanted, 0, this.ip) && !same(theirMac, 0, this.mac)) this.send(this.frame(theirMac, ARP, this.arp(2, theirMac, theirIp)));
    }

    receiveIp(frame) {
        const at = 14, head = (frame[at] & 15) * 4, length = (frame[at + 2] << 8) | frame[at + 3];
        if (frame[at] >> 4 !== 4 || head < 20 || length < head || at + length > frame.length) return;
        if (!same(frame, at + 16, this.ip) || fold(frame, at, at + head) !== 0xffff) return;
        if (((frame[at + 6] & 0x3f) << 8 | frame[at + 7]) !== 0) return;                    /* a piece of a split packet: not put together here */
        const from = frame.subarray(at + 12, at + 16), fromMac = frame.subarray(6, 12), body = frame.subarray(at + head, at + length);
        if (same(from, 0, [10, 0, 0])) this.hear(from[3], fromMac);
        const reply = (protocol, payload) => this.send(this.frame(fromMac, IPV4, this.packet(from, protocol, payload)));
        const protocol = frame[at + 9];
        if (protocol === ICMP) {
            if (body.length < 8 || fold(body, 0, body.length) !== 0xffff) return;
            if (body[0] === 8) {                                                            /* a ping for this terminal: answer it */
                const answer = body.slice();
                answer[0] = 0; answer[2] = answer[3] = 0;
                const sum = checksum(answer, 0, answer.length);
                answer[2] = sum >> 8; answer[3] = sum & 255;
                reply(ICMP, answer);
            } else if (body[0] === 0) {                                                     /* the answer to a ping from here */
                const waiting = this.echoes.get(`${(body[4] << 8) | body[5]}:${(body[6] << 8) | body[7]}`);
                if (waiting) waiting({ at: performance.now(), ttl: frame[at + 8], bytes: body.length });
            } else if ((body[0] === 3 || body[0] === 11) && body.length >= 36 && body[8 + 9] === ICMP) {
                /* a machine says that a ping from here did not get through */
                const inner = 8 + (body[8] & 15) * 4;
                const waiting = body.length >= inner + 8 ? this.echoes.get(`${(body[inner + 4] << 8) | body[inner + 5]}:${(body[inner + 6] << 8) | body[inner + 7]}`) : null;
                if (waiting) waiting({ refused: body[0] === 3 ? "Destination Host Unreachable" : "Time to live exceeded", from: [...from] });
            }
        } else if (protocol === TCP) {
            /* Nothing listens here. Say so, as a Linux machine with no service on the port does. */
            if (body.length < 20 || body[13] & 0x04) return;
            const flags = body[13], data = body.length - (body[12] >> 4) * 4;
            const seq = ((body[4] << 24) | (body[5] << 16) | (body[6] << 8) | body[7]) >>> 0;
            const r = new Uint8Array(20);
            r.set(body.subarray(2, 4), 0); r.set(body.subarray(0, 2), 2);
            if (flags & 0x10) { r.set(body.subarray(8, 12), 4); r[13] = 0x04; }
            else {
                const ack = (seq + Math.max(data, 0) + (flags & 0x02 ? 1 : 0) + (flags & 0x01 ? 1 : 0)) >>> 0;
                r.set([ack >>> 24, (ack >> 16) & 255, (ack >> 8) & 255, ack & 255], 8);
                r[13] = 0x14;
            }
            r[12] = 0x50;
            const pseudo = fold(Uint8Array.of(...this.ip, ...from, 0, TCP, 0, 20), 0, 12);
            const sum = checksum(r, 0, 20, pseudo);
            r[16] = sum >> 8; r[17] = sum & 255;
            reply(TCP, r);
        } else if (protocol === UDP) {
            /* The same for UDP: "port unreachable", with the start of the packet that came. */
            const quoted = frame.subarray(at, Math.min(at + head + 8, at + length));
            const p = new Uint8Array(8 + quoted.length);
            p[0] = 3; p[1] = 3;
            p.set(quoted, 8);
            const sum = checksum(p, 0, p.length);
            p[2] = sum >> 8; p[3] = sum & 255;
            reply(ICMP, p);
        }
    }

    /* ------------------------------------------------------- asking, ping */

    /** The hardware address of 10.0.0.N, or null when nothing answers. */
    async macOf(lastNumber, tries = 3, wait = 1000) {
        const known = this.neighbours.get(lastNumber);
        if (known && Date.now() - known.heard < FRESH) return known.mac;
        let found = null;
        const answer = new Promise((resolve) => {
            const list = this.asking.get(lastNumber) || [];
            list.push((mac) => { found = mac; resolve(mac); });
            this.asking.set(lastNumber, list);
        });
        for (let n = 0; n < tries && !found; n++) {
            this.send(this.frame(null, ARP, this.arp(1, new Uint8Array(6), Uint8Array.of(10, 0, 0, lastNumber))));
            await Promise.race([answer, sleep(wait)]);
        }
        if (!found) this.asking.delete(lastNumber);
        return found;
    }

    /** A new number for the pings of one command. */
    newPingId() { this.pingId = (this.pingId + 1) & 0xffff; return this.pingId; }

    /** Send one ping to an address of four numbers and wait for its answer.
        Gives { ms, ttl, bytes }, or { unreachable } when no machine has the
        address, or { refused, from } when a machine says no, or { lost }. */
    async echo(to, { id, seq, size = 56, ttl = 64, timeout = 1000 }) {
        const started = performance.now();
        if (to[0] === 127 || same(to, 0, this.ip)) return { ms: Math.max(performance.now() - started, 0.01) + 0.02, ttl: 64, bytes: size + 8 };
        const mac = await this.macOf(to[3], 1, Math.min(timeout, 1000));
        if (!mac) return { unreachable: true };
        const p = new Uint8Array(8 + size);
        p.set([8, 0, 0, 0, id >> 8, id & 255, seq >> 8, seq & 255]);
        for (let i = 8; i < p.length; i++) p[i] = (i + 8) & 255;
        const sum = checksum(p, 0, p.length);
        p[2] = sum >> 8; p[3] = sum & 255;
        const key = `${id}:${seq & 0xffff}`;
        const answer = new Promise((resolve) => this.echoes.set(key, resolve));
        const sent = performance.now();
        this.send(this.frame(mac, IPV4, this.packet(Uint8Array.from(to), ICMP, p, ttl)));
        const got = await Promise.race([answer, sleep(timeout).then(() => null)]);
        this.echoes.delete(key);
        if (!got) return { lost: true };
        if (got.refused) return got;
        return { ms: Math.max(got.at - sent, 0.01), ttl: got.ttl, bytes: got.bytes };
    }
}
