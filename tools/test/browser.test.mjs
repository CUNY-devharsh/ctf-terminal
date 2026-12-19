/* Tests of the built site in a real browser (Chrome, headless).
   They run every CyberChef operation once as a command, check known answers,
   and use the page the way a person does.

   Run: node tools/test/browser.test.mjs SITE_FOLDER [--shots FOLDER]
   A web address in place of the folder tests the published site.
   Uses the Chrome installed on the computer. Set CHROME_PATH to choose one. */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { serve, launch } from "./serve.mjs";

const site = process.argv[2];
if (!site) { console.error("usage: node tools/test/browser.test.mjs SITE_FOLDER [--shots FOLDER]"); process.exit(2); }
const shots = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
const { base, close } = await serve(site);

/* Operations that contact a web address. They are not run here. */
const NETWORK = ["DNS over HTTPS", "HTTP request"];

let failed = 0, passed = 0;
function check(name, got, want) {
    const ok = want instanceof RegExp ? want.test(String(got)) : JSON.stringify(got) === JSON.stringify(want);
    if (ok) { passed++; return; }
    failed++;
    console.log(`FAIL ${name}\n   got:  ${JSON.stringify(got).slice(0, 600)}\n   want: ${want instanceof RegExp ? want : JSON.stringify(want)}`);
}

const browser = await launch(chromium);
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const problems = [];
page.on("pageerror", (e) => problems.push("pageerror: " + String(e).slice(0, 300)));
let watching = true;      /* CyberChef writes to the console when an operation refuses its input. That is not a fault of the page. */
page.on("console", (m) => { if (watching && m.type() === "error") problems.push("console: " + m.text().slice(0, 300)); });
const shot = async (name) => { if (shots) { await mkdir(shots, { recursive: true }); await page.screenshot({ path: join(shots, name + ".png") }); } };

const started = Date.now();
await page.goto(base);
await page.waitForFunction(() => window.ctf && window.ctf.ready, null, { timeout: 90000 });
console.log(`ready after ${((Date.now() - started) / 1000).toFixed(1)} s`);
const run = (source, stdin) => page.evaluate(([s, i]) => window.ctf.run(s, i === null ? undefined : i), [source, stdin === undefined ? null : stdin]);
const out = async (source, stdin) => (await run(source, stdin)).out;

/* ------------------------------------------------------ known answers */
const answers = [
    ["from-base64 -s aGVsbG8=", "hello"],
    ["echo -n hello | to-base64", "aGVsbG8="],
    ["echo -n hello | to-hex --delimiter none", "68656c6c6f"],
    ["echo 68656c6c6f | from-hex", "hello"],
    ["echo -n hello | md5sum", "5d41402abc4b2a76b9719d911017c592  -\n"],
    ["echo -n hello | sha1sum", "aaf4c61ddcc5e8a2dabede0f3b482cd9aea9434d  -\n"],
    ["echo -n hello | sha256sum", "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824  -\n"],
    ["echo -n hello | md5", "5d41402abc4b2a76b9719d911017c592"],
    ["rot13 -s Uryyb", "Hello"],
    ["rot13 3 -s abc", "def"],
    ["vigenere-decode --key lemon -s LXFOPVEFRNHR", "ATTACKATDAWN"],
    ["echo LXFOPVEFRNHR | vigenere-decode lemon", "ATTACKATDAWN\n"],
    ["cd ~; cat samples/layers.txt | from-hex | from-base64", "flag{peel_the_layers}"],
    ["from-hex < samples/xor.hex | xor --key 2a", "flag{single_byte_xor}"],
    ["from-hex < samples/xor.hex | xor --key 'utf8:*'", "flag{single_byte_xor}"],
    ["zcat samples/secret.gz", "flag{gzip_is_not_encryption}\n"],
    ["gunzip -c samples/secret.gz | tr -d '\\n' | rev", "}noitpyrcne_ton_si_pizg{galf"],
    ["rot13 < samples/rot.txt", "The flag is flag{caesar_was_here}\n"],
    ["from-base64 < samples/hello.b64 | grep -o 'flag{.*}'", "flag{base64_is_not_a_secret}\n"],
    ["jwt-decode < samples/jwt.txt | grep -c jwt_is_only_base64", "1\n"],
    ["grep -o 'token=[^ ]*' samples/access.log | cut -d = -f 2- | from-base64", "flag{read_the_logs}"],
    ["cut -d ' ' -f 1 samples/access.log | sort | uniq -c | sort -rn | head -1", "      6 10.0.0.9\n"],
    ["echo -n secret | aes-encrypt --key utf8:0123456789abcdef --iv utf8:fedcba9876543210 --mode cbc --input raw --output hex | aes-decrypt --key utf8:0123456789abcdef --iv utf8:fedcba9876543210 --mode cbc --input hex --output raw", "secret"],
    ["echo -n 'attack at dawn' | xor --key utf8:k | xor --key utf8:k", "attack at dawn"],
    ["echo -n hello | to-binary", "01101000 01100101 01101100 01101100 01101111"],
    ["echo -n 'hello world' | url-encode --encode-all-special-chars; echo; urldecode -s 'a%20b'", "hello%20world\na b"],
    ["echo -n hello | reverse", "olleh"],
    ["printf 'b\\na\\n' | chef sort", "a\nb\n"],
    ["echo -n 'The quick brown fox' | to-upper-case | chef head -n 1", "THE QUICK BROWN FOX"],
    ["chef -r \"From_Hex('Auto')From_Base64('A-Za-z0-9+/=',true,false)\" -i samples/layers.txt", "flag{peel_the_layers}"],
    ["chef -r '[{\"op\":\"ROT13\",\"args\":[true,true,false,13]}]' -s Uryyb", "Hello"],
    ["cat samples/layers.txt | from-hex | from-base64 > /dev/null; recipe --command", "from-hex | from-base64\n"],
    ["echo -n hello | to-hex -o h.hex; cat h.hex; rm h.hex", "68 65 6c 6c 6f"],
    ["echo hi > h.txt; gzip h.txt; ls h.txt*; gunzip h.txt.gz; cat h.txt; rm h.txt", "h.txt.gz\nhi\n"],
    ["chef zip --filename a.txt < samples/rot.txt > z.zip; unzip -l z.zip | grep -c a.txt; unzip -q -d zout z.zip; cat zout/a.txt; rm -r z.zip zout", "1\nGur synt vf synt{pnrfne_jnf_urer}\n"],
    ["chef tar --filename a.txt < samples/rot.txt > t.tar; tar -tf t.tar; tar -xf t.tar -C tout; cat tout/a.txt; rm -r t.tar tout", "a.txt\nGur synt vf synt{pnrfne_jnf_urer}\n"],
    ["file samples/README.txt samples/secret.gz | cut -d : -f 2 | cut -c 2-6", "ASCII\nGzip \n"],
    ["hashid 5d41402abc4b2a76b9719d911017c592 | grep -c MD5", "1\n"],
    ["echo -n hello | sha2 --size 256 | chef strings --minimum-length 64 | wc -c", "64\n"],
    ["for k in 1 2 3; do echo -n abc | rot13 $k; echo; done", "bcd\ncde\ndef\n"],
    ["x=$(echo -n hello | to-hex --delimiter none); echo ${#x} $x", "10 68656c6c6f\n"],
    ["echo -n 'héllo wörld' | to-upper-case", "HÉLLO WÖRLD"],
    ["echo -n '00ff80' | from-hex | xxd -p", "00ff80\n"],
    ["generate-uuid | wc -c", "36\n"],
    /* The final newline: text operations ignore it and give it back, byte operations count it. */
    ["echo hello | to-upper-case", "HELLO\n"],
    ["echo hello | to-upper-case | md5", "0084467710d2fc9d8a306e14efbe6d0f"],
    ["echo hello | md5", "b1946ac92492d2347c6235b4d2611184"],
    ["echo hello | to-base64", "aGVsbG8K"],
    ["echo hello | to-upper-case --exact | xxd -p", "48454c4c4f0a\n"],
    ["echo 255 | to-base 16", "ff\n"],
    ["echo -e 'aGVsbG8=\\nd29ybGQ=' | fork | from-base64", "hello\nworld\n"],
    ["echo hello | chef -r 'To_Upper_case(\"All\")MD5()'", "0084467710d2fc9d8a306e14efbe6d0f"],
    ["chef -r 'To_Upper_case(\"All\")MD5()' -s hello", "eb61eead90e3b899c6bcbe27ac581660"],
    ["cat samples/jwt.txt | jwt-decode | grep -c '\"role\": \"student\"'", "1\n"],
    ["echo 'The quick brown fox' | chef head -n 1 -d space", "The\n"],
    ["echo -n abc | to-hex -d none -o h2.hex; cat h2.hex; rm h2.hex", "616263"],
    ["echo -n 12 | to-base 2; echo; echo $((0xff)) | to-base 16", "1100\nff\n"],
    ["magic < samples/layers.txt | grep -c peel_the_layers", /^[1-9]/],
    ["magic < samples/layers.txt | grep -m 1 peel | cut -f 1", "from-hex --delimiter None | from-base64\n"],
    ["from-base64 --nope 2>&1; echo $?", /unknown option --nope[\s\S]*2\n$/],
    ["from-base64 --help | head -1", "From Base64\n"],
    ["man xor | grep -c -- --key", /^[1-9]/],
    ["ops -c hashing | head -1", /^Hashing: \d+ operations/],
    ["ops base64 | grep -c from-base64", /^[1-9]/],
    ["chef nosuchthing 2>&1 | head -1", "chef: no operation is called nosuchthing\n"],
    ["nmap 2>&1 | head -2 | tail -1", /needs a real Linux machine/],
    ["type from-base64 gunzip ls", "from-base64 is the CyberChef operation From Base64\ngunzip is a command of this terminal\nls is a command of this terminal\n"],
];
for (const [source, want] of answers) check(source, await out(source), want);

