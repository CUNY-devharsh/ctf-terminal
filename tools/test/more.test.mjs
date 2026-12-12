/* Tests of the coreutils commands in cmds-more.js for what cannot be compared
   with the real programs line by line: who owns a file, who is logged in,
   commands that run until Ctrl+C, time limits, names made by chance, and the
   sums that CyberChef works out in the browser.
   What the real programs print for the same command lines is tested in
   gnu.test.mjs (group more2).
   Run: node tools/test/more.test.mjs */

import { VFS } from "../../docs/app/vfs.js";
import { Shell, Stream, Sink } from "../../docs/app/shell.js";
import { registerCore } from "../../docs/app/cmds-core.js";
import { blake2b } from "../../docs/app/cmds-more.js";
import { enc, show, hex } from "../../docs/app/bytes.js";

const fresh = () => {
    const fs = new VFS();
    fs.mkdir("/home/kali", { parents: true });
    fs.mkdir("/tmp", { parents: true });
    const sh = new Shell({ fs });
    registerCore(sh);
    return { fs, sh };
};
let { fs, sh } = fresh();

async function run(source, { stdin, tty = false, keys = false } = {}) {
    const out = new Sink(tty), err = new Sink(tty);
    const status = await sh.run(source, { stdin: stdin === undefined ? new Stream(new Uint8Array(0), keys || tty) : new Stream(enc(stdin)), out, err });
    return { out: show(out.bytes()), err: show(err.bytes()), status };
}
let failed = 0, passed = 0;
function check(name, got, want) {
    const ok = want instanceof RegExp ? want.test(String(got)) : JSON.stringify(got) === JSON.stringify(want);
    if (ok) { passed++; return; }
    failed++;
    console.log(`FAIL ${name}\n   got:  ${JSON.stringify(got)}\n   want: ${want instanceof RegExp ? want : JSON.stringify(want)}`);
}
const out = async (source, options) => (await run(source, options)).out;

/* ---- BLAKE2b: the test vectors of RFC 7693 and of the reference code */
check("blake2b of abc", hex(blake2b(enc("abc"), 64)), "ba80a53f981c4d0d6a2797b69f12f6e94c212f14685ac4b74b12bb6fdbffa2d17d87c5392aab792dc252d5de4533cc9518d38aa8dbf1925ab92386edd4009923");
check("blake2b of nothing", hex(blake2b(enc(""), 64)), "786a02f742015903c6c6fd852552d272912f4740e15847618a86e217f71f5419d25e1031afee585313896444934eb04b903a685b1448b755d56f701afe9be2ce");
check("b2sum command", await out("printf abc | b2sum | cut -c1-16"), "ba80a53f981c4d0d\n");

/* ---- who owns a file */
await run("touch a b; mkdir -p d/e; touch d/x d/e/y");
check("a new file belongs to kali", await out("stat -c '%U %G %u %g' a"), "kali kali 1000 1000\n");
{
    const r = await run("chown root a");
    check("kali cannot give a file away", [r.status, r.err], [1, "chown: changing ownership of 'a': Operation not permitted\n"]);
    check("and the file stays his", await out("stat -c %U:%G a"), "kali:kali\n");
}
{
    const r = await run("chgrp root a");
    check("kali cannot use a group he is not in", [r.status, r.err], [1, "chgrp: changing group of 'a': Operation not permitted\n"]);
}
check("kali can use his own groups", [(await run("chgrp sudo a")).status, await out("stat -c %U:%G a")], [0, "kali:sudo\n"]);
check("chown :GROUP", [(await run("chown :kali a")).status, await out("stat -c %U:%G a")], [0, "kali:kali\n"]);
check("root gives a file away", [await out("sudo chown -c root a"), await out("stat -c '%U %G %u %g' a")], ["changed ownership of 'a' from kali to root\n", "root kali 0 1000\n"]);
check("ls -l shows the owner", await out("ls -l a | cut -d' ' -f3,4"), "root kali\n");
check("ls -n shows the numbers", await out("ls -ln a | cut -d' ' -f3,4"), "0 1000\n");
check("find -user", await out("find . -user root"), "./a\n");
check("find -group", await out("sudo chgrp root b; find . -group root"), "./b\n");
check("kali cannot take a file of root back", (await run("chown kali a")).status, 1);
check("the messages of -v", await out("sudo chown -v root a; sudo chown -v kali:sudo a; sudo chown -v :sudo a; sudo chown -v root: a; sudo chgrp -v root a; sudo chgrp -v kali a"),
    "ownership of 'a' retained as root\nchanged ownership of 'a' from root:kali to kali:sudo\nownership of 'a' retained as kali:sudo\nchanged ownership of 'a' from kali:sudo to root:root\ngroup of 'a' retained as root\nchanged group of 'a' from root to kali\n");
