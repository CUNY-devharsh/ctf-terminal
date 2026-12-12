/* Tests of awk that the comparison with gawk (gnu.test.mjs, group awk) cannot make:
   the pattern matcher and the number formatter on their own, messages and
   statuses, typed input, Ctrl+C, and the places where this awk goes its own way.
   Run: node tools/test/awk.test.mjs */

import { VFS } from "../../docs/app/vfs.js";
import { Shell, Stream, Sink } from "../../docs/app/shell.js";
import { registerCore } from "../../docs/app/cmds-core.js";
import { registerManual } from "../../docs/app/manual.js";
import { enc, show, bin } from "../../docs/app/bytes.js";
import { awkRegex, RegexError } from "../../docs/app/awk-regex.js";
import { sprintf, numberText } from "../../docs/app/awk-format.js";
import { parseAwk, lex, AwkSyntaxError } from "../../docs/app/awk-parse.js";

function fresh(host = {}) {
    const fs = new VFS();
    fs.mkdir("/home/kali/dir", { parents: true });
    fs.mkdir("/tmp", { parents: true });
    fs.writeFile("/home/kali/f.txt", enc("one 1\ntwo 2\nthree 3\n"));
    const sh = new Shell({ fs, host });
    registerCore(sh);
    registerManual(sh);
    return sh;
}

async function run(sh, source, stdin) {
    const out = new Sink(false), err = new Sink(false);
    const status = await sh.run(source, { stdin: stdin === undefined ? new Stream(new Uint8Array(0), true) : new Stream(enc(stdin)), out, err });
    return { out: show(out.bytes()), err: show(err.bytes()), status, bytes: bin(out.bytes()) };
}

let failed = 0, passed = 0;
function check(name, got, want) {
    if (want instanceof RegExp) { if (want.test(String(got))) { passed++; return; } }
    else {
        if (Array.isArray(want) || (want && typeof want === "object")) { got = JSON.stringify(got); want = JSON.stringify(want); }
        if (got === want) { passed++; return; }
    }
    failed++;
    console.log(`FAIL ${name}\n   got:  ${JSON.stringify(got)}\n   want: ${want instanceof RegExp ? String(want) : JSON.stringify(want)}`);
}