/* ------------------------------------------------ 709 commands in all */
{
    const counts = await page.evaluate(() => {
        const { sh, registry } = window.ctf;
        const groups = {};
        for (const cmd of sh.commands.values()) groups[cmd.group] = (groups[cmd.group] || 0) + 1;
        return { all: sh.commands.size, operations: groups.chef, everyOperationIsACommand: registry.list.every((op) => sh.commands.get(op.command) && sh.commands.get(op.command).op === op.name), renamed: registry.list.filter((op) => op.command !== op.slug).map((op) => op.command) };
    });
    check("the terminal has 709 commands", counts.all, 709);
    check("506 of them are the CyberChef operations", [counts.operations, counts.everyOperationIsACommand], [506, true]);
    check("operations that share a name are chef-NAME", counts.renamed, ["chef-diff", "chef-gunzip", "chef-gzip", "chef-head", "chef-return", "chef-sleep", "chef-sort", "chef-split", "chef-strings", "chef-sum", "chef-tail", "chef-tar", "chef-unzip", "chef-zip"]);
    check("the banner says so", await page.evaluate(() => window.ctf.screen()), /709 commands in your browser\. 506 of them are the operations of CyberChef/);
    check("commands says so", await out("commands | tail -2"), "These are 203 commands. With the 506 CyberChef operations, this terminal has 709 commands.\nSearch all of them with: commands WORD    List all of them with: commands -a    List the operations with: ops\n");
}

