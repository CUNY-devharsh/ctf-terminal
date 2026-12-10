/* Tests of the shell, the file system and the everyday commands.
   Run: node tools/test/shell.test.mjs */

import { VFS } from "../../docs/app/vfs.js";
import { Shell, Stream, Sink, Incomplete } from "../../docs/app/shell.js";
import { registerCore } from "../../docs/app/cmds-core.js";
import { enc, dec, show } from "../../docs/app/bytes.js";

function fresh() {
    const fs = new VFS();
    fs.mkdir("/home/kali", { parents: true });
    fs.mkdir("/tmp", { parents: true });
    const sh = new Shell({ fs });
    registerCore(sh);
    return sh;
}

async function run(sh, source, stdin) {
    const out = new Sink(false), err = new Sink(false);
    const status = await sh.run(source, { stdin: stdin === undefined ? new Stream(new Uint8Array(0), true) : new Stream(enc(stdin)), out, err });
    return { out: show(out.bytes()), err: show(err.bytes()), status };
}

let failed = 0, passed = 0;
function check(name, got, want) {
    if (got === want) { passed++; return; }
    failed++;
    console.log(`FAIL ${name}\n   got:  ${JSON.stringify(got)}\n   want: ${JSON.stringify(want)}`);
}

const sh = fresh();
const cases = [
    /* words, quotes, variables */
    ["echo hello world", "hello world\n"],
    ["echo 'single $HOME' \"double $USER\"", "single $HOME double kali\n"],
    ["echo a\\ b \"c  d\"", "a b c  d\n"],
    ["x=5; echo $x ${x}th \"${x}\"", "5 5th 5\n"],
    ["echo ${nothing:-fallback} ${#USER}", "fallback 4\n"],
    ["v=abcdef; echo ${v:1:3} ${v#ab} ${v%ef} ${v/cd/XX}", "bcd cdef abcd abXXef\n"],
    ["echo $((2 + 3 * 4)) $((0x41 ^ 0x20)) $((2**64)) $((7 / 2)) $((1 << 10))", "14 97 18446744073709551616 3 1024\n"],
    ["i=3; echo $((i * 2)) $((i++)) $i $((i > 3 ? 10 : 20))", "6 3 4 10\n"],
    ["echo $(echo inner) `echo back`", "inner back\n"],
    ["echo \"$(printf 'a\\nb')\"", "a\nb\n"],
    ["echo $'tab\\there' $'\\x41\\n'", "tab\there A\n\n"],
    ["echo {1..5} {a..c} x{1,2}y {01..03}", "1 2 3 4 5 a b c x1y x2y 01 02 03\n"],
    ["echo ~ ~/x", "/home/kali /home/kali/x\n"],
    ["echo \"\" '' | wc -c", "2\n"],
    ["empty=; echo a $empty b", "a b\n"],
    ["words='one two  three'; for w in $words; do echo [$w]; done", "[one]\n[two]\n[three]\n"],
    ["words='one two'; for w in \"$words\"; do echo [$w]; done", "[one two]\n"],
    /* control flow */
    ["true && echo yes || echo no", "yes\n"],
    ["false && echo yes || echo no", "no\n"],
    ["! false; echo $?", "0\n"],
    ["if [ 3 -gt 2 ]; then echo big; else echo small; fi", "big\n"],
    ["if false; then echo a; elif true; then echo b; else echo c; fi", "b\n"],
    ["for i in 1 2 3; do echo -n $i; done; echo", "123\n"],
    ["i=0; while [ $i -lt 3 ]; do i=$((i+1)); done; echo $i", "3\n"],
    ["i=0; until [ $i -ge 2 ]; do i=$((i+1)); done; echo $i", "2\n"],
    ["for i in 1 2 3 4; do if [ $i = 2 ]; then continue; fi; if [ $i = 4 ]; then break; fi; echo $i; done", "1\n3\n"],
    ["f() { echo \"got $1 and $2, $# in all\"; }; f a b", "got a and b, 2 in all\n"],
    ["f() { return 3; }; f; echo $?", "3\n"],
    ["{ echo a; echo b; } | wc -l", "2\n"],
    ["(cd /tmp; pwd); pwd", "/tmp\n/home/kali\n"],
    ["echo a; echo b # comment", "a\nb\n"],
    /* redirections */
    ["echo one > f.txt; echo two >> f.txt; cat f.txt", "one\ntwo\n"],
    ["cat < f.txt | wc -l", "2\n"],
    ["wc -l <<< 'here string'", "1\n"],
    ["cat <<EOF\nline $USER\nEOF", "line kali\n"],
    ["cat <<'EOF'\nline $USER\nEOF", "line $USER\n"],
    ["ls nothere 2>/dev/null; echo $?", "2\n"],
    ["ls nothere 2>&1 | wc -l", "1\n"],
    ["echo hidden > /dev/null; echo shown", "shown\n"],
    ["while read line; do echo \"<$line>\"; done < f.txt", "<one>\n<two>\n"],
    /* globbing */
    ["touch a1.txt a2.txt b1.log; echo a*.txt; echo *.log; echo nope*", "a1.txt a2.txt\nb1.log\nnope*\n"],
    ["echo a?.txt [ab]1.*", "a1.txt a2.txt a1.txt b1.log\n"],
    ["echo '*.txt' \"a*\"", "*.txt a*\n"],
    /* text commands */
    ["printf '%s-%d-%x-%05.1f\\n' ab 42 255 3.14159", "ab-42-ff-003.1\n"],
    ["printf '%s\\n' a b c", "a\nb\nc\n"],
    ["printf 'x\\ty\\n' | cat -A", "x\ty$\n"],
    ["echo -e 'a\\nb\\nc' | head -n 2", "a\nb\n"],
    ["seq 10 | tail -n 3 | paste -s -d ,", "8,9,10\n"],
    ["seq 5 | head -2; seq 5 | tail -n +4", "1\n2\n4\n5\n"],
    ["echo -n abc | wc -c; echo 'a b  c' | wc -w; printf 'x\\ny\\n' | wc -l", "3\n3\n2\n"],
    ["printf 'b\\na\\nc\\na\\n' | sort | uniq -c", "      2 a\n      1 b\n      1 c\n"],
    ["printf '10\\n9\\n100\\n' | sort -n | paste -s -d ' '", "9 10 100\n"],
    ["printf '10\\n9\\n100\\n' | sort -rn | head -1", "100\n"],
    ["printf 'b,2\\na,3\\nc,1\\n' | sort -t , -k 2 -n | cut -d , -f 1 | paste -s -d ''", "cba\n"],
    ["echo 'a:b:c' | cut -d : -f 2,3; echo abcdef | cut -c 2-4; echo abcdef | cut -c -2", "b:c\nbcd\nab\n"],
    ["echo Hello | tr a-z A-Z; echo hello | tr -d l; echo aabbcc | tr -s ab; echo hello | tr '[:lower:]' '[:upper:]'", "HELLO\nheo\nabcc\nHELLO\n"],
    ["echo abc | rev; printf '1\\n2\\n3\\n' | tac | paste -s -d ''", "cba\n321\n"],
    ["printf 'apple\\nBanana\\ncherry\\n' | grep -i b; printf 'apple\\nBanana\\n' | grep -c a; printf 'a1\\nb2\\n' | grep -o '[0-9]'", "Banana\n2\n1\n2\n"],
    ["printf 'x\\ny\\nz\\n' | grep -v y | grep -n z", "2:z\n"],
    ["printf 'a+b\\naab\\n' | grep 'a+b'; printf 'a+b\\naab\\n' | grep -E 'a+b'", "a+b\naab\n"],
    ["printf 'one\\ntwo\\nthree\\nfour\\n' | grep -A1 two | grep -B1 three | wc -l", "2\n"],
    ["echo 'flag{abc}' | grep -oE 'flag\\{[a-z]+\\}'", "flag{abc}\n"],
    ["echo hello | grep -q hello && echo found", "found\n"],
    ["echo 'hello world' | sed 's/o/0/g'; echo 'hello' | sed 's/l/L/'; printf 'a\\nb\\nc\\n' | sed -n '2p'; printf 'a\\nb\\nc\\n' | sed '/b/d' | paste -s -d ''", "hell0 w0rld\nheLlo\nb\nac\n"],
    ["echo 'key=value' | sed -E 's/(.*)=(.*)/\\2=\\1/'; printf '1\\n2\\n3\\n4\\n' | sed -n '2,3p' | paste -s -d ,", "value=key\n2,3\n"],
    ["echo 'a b c' | awk '{print $2}'; echo 'a:b:c' | awk -F: '{print $3, $1}'; printf 'x 1\\ny 5\\n' | awk '$2 > 2 {print $1}'; printf 'a\\nb\\n' | awk 'NR==2'", "b\nc a\ny\nb\n"],
    ["echo 'one two three' | awk '{print NF, $NF}'; printf 'root:x\\nkali:y\\n' | awk -F: '/kali/ {print \"user\", $1}'", "3 three\nuser kali\n"],
    ["echo abcdefgh | fold -w 3 | paste -s -d -", "abc-def-gh\n"],
    ["printf 'a 1\\nbbb 22\\n' | column -t", "a    1\nbbb  22\n"],
    ["echo data | tee copy.txt > /dev/null; cat copy.txt", "data\n"],
    ["seq 3 | xargs; seq 4 | xargs -n 2 echo p; echo 'a b' | xargs -I {} echo '<{}>'", "1 2 3\np 1 2\np 3 4\n<a b>\n"],
    /* bytes */
    ["echo -n hello | xxd", "00000000: 6865 6c6c 6f                             hello\n"],
    ["echo -n hello | xxd -p; echo 68656c6c6f | xxd -r -p; echo", "68656c6c6f\nhello\n"],
    ["echo -n hello | xxd | xxd -r", "hello"],
    ["echo -n AB | xxd -b", "00000000: 01000001 01000010                                      AB\n"],
    ["echo -n hello | hexdump -C | head -1", "00000000  68 65 6c 6c 6f                                    |hello|\n"],
    ["echo -n hello | base64; echo aGVsbG8= | base64 -d; echo", "aGVsbG8=\nhello\n"],
    ["echo -n hello | base32; echo NBSWY3DP | base32 -d; echo", "NBSWY3DP\nhello\n"],
    ["printf 'ab\\x00\\x01hello world\\x00xy' | strings", "hello world\n"],
    ["printf '\\xff\\xfe' | xxd -p", "fffe\n"],
    ["echo -e '\\x41\\x42' ", "AB\n"],
    /* files */
    ["mkdir -p d/e; echo hi > d/e/f.txt; find d -type f; find d -name '*.txt' | wc -l", "d/e/f.txt\n1\n"],
    ["cp -r d d2; ls d2/e; mv d2 d3; ls -d d3; rm -r d3; ls d3 2>&1 | grep -c 'No such'", "f.txt\nd3\n1\n"],
    ["cd d/e && pwd && cd - > /dev/null && pwd", "/home/kali/d/e\n/home/kali\n"],
    ["basename /a/b/c.txt .txt; dirname /a/b/c.txt; realpath d/../f.txt", "c\n/a/b\n/home/kali/f.txt\n"],
    ["echo 'echo script says $1' > s.sh; sh s.sh hi; chmod +x s.sh; ./s.sh yo; bash -c 'echo $1' x y", "script says hi\nscript says yo\ny\n"],
    ["du -s d | cut -f 2; tree d | head -3 | tail -2", "d\n└── e\n    └── f.txt\n"],
    ["[ -f f.txt ] && echo file; [ -d d ] && echo dir; [ -e nope ] || echo missing; [ -z '' ] && echo empty", "file\ndir\nmissing\nempty\n"],
    ["date -u -d @0 +%F_%T; date -u -d @1700000000 '+%Y %j %a'", "1970-01-01_00:00:00\n2023 318 Tue\n"],
    ["alias greet='echo hello'; greet there; unalias greet; greet 2>&1 | grep -c 'not found'", "hello there\n1\n"],
    ["alias both='echo a | tr a b'; both", "b\n"],
    ["type cd echo | wc -l; whoami; sudo whoami; id -u", "2\nkali\nroot\n1000\n"],
    ["nosuchcmd; echo $?", "127\n"],
    ["export A=1 B=two; echo $A$B; unset A; echo \"[$A]\"", "1two\n[]\n"],
    ["V=tmp env | grep -c '^V=tmp'; echo \"[$V]\"", "1\n[]\n"],
    ["set -- p q r; echo $2 $#; shift; echo $1", "q 3\nq\n"],
    ["eval 'echo evaluated'; echo 'echo sourced' > src.sh; source src.sh", "evaluated\nsourced\n"],
    ["read a b <<< 'first second third'; echo \"$b|$a\"", "second third|first\n"],
    ["echo $(( $(echo 5) + 1 ))", "6\n"],
    ["x=$(seq 3 | paste -s -d +); echo $x = $(($x))", "1+2+3 = 6\n"],
    ["echo \"a  b\" | cat; echo 'tab\there'", "a  b\ntab\there\n"],
    ["true; echo $?; false; echo $?", "0\n1\n"],
];