check("-c is silent when nothing changes", await out("sudo chown -c root a"), "");
check("-R goes through a folder, what is in it first", await out("sudo chown -Rc root:root d"), "changed ownership of 'd/e/y' from kali:kali to root:root\nchanged ownership of 'd/e' from kali:kali to root:root\nchanged ownership of 'd/x' from kali:kali to root:root\nchanged ownership of 'd' from kali:kali to root:root\n");
check("--reference", [await out("sudo chown -c --reference=d b"), await out("stat -c %U:%G b")], ["changed ownership of 'b' from kali:root to root:root\n", "root:root\n"]);
check("--from changes only what matches", await out("sudo chown -v --from=kali root b; sudo chown -v --from=root kali b"), "ownership of 'b' retained as root\nchanged ownership of 'b' from root to kali\n");
check("numbers for names", [await out("sudo chown -c 0:27 b"), await out("stat -c %U:%G b")], ["changed ownership of 'b' from kali:root to 0:27\n", "root:sudo\n"]);
check("a number without a name", [await out("sudo chown -c 4242 b"), await out("stat -c '%U %u' b"), await out("ls -l b | cut -d' ' -f3")], ["changed ownership of 'b' from root to 4242\n", "UNKNOWN 4242\n", "4242\n"]);
{
    const r = await run("sudo chown nosuch a; sudo chown kali:nosuch a; sudo chgrp nosuch a; sudo chown root nofile; chown; chown root; chgrp; chgrp root");
    check("what chown and chgrp refuse", r.err, "chown: invalid user: 'nosuch'\nchown: invalid group: 'kali:nosuch'\nchgrp: invalid group: 'nosuch'\nchown: cannot access 'nofile': No such file or directory\nchown: missing operand\nchown: missing operand after 'root'\nchgrp: missing operand\nchgrp: missing operand after 'root'\n");
    check("chown -f says nothing", [(await run("sudo chown -f root nofile")).err, (await run("sudo chown -f root nofile")).status], ["", 1]);
    check("the dot of old", (await run("sudo chown kali.kali a")).err, "chown: warning: '.' should be ':': 'kali.kali'\n");
}
{
    /* the owner is kept when the files are saved and read back */
    await run("sudo chown root:sudo a; sudo chown -R kali:kali d; sudo chown root d/e");
    const saved = fs.snapshot(), other = new VFS();
    other.restore(JSON.parse(JSON.stringify(saved)));
    check("saved files keep their owner", [other.stat("/home/kali/a").owner, other.stat("/home/kali/a").group, other.stat("/home/kali/d/e").owner, other.stat("/home/kali/d/x").owner], ["root", "sudo", "root", "kali"]);
    check("cp gives the copy to the one who copies", await out("cp a a2; stat -c %U:%G a2"), "kali:kali\n");
    check("mv keeps the owner", await out("mv a a3; stat -c %U:%G a3"), "root:sudo\n");
}

/* ---- who is here */
check("logname", await out("logname"), "kali\n");
check("users", await out("users"), "kali\n");
check("groups", await out("groups; groups root; groups kali root"), "kali sudo\nroot : root\nkali : kali sudo\nroot : root\n");
check("groups of nobody", [(await run("groups nosuch")).status, (await run("groups nosuch")).err], [1, "groups: 'nosuch': no such user\n"]);
check("who", await out("who"), /^kali {5}pts\/0 {8}\d{4}-\d\d-\d\d \d\d:\d\d\n$/);
check("who -H", await out("who -H | head -1"), "NAME     LINE         TIME             COMMENT\n");
check("who -q", await out("who -q"), "kali\n# users=1\n");
check("who am i", await out("who am i"), /^kali {5}pts\/0 /);
check("who -b", await out("who -b"), /^ {9}system boot {2}\d{4}-\d\d-\d\d \d\d:\d\d\n$/);
check("who under sudo is still the one who logged in", await out("sudo logname; sudo who | cut -d' ' -f1"), "kali\nkali\n");
check("nproc", await out("nproc"), /^[1-9]\d*\n$/);
check("nproc --ignore leaves one", await out("nproc --ignore=9999"), "1\n");

/* ---- the terminal */
check("tty on a terminal", [await out("tty", { keys: true }), (await run("tty", { keys: true })).status], ["/dev/pts/0\n", 0]);
check("tty in a pipe", [await out("echo | tty"), (await run("tty < a3")).status, await out("tty -s; echo $?", { keys: true })], ["not a tty\n", 1, "0\n"]);