/* ------------- searching all commands from the terminal, and what came with the 709 */
{
    check("commands WORD finds everyday commands and operations", await out("commands shuf"), /^With shuf in the name: 2\n  shuf +\S.*\n  shuffle +\S.*\n\n2 of 709 commands\. Read about one with: man NAME\n$/);
    check("commands -n names every command once", await out("commands -n | wc -l; commands -n | sort -u | wc -l"), "709\n709\n");
    check("apropos and man -k search the same list", await out('[ "$(apropos base64)" = "$(commands base64)" ] && [ "$(man -k base64)" = "$(commands base64)" ] && echo same; commands base64 | tail -1'), "same\n19 of 709 commands. Read about one with: man NAME\n");
    check("split and sum are the Linux commands", await out("cd ~; seq 5 | split -l 2 - piece.; ls piece.*; printf abc | sum; rm piece.*"), "piece.aa\npiece.ab\npiece.ac\n16556     1\n");
    check("the operations of the same name are chef-split and chef-sum", await out("printf '1\\n2\\n3' | chef-sum; echo; echo a,b | chef-split"), "6\na\nb\n");
    check("their pages say so", await out("man split | tail -1; man sum | tail -1"), "CyberChef also has an operation with this name. It is the command chef-split. Its help: man chef-split\nCyberChef also has an operation with this name. It is the command chef-sum. Its help: man chef-sum\n");
    check("cksum takes MD5, SHA and SM3 from CyberChef", await out("printf abc | cksum -a sha256; printf abc | cksum -a md5 --untagged; printf abc | cksum -a sm3; printf abc | cksum -a sha1 --base64"),
        "SHA256 (-) = ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\n900150983cd24fb0d6963f7d28e17f72  -\nSM3 (-) = 66c7f0f462eeedd9d1f2d46bdc10e4e24167c4875cf2f7a2297da02b8f4ba8e0\nSHA1 (-) = qZk+NkcGgWq6PiVxeFDCbJzQ2J0=\n");
    check("cksum checks a list of such sums", await out("printf abc > c.txt; cksum -a sha512 c.txt > c.sum; cksum -c c.sum; echo x >> c.txt; cksum -c c.sum 2>/dev/null; echo $?; rm c.txt c.sum"), "c.txt: OK\nc.txt: FAILED\n1\n");
    check("the sums agree with the commands that were here before", await out("printf abc | cksum -a sha256 --untagged; printf abc | sha256sum; printf abc | cksum -a blake2b --untagged | cut -c1-16; printf abc | b2sum | cut -c1-16"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  -\nba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  -\nba80a53f981c4d0d\nba80a53f981c4d0d\n");
    check("timeout stops a command in the page", await out("timeout 0.2 sleep 5; echo $?"), "124\n");
    check("awk reads what an operation wrote", await out("echo aGVsbG8gd29ybGQ= | from-base64 | awk '{ print toupper($2), length($0) }'"), "WORLD 11\n");
    check("awk runs operations as commands of its own", await out("awk 'BEGIN { \"echo -n hi | to-hex --delimiter none\" | getline x; print x; print \"abc\" | \"rot13\"; close(\"rot13\") }'"), "6869\nnop\n");
    check("the shell words of zsh", await out("typeset -i n=5; n=n*2; echo $n; case abc in a*) echo starts with a;; esac; for ((i=0;i<3;i++)); do printf $i; done; echo; print -l x y | wc -l; whence -w ls; f() { local v=in; echo $v; }; v=out; f; echo $v"), "10\nstarts with a\n012\n2\nls: command\nin\nout\n");
    check("who is here", await out("who | cut -d' ' -f1; logname; users; groups; sudo logname"), "kali\nkali\nkali\nkali sudo\nkali\n");
    check("files have owners", await out("cd ~; touch own.txt; sudo chown root:sudo own.txt; ls -l own.txt | cut -d' ' -f3,4; find . -maxdepth 1 -user root; rm own.txt"), "root sudo\n./own.txt\n");
    check("long lists do not stop the page", await out("seq 200000 | sort -n | tail -1; seq 200000 | wc -l; seq -w 1 200000 | tail -1"), "200000\n200000\n200000\n");
}

/* a picture with words on it, for the commands that read pictures */
await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 440; canvas.height = 90;
    const g = canvas.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, 440, 90);
    g.fillStyle = "#000"; g.font = "36px Arial, Helvetica, sans-serif"; g.fillText("FLAG 12345 HELLO", 12, 58);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    window.ctf.fs.writeFile("/tmp/words.png", new Uint8Array(await blob.arrayBuffer()));
});
const more = [
    /* the operations whose name an everyday command has */
    ["printf 'b\\na\\n' | chef-sort", "a\nb\n"],
    ["printf 'b\\na\\n' | chef-sort > /dev/null; recipe --command", "chef-sort\n"],
    ["man chef-sort | head -2 | tail -1", "    CyberChef operation, in Utils. Command: chef-sort\n"],
    ["type diff chef-diff sort chef-sort", "diff is a command of this terminal\nchef-diff is the CyberChef operation Diff\nsort is a command of this terminal\nchef-sort is the CyberChef operation Sort\n"],
    ["echo hello | chef-gzip | chef-gunzip", "hello\n"],
    /* operations that load files while they run */
    ["optical-character-recognition --no-show-confidence < /tmp/words.png", /FLAG 12345 HELLO/],
    ["add-text-to-image --text CTF < /tmp/words.png | file -", /^\/dev\/stdin: Portable Network Graphics/],
    ["generate-rsa-key-pair --rsa-key-length 1024 | head -1 | tr -d '\\r'", "-----BEGIN PUBLIC KEY-----\n"],
    /* familiar names that hand the work to an operation */
    ["tesseract /tmp/words.png stdout", /FLAG 12345 HELLO/],
    ["qrencode -o q.png 'hello qr'; file q.png | cut -d ' ' -f 2; zbarimg q.png; zbarimg --raw q.png; rm q.png", "Portable\nQR-Code:hello qr\nhello qr\n"],
    ["echo hello | zlib-flate -compress | zlib-flate -uncompress", "hello\n"],
    ["echo hello | zlib-flate -compress | xxd -p | cut -c 1-2", "78\n"],
    ["echo hello > bz.txt; bzip2 bz.txt; ls bz.txt*; bzip2 -dc bz.txt.bz2; bzip2 -d bz.txt.bz2; cat bz.txt; rm bz.txt", "bz.txt.bz2\nhello\nhello\n"],
    ["chef zip --filename a.txt -s hello > z.zip; 7z l z.zip | grep -c ' a.txt'; 7z x z.zip -oout7 | head -1; cat out7/a.txt; rm -r z.zip out7", "1\nEverything is Ok\nhello"],
    ["echo inside | chef tar --filename in.txt | chef gzip > t.tgz; 7z l t.tgz | grep -c in.txt; rm t.tgz", "1\n"],
    ["printf hello | shasum; printf hello | shasum -a 256", "aaf4c61ddcc5e8a2dabede0f3b482cd9aea9434d  -\n2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824  -\n"],
    ["printf '\\x48\\x31\\xc0\\xc3' | ndisasm -b 64 -", /XOR RAX,RAX[\s\S]*RET/],
    ["printf hello | base58; printf Cn8eVZg | base58 -d", "Cn8eVZg\nhello"],
    ["echo 'a needle here' | chef gzip > n.gz; zgrep -c needle n.gz; zgrep -o needle n.gz; rm n.gz", "1\nneedle\n"],
    /* this terminal's own tools, once each in the browser */
    ["factor 3233; printf hello | crc32; ascii A | tail -1", "3233: 53 61\n3610a686\n 65  41  101  01000001  A\n"],
    ["printf 'one\\ntwo\\n' > d1; printf 'one\\n2\\n' > d2; diff d1 d2; cmp d1 d2; dd if=d1 bs=1 skip=4 count=3 status=none; rm d1 d2", "2c2\n< two\n---\n> 2\nd1 d2 differ: byte 5, line 2\ntwo"],
    ["generate-qr-code -s hello > p.png; pngcheck p.png | tail -1 | cut -d ' ' -f 1-5; rm p.png", "No errors detected in p.png\n"],
    ["printf 'aaaaaaaaaaaaaaaaaaaaaaaa' | xortool -l 1 -c 41 | grep -c 'hex   20'", "1\n"],
];
for (const [source, want] of more) check(source, await out(source), want);

