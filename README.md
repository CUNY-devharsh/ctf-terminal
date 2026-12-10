# CTF Terminal

A terminal in your browser for capture the flag games and labs. It has 650 commands: every CyberChef operation, the everyday Linux commands, and tools for capture the flag work. There is nothing to install and no account.

Open it: https://cuny-devharsh.github.io/ctf-terminal/

It is part of [Cyber Labs](https://cuny-devharsh.github.io/cyber-labs/), which also has full Kali and Parrot machines that run in a tab.

## What you can do

```
from-base64 -s 'aGVsbG8='
cat samples/layers.txt | from-hex | from-base64
magic < samples/layers.txt
from-hex < samples/xor.hex | xor --key 2a
echo -n hello | sha256sum
zcat samples/secret.gz
grep -o 'token=[^ ]*' samples/access.log | cut -d = -f 2- | from-base64
for k in 1 2 3; do rot13 $k -s abc; echo; done
```

- 650 commands. Type `commands` to list the 144 that are not CyberChef operations, and `ops` for the 506 that are.
- Every operation of CyberChef 11.7.0 is a command. From Base64 is `from-base64`, XOR Brute Force is `xor-brute-force`. The options have the names CyberChef shows: `rot13 --amount 5`, `xor --key utf8:secret`.
- The Commands panel beside the terminal lists all 650 commands, with a search box and a filter by kind. A click types the command, and Help prints its help. In the terminal, `ops WORD` finds an operation, `apropos WORD` finds any command, and `man NAME` shows the help.
- Everyday commands: `ls cd cat echo grep sort uniq cut tr sed awk head tail wc xxd strings base64 find file diff cmp dd less md5sum sha256sum shasum gunzip unzip tar zip 7z` and more. They take the switches of the GNU tools: `ls -lhS`, `grep -rn`, `sort -t , -k 2,2n`, `sed -i.bak`, `find . -mmin -10 -exec ... {} +`, `cp -rv`, `rm -i`.
- Every everyday command has a manual page. `man ls`, `ls --help` and the Help button of the Commands panel print it: what the command does, every switch it takes, and examples that run as they stand. Tab completes long options: `ls --group` and Tab.
- `tar -czf` and `zip -r` make archives here, so a whole folder can leave the terminal: pack it, then `download` the file.
- Tools for capture the flag work: `xortool` guesses a repeating XOR key, `pngcheck` checks PNG chunks and finds a changed picture size, `factor` splits numbers into primes, `binwalk` and `exiftool` look inside files, `zbarimg` reads QR codes, `tesseract` reads the text in a picture, `hashid` names a hash, `ndisasm` turns x86 machine code into assembly, `readelf` shows the parts of a Linux program file.
- A shell with pipes, redirection, variables, `$(command)`, arithmetic on numbers of any size, loops, `if`, functions, history and Tab completion.
- Files stay in the browser and are there on the next visit. Send a file in with the toolbar, a drop on the terminal, or `upload`. Get one back with the toolbar or `download FILE`. Edit one with `edit FILE`.
- `recipe` shows your last commands as a CyberChef recipe. The CyberChef page button opens that recipe and its input in CyberChef, which is part of the site. `chef -r 'RECIPE'` runs a recipe saved from CyberChef.
- Tables and pictures that an operation makes show in the viewer beside the terminal.

Type `help` in the terminal for the full guide.

## What it is not

It is not a Linux machine. It cannot run Linux programs: there is no `nmap`, `gdb` or `python`. For those, use Kali in a tab from Cyber Labs. This terminal starts in about a second and is made for the work CyberChef is good at: encodings, ciphers, hashes, compression and file formats.

## The newline at the end of the input

`echo` and text files end with a newline. On Linux that newline counts: `echo hello | md5sum` is not the MD5 of `hello`. This terminal keeps that rule for operations that work on bytes, and drops it for operations that work on text:

- An operation that takes text ignores one newline at the end of its input. When its result is text, the newline is put back. So `cat token.txt | jwt-decode` and `echo hello | to-upper-case` work as you expect.
- An operation that takes bytes counts every byte. `echo hello | md5` gives the same answer as `echo hello | md5sum`. Use `echo -n` to leave the newline out.
- `--exact` on an operation keeps the newline. The man page of an operation says which kind it is.

## Your data

The page loads its own files and nothing else. Files and commands stay on your computer. Four commands contact a web address when you run them, because that is their job: `curl`, `wget`, `http-request` and `dns-over-https`.

## How it is built

```
docs/                 the page: index.html, two style sheets, and app/
docs/app/             the terminal, in plain JavaScript modules. No build step.
                      manual.js and man-*.js are the manual pages of the everyday commands.
tools/versions.env    the exact outside files the site is built from
tools/build-site.sh   builds the site into a folder
tools/extract-worker.mjs, tools/check-build.mjs   used by the build
tools/test/           the tests
.github/workflows/pages.yml   tests, builds and publishes the site
```

The site is this repository's `docs/` folder plus two outside programs that the build fetches:

1. **CyberChef**, as GCHQ publishes it: the official web build of release 11.7.0, checked against its SHA-256. It is not changed. The build leaves out the packed copies of files (`.br` and `.gz`) and keeps everything else, also the language data of the text recognition operation. The build takes CyberChef's recipe worker out of `assets/main.js`, where the official build keeps it as a text constant, and writes it unchanged to `cyberchef/ChefWorker.js`. The terminal starts that worker from a blob address, as the CyberChef page does, and sends it the same messages the CyberChef page sends. No CyberChef code is copied into the files of this project. The list of operations and their options comes from the npm package of the same version.
2. **xterm.js**, the terminal on the page, from npm.

Build and try it on your computer:

```
bash tools/build-site.sh /tmp/site/ctf-terminal
cd /tmp/site && python3 -m http.server 8000
```

Then open http://localhost:8000/ctf-terminal/ . The build needs bash, curl, unzip, sha256sum and Node.js 20 or later.

To move to a newer CyberChef, change the version, the file name and the SHA-256 in `tools/versions.env`, then build and run the tests.

## Tests

```
node tools/test/shell.test.mjs
node tools/test/extra.test.mjs
node tools/test/gnu.test.mjs
node tools/test/manual.test.mjs
node tools/test/chef-ops.test.mjs SITE/cyberchef/OperationConfig.json SITE/cyberchef/Categories.json
node tools/test/browser.test.mjs SITE
node tools/test/gui-defaults.test.mjs SITE
```

- `shell.test.mjs`: the shell and the everyday commands, 205 checks. 64 of them are `ls` with its switches.
- `extra.test.mjs`: the terminal's own tools for capture the flag work, 41 checks.
- `gnu.test.mjs`: 485 command lines of the everyday commands (`cat nl head tail wc grep sort uniq cut tr fold paste seq printf sed find xargs cp mv rm mkdir touch chmod stat du date` and more). The expected output of each line is in `gnu-cases.json`, and every one of them is also what bash with the GNU tools printed for the same files when that file was made (GNU coreutils 9.4, grep 3.11, sed 4.9, findutils 4.9.0). `node tools/gnu-compare.mjs` makes the file again on a Linux system from the lines in `tools/test/gnu-lines/`, and prints the lines on which the terminal and the GNU tools differ.
- `manual.test.mjs`: the manual pages against the code, 2,233 checks. Every everyday command has a page. Every switch the code accepts is on the page, every switch on the page is accepted, and the examples run.
- `chef-ops.test.mjs`: every operation gets a command name, option names, starting values and a help page, 52 checks.
- `browser.test.mjs`: the built site in Chrome. The count of 650 commands, known answers, every operation run once as a command, the manual pages and their examples, archives made with `tar` and `zip` and unpacked again, and the page used the way a person uses it: typing, Tab, Ctrl+C, the panel, the editor, the viewer, files in and out, a reload.
- `gui-defaults.test.mjs`: asks the CyberChef page for the starting option values of every operation and compares them with the terminal's.

The browser tests use the Chrome on the computer through `playwright-core`. Install the test tools with `npm ci` in `tools/`. Both browser tests also take a web address in place of the folder, to test the published site:

```
node tools/test/browser.test.mjs https://cuny-devharsh.github.io/ctf-terminal/
```

## What was tested

On December 10, 2026, in headless Chrome 153 on Linux, on a fresh build of the site:

- The terminal was ready about one second after the page opened.
- `browser.test.mjs` passed all 186 checks. Among them: the Commands panel lists each of the 650 commands once, with a description and a Help button; all 144 everyday commands have a manual page; the examples of the pages run.
- Every operation ran once as a command with its starting options, on up to 12 sample inputs: plain text, hex, Base64, a number, JSON, a web address, an IP range, a date, a PNG image, and gzip, zip and tar files. Of the 504 operations run, at least 384 gave a result. The others need a key, a crib or a special input, and each said so. None hung, and none failed because the site lacked a file. The two operations that contact a web address, HTTP request and DNS over HTTPS, were not run.
- The operations that load files while they run were checked on their own: Optical Character Recognition read the words in a picture, Add Text To Image drew on one, and Generate RSA Key Pair made a key.
- `gui-defaults.test.mjs` compared 1,294 starting option values of the 506 operations with the CyberChef page. 1,292 are the same. The other two are faults of the CyberChef 11.7.0 page itself, which shows `undefined` in Rison Decode and `[object Object]` in Automated Validation Test Op. The terminal uses the values that were meant.
- The everyday commands were compared with the GNU tools on the same files. `ls` gave the same output as GNU ls 9.4 for 187 of 215 combinations of switches; the others differ for reasons that belong to this file system: it keeps one time for each file, it has one owner, and the order of `ls -U` is the order in which the files were made. An archive made by `tar` here was listed and unpacked by GNU tar, a zip made here was read by `unzip`, and an archive of GNU tar was unpacked here.

The workflow runs the same tests in Chrome on GitHub's machine before it publishes. A run takes two to four minutes. The browser tests can also be pointed at the published site, as shown above.

## Where the everyday commands differ from Linux

- The file system has folders and plain files. There are no links, no devices such as `/dev/urandom`, one owner (`kali`) and one time for each file. `/dev/null` works after `>` and `<`, not as a file name.
- `awk` knows patterns and `print`, not sums or `printf`. `sed` knows `s d p q y a i c =`, blocks in braces and the hold space, not `n`, `N` or branches.
- `curl` and `wget` reach only the websites that let a web page read them.
- `date -d` and `touch -d` know dates such as `2024-01-15 10:30`, `@1700000000`, `yesterday` and `3 days ago`, not every form GNU date reads. `grep --color` marks matches with simpler color codes. `sort -m` sorts its input again.
- A switch that cannot change anything here is still accepted, and the manual page of the command lists it under "accepted, with no effect here" with the reason.

Not tested: Firefox, Safari, phones (only the layout at phone width was checked), and screen readers.

## Known limits

- Twelve operations share a name with an everyday command. The operation is then the command `chef-NAME`: `chef-diff`, `chef-gunzip`, `chef-gzip`, `chef-head`, `chef-return`, `chef-sleep`, `chef-sort`, `chef-strings`, `chef-tail`, `chef-tar`, `chef-unzip`, `chef-zip`.
- Some commands carry the names of well-known programs, such as `xortool`, `pngcheck`, `binwalk`, `exiftool`, `zbarimg`, `tesseract`, `7z`, `ndisasm` and `readelf`, so that students find them. They are small tools written for this terminal, or they hand the work to a CyberChef operation. They are not those programs, they share no code with them, and they know only a few of their options.
- `factor` gives up after ten seconds on a number whose prime factors are all large, and says what is left.
- CyberChef turns a text result into bytes by its own rule: one byte for each letter when all letters fit in one byte, UTF-8 otherwise. The screen shows both the right way. A file made with `>` holds the bytes CyberChef gave.
- A few operations can run for a very long time on some inputs, as they do in CyberChef. Ctrl+C stops them.
- `curl` and `wget` can fetch only what the browser allows a page to fetch from another site.
- A private window forgets the files when it closes.

## License

The files written for this project are under the GNU General Public License, version 2 or later. See [LICENSE](LICENSE).

CyberChef is by GCHQ, under the Apache License 2.0, Crown Copyright. xterm.js is under the MIT license. [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) has the details. To cite this work, use [CITATION.cff](CITATION.cff) or the Cite this repository button.

CyberChef is a project of GCHQ. Kali Linux is a trademark of OffSec. This project is a course resource. It is not an official website of LaGuardia Community College or CUNY, and it is not affiliated with or endorsed by GCHQ or OffSec.