/* ---- yes and shuf -r stop with Ctrl+C on a terminal, and end by themselves in a pipe */
for (const command of ["yes", "yes no thanks", "shuf -r -e a b c", "shuf -r -i 1-6"]) {
    const timer = setTimeout(() => sh.interrupt(), 40);
    const r = await run(command, { tty: true });
    clearTimeout(timer);
    sh.interrupted = false;
    check(`${command}: Ctrl+C stops it`, [r.status, r.out.length > 20, /^(y|no thanks|[abc]|[1-6])\n/.test(r.out)], [130, true, true]);
}
check("yes in a pipe ends", await out("yes | head -2; yes ok | sed -n '3{p;q}'; yes | wc -c"), "y\ny\nok\n1048576\n");
check("yes into a file ends", await out("yes abc > y.txt; wc -c < y.txt; head -1 y.txt"), "1048576\nabc\n");
check("shuf -r in a pipe ends", await out("shuf -r -e x | head -2; shuf -r -i 5-5 | wc -l"), "x\nx\n524288\n");
check("the shell works after Ctrl+C", await out("echo still here"), "still here\n");

/* ---- shuf */
check("shuf keeps every line", await out("seq 50 | shuf | sort -n | tr '\\n' ' '; echo"), Array.from({ length: 50 }, (_, k) => k + 1).join(" ") + " \n");
check("shuf mixes", (await out("seq 200 | shuf | head -20")) !== (await out("seq 200 | head -20")), true);
check("shuf -n", await out("seq 50 | shuf -n 7 | sort -u | wc -l"), "7\n");
check("shuf -i and -e", await out("shuf -i 3-5 | sort | tr '\\n' ' '; shuf -e b a | sort | tr '\\n' ' '; echo"), "3 4 5 a b \n");
check("shuf -o", await out("seq 9 | shuf -o s.txt; sort s.txt | tr -d '\\n'; echo"), "123456789\n");
check("shuf --random-source gives the same order again", (await out("printf seed > k; seq 30 | shuf --random-source=k")) === (await out("seq 30 | shuf --random-source=k")), true);
check("shuf with another source differs", (await out("printf other > k2; seq 30 | shuf --random-source=k2")) !== (await out("seq 30 | shuf --random-source=k")), true);
check("shuf -z", await out("printf 'b\\0a\\0' | shuf -z | tr '\\0' '\\n' | sort | tr -d '\\n'; echo"), "ab\n");

/* ---- timeout */
check("timeout lets a quick command through", await out("timeout 5 echo ok; echo $?; timeout 5 false; echo $?"), "ok\n0\n1\n");
{
    const t0 = Date.now();
    const r = await run("timeout 0.15 sleep 30; echo $?");
    check("timeout stops a slow command", [r.out, Date.now() - t0 < 5000], ["124\n", true]);
}
check("timeout: the status of the signal", await out("timeout -s KILL 0.05 sleep 9; echo $?; timeout --preserve-status 0.05 sleep 9; echo $?; timeout -s INT --preserve-status 0.05 sleep 9; echo $?; timeout -s 9 0.05 sleep 9; echo $?"), "137\n143\n130\n137\n");
check("timeout -v", (await run("timeout -v 0.05 sleep 9")).err, "timeout: sending signal TERM to command 'sleep'\n");
check("timeout with units", await out("timeout 0.001m true; echo $?; timeout 1h true; echo $?; timeout 1d true; echo $?; timeout 0 sleep 0.01; echo $?"), "0\n0\n0\n0\n");
check("timeout runs functions and pipelines of the shell", await out("f() { echo in f; sleep 9; }; timeout 0.05 f; echo $?; timeout 5 sh -c 'echo a | tr a b'"), "in f\n124\nb\n");
check("timeout stops a loop", await out("timeout 0.1 sh -c 'while true; do :; done'; echo $?"), "124\n");
check("timeout keeps the options of the command", await out("timeout 5 echo -n x; echo; timeout 5 ls -d ."), "x\n.\n");
{
    const r = await run("timeout; echo $?; timeout 5; echo $?; timeout x true; echo $?; timeout 1 nosuchcommand; echo $?; timeout -s NOPE 1 true; echo $?; timeout -k x 1 true; echo $?");
    check("timeout: what it refuses", [r.out, r.err.split("\n").filter((line) => !line.startsWith("Try")).join("\n")],
        ["125\n125\n125\n127\n125\n125\n", "timeout: missing operand\ntimeout: missing operand after '5'\ntimeout: invalid time interval 'x'\ntimeout: failed to run command 'nosuchcommand': No such file or directory\ntimeout: 'NOPE': invalid signal\ntimeout: invalid time interval 'x'\n"]);
}
check("the shell works after a timeout", await out("timeout 0.05 sleep 9; echo next"), "next\n");