/* --------------------------------------------------- the manual pages */
{
    /* Every everyday command has a page. The commands that need CyberChef accept the switches their pages name, and no others. */
    const NEED_CHEF = ["7z", "base58", "binwalk", "bunzip2", "bzcat", "bzip2", "exiftool", "file", "gunzip", "gzip", "hash-identifier", "hashid", "md5sum", "ndisasm", "qrencode", "readelf",
        "sha1sum", "sha224sum", "sha256sum", "sha384sum", "sha512sum", "shasum", "tesseract", "unzip", "zbarimg", "zcat", "zgrep", "zlib-flate", "chef", "commands", "help", "man", "ops", "recipe", "tar", "zip"];
    watching = false;      /* a probe hands odd text to an operation, and CyberChef writes about that to the console */
    const report = await page.evaluate(async (probe) => {
        const { sh, manual } = window.ctf;
        const everyday = [...sh.commands.values()].filter((cmd) => cmd.group !== "chef").map((cmd) => cmd.name).sort();
        const wrong = [];
        for (const name of everyday) {
            const man = manual.pageOf(name);
            if (!man) continue;
            for (const other of man.see || []) if (!sh.commands.has(other)) wrong.push(`${name}: see also ${other} is not a command`);
            if (!probe.includes(name)) continue;
            const spec = await window.ctf.spec(name), documented = sh.flagsOf(name);
            const letters = spec ? [...new Set((spec.bools + spec.values).split(""))].map((ch) => "-" + ch) : [], longs = spec ? Object.keys(spec.longs).map((word) => "--" + word) : [];
            const range = documented.includes("-1") && documented.includes("-9") ? "23456789".split("").map((d) => "-" + d) : [];
            for (const flag of [...letters, ...longs]) if (!documented.includes(flag) && !range.includes(flag)) wrong.push(`${name}: ${flag} is accepted but not on the page`);
            for (const flag of documented) {
                if (letters.includes(flag) || longs.includes(flag) || flag === "--help") continue;
                const r = await window.ctf.run(`${name} ${flag} x`, "");
                if (/unknown option/.test(r.err)) wrong.push(`${name}: ${flag} is on the page but not accepted`);
            }
        }
        return { count: everyday.length, pages: Object.keys(manual.PAGES).length, missing: everyday.filter((name) => !manual.pageOf(name)), extra: Object.keys(manual.PAGES).filter((name) => !everyday.includes(name)), wrong };
    }, NEED_CHEF);
    check("every everyday command has a manual page, and every page a command", [report.count, report.pages, report.missing, report.extra], [203, 203, [], []]);
    check("the switches of the commands and of their pages are the same", report.wrong, []);

    check("ls --help prints the page of ls", await out("ls --help | head -6"), "NAME\n    ls - list files and folders\n\nUSAGE\n    ls [OPTION]... [FILE]...\n\n");
    check("man names the switches", await out("man ls | grep -c -- '--group-directories-first'; man grep | grep -c -- '-o, --only-matching'; md5sum --help | grep -c -- '-c, --check'; tar --help | grep -c -- '-z, --gzip'"), "1\n1\n1\n1\n");
    check("man of an operation still prints the operation", await out("man from-base64 | head -1; man chef-sort | head -1"), "From Base64\nSort\n");
    check("help NAME is man NAME", await out("help wc | head -2"), "NAME\n    wc - count lines, words and bytes\n");
    check("a name that is a command and an operation", await out("man sort | tail -1"), /CyberChef also has an operation with this name\. It is the command chef-sort\./);
    const hint = await run("ls --bogus; md5sum -Z x");
    check("an unknown switch points to --help", hint.err, "ls: unknown option --bogus\nTry 'ls --help' for the options.\nmd5sum: unknown option -Z\nTry 'md5sum --help' for the options.\n");
    check("echo and chef keep their own --help", [await out("echo --help"), (await out("chef --help")).startsWith("chef runs CyberChef")], ["--help\n", true]);

    /* The examples of all pages, in the order of the pages, in the home folder. The files they make are taken away again. */
    const examples = await page.evaluate(async () => {
        const { sh, fs, manual } = window.ctf, saved = fs.snapshot(), failed = [];
        let ran = 0;
        for (const name of Object.keys(manual.PAGES)) {
            for (const [command, , expect] of manual.pageOf(name).examples || []) {
                if (expect === "skip") continue;
                sh.cwd = sh.env.HOME;
                const r = await window.ctf.run(command, "");
                ran++;
                const want = expect === undefined || expect === "browser" ? 0 : expect;
                if (want !== "any" && r.status !== want) failed.push(`${name}: ${command} -> status ${r.status} ${r.err.split("\n")[0]}`);
                else if (/command not found/.test(r.err)) failed.push(`${name}: ${command} -> ${r.err.split("\n")[0]}`);
            }
        }
        fs.restore(saved);
        sh.cwd = sh.env.HOME;
        return { ran, failed };
    });
    watching = true;
    check("the examples of the manual pages run", examples.failed, []);
    check(`the number of examples that ran (${examples.ran})`, examples.ran >= 250, true);
}

/* archives made here and unpacked here: tar with gzip and bzip2, zip with deflate */
{
    const made = await run("cd ~; mkdir -p arc/sub; seq 2000 > arc/numbers.txt; echo hi > arc/sub/hi.txt; chmod 755 arc/sub/hi.txt; tar -czvf arc.tar.gz arc; tar -cjf arc.tar.bz2 arc; file -b arc.tar.gz arc.tar.bz2; tar -tzf arc.tar.gz; tar -tf arc.tar.bz2 | wc -l");
    check("tar makes packed archives", made.status, 0);
    check("tar makes packed archives: what it printed", made.out, /^arc\/\narc\/numbers\.txt\narc\/sub\/\narc\/sub\/hi\.txt\nGzip.*\nBzip2.*\narc\/\narc\/numbers\.txt\narc\/sub\/\narc\/sub\/hi\.txt\n4\n$/);
    check("tar unpacks them", await out("cd ~; mkdir t1 t2; tar -xzf arc.tar.gz -C t1; tar -xvf arc.tar.bz2 -C t2 arc/sub; cmp arc/numbers.txt t1/arc/numbers.txt && echo same; stat -c %a t1/arc/sub/hi.txt; ls t2/arc; tar -tvf arc.tar.gz | sed -n 2p | cut -c1-36"), /^arc\/sub\/\narc\/sub\/hi\.txt\nsame\n755\nsub\n-rw-r--r-- kali\/kali {6}8893 \d{4}-\n$/);
    check("gunzip reads what tar -z wrote", await out("cd ~; gunzip -c arc.tar.gz | tar -tf - | wc -l; zcat arc.tar.gz | file -b -"), /^4\nTAR archive.*\n$/);
    const zipped = await run("cd ~; zip -r arc.zip arc; unzip -l arc.zip | tail -1; mkdir z1; unzip -q arc.zip -d z1; cmp arc/numbers.txt z1/arc/numbers.txt && echo same; cat z1/arc/sub/hi.txt");
    check("zip packs with deflate, and unzip reads it", zipped.status, 0);
    check("zip packs with deflate, and unzip reads it: what it printed", zipped.out, /^ {2}adding: arc\/ \(stored 0%\)\n {2}adding: arc\/numbers\.txt \(deflated \d\d%\)\n {2}adding: arc\/sub\/ \(stored 0%\)\n {2}adding: arc\/sub\/hi\.txt \(stored 0%\)\n.*4 files\nsame\nhi\n$/s);
    check("zip adds to a zip that is there", await out("cd ~; echo new > extra.txt; zip arc.zip extra.txt; echo changed > arc/sub/hi.txt; zip arc.zip arc/sub/hi.txt; unzip -l arc.zip | tail -1; unzip -p arc.zip arc/sub/hi.txt; unzip -l arc.zip '*.txt' | tail -1; 7z l arc.zip | grep -c extra.txt; unzip -p arc.zip nothere; echo $?"), /^ {2}adding: extra\.txt \(stored 0%\)\n {2}updating: arc\/sub\/hi\.txt \(stored 0%\)\n.*5 files\nchanged\n.*3 files\n1\n11\n$/s);
    check("checksum lists", await out("cd ~; md5sum arc/numbers.txt arc/sub/hi.txt > sums.md5; md5sum -c sums.md5; echo more >> arc/sub/hi.txt; md5sum -c sums.md5 2>&1; echo $?; md5sum -c --quiet sums.md5 2>/dev/null; sha256sum --tag arc/sub/hi.txt | cut -c1-26; sha256sum arc/numbers.txt | sha256sum -c -"), "arc/numbers.txt: OK\narc/sub/hi.txt: OK\narc/numbers.txt: OK\narc/sub/hi.txt: FAILED\nmd5sum: WARNING: 1 computed checksum did NOT match\n1\narc/sub/hi.txt: FAILED\nSHA256 (arc/sub/hi.txt) = \narc/numbers.txt: OK\n");
    check("file -b and -i", await out("cd ~; file -b samples/rot.txt arc; file -i samples/rot.txt arc.zip | cut -d' ' -f2-; file --mime-type -b samples/secret.gz; echo hi | file -"), /^ASCII text\ndirectory\ntext\/plain; charset=us-ascii\napplication\/zip.*\napplication\/gzip\n\/dev\/stdin: ASCII text\n$/);
    await run("cd ~; rm -rf arc arc.tar.gz arc.tar.bz2 arc.zip t1 t2 z1 sums.md5 extra.txt");
}