for (const [source, want] of cases) {
    const result = await run(sh, source);
    check(source, result.out, want);
}

/* things that need a closer look */
{
    let threw = false;
    for (const text of ["echo 'open", "echo hi |", "for i in 1 2; do", "if true; then", "cat <<EOF\nabc", "echo \"open", "echo $(echo", "a && "]) {
        threw = false;
        try { await sh.run(text, { stdin: new Stream(), out: new Sink(), err: new Sink() }); } catch (e) { threw = e instanceof Incomplete; }
        check("incomplete: " + text, threw, true);
    }
    let r = await run(sh, "echo )");
    check("parse error status", r.status, 1);
    check("parse error text", /parse error/.test(r.err), true);
    r = await run(sh, "sleep 1 &");
    check("background", /background jobs/.test(r.err), true);
    r = await run(sh, "cat", "piped in\n");
    check("stdin", r.out, "piped in\n");
    r = await run(sh, "grep nothing f.txt; echo $?");
    check("grep status", r.out, "1\n");
    r = await run(sh, "cat missing.txt");
    check("cat missing", r.err, "cat: /home/kali/missing.txt: No such file or directory\n");
    r = await run(sh, "printf '\\xc3\\x28' | rev | xxd -p");
    check("rev keeps bad bytes", r.out, "28c3\n");
    r = await run(sh, "echo café | rev; echo café | wc -m; echo café | wc -c");
    check("utf8", r.out, "éfac\n5\n6\n");
    r = await run(sh, "printf 'a\\nb' | tail -n 1 | xxd -p; printf 'a\\nb\\n' | head -n 1 | xxd -p");
    check("no extra newline", r.out, "62\n610a\n");
    r = await run(sh, "ls -la / | head -1; ls /home");
    check("ls", r.out, "total 16\nkali\n");
    r = await run(sh, "i=0; while true; do i=$((i+1)); if [ $i -ge 300 ]; then break; fi; done; echo $i");
    check("long loop", r.out, "300\n");
    r = await run(sh, "f() { f; }; f");
    check("recursion guard", /too many nested calls/.test(r.err), true);
    r = await run(sh, "echo $((1/0))");
    check("division by zero", /division by zero/.test(r.err), true);
    const snap = sh.fs.snapshot();
    const copy = new VFS();
    copy.restore(JSON.parse(JSON.stringify(snap, (k, v) => (v instanceof Uint8Array ? { u8: [...v] } : v)), (k, v) => (v && v.u8 ? new Uint8Array(v.u8) : v)));
    check("snapshot round trip", dec(copy.readFile("/home/kali/f.txt")), "one\ntwo\n");
}

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