/* ---- mktemp */
{
    const a = (await out("mktemp")).trim(), b = (await out("mktemp")).trim();
    check("mktemp makes a file with a name of its own", [/^\/tmp\/tmp\.[A-Za-z0-9]{10}$/.test(a), a !== b, fs.isFile(a), fs.stat(a).mode & 0o777], [true, true, true, 0o600]);
    const d = (await out("mktemp -d")).trim();
    check("mktemp -d makes a folder", [fs.isDir(d), fs.stat(d).mode & 0o777], [true, 0o700]);
    const u = (await out("mktemp -u")).trim();
    check("mktemp -u only prints a name", [/^\/tmp\/tmp\./.test(u), fs.lookup(u) === null || fs.lookup(u) === undefined], [true, true]);
    check("mktemp with a pattern", await out("mktemp XX.txt 2>&1; mktemp -u fileXXXX.txt | sed 's/file..../fileNAME/'; mktemp --suffix=.log abXXXXXX | sed 's/ab....../abNAME/'; mkdir -p d; mktemp -p d logXXXXXX | cut -c1-5; mktemp -t tXXXXXX | cut -c1-6"), "mktemp: too few X's in template 'XX.txt'\nfileNAME.txt\nabNAME.log\nd/log\n/tmp/t\n");
    check("mktemp -q is silent about a file it cannot make", [(await run("mktemp -q -p nofolder")).err, (await run("mktemp -q -p nofolder")).status, (await run("mktemp -q nox")).err], ["", 1, "mktemp: too few X's in template 'nox'\n"]);
    check("mktemp in a folder that is not there", (await run("mktemp -p nofolder")).err, /^mktemp: failed to create file via template 'nofolder\/tmp\.XXXXXXXXXX': No such file or directory\n$/);
}

/* ---- the sums that CyberChef works out: without it cksum says so, with it the lines have the form of the real ones */
{
    const r = await run("printf abc > s.txt; cksum -a sha256 s.txt; echo $?; cksum -a md5 s.txt; echo $?");
    check("cksum -a sha256 without CyberChef", [r.out, r.err], ["1\n1\n", "cksum: the SHA256 sums are worked out by CyberChef, which is not loaded here\ncksum: the MD5 sums are worked out by CyberChef, which is not loaded here\n"]);
    check("cksum without -a needs nothing", await out("cksum s.txt; cksum -a crc s.txt; cksum -a bsd s.txt; cksum -a sysv s.txt; cksum -a blake2b -l 32 s.txt"), "1219131554 3 s.txt\n1219131554 3 s.txt\n16556     1 s.txt\n294 1 s.txt\nBLAKE2b-32 (s.txt) = 63906248\n");
    const { createHash } = await import("node:crypto");
    sh.digest = async (kind, data) => createHash(kind).update(data).digest("hex");
    check("cksum -a sha256 in the form of the real one", await out("cksum -a sha256 s.txt; cksum -a md5 --untagged s.txt; cksum -a sha1 --base64 s.txt"),
        "SHA256 (s.txt) = ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\n900150983cd24fb0d6963f7d28e17f72  s.txt\nSHA1 (s.txt) = qZk+NkcGgWq6PiVxeFDCbJzQ2J0=\n");
    check("cksum --check", await out("cksum -a sha256 s.txt > sums; cksum --check sums; printf abd > s.txt; cksum -c sums; echo $?"), "s.txt: OK\ns.txt: FAILED\n1\n");
    delete sh.digest;
}

/* ---- links: this file system has none */
{
    const r = await run("link s.txt l.txt; echo $?; ls l.txt 2>&1 | head -1");
    check("link says what to do", [r.err, r.out.split("\n")[0]], ["link: cannot create link 'l.txt' to 's.txt': this file system has no links. Copy the file with cp\n", "1"]);
    check("unlink removes one file", await out("touch u1; unlink u1; ls u1 2>&1; unlink d 2>&1; unlink 2>&1; unlink a b 2>&1 | head -1"), "ls: cannot access 'u1': No such file or directory\nunlink: cannot unlink 'd': Is a directory\nunlink: missing operand\nunlink: extra operand 'b'\n");
    check("readlink of what is not a link", [(await run("readlink s.txt")).status, await out("readlink -f s.txt; readlink -f ./d/../s.txt; readlink -m /x/../y/./z")], [1, "/home/kali/s.txt\n/home/kali/s.txt\n/y/z\n"]);
}

/* ---- dir and vdir on a terminal */
({ fs, sh } = fresh());
await run("touch one two three; mkdir sub");
check("dir on a terminal sets columns, without colors", await out("dir", { tty: true }), "one  sub  three  two\n");
check("dir takes the options of ls", await out("dir -1 | head -2; dir --color=always sub/.. | grep -c '\x1b'", { tty: true }), "one\nsub\n1\n");
check("vdir is ls -l", await out("vdir | head -1; vdir | wc -l"), "total 4\n5\n");

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