/* an operation that refuses its input gives status 1 and says which one */
watching = false;
{
    let r = await run("echo -n hello | from-hex | chef gunzip");
    check("failing step status", r.status, 1);
    check("failing step message", r.err, /^chef-gunzip: /);
    check("failing step prints nothing else", r.out, "");
    r = await run("echo -n nope | json-beautify; echo st=$?");
    check("an expected error is an error", [r.out, /^json-beautify: Unable to parse input as JSON/.test(r.err)], ["st=1\n", true]);
    r = await run("echo -n hello | gunzip; echo st=$?");
    check("a Unix-style command reports it too", [r.out, /^gunzip: /.test(r.err)], ["st=1\n", true]);
    r = await run("echo -n hello | from-hex | chef gunzip && echo yes || echo no");
    check("status works with && and ||", r.out, "no\n");
}

/* stopping a long operation, then working again */
{
    const t0 = Date.now();
    const stopped = page.evaluate(() => window.ctf.run("bcrypt --rounds 18 -s x"));
    await page.waitForTimeout(700);
    await page.evaluate(() => { window.ctf.sh.interrupt(); window.ctf.engine.cancel(); });
    const r = await stopped;
    check("stopped operation status", r.status, 130);
    check("stopped quickly", Date.now() - t0 < 8000, true);
    check("works after a stop", await out("from-base64 -s aGVsbG8="), "hello");
    /* Raw Inflate on data that was never deflated doubles its result without end. The limit for one byte array ends it. */
    const t1 = Date.now();
    const grown = await run("echo 48656c6c6f2c20576f726c6421 | raw-inflate");
    check("a result that grows without end is stopped at 512 MB", [grown.err, Date.now() - t1 < 40000], ["raw-inflate: Raw Inflate - the result grew past 512 MB. The input is probably not what this operation expects.\n", true]);
    check("an error of CyberChef reads the same in every browser", (await run("echo 'Hello, World! 123' | raw-inflate")).err, "raw-inflate: Raw Inflate - input buffer is broken\n");
    check("works after the limit", await out("from-base64 -s aGVsbG8="), "hello");
}

/* ------------------------------------------- every operation, one time */
/* Each operation runs as a command with its starting options, on sample inputs
   in turn until one fits. Nothing may hang or break the terminal. An operation
   that refuses every sample needs a key or a special input, and says so. */
watching = false;
{
    const sweepStart = Date.now();
    await run("mkdir -p /tmp/sweep; generate-qr-code -s hello > /tmp/sweep/s.png; echo hello | chef gzip > /tmp/sweep/s.gz; chef zip --filename a.txt -s hello > /tmp/sweep/s.zip; chef tar --filename a.txt -s hello > /tmp/sweep/s.tar");
    const result = await page.evaluate(async (network) => {
        const { sh, fs, engine, registry } = window.ctf;
        const { Stream, Sink } = await import("./app/shell.js");
        const text = (value) => new TextEncoder().encode(value);
        const samples = [
            ["text", text("Hello, World! 123\n")],
            ["hex", text("48656c6c6f2c20576f726c6421\n")],
            ["Base64", text("SGVsbG8sIFdvcmxkIQ==\n")],
            ["a number", text("255\n")],
            ["JSON", text('{"name":"kali","list":[1,2,3]}\n')],
            ["a web address", text("https://example.com/path?q=a%20b#top\n")],
            ["an IP range", text("10.0.0.0/30\\n")],
            ["a date", text("2026-12-10 10:00:00\n")],
            ["a PNG image", fs.readFile("/tmp/sweep/s.png")],
            ["a gzip file", fs.readFile("/tmp/sweep/s.gz")],
            ["a zip file", fs.readFile("/tmp/sweep/s.zip")],
            ["a tar file", fs.readFile("/tmp/sweep/s.tar")],
        ];
        const rows = [];
        for (const op of registry.list) {
            if (network.includes(op.name)) continue;
            const row = { slug: op.slug, module: op.module, status: null, sample: null, ms: 0, tries: 0, err: "", lost: "" };
            const t0 = performance.now();
            for (const [label, data] of samples) {
                const o = new Sink(false), e = new Sink(false);
                let timer;
                const limit = new Promise((resolve) => { timer = setTimeout(() => { sh.interrupt(); engine.cancel(); resolve("timeout"); }, 45000); });
                let status;
                try { status = await Promise.race([sh.run("chef " + op.slug, { stdin: new Stream(data.slice()), out: o, err: e }), limit]); }
                catch (err) { status = "threw: " + String(err && err.message ? err.message : err); }
                clearTimeout(timer);
                row.tries++;
                const said = new TextDecoder().decode(e.bytes());
                if (row.err === "") row.err = said.slice(0, 160);
                if (/\b404\b|Network error|Failed to fetch|NetworkError|Error loading|importScripts/.test(said)) row.lost = said.slice(0, 200);
                if (status === "timeout") await new Promise((resolve) => setTimeout(resolve, 200));
                if (status === 0) { row.status = 0; row.sample = label; break; }
                if (status !== 1) { row.status = status; row.sample = label; break; }
                row.status = 1;
            }
            row.ms = Math.round(performance.now() - t0);
            rows.push(row);
        }
        return { rows, samples: samples.length };
    }, NETWORK);
    const rows = result.rows;
    const ok = rows.filter((r) => r.status === 0), refused = rows.filter((r) => r.status === 1), other = rows.filter((r) => r.status !== 0 && r.status !== 1);
    console.log(`every operation once (all but the ${NETWORK.length} that use the network): ${rows.length} run in ${((Date.now() - sweepStart) / 1000).toFixed(0)} s. ${ok.length} gave a result on one of ${result.samples} sample inputs (${ok.filter((r) => r.sample === "text").length} on plain text), ${refused.length} need a key or a special input, ${other.length} did something else.`);
    const slow = rows.filter((r) => r.ms > 5000).map((r) => `${r.slug} ${(r.ms / 1000).toFixed(1)} s`);
    if (slow.length) console.log("slower than 5 s: " + slow.join(", "));
    for (const r of other) console.log(`   ${r.slug}: ${r.status} on ${r.sample}. ${r.err}`);
    check("no operation hangs or breaks the terminal", other.map((r) => r.slug), []);
    check("all operations were run", rows.length + NETWORK.length, await page.evaluate(() => window.ctf.registry.list.length));
    check("the operations that use the network are commands too", await out("type http-request dns-over-https"), "http-request is the CyberChef operation HTTP request\ndns-over-https is the CyberChef operation DNS over HTTPS\n");
    check("most operations give a result on a sample input", ok.length > rows.length * 0.6, true);
    check("an operation that refuses says why", refused.filter((r) => r.err.trim() === "").map((r) => r.slug), []);
    check("no operation fails because the site lacks a file", rows.filter((r) => r.lost).map((r) => r.slug + ": " + r.lost), []);
    if (shots) { await mkdir(shots, { recursive: true }); await writeFile(join(shots, "every-operation.json"), JSON.stringify(rows, null, 1)); }
    check("works after the sweep", await out("from-base64 -s aGVsbG8="), "hello");
    await run("rm -r /tmp/sweep");
}
watching = true;