/* ---------------------------------------------- 1. the pattern matcher */
{
    const find = (pattern, text, from = 0, icase = false) => { const re = awkRegex(pattern, icase); return re.find(text, from) ? [re.from, re.to] : null; };
    /* [pattern, text, start, end]: the leftmost match, and the longest one that starts there */
    const longest = [
        ["http|https", "https://x", 0, 5],
        ["a|ab|abc", "xabcd", 1, 4],
        ["x*(xy)?", "xyz", 0, 2],
        ["(a|ab)(c|bcd)", "abcd", 0, 4],
        ["a*(ab)?", "aab", 0, 3],
        ["(in|int|integer)", "integers", 0, 7],
        ["[0-9]+", "ab123cd45", 2, 5],
        ["b*", "abc", 0, 0],
        ["", "abc", 0, 0],
        ["c$", "abcabc", 5, 6],
        ["^b", "abc", null, null],
        ["a.c", "a\nc", 0, 3],
        ["[[:upper:]]{2,3}", "aBCDEf", 1, 4],
        ["a{,2}", "aaa", 0, 2],
        ["x{2}", "x{2}", null, null],
        ["x{", "x{", 0, 2],
        ["*a", "b*a", 1, 3],
        ["a)", "a)", 0, 2],
        ["[]a]+", "x]a]y", 1, 4],
        ["[^]a]", "]ab", 2, 3],
        ["\\<bar\\>", "foo bar", 4, 7],
        ["\\ybar", "foobar bar", 7, 10],
        ["a\\Bb", "ab", 0, 2],
        ["\\w+", "  word_1!", 2, 8],
        ["\\s+", "a \t b", 1, 4],
        ["\\141\\x62", "ab", 0, 2],
        ["\\/", "a/b", 1, 2],
        ["[a\\-z]", "-", 0, 1],
        ["(|a)b", "b", 0, 1],
        ["((a*)*)*b", "aaab", 0, 4],
    ];
    for (const [pattern, text, from, to] of longest) check(`pattern /${pattern}/ in ${JSON.stringify(text)}`, find(pattern, text), from === null ? null : [from, to]);
    check("a search can start later in the text", find("a+", "aa baa", 2), [4, 6]);
    check("^ fits only the start of the text, also in a later search", find("^a", "aaa", 1), null);
    check("case can be ignored", [find("hello", "say HeLLo", 0, true), find("[a-c]+", "xABCx", 0, true), find("[^a]", "Aab", 0, true)], [[4, 9], [1, 4], [2, 3]]);
    check("groups of a match", Array.from(awkRegex("(a+)(b)?(c)").captures("xaac", 1, 4)), ["aac", "aa", null, "c"]);
    const errors = [["(a", /Unmatched \( or/], ["[a", /Unmatched \[/], ["a{2,1}", /Invalid content/], ["[[:foo:]]", /Invalid character class name/], ["a\\", /Trailing backslash/], ["[b-a]", /Invalid range end/], ["a{99999}", /too big/]];
    for (const [pattern, message] of errors) {
        let got = "no error";
        try { awkRegex(pattern); } catch (e) { got = e instanceof RegexError ? e.message : "other: " + e.message; }
        check(`the pattern /${pattern}/ is refused`, got, message);
    }
    /* a pattern that makes a backtracking matcher slow must still give the longest match quickly */
    const started = Date.now();
    check("many nested repeats", find("(x+x+)+y", "x".repeat(24) + "y"), [0, 25]);
    check("... within a second", Date.now() - started < 1000, true);
}

/* ------------------------------------------- 2. numbers as C prints them */
{
    const values = { num: (v) => Number(v), str: (v) => String(v), isString: (v) => typeof v === "string" };
    const f = (format, ...args) => sprintf(format, args, values);
    const cases = [
        ["%.0f %.0f %.0f %.0f", [0.5, 1.5, 2.5, 3.5], "0 2 2 4"],
        ["%.2f %.1f %.3f", [0.125, 0.25, 2.0005], "0.12 0.2 2.001"],
        ["%.20f", [0.1], "0.10000000000000000555"],
        ["%.30e", [1 / 3], "3.333333333333333148296162562474e-01"],
        ["%.17g %.10g %g", [0.1, 0.1, 0.1], "0.10000000000000001 0.1 0.1"],
        ["%g %g %g %g %g %g", [100000, 1000000, 0.0001, 0.00001, 123456789, 1e100], "100000 1e+06 0.0001 1e-05 1.23457e+08 1e+100"],
        ["%e %.3e %E %.0e %#.0e", [1234.5, 1234.5, 0.00012, 12345, 12345], "1.234500e+03 1.234e+03 1.200000E-04 1e+04 1.e+04"],
        ["%5.2f|%-8.1f|%08.3f|%+.1f|% .1f|%#.0f", [3.14159, 3.14159, 3.14159, 2, 2, 3], " 3.14|3.1     |0003.142|+2.0| 2.0|3."],
        ["%d|%i|%5d|%-5d|%05d|%+d|% d|%5.2d|%.0d|%.3d", [42.9, -42.9, 42, 42, 42, 42, 42, 7, 0, 5], "42|-42|   42|42   |00042|+42| 42|   07||005"],
        ["%x|%X|%o|%#x|%#o|%u|%x|%o", [255, 255, 8, 255, 8, 42, -1, -1], "ff|FF|10|0xff|010|42|ffffffffffffffff|1777777777777777777777"],
        ["%d %d %d", [2 ** 53, 2 ** 63, 1e30], "9007199254740992 9223372036854775808 1000000000000000019884624838656"],
        ["%s|%5s|%-5s|%.2s|%10.4s|", ["abc", "ab", "ab", "abcdef", "abcdefgh"], "abc|   ab|ab   |ab|      abcd|"],
        ["%c%c%c|%5c|%-3c|", [72, "i", 33, "x", "y"], "Hi!|    x|y  |"],
        ["%*d|%-*d|%.*f|%*.*f", [5, 42, 5, 42, 2, 3.14159, 8, 3, 2.71828], "   42|42   |3.14|   2.718"],
        ["%%|%5%|100%%", [], "%|%|100%"],
        ["%G|%10.3g|%-10.3g|%#g|%+g|%g|%g", [1e-10, 3.14159, 3.14159, 1.5, 2.5, 0, -0.0], "1E-10|      3.14|3.14      |1.50000|+2.5|0|-0"],
        ["%f %e %g %d %5d %-8.1e %E %G %x", [Infinity, -Infinity, NaN, Infinity, Infinity, Infinity, NaN, -Infinity, Infinity], "+inf -inf -nan +inf +inf +inf -NAN -INF +inf"],
        ["%x|%o|%u|%d|%X", [2 ** 70, 2 ** 64, 2 ** 64, 2 ** 70, -(2 ** 70)], "1.18059e+21|1.84467e+19|1.84467e+19|1180591620717411303424|-1.18059e+21"],
        ["%#x|%#X|%#o|%#.0o|%#.0x|%.0u|%.0x|%5.0d|%+.0d|%#5x|%#05x|%#-5x|%#10.4x|%#010x|%#.3o|%+#.0i", [0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255, 255, 5, 0], "0|0|0|0|0|||     || 0xff|0x0ff|0xff |    0x00ff|0x000000ff|0005|"],
        ["%.3f %.2e %.4g", [1e21, 5e-324, 123456789012345680000], "1000000000000000000000.000 4.94e-324 1.235e+20"],
        ["%g %.3g %e %.10e", [5e-324, 2.5e-320, 1e-310, 2.2250738585072014e-308], "4.94066e-324 2.5e-320 1.000000e-310 2.2250738585e-308"],
    ];
    for (const [format, args, want] of cases) check(`printf ${format}`, f(format, ...args), want);
    check("a number as text", [0.1 + 0.2, 1e6, 1e-5, 123456.789, 2 ** 64, -0, 1e300 * 1e300, 100 / 3].map((v) => numberText(v, "%.6g", values)), ["0.3", "1000000", "1e-05", "123457", "18446744073709551616", "0", "+inf", "33.3333"]);
    let message = "";
    try { f("%s %s", "only"); } catch (e) { message = e.message; }
    check("too few values for a format", message, /not enough values/);
}

/* ---------------------------------------------------- 3. the parser */
{
    const kinds = (text) => lex(text).map((t) => t.t + ":" + t.v).join(" ");
    check("a slash after a value divides, elsewhere it starts a pattern", kinds("a / b / c; x = /re/; $1 /2/ 3; (a) /b/ c; f() /x/ 1"),
        "name:a op:/ name:b op:/ name:c op:; name:x op:= re:re op:; op:$ num:1 op:/ num:2 op:/ num:3 op:; op:( name:a op:) op:/ name:b op:/ name:c op:; func:f op:( op:) op:/ name:x op:/ num:1 eof:");
    check("a slash in a bracket expression belongs to the pattern", kinds("$0 ~ /[/]x\\/y/"), "op:$ num:0 op:~ re:[/]x\\/y eof:");
    check("numbers", lex("017 0x1F 1e3 .5 5. 08 1.5e-2").filter((t) => t.t === "num").map((t) => t.v), [15, 31, 1000, 0.5, 5, 8, 0.015]);
    check("text with escapes", lex('"a\\tb\\\\n\\"q\\"\\101\\x41\\/\\q"')[0].v, 'a\tb\\n"q"AA/q');
    check("comments and continued lines", kinds("x = 1 # note\ny = 2 \\\n + 3"), "name:x op:= num:1 nl:\n name:y op:= num:2 op:+ num:3 eof:");
    const tree = parseAwk("BEGIN { x = 1 } /a/, /b/ { print } function f(a, b) { return a } END { f(1) } $1 > 2");
    check("the kinds of rules", tree.rules.map((r) => r.kind + (r.body ? "" : " (prints)")), ["BEGIN", "range", "END", "pattern (prints)"]);
    check("the functions", Array.from(tree.functions.keys()), ["f"]);
    const refused = [["BEGIN {", /ends too early/], ["{ print ( }", /syntax error at or near \}/], ["{ print 1 2) }", /syntax error at or near \)/], ["BEGIN", /BEGIN needs an action/], ["{ x = }", /syntax error at or near \}/],
        ['{ print "abc }', /unterminated string/], ["/abc", /unterminated regexp/], ["{ a[1 }", /syntax error/], ["function f(a, a) {}", /named twice/], ["function f() {} function f() {}", /defined twice/],
        ["{ f(1) }", /never defined/], ["{ x = 1 @ 2 }", /unexpected character @/], ["{ printf }", /printf needs a format/], ["{ print 1 |& \"cat\" }", /two-way pipes/]];
    for (const [text, message] of refused) {
        let got = "no error";
        try { parseAwk(text); } catch (e) { got = e instanceof AwkSyntaxError ? e.message : "other: " + e.message; }
        check(`the program ${JSON.stringify(text)} is refused`, got, message);
    }
}