/* ---------------------------------------------- the page, as a person */
const screen = () => page.evaluate(() => window.ctf.screen());
const type = async (text) => { await page.keyboard.type(text, { delay: 5 }); };
const tab = () => page.keyboard.press("Tab");
const waitScreen = async (re, ms = 20000) => {
    const end = Date.now() + ms;
    for (;;) { const text = await screen(); if (re.test(text)) return text; if (Date.now() > end) return text; await page.waitForTimeout(100); }
};
await page.evaluate(() => window.ctf.sh.run("cd ~", { stdin: { tty: true, rest: () => new Uint8Array(0) }, out: { write() {}, tty: false }, err: { write() {}, tty: false } }));
await page.click("#terminal");
await type("clear\n");
await type("echo typed-$((6*7))\n");
check("typing a command", await waitScreen(/typed-42/), /typed-42/);
check("the prompt looks like Kali", await screen(), /┌──\(kali㉿ctf\)-\[~\]\n└─\$ /);
await type("from-mors"); await tab(); await type("-s '.... ..'\n");
check("Tab completes a command", await waitScreen(/\nHI\n/), /from-morse-code -s '\.\.\.\. \.\.'\nHI\n/);
await type("cat samples/lay"); await tab(); await type("| from-hex | from-base64\n");
check("Tab completes a file", await waitScreen(/flag\{peel_the_layers\}/), /cat samples\/layers\.txt \| from-hex \| from-base64\nflag\{peel_the_layers\}\n┌/);
await type("rot13 --am"); await tab(); await type("3 -s abc\n");
check("Tab completes an option", await waitScreen(/\ndef\n/), /rot13 --amount 3 -s abc\ndef\n/);
await type("ls --group"); await tab(); await type("-1 /\n");
check("Tab completes an option of an everyday command", await waitScreen(/--group-directories-first -1 \/\nhome\ntmp\n/), /ls --group-directories-first -1 \/\nhome\ntmp\n/);
await type("ls -lh --si samples/secret.gz\n");
check("ls with its switches on the screen", await waitScreen(/secret\.gz\n┌/), /-rw-r--r-- 1 kali kali \d+ \w{3} [ \d]\d [\d:]{5} .*samples\/secret\.gz\n/);
await type("clear\n");
await type("from-base"); await tab(); await tab();
check("Tab twice lists the choices", await waitScreen(/from-base92\s*\n┌──\(kali㉿ctf\)-\[~\]\n└─\$ from-base$/), /from-base32\s+from-base45[\s\S]*┌──\(kali㉿ctf\)-\[~\]\n└─\$ from-base$/);
await page.keyboard.press("Control+c");
await type("magic < samples/layers.txt\n");
check("magic on the screen", await waitScreen(/Copy a recipe and run it/), / #  Recipe\s+Result\n[\s\S]*from-hex --delimiter None \| from-base64\s+flag\{peel_the_layers\}/);
await shot("1-magic");
await type("echo 'two\n");
check("an open quote asks for more", await waitScreen(/\n> $/), /\n> $/);
await type("lines'\n");
check("the quote closes", await waitScreen(/two\nlines\n/), /two\nlines\n/);
await type("sleep 30\n");
await page.waitForTimeout(500);
await page.keyboard.press("Control+c");
await type("echo after-stop\n");
check("Ctrl+C stops a command", await waitScreen(/after-stop\n/, 5000), /after-stop\n/);
await page.keyboard.press("ArrowUp");
await page.keyboard.press("ArrowUp");
await page.keyboard.press("Enter");
check("Up recalls a command", (await waitScreen(/sleep 30\n[\s\S]*sleep 30/, 3000)).match(/sleep 30/g).length >= 2, true);
await page.waitForTimeout(300);
await page.keyboard.press("Control+c");
/* commands that run until Ctrl+C, and the terminal by its name */
await type("clear\n");
await type("yes ctf\n");
await page.waitForTimeout(600);
await page.keyboard.press("Control+c");
await type("echo after-yes\n");
check("yes runs until Ctrl+C", await waitScreen(/after-yes\n/, 5000), /ctf\nctf\n[\s\S]*after-yes\n/);
await type("clear\n");
await type("tty; who | cut -c1-14\n");
check("the keyboard is a terminal", await waitScreen(/pts\/0\n┌/, 5000), /\/dev\/pts\/0\nkali     pts\/0\n/);
await type("timeout 0.3 sleep 30; echo status $?\n");
check("timeout ends a command that takes too long", await waitScreen(/status \d+\n/, 8000), /\nstatus 124\n/);
await type("clear\n");
await type("from-base64\n");
check("an operation typed alone says there was no input", await waitScreen(/There was no input/), /from-base64\nThere was no input\. Give some with -s 'TEXT'/);
await type("generate-uuid | wc -c\n");
check("an operation that needs no input stays quiet", await waitScreen(/\n36\n/), /generate-uuid \| wc -c\n36\n/);
await type("seq 300 | less\n");
check("less puts a long text in the viewer", await waitScreen(/300 lines\. The whole text is in the viewer/), /seq 300 \| less\n300 lines\. The whole text is in the viewer/);
check("the viewer has it", await page.frameLocator("#view-frame").locator("pre").innerText(), /^1\n2\n3\n[\s\S]*\n300\n?$/);
await type("seq 3 | less\n");
check("less prints a short text", await waitScreen(/seq 3 \| less\n1\n2\n3\n/), /seq 3 \| less\n1\n2\n3\n/);
await type("printf '\\x00\\x01\\x02binary' \n");
check("binary output is shown as a dump", await waitScreen(/binary data, 9 bytes/), /binary data, 9 bytes[\s\S]*00 01 02 62 69/);
await type("clear\n");

/* the Commands panel: all 709 commands, each one once */
await page.click("#tab-ops");
check("the panel lists all 709 commands", await page.textContent("#op-count"), "709 of 709 commands");
{
    const listed = await page.evaluate(() => {
        const shown = [...document.querySelectorAll("#op-list .op-use")].map((el) => el.dataset.cmd);
        const all = [...window.ctf.sh.commands.keys()];
        return { shown: shown.length, unique: new Set(shown).size, missing: all.filter((name) => !shown.includes(name)), extra: shown.filter((name) => !all.includes(name)), helps: document.querySelectorAll("#op-list .op-help").length, noText: [...document.querySelectorAll("#op-list .op-sum")].filter((el) => el.textContent.trim() === "").length, first: shown.slice(0, 3), last: shown.slice(-4) };
    });
    check("each command is listed once, with help and a description", [listed.shown, listed.unique, listed.missing, listed.extra, listed.helps, listed.noText], [709, 709, [], [], 709, 0]);
    check("the list is in the order of the alphabet, signs last", [listed.first, listed.last], [["7z", "a1z26-cipher-decode", "a1z26-cipher-encode"], [".", ":", "[", "[["]]);
    check("the kinds to choose from", await page.evaluate(() => [...document.querySelectorAll("#op-category option")].map((el) => el.textContent).filter((text) => /^All |^The shell$|^Familiar tools$|^Hashing$/.test(text))), ["All 709 commands", "All 506 operations", "Hashing", "All 203 other commands", "The shell", "Familiar tools"]);
}
await page.selectOption("#op-category", "kind:operation");
check("only the operations", await page.textContent("#op-count"), "506 of 709 commands");
await page.selectOption("#op-category", "kind:command");
check("only the other commands", await page.textContent("#op-count"), "203 of 709 commands");
await page.selectOption("#op-category", "group:shell");
check("only the shell", await page.textContent("#op-count"), "54 of 709 commands");
await page.selectOption("#op-category", "");
await page.fill("#op-search", "grep");
check("the search finds everyday commands", await page.evaluate(() => [...document.querySelectorAll("#op-list .op-use")].slice(0, 2).map((el) => el.dataset.cmd)), ["grep", "zgrep"]);
await page.fill("#op-search", "no-such-thing-here");
check("the search says when nothing fits", await page.textContent("#op-count"), "0 of 709 commands. Try another word.");
/* the search box and the command commands give the same answer */
for (const word of ["base64", "shuf", "sum", "tab"]) {
    await page.fill("#op-search", word);
    const inPanel = await page.evaluate(() => ({ count: document.getElementById("op-count").textContent, names: [...document.querySelectorAll("#op-list .op-use")].map((el) => el.dataset.cmd).sort() }));
    const inTerminal = await page.evaluate(async (w) => { const r = await window.ctf.run("commands -n " + w); return r.out.split("\n").filter(Boolean).sort(); }, word);
    check(`the panel and commands ${word} find the same commands`, [inPanel.names, inPanel.count], [inTerminal, `${inTerminal.length} of 709 commands`]);
}
await page.fill("#op-search", "xortool");
await page.click("#op-list .op-use");
await type("-h\n");
check("a click types an everyday command", await waitScreen(/xortool -h\n/), /\$ xortool -h\n/);
await page.click("#op-list .op-help");
check("Help works for an everyday command", await waitScreen(/man xortool\n/), /man xortool\n[\s\S]*guess the length and the bytes of a repeating XOR key/);
await page.fill("#op-search", "rot13");
check("the panel finds operations", await page.textContent("#op-count"), /^\d+ of 709 commands$/);
await page.click("#op-list .op-use");
await type("-s Uryyb\n");
check("a click types the command", await waitScreen(/rot13 -s Uryyb\nHello/), /rot13 -s Uryyb\nHello/);
await page.click("#op-list .op-help");
check("Help prints the manual", await waitScreen(/CyberChef operation, in /), /ROT13\n\s+CyberChef operation/);
await page.selectOption("#op-category", "Hashing");
await page.fill("#op-search", "");
check("a category narrows the list", await page.textContent("#op-count"), /^\d\d of 709 commands$/);
await shot("2-panel");

/* editor, viewer, CyberChef link */
await page.click("#terminal");
await type("clear\n");
await type("edit notes.txt\n");
await page.waitForSelector("#edit-area:not([disabled])");
await page.fill("#edit-area", "first note\nflag{kept}\n");
await page.click("#edit-save");
await page.click("#terminal");
await type("cat notes.txt\n");
check("the editor saves a file", await waitScreen(/flag\{kept\}/), /first note\nflag\{kept\}/);
await type("generate-qr-code -s hello > qr.png; file qr.png; view qr.png\n");
check("an image file is made", await waitScreen(/qr\.png: /), /qr\.png: .*(PNG|png)/);
await page.waitForSelector("#view-frame:not([hidden])");
check("the viewer shows the image", await page.frameLocator("#view-frame").locator("img").count(), 1);
await shot("3-viewer");
await type("printf 'a,b\\n1,2\\n' | to-table\n");
check("a text table keeps its lines", await waitScreen(/\| 1 \| 2 \|/), /\+---\+---\+\n\| a \| b \|\n(\+---\+---\+\n)?\| 1 \| 2 \|\n\+---\+---\+/);
await type("printf 'a,b\\n1,2\\n' | to-table --format html\n");
await waitScreen(/shows this result as CyberChef draws it/);
check("a table result opens in the viewer", await page.frameLocator("#view-frame").locator("table").count(), 1);
await type("cat samples/layers.txt | from-hex | from-base64\n");
await waitScreen(/flag\{peel_the_layers\}\n/);
const link = await page.getAttribute("#btn-chef", "href");
check("the CyberChef link carries the recipe", link, /CyberChef_v[\d.]+\.html#recipe=From_Hex/);
{
    const gui = await context.newPage();
    await gui.goto(link);
    let shown = "";
    for (let n = 0; n < 150; n++) { shown = await gui.evaluate(() => document.body.innerText); if (shown.includes("flag{peel_the_layers}")) break; await gui.waitForTimeout(200); }
    check("the CyberChef page opens with the same recipe and input, and gives the same answer", shown.includes("flag{peel_the_layers}"), true);
    await gui.close();
}

/* Files for the file dialog of the browser. In Chrome, Edge and WebKit the test tool
   answers the dialog. In Firefox the tool closes the dialog first, and the page rightly
   takes that as no file chosen. So there the dialog is left alone and the files go to
   the input that the page made for it. `open` does what opens the dialog. */
const FIREFOX = process.env.BROWSER === "firefox";
const fileInput = async () => { const input = page.locator("input[type=file]").last(); await input.waitFor({ state: "attached", timeout: 30000 }); return input; };
const giveFiles = async (open, files) => {
    if (FIREFOX) { await open(); await (await fileInput()).setInputFiles(files); return; }
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), open()]);
    await chooser.setFiles(files);
};

/* a file from the computer */
{
    await giveFiles(() => page.click("#btn-send"), { name: "from-computer.txt", mimeType: "text/plain", buffer: Buffer.from("c2VudCBmcm9tIHRoZSBjb21wdXRlcg==") });
    await page.waitForFunction(() => /Received from-computer\.txt/.test(document.getElementById("note").textContent));
    check("Send a file", await out("from-base64 < from-computer.txt"), "sent from the computer");
    const [download] = await Promise.all([page.waitForEvent("download"), run("download notes.txt")]);
    check("download", download.suggestedFilename(), "notes.txt");
    const [folder] = await Promise.all([page.waitForEvent("download"), run("download samples")]);
    check("download of a folder gives a zip file", folder.suggestedFilename(), "samples.zip");
}

/* scp: between the terminal and the computer it runs on */
{
    const [sent, said] = await Promise.all([page.waitForEvent("download"), run("cd ~; scp notes.txt computer:")]);
    check("scp FILE computer: saves the file on the computer", [sent.suggestedFilename(), said.status, /^notes\.txt +100% +\d+ +in your downloads\n$/.test(said.out)], ["notes.txt", 0, true]);
    const [renamed] = await Promise.all([page.waitForEvent("download"), run("scp notes.txt computer:Desktop/mine.txt")]);
    check("scp FILE computer:NAME gives it that name", renamed.suggestedFilename(), "mine.txt");
    const [zipped, saidZip] = await Promise.all([page.waitForEvent("download"), run("scp -r samples computer:")]);
    check("scp -r FOLDER computer: saves a zip file", [zipped.suggestedFilename(), /as a zip file/.test(saidZip.out)], ["samples.zip", true]);
    check("scp of a folder asks for -r", (await run("scp samples computer:")).err, "scp: samples is a folder. Add -r to send it with all that is in it.\n");
    /* the browser opens its file chooser only for a key press or a click of a person, so this command is typed */
    await page.click("#terminal");
    await type("clear\n");
    await giveFiles(() => type("mkdir -p inbox; scp computer:report.txt inbox\n"), [{ name: "report.txt", mimeType: "text/plain", buffer: Buffer.from("from the computer by scp\n") }, { name: "data.bin", mimeType: "application/octet-stream", buffer: Buffer.from([0, 1, 2, 3]) }]);
    check("scp computer: FOLDER brings files in", [/report\.txt +100% +\d+/.test(await waitScreen(/data\.bin +100%/, 8000)), await out("cat inbox/report.txt; wc -c < inbox/data.bin")], [true, "from the computer by scp\n4\n"]);
    /* Ctrl+C ends the wait for the file dialog. Here the dialog is never answered, as when a browser does not open it. */
    await type("clear\n");
    if (FIREFOX) { await type("upload\n"); await fileInput(); }
    else await Promise.all([page.waitForEvent("filechooser"), type("upload\n")]);
    await page.keyboard.press("Control+c");
    await page.waitForFunction(() => !document.querySelector("input[type=file]"), null, { timeout: 5000 }).catch(() => {});
    check("Ctrl+C ends the wait for the file dialog", [await page.locator("input[type=file]").count(), await page.evaluate(() => window.ctf.sh.status)], [0, 130]);
    const far = await run("scp kali@10.0.0.5:/etc/passwd .");
    check("scp says why it cannot reach another machine", [far.status, far.err.split("\n")[0]], [255, "scp: cannot reach kali@10.0.0.5: a web page cannot open a connection to another machine, so there is no SSH here."]);
    check("scp between two paths of the terminal copies", await out("scp notes.txt inbox/copy.txt; cat inbox/copy.txt | head -1; rm -r inbox"), "first note\n");
}