/* ------------------------------------------- 4. messages and statuses */
{
    const sh = fresh();
    const cases = [
        ["awk", 1, /^awk: usage: awk .*\nTry 'awk --help' for the options\.\n$/],
        ["awk -z '{print}'", 1, /^awk: unknown option -z\nTry 'awk --help'/],
        ["awk --nope '{print}'", 1, /^awk: unknown option --nope\n/],
        ["awk -v x '{print}'", 1, /option -v needs NAME=VALUE, not x/],
        ["awk -F", 1, /option -F needs a value/],
        ["awk -f nofile.awk", 2, /^awk: cannot open the program file nofile\.awk: /],
        ["awk 'BEGIN {print (1}'", 1, /^awk: line 1: syntax error at or near \}\n$/],
        ["awk 'BEGIN {\nx = 1\ny = = 2\n}'", 1, /^awk: line 3: syntax error at or near =\n$/],
        ["awk 'BEGIN { break }'", 1, /break is used outside a loop/],
        ["awk 'BEGIN { return 1 }'", 1, /return is used outside a function/],
        ["awk 'BEGIN { print substr(\"abc\") }'", 1, /substr takes 2 to 3 values, not 1/],
        ["awk '/(/'", 1, /Unmatched \( or \\\(: \/\(\//],
        ["awk 'BEGIN { f() }'", 2, /function f is called but never defined/],
        ["awk 'BEGIN { x = 0; print 1 / x }'", 2, /^awk: division by zero\n$/],
        ["awk 'BEGIN { x = 0; print 1 % x }'", 2, /division by zero in %/],
        ["awk 'BEGIN { x = 1; x[1] = 2 }'", 2, /x holds a plain value and is used as an array/],
        ["awk 'BEGIN { a[1] = 1; a = 2 }'", 2, /a is an array and cannot take a plain value/],
        ["awk 'BEGIN { a[1] = 1; print a }'", 2, /an array is used where a plain value is needed/],
        ["awk '{ print $(-1) }' f.txt", 2, /there is no field -1/],
        ["awk 'BEGIN { NF = -1 }'", 2, /NF cannot be below zero/],
        ["awk 'BEGIN { printf \"%s %s\\n\", 1 }'", 2, /not enough values for the format/],
        ["awk 'BEGIN { print \"x\" ~ \"(\" }'", 2, /Unmatched \( or/],
        ["awk 'BEGIN { print \"a\" > \"/nodir/x\" }'", 2, /^awk: cannot write to \/nodir\/x: /],
        ["awk 'BEGIN { print \"a\" > \"dir\" }'", 2, /cannot write to dir: it is a folder/],
        ["awk 'BEGIN { print \"a\" > \"\" }'", 2, /the file name after > is empty/],
        ["awk '{ print }' nofile", 2, /^awk: cannot open the file nofile: /],
        ["awk 'BEGIN { next }'", 2, /next is used in BEGIN/],
        ["awk 'function f(n) { return f(n + 1) } BEGIN { f(1) }'", 2, /more than 200000 calls are nested/],
        ["awk 'BEGIN { print and(-1, 2) }'", 2, /and: negative numbers are not allowed/],
    ];
    for (const [line, status, message] of cases) {
        const r = await run(sh, line);
        check(`${line}: status`, r.status, status);
        check(`${line}: message`, r.err, message);
        check(`${line}: nothing on standard output`, r.out, "");
    }
    let r = await run(sh, "awk '{ print FILENAME, $1 }' dir f.txt");
    check("a folder among the files is skipped with a note", [r.out, r.err, r.status], ["f.txt one\nf.txt two\nf.txt three\n", "awk: dir is a folder: skipped\n", 0]);
    r = await run(sh, "awk 'BEGIN { print \"shown\"; x = 0; print 1 / x; print \"not shown\" }'");
    check("output before a failure is kept", [r.out, r.status], ["shown\n", 2]);
    r = await run(sh, "awk --help");
    check("awk --help is the manual page", r.out, /^NAME\n    awk - find lines[^]*PATTERNS[^]*FUNCTIONS FOR TEXT[^]*EXAMPLES/);
    r = await run(sh, "awk --version; awk -V");
    check("awk --version", r.out, /^awk of the CTF Terminal.*\nawk of the CTF Terminal/);
}

/* ----------------------------------------- 5. where this awk goes its own way */
{
    const sh = fresh();
    let r = await run(sh, "awk 'BEGIN { printf \"%c%c|%c|%c\", 104, 105, 233, 8364 }' | xxd -p");
    check("%c: a byte below 256, UTF-8 above", r.out, "68697ce97ce282ac\n");
    r = await run(sh, "printf 'héllo wörld\\n' | awk '{ print length($0), length($1), toupper($1), substr($1, 1, 2) }' | xxd -p");
    check("text is bytes", r.out, "313320362048c3a94c4c4f2068c30a\n");
    r = await run(sh, "awk 'BEGIN { printf \"[%c]\", \"\" }'");
    check("%c of an empty text prints nothing", r.out, "[]");
    r = await run(sh, "awk 'BEGIN { print \"1\"; system(\"echo 2\"); print \"3\" | \"cat\"; close(\"cat\"); print \"4\" > \"/dev/stderr\"; print \"5\" }' 2>&1");
    check("output keeps its order around commands and standard error", r.out, "1\n2\n3\n4\n5\n");
    r = await run(sh, "awk 'BEGIN { print \"b\" | \"sort\"; print \"a\" | \"sort\"; print \"first\" }'");
    check("a command that print feeds runs when awk ends", r.out, "first\na\nb\n");
    r = await run(sh, "awk 'BEGIN { print \"x\" > \"new.txt\" }'; cat new.txt; awk 'BEGIN { printf \"y\" >> \"new.txt\"; printf \"z\\n\" >> \"new.txt\" }'; cat new.txt");
    check("files are written when awk ends", r.out, "x\nx\nyz\n");
    r = await run(sh, "awk 'BEGIN { print \"data\" > \"w.txt\"; system(\"cat w.txt\"); print \"more\" > \"w.txt\"; while ((getline l < \"w.txt\") > 0) n++; print n }'");
    check("what was printed to a file is there before a command or getline looks", r.out, "data\n2\n");
    r = await run(sh, "awk 'BEGIN { \"pwd\" | getline d; \"whoami\" | getline u; print d, u, system(\"test -f f.txt\"), system(\"test -f nope\") }'");
    check("commands are the commands of this terminal", r.out, "/home/kali kali 0 1\n");
    r = await run(sh, "awk 'BEGIN { s = system(\"awk \\\"BEGIN { exit 7 }\\\"\"); print s; \"awk \\\"BEGIN { print 6 * 7 }\\\"\" | getline v; print v }'");
    check("awk can run awk", r.out, "7\n42\n");
    r = await run(sh, "X=5 awk 'BEGIN { print ENVIRON[\"X\"], ENVIRON[\"USER\"], ENVIRON[\"HOME\"] }'");
    check("ENVIRON holds the variables of the shell", r.out, "5 kali /home/kali\n");
    r = await run(sh, "printf '3\\n1\\n2\\n' | awk '{ print }' | sort | awk '{ s = s $0 } END { print s }'");
    check("awk in a pipeline, twice", r.out, "123\n");
    r = await run(sh, "awk 'BEGIN { for (i = 0; i < 3; i++) print i > (\"part\" i \".txt\") }'; cat part0.txt part2.txt; ls part*.txt | wc -l");
    check("several output files at once", r.out, "0\n2\n3\n");
    const t0 = Date.now();
    r = await run(sh, "awk 'BEGIN { for (i = 0; i < 1000000; i++) s += i % 3; print s; t = \"\"; for (i = 0; i < 50000; i++) t = t i; print length(t) }'");
    check("a million rounds of a loop", r.out, "999999\n238890\n");
    check("... in a few seconds", Date.now() - t0 < 8000, true);
    r = await run(sh, "seq 1 20000 | awk '{ s += $1; c[$1 % 10]++ } END { print s, length(c), NR }'");
    check("20,000 lines from a pipe", r.out, "200010000 10 20000\n");
}

/* -------------------------------------------------- 6. typed input */
{
    /* A terminal that has lines to hand out, and notes what was on the screen when each one was asked for. */
    const typed = ["Ada", "second line", "3 4"];
    const seen = [];
    let sink = null;
    const host = { readLine: async () => { seen.push(show(sink.bytes())); return typed.length ? typed.shift() : null; } };
    const sh = fresh(host);
    const go = async (line) => {
        sink = new Sink(false);
        const err = new Sink(false);
        const status = await sh.run(line, { stdin: new Stream(new Uint8Array(0), true), out: sink, err });
        return { out: show(sink.bytes()), err: show(err.bytes()), status };
    };
    let r = await go("awk 'BEGIN { printf \"Name: \"; getline name < \"-\"; print \"Hello, \" name \"!\" }'");
    check("a question is on the screen before the answer is read", [seen[0], r.out], ["Name: ", "Name: Hello, Ada!\n"]);
    seen.length = 0;
    r = await go("awk '{ print NR \": \" $0; n += NF } END { print n, \"words\" }'");
    check("typed lines are worked on one by one, until Ctrl+D", [seen, r.out], [["", "1: second line\n", "1: second line\n2: 3 4\n"], "1: second line\n2: 3 4\n4 words\n"]);
    typed.push("a,b", "c,d");
    r = await go("awk -F, 'BEGIN { getline; print \"first:\", $2 } { print \"then:\", $1 } END { print NR }'");
    check("getline and the rules share the typed input", r.out, "first: b\nthen: c\n2\n");
    typed.push("x");
    r = await go("awk 'BEGIN { print \"no input needed\" }'; awk 'END { print NR }' f.txt");
    check("a program that reads no keyboard does not wait for it", [r.out, typed.length], ["no input needed\n3\n", 1]);
}

/* ----------------------------------------------------- 7. Ctrl+C */
{
    const sh = fresh();
    for (const [what, line] of [["a loop", "awk 'BEGIN { while (1) n++ }'"], ["a function that calls itself in a loop", "awk 'function f(n) { return n } BEGIN { for (;;) x += f(1) }'"], ["a for loop over an endless getline", "awk 'BEGIN { while ((\"echo x\" | getline v) >= 0) close(\"echo x\") }'"], ["rules on a very long input", "awk 'BEGIN { for (;;) print \"y\" }' | awk '{ n++ }'"]]) {
        const t0 = Date.now();
        setTimeout(() => sh.interrupt(), 150);
        const r = await run(sh, line);
        check(`Ctrl+C stops ${what}`, r.status, 130);
        check(`... soon (${what})`, Date.now() - t0 < 3000, true);
    }
    const r = await run(sh, "awk 'BEGIN { print \"still works\" }'");
    check("the terminal works after Ctrl+C", [r.out, r.status], ["still works\n", 0]);
}

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