/* full screen: the button, Alt+Enter, and ?full in the address */
{
    const state = () => page.evaluate(() => ({ full: document.body.classList.contains("full"), button: document.getElementById("btn-full").textContent, pressed: document.getElementById("btn-full").getAttribute("aria-pressed"), address: new URLSearchParams(location.search).has("full"), panelClosed: document.getElementById("work").classList.contains("panel-closed") }));
    const widthOf = () => page.evaluate(() => document.getElementById("terminal").getBoundingClientRect().width);
    const before = await widthOf();
    await page.click("#btn-full");
    await page.waitForTimeout(300);
    const on = await state();
    check("the button switches full screen on", [on.full, on.button, on.pressed, on.address, on.panelClosed], [true, "Leave full screen", "true", true, true]);
    check("the terminal is wider then", (await widthOf()) > before + 100, true);
    check("commands still run in full screen", await out("echo full-$((1+1))"), "full-2\n");
    await page.click("#btn-full");
    await page.waitForTimeout(300);
    const off = await state();
    check("and off again, with the panel back", [off.full, off.button, off.pressed, off.address, off.panelClosed], [false, "Full screen", "false", false, false]);
    await page.click("#terminal");
    await page.keyboard.press("Alt+Enter");
    await page.waitForTimeout(300);
    check("Alt+Enter switches it on", (await state()).full, true);
    await page.keyboard.press("Alt+Enter");
    await page.waitForTimeout(300);
    check("Alt+Enter switches it off", (await state()).full, false);
    const second = await context.newPage();
    await second.goto(base + "?full=1");
    await second.waitForFunction(() => window.ctf && window.ctf.ready, null, { timeout: 90000 });
    check("?full=1 in the address opens the page in full screen", await second.evaluate(() => [document.body.classList.contains("full"), document.getElementById("btn-full").textContent]), [true, "Leave full screen"]);
    await second.close();
}

/* Get a file: the button asks for a path and downloads the file */
{
    await page.click("#btn-get");
    await page.fill("#get-path", "samples/rot.txt");
    const [download] = await Promise.all([page.waitForEvent("download"), page.click('#get-dialog button[value="ok"]')]);
    check("Get a file", download.suggestedFilename(), "rot.txt");
    await page.click("#btn-get");
    await page.fill("#get-path", "no-such-file");
    await page.click('#get-dialog button[value="ok"]');
    await page.waitForFunction(() => /no-such-file/.test(document.getElementById("note").textContent), null, { timeout: 5000 }).catch(() => {});
    check("Get a file says when there is none", await page.textContent("#note"), "There is no file no-such-file.");
}

/* copy and paste with the keyboard */
{
    /* Chrome and Edge ask for leave to read the clipboard. Firefox runs with the setting that lets a test read it, and WebKit needs neither. */
    await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});
    await page.click("#terminal");
    await type("clear\n");
    try { await page.evaluate(() => navigator.clipboard.writeText("echo pasted-$((40+2))")); }
    catch (e) {
        /* WebKit lets a page write to the clipboard only while a person clicks */
        await page.evaluate(() => { document.addEventListener("click", () => { window.wrote = navigator.clipboard.writeText("echo pasted-$((40+2))").then(() => true, (error) => String(error)); }, { once: true, capture: true }); });
        await page.click("#terminal");
        check("the test could fill the clipboard", await page.evaluate(() => window.wrote), true);
    }
    await page.keyboard.press("Control+v");
    await page.keyboard.press("Enter");
    check("Ctrl+V pastes", await waitScreen(/pasted-42\n/), /echo pasted-\$\(\(40\+2\)\)\npasted-42\n/);
    /* what the copy puts on the clipboard is read from the copy itself where a page may not read the clipboard (WebKit) */
    await page.evaluate(() => { window.ctf.selectAll(); window.copied = null; document.addEventListener("copy", (event) => { window.copied = event.clipboardData.getData("text/plain"); }, { once: true }); });
    await page.keyboard.press("Control+c");
    await page.waitForTimeout(300);
    const clip = await page.evaluate(() => navigator.clipboard.readText()).catch(() => null);
    check("Ctrl+C copies the selection", clip === null ? await page.evaluate(() => window.copied) : clip, /pasted-42/);
    await type("echo still-here\n");
    check("and the terminal goes on", await waitScreen(/still-here\n/), /still-here\n/);
}

/* files and history are still there after a reload */
await page.waitForTimeout(1200);
await page.reload();
await page.waitForFunction(() => window.ctf && window.ctf.ready, null, { timeout: 90000 });
check("files are kept across a reload", await out("cat ~/notes.txt"), "first note\nflag{kept}\n");
check("the page says so", await page.evaluate(() => window.ctf.screen()), /Your files from last time are here/);
check("history is kept", await page.evaluate(() => window.ctf.term.history.includes("cat notes.txt")), true);

/* a narrow screen */
await page.setViewportSize({ width: 390, height: 800 });
/* the terminal fits itself within a tenth of a second as a rule, and now and then takes most of a second */
await page.waitForFunction(() => document.documentElement.scrollWidth <= window.innerWidth + 1, null, { timeout: 3000 }).catch(() => {});
check("no sideways scroll on a phone", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
await shot("4-phone");
await page.setViewportSize({ width: 1440, height: 900 });

/* Erase my files: the files of the visitor go, the practice files come back */
{
    await page.click("#btn-reset");
    await Promise.all([page.waitForNavigation(), page.click('#reset-dialog button[value="ok"]')]);
    await page.waitForFunction(() => window.ctf && window.ctf.ready, null, { timeout: 90000 });
    check("Erase my files", await out("ls ~; ls ~/samples | wc -l"), /^README\.txt\s+samples\n8\n$/);
    check("the history goes too", await page.evaluate(() => window.ctf.term.history.length), 0);
}

check("no errors in the page", problems, []);
console.log(`${passed} passed, ${failed} failed`);
await browser.close();
close();
process.exit(failed ? 1 : 0);
