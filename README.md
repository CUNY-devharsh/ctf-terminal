# CTF Terminal

A terminal in your browser for capture the flag games and labs. It has 709 commands: every CyberChef operation, the everyday Linux commands, and tools for capture the flag work. There is nothing to install and no account.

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

- 709 commands. Type `commands` to list the 203 that are not CyberChef operations, and `ops` for the 506 that are.
- Every operation of CyberChef 11.7.0 is a command. From Base64 is `from-base64`, XOR Brute Force is `xor-brute-force`. The options have the names CyberChef shows: `rot13 --amount 5`, `xor --key utf8:secret`.
- The Commands panel beside the terminal lists all 709 commands, with a search box and a filter by kind. A click types the command, and Help prints its help. In the terminal, `commands WORD` searches all 709 by name and by what they do (`apropos WORD` and `man -k WORD` do the same), `ops WORD` searches the operations, and `man NAME` shows the help.
- Everyday commands: `ls cd cat echo grep sort uniq cut tr sed awk head tail wc xxd od strings base64 basenc find file diff cmp comm join split csplit dd fmt pr shuf numfmt less md5sum sha256sum cksum b2sum gunzip unzip tar zip 7z timeout chown` and more. They take the switches of the GNU tools: `ls -lhS`, `grep -rn`, `sort -t , -k 2,2n`, `sed -i.bak`, `find . -mmin -10 -exec ... {} +`, `cp -rv`, `rm -i`.
- Every everyday command has a manual page. `man ls`, `ls --help` and the Help button of the Commands panel print it: what the command does, every switch it takes, and examples that run as they stand. Tab completes long options: `ls --group` and Tab.
- `tar -czf` and `zip -r` make archives here, so a whole folder can leave the terminal: pack it, then `download` the file.
- Tools for capture the flag work: `xortool` guesses a repeating XOR key, `pngcheck` checks PNG chunks and finds a changed picture size, `factor` splits numbers into primes, `binwalk` and `exiftool` look inside files, `zbarimg` reads QR codes, `tesseract` reads the text in a picture, `hashid` names a hash, `ndisasm` turns x86 machine code into assembly, `readelf` shows the parts of a Linux program file.
- `awk` is a full awk: patterns and actions, variables and arrays, `printf`, functions of your own, `getline`, and pipes to and from commands of the terminal, so an awk program can call an operation. It has the additions of gawk such as `gensub`, `strftime` and `asort`.
- A shell that follows zsh, the shell of Kali: pipes, redirection, variables, `$(command)`, arithmetic on whole numbers of any size and on decimal numbers, `if`, `case`, `for`, `while`, `for ((i=0; i<3; i++))`, `(( ))`, functions with local variables, `typeset`, `getopts`, `trap`, `pushd` and `popd`, history and Tab completion.
- Files stay in the browser and are there on the next visit. Send a file in with the toolbar, a drop on the terminal, or `upload` (`upload -r` for a folder). Get one back with the toolbar or `download FILE`; `download FOLDER` saves a folder as a zip file. `scp FILE computer:` and `scp computer: .` do the same in the words of scp, where `computer:` is the computer you sit at. Edit a file with `edit FILE`.
- Files have an owner and a group. `ls -l`, `stat` and `find -user` show them, and `sudo chown` and `chgrp` change them.
- The Full screen button, Alt+Enter (Option+Enter on a Mac), or `?full=1` at the end of the address give the terminal the whole window.
- `recipe` shows your last commands as a CyberChef recipe. The CyberChef page button opens that recipe and its input in CyberChef, which is part of the site. `chef -r 'RECIPE'` runs a recipe saved from CyberChef.
- Tables and pictures that an operation makes show in the viewer beside the terminal.
- `ping`, `ifconfig` and `ip` put the terminal on the lab network of the browser. The Kali and Parrot machines of Cyber Labs that run in other tabs reach it there, and it reaches them: `ping -c 3 machine1`.
- The lab machines of Cyber Labs have a `cyberchef` command, and every operation as a command of its own. This site runs the operations for them, so both give the same answers.

Type `help` in the terminal for the full guide.

## What it is not

It is not a Linux machine. It cannot run Linux programs: there is no `nmap`, `gdb` or `python`. For those, use Kali in a tab from Cyber Labs. This terminal starts in about a second and is made for the work CyberChef is good at: encodings, ciphers, hashes, compression and file formats.

On the lab network it is a small machine, not a Linux one. It answers ping and sends pings. It has no open port and cannot open a connection: there is no `ssh`, `nc` or `nmap` here.

## The newline at the end of the input

`echo` and text files end with a newline. On Linux that newline counts: `echo hello | md5sum` is not the MD5 of `hello`. This terminal keeps that rule for operations that work on bytes, and drops it for operations that work on text:

- An operation that takes text ignores one newline at the end of its input. When its result is text, the newline is put back. So `cat token.txt | jwt-decode` and `echo hello | to-upper-case` work as you expect.
- An operation that takes bytes counts every byte. `echo hello | md5` gives the same answer as `echo hello | md5sum`. Use `echo -n` to leave the newline out.
- `--exact` on an operation keeps the newline. The man page of an operation says which kind it is.

## On the lab network

The lab machines of Cyber Labs that run in tabs of one browser (Kali 32-bit, Kali 64-bit, Parrot OS) share a private network. Machine N has the address 10.0.0.N and the name machineN. Their packets travel between the tabs inside the browser. Nothing leaves the computer.

The terminal joins that network when `ping`, `ifconfig` or `ip` runs for the first time. It takes the lowest free machine number and keeps it until the tab closes, and the pages of the lab machines list it as CTF Terminal.

```
ifconfig                 the address of this terminal: 10.0.0.N
ping -c 3 machine1       three packets to lab machine 1
ip neigh                 the machines this terminal has heard from
```

From a lab machine, `ping machineN` reaches the terminal. A connection to it is refused at once, and a port scan finds every port closed. `docs/app/net.js` is the whole of it: ARP, ping in both directions, a refusal for every connection that comes in, and TCP connections that go out, which the lab browser uses.

## The lab browser

The address bar of your browser cannot reach the lab network: it exists only between the tabs. The lab browser can. It is a page of this site, at `web/`, that opens the web pages of a lab machine: DVWA, Mutillidae, phpMyAdmin and TWiki on Metasploitable 2, or the practice web target of a Kali or Parrot machine.

1. Open the lab machine in a tab and leave it open.
2. Open the lab browser in another tab of the same browser. It lists the machines that are open, with buttons for their web pages.
3. Press a button, or type an address such as `10.0.0.2` or `10.0.0.2:8180/admin/`.

Links, forms, sign-in with cookies, scripts, style sheets, images, downloads, Back and Forward work as in a browser. An address after `#` opens at once: `web/#10.0.0.2/dvwa/`.

How it works:

- The page joins the lab network as one more machine, named Lab browser in the lists of the other pages.
- `docs/app/net.js` opens a TCP connection to the machine: the three steps of the start, data both ways with acknowledgements, sending again after a second of silence, and the end from either side. It is a client only, with no congestion control, for a network that loses nothing.
- `docs/web/http.js` sends one HTTP/1.1 request on each connection and reads the whole answer, also when it comes in pieces or without a length.
- The pages show in a frame. The frame asks this site for addresses like `web/go/NAME/10.0.0.2:80/dvwa/login.php`, where NAME is the lab browser tab. A service worker (`docs/web/sw.js`) catches each request of the frame and hands it to the page, which fetches the real thing from the machine. A request of a framed page for an address that starts with `/` is caught the same way.
- The page puts the long prefix before the links and form targets that start with `/` (`rewriteHtml` in `docs/web/web.js`), and a small script in each framed page does the same for links and forms that a script makes (`docs/web/inject.js`). A frame that still ends up outside is brought back.
- Cookies that the machine sets are kept by the page and sent back to the same machine. A cookie that is not marked HttpOnly is also given to the scripts of the framed page.

What it does not do:

- No `https` addresses: there is no TLS in it.
- No WebSockets. A page that can fall back to plain requests does so. Juice Shop, tried on a test computer, loads and works that way.
- No answer in a stream: the page gets an answer when all of it has arrived.
- The framed pages run as a part of this site. They are practice targets with flaws on purpose, and a script on such a page can read what this site keeps in the browser. Keep nothing private in the lab pages.
- Tools in a lab machine do not go through it. `curl`, `sqlmap` and `nikto` in a Kali tab reach the web pages of another machine on their own.

## The cyberchef command of the lab machines

A lab machine cannot run CyberChef itself. Its `cyberchef` command hands each call to the page that holds the machine, and that page loads the files of `docs/lab/` from this site and runs the call with the commands of this terminal and its CyberChef. All these sites have one web address, so the page of a machine may load them.

```
docs/lab/lab-machine.js   loaded by the page of a lab machine with one script tag
docs/lab/bridge.js        carries the calls between the machine and the runner. Its first lines describe the files of a call
docs/lab/runner.js        runs a call with the code of docs/app/, with an empty file system for each call
docs/lab/cyberchef        the command in the machine, in Perl. The images of the 64-bit machines hold a copy, and the page of the 32-bit machine puts it in
```

A machine reaches the page through a folder that both can read and write. The 64-bit machines share a folder with their page, and the page of the 32-bit Kali reads the files of the machine through its emulator. A page can also bring that folder itself, as `window.labMachine.folderLink` with the four functions `list`, `read`, `write` and `remove` that `bridge.js` describes. The Metasploitable 2 machine does: its old kernel cannot share a folder with the page, so a small program in the machine carries the files over a serial port ([metasploitable-in-browser](https://github.com/CUNY-devharsh/metasploitable-in-browser)).

In a lab machine:

```
echo hello | cyberchef to-base64
to-base64 -s hello                    every operation is a command, as here
cyberchef ops aes decrypt             find an operation
cyberchef unzip -i a.zip -x folder    files of the machine go in and out
```

Three things differ from this terminal, on purpose:

- A Linux program of the same name runs first. `gzip` is Linux, `cyberchef gzip` is the operation, and so is `chef-gzip`.
- `http-request` and `dns-over-https` are refused, and the CyberChef that serves the machines can load files of this site only. A lab machine has no network, and a program inside it must not get one through its page.
- A picture or table is printed as text. There is no viewer beside the terminal of a machine.

CyberChef loads with the first call of a page, so a machine that never runs `cyberchef` fetches one small script.

## Your data

The page loads its own files and nothing else. Files and commands stay on your computer. Four commands contact a web address when you run them, because that is their job: `curl`, `wget`, `http-request` and `dns-over-https`. `ping`, `ifconfig` and `ip` put the terminal on the lab network of the browser. Its packets go to other tabs of the same browser and nowhere else.

## How it is built

```
docs/                 the page: index.html, two style sheets, and app/
docs/app/             the terminal, in plain JavaScript modules. No build step.
                      shell.js, shell-parse.js and shell-more.js are the shell.
                      cmds-core.js and cmds-more.js are the everyday commands, awk*.js is awk.
                      manual.js and man-*.js are the manual pages of the everyday commands.
                      net.js and cmds-net.js are the lab network: ping, ifconfig and ip.
docs/lab/             the cyberchef command of the lab machines, and the page side of it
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

The everyday commands are written for this terminal. The commands in `cmds-more.js` (`od`, `pr`, `fmt`, `numfmt`, `split` and the others that GNU coreutils has) were written from the manuals of those programs and from what the programs print; no code of coreutils is in them. The random numbers of `awk` follow the method of gawk, so that `srand(1); rand()` gives the same numbers as on Linux.

## Tests

```
node tools/test/shell.test.mjs
node tools/test/awk.test.mjs
node tools/test/extra.test.mjs
node tools/test/more.test.mjs
node tools/test/gnu.test.mjs
node tools/test/manual.test.mjs
node tools/test/chef-ops.test.mjs SITE/cyberchef/OperationConfig.json SITE/cyberchef/Categories.json
node tools/test/browser.test.mjs SITE
node tools/test/gui-defaults.test.mjs SITE
node tools/test/lab.test.mjs SITE
node tools/test/lab-client.test.mjs SITE
node tools/test/net.test.mjs SITE
node tools/test/tcp.test.mjs
node tools/test/web.test.mjs SITE
```

`tcp.test.mjs` and `web.test.mjs` need Linux with root or `sudo` without a password, `python3` and the `ip` command, for the tap device. Where that is missing they say that they were skipped.

- `shell.test.mjs`: the shell and the everyday commands, 260 checks. 64 of them are `ls` with its switches.
- `awk.test.mjs`: awk, 206 checks.
- `extra.test.mjs`: the terminal's own tools for capture the flag work, 41 checks.
- `more.test.mjs`: what cannot be compared with Linux line by line, 84 checks: who owns a file, who is logged in, commands that run until Ctrl+C, time limits, names made by chance, and the checksums that CyberChef works out.
- `gnu.test.mjs`: 1,157 command lines of the everyday commands and of the shell. The expected output of each line is in `gnu-cases.json`, and every one of them is also what the real programs printed for the same files when that file was made: bash with GNU coreutils 9.4, grep 3.11, sed 4.9, findutils 4.9.0 and gawk 5.2.1, and zsh 5.9 for the lines about the shell itself. `node tools/gnu-compare.mjs` makes the file again on a Linux system from the lines in `tools/test/gnu-lines/`, and prints the lines on which the terminal and the real programs differ.
- `manual.test.mjs`: the manual pages against the code, 3,770 checks. Every everyday command has a page. Every switch the code accepts is on the page, every switch on the page is accepted, and the examples run.
- `chef-ops.test.mjs`: every operation gets a command name, option names, starting values and a help page, 52 checks.
- `browser.test.mjs`: the built site in Chrome. The count of 709 commands, known answers, every operation run once as a command, the manual pages and their examples, the search in the terminal and in the panel, archives made with `tar` and `zip` and unpacked again, and the page used the way a person uses it: typing, Tab, Ctrl+C, the panel, the editor, the viewer, full screen, files in and out with the buttons and with `scp`, a reload.
- `gui-defaults.test.mjs`: asks the CyberChef page for the starting option values of every operation and compares them with the terminal's.
- `lab.test.mjs`: the runner that serves the lab machines (`docs/lab/runner.js`), in Chrome. Each case runs in the runner and in the terminal, and the two answers must be the same: output, messages, exit status and files written. Then every operation runs once in both. It also checks that the network operations are refused, that the CyberChef of the machines cannot load from another site, and that a call can be stopped.
- `lab-client.test.mjs`: the `cyberchef` command of the machines (`docs/lab/cyberchef`) with the page side. The real command runs on the test computer, and a folder there stands for the folder that a machine shares with its page. Pipes, files in and out, every byte value, three megabytes, a screen, a loop, many calls at once, Ctrl+C, a page that is gone, and the setup that makes the links for the operation names. Needs perl and `script`.
- `tcp.test.mjs`: the TCP connections of `docs/app/net.js` and the HTTP client of the lab browser, 17 checks, in Node, against the network code of Linux itself. `tools/test/tap/lan.mjs` gives the test computer a tap device with the address 10.0.0.1 and a small web server on it. The code under test is 10.0.0.9 and sees the same Ethernet frames that it would see between tabs. 2 MiB down and 700 KB up arrive whole, an answer in pieces, an answer without a length, 12 requests at a time, a refused port, an address that no machine has, and no connection left open.
- `web.test.mjs`: the lab browser in Chrome, 29 checks, against the same web server. A bridge page carries the frames between the tap device and the tabs. Links of every kind, forms with GET and POST, a sign-in with a redirect and cookies, `fetch` and `XMLHttpRequest` with addresses that start with `/`, a form that a script builds, a script that sets `location`, a page that refreshes itself, a page that forbids frames, the machine's own 404 page, a port with no server, an address that no machine has, and 2 MiB through the service worker.
- `net.test.mjs`: the lab network, in Chrome. Two tabs hold a terminal each and a third tab plays a lab machine that speaks in raw Ethernet frames: who has which address, ping in both directions, a refused connection, Ctrl+C, the machine numbers.

The browser tests use the Chrome on the computer through `playwright-core`. Install the test tools with `npm ci` in `tools/`. `BROWSER=firefox`, `BROWSER=webkit` or `BROWSER=msedge` before the command runs a browser test in another browser, when playwright has that browser installed. Both browser tests also take a web address in place of the folder, to test the published site:

```
node tools/test/browser.test.mjs https://cuny-devharsh.github.io/ctf-terminal/
```

## What was tested

On December 12, 2026, in headless Chrome 153 on Linux, on a fresh build of the site:

- The terminal was ready about one second after the page opened.
- `browser.test.mjs` passed all 224 checks. Among them: the Commands panel lists each of the 706 commands once, with a description and a Help button; the search box of the panel and `commands WORD` find the same commands; all 200 everyday commands have a manual page; the examples of the pages run.
- Every operation ran once as a command with its starting options, on up to 12 sample inputs: plain text, hex, Base64, a number, JSON, a web address, an IP range, a date, a PNG image, and gzip, zip and tar files. Of the 504 operations run, 386 gave a result. The others need a key, a crib or a special input, and each said so. None hung, and none failed because the site lacked a file. The two operations that contact a web address, HTTP request and DNS over HTTPS, were not run.
- The operations that load files while they run were checked on their own: Optical Character Recognition read the words in a picture, Add Text To Image drew on one, and Generate RSA Key Pair made a key.
- `gui-defaults.test.mjs` compared 1,294 starting option values of the 506 operations with the CyberChef page. 1,292 are the same. The other two are faults of the CyberChef 11.7.0 page itself, which shows `undefined` in Rison Decode and `[object Object]` in Automated Validation Test Op. The terminal uses the values that were meant.
- The everyday commands were compared with the real programs on the same files, line by line: 1,166 command lines, of which 1,157 printed the same and ended with the same status. That is all 385 lines of `awk` against gawk 5.2.1, all 121 lines about the shell against zsh 5.9, all 82 lines of `sed`, and all 163 lines of the commands that came last (`od`, `pr`, `fmt`, `numfmt`, `split`, `csplit`, `join`, `comm`, `expr`, `basenc`, `cksum`, `b2sum`, `shuf`, `timeout` and the rest). Of the nine lines that differ, two show the simpler color codes of `grep --color`, one is `sort -m`, one is the order in which `rm -rv` names files, one is a form of date that `date -d` does not read, one counts files newer than another on a file system that keeps one time for each file, and three print something of the test machine itself: its user, and a program it lacks.
- `pr`, `fmt`, `od`, `numfmt`, `expand` and `unexpand` were also run on 19,000 inputs made by chance, with the same output as the real programs on every one.
- On December 10, 2026, `ls` gave the same output as GNU ls 9.4 for 187 of 215 combinations of switches; the others differ for reasons that belong to this file system: it keeps one time for each file, and the order of `ls -U` is the order in which the files were made. An archive made by `tar` here was listed and unpacked by GNU tar, a zip made here was read by `unzip`, and an archive of GNU tar was unpacked here.

The workflow runs the same tests in Chrome on GitHub's machine before it publishes. A run takes two to four minutes. The browser tests can also be pointed at the published site, as shown above.

On December 17, 2026, in headless Chrome 153 on Linux, on a fresh build of the site, after the lab network and the files for the lab machines were added:

- All tests above passed again. `browser.test.mjs` passed its 224 checks with 709 commands, of which 203 are everyday commands with a manual page. `manual.test.mjs` passed 3,770 checks. `gui-defaults.test.mjs` gave the same result as before.
- `lab.test.mjs` passed 195 checks. Of the 504 operations run once in the runner and in the terminal on the same input, 293 gave the same result in both and 199 refused the input with the same message. The other 12 answer differently each time they run (random numbers, keys, salts) and gave the same status in both.
- `lab-client.test.mjs` passed 62 checks, run as a user who is not root.
- `net.test.mjs` passed 38 checks.
- With real lab machines, in the tests of cyber-labs: the `cyberchef` command passed 21 of 21 checks in the terminal of Kali 32-bit, of Kali 64-bit and of Parrot OS, and the terminal on the lab network with Kali 32-bit and Kali 64-bit passed 15 of 15 (ping in both directions, a refused connection, a port scan that finds closed ports). The README of cyber-labs has the table.
- Two faults were found and mended on the way. Ctrl+C while CyberChef was still starting left every later operation waiting, in this terminal too: `chef-engine.js` now ends the stopped operation and lets CyberChef finish its start. And a stopped `cyberchef` command of a lab machine could leave the page working on its call while the next command waited: `bridge.js` now stops a call as soon as its request is gone.

On December 18, 2026, after the release, on the published sites in Chrome 153 on Linux:

- The workflow passed all the tests above on GitHub's machine and published the site.
- The terminal alone passed 12 of 12 checks: the page says 709 commands and has 709, `ifconfig`, `ip addr`, `ip route`, `ping localhost`, a ping to its own machine name, a ping to an address that no machine has (100% loss and status 1), `ipconfig` pointing to `ifconfig` and `ip addr`, `man ping`, and an operation.
- Two tabs of the terminal were machine 1 and machine 2 and pinged each other with no loss, in 0.6 to 3.1 milliseconds. A third tab became machine 3. After the second tab was closed, pings to it were lost.
- The terminal on the lab network with the published Kali 32-bit and Kali 64-bit passed 15 of 15 checks.
- The `cyberchef` command passed 21 of 21 checks in the terminal of the published Kali 32-bit, Kali 64-bit and Parrot OS. One call took 0.4 to 0.7 seconds on Kali 32-bit, 1.7 to 2.0 seconds on Kali 64-bit and 2.0 to 2.2 seconds on Parrot OS.

On December 19, 2026, in Firefox 159, in WebKit 27.2 (the engine of Safari, in its build for Linux), in Edge 159 and again in Chrome 153, all on Linux, on a fresh build of the site:

- `browser.test.mjs` passed 228 of 228 checks in each of the four browsers, `net.test.mjs` 38 of 38 and `lab.test.mjs` 195 of 195. All the other tests passed again in Chrome. Four checks of `browser.test.mjs` are new, for the faults below.
- A fault found in Firefox and WebKit, and mended. Raw Inflate on data that was never deflated doubles its result without end. Chrome gave up after ten seconds and several gigabytes. Firefox and WebKit used up the memory of the test computer and the page died. One byte array of an operation may now hold 512 MB at most. The operation ends after a few seconds and says why.
- A fault mended: a command that waited for the file dialog of the browser (`upload`, `scp computer:`) could not be stopped when no dialog came. Ctrl+C now ends the wait.
- In Firefox an error of CyberChef named the file and the line of its code before the message. The terminal now prints the message alone, as in the other browsers.
- The phone width check sometimes failed because the terminal now and then takes most of a second to fit itself to a new width. The check now waits for the fit.
- On the published sites, in the version of December 18: the `cyberchef` command passed 21 of 21 checks in the terminal of Kali 32-bit in Firefox, WebKit and Edge. The terminal on the lab network with Kali 32-bit and Kali 64-bit passed 15 of 15 in Firefox and in Edge, and 14 of 15 in WebKit, where the page of the 64-bit Kali wrote one complaint to the console. After that page was mended it was 15 of 15. The README of cyber-labs says how the 64-bit machines fare in Firefox and WebKit.
- After these changes were published, on the published site: `browser.test.mjs` passed 228 of 228 checks in Chrome, in Firefox, in WebKit and in Edge.

On December 23, 2026, in Chrome 159 on Linux, for the lab browser:

- On a fresh build of the site every test passed: `shell.test.mjs` 260, `awk.test.mjs` 206, `extra.test.mjs` 41, `more.test.mjs` 84, `gnu.test.mjs` 1,157, `manual.test.mjs` 3,770, `chef-ops.test.mjs` 52, `browser.test.mjs` 228, `net.test.mjs` 38, `lab.test.mjs` 195, and the two new ones, `tcp.test.mjs` 17 and `web.test.mjs` 29.
- The workflow on GitHub passed in its first run with the lab browser. Its new step ran `tcp.test.mjs` and `web.test.mjs` with a tap device on the runner, in 25 seconds.
- On the published sites: the lab browser against the published Metasploitable 2 passed 17 of 17 checks in 35 seconds (start page, DVWA with its sign-in, a redirect, cookies and a form, Mutillidae, phpMyAdmin, TWiki, Tomcat on port 8180, Back, and all 51 requests answered). Against the published Juice Shop it showed the page of the shop after 11 seconds and its products after 16 seconds, and listed and searched them, in the 20 checks of that repository's site test.
- The lab browser was not tested in Firefox, Edge or Safari.

Not tested: Safari itself on a Mac or a phone (WebKit on Linux is its engine, not the same program), and the real file dialog of any browser (the test tool answers it).

## Where the everyday commands differ from Linux

- The file system has folders and plain files. There are no links, no devices such as `/dev/urandom`, and one time for each file. `/dev/null` works after `>` and `<`, not as a file name. The owner and group of a file are kept as names: they show in `ls -l` and can be changed, but they do not lock anyone out of a file. The users are `kali` and `root`.
- `awk` handles text byte by byte, as gawk does in the C locale: `length("é")` is 2. It has no arrays of arrays, no two-way pipes and no `@include`. Its commands (`system()`, pipes) are commands of this terminal. `sed` knows `s d p q y a i c =`, blocks in braces and the hold space, not `n`, `N` or branches.
- The shell follows zsh, but a variable holds one text: there are no arrays.
- A pipe hands on its text when the command before it has ended. So a command that never ends, such as `yes`, writes about one megabyte into a pipe and stops; on the screen it runs until Ctrl+C.
- `link` and `ln` say that there are no links. `scp` reaches only the computer you sit at. `timeout` stops a command with any signal in the same way.
- `curl` and `wget` reach only the websites that let a web page read them.
- `date -d` and `touch -d` know dates such as `2024-01-15 10:30`, `@1700000000`, `yesterday` and `3 days ago`, not every form GNU date reads. `grep --color` marks matches with simpler color codes. `sort -m` sorts its input again. `rm -rv` and `find` name the files of a folder in the order of the alphabet, not in the order of the disk.
- The checksums MD5, SHA and SM3 of `cksum -a` are worked out by CyberChef. `cksum` without `-a`, `sum` and `b2sum` are worked out by the terminal itself.
- `tsort` may name the circles of its input in another order than the real one when there are several. `fmt` follows the rules of the real one and gave the same line breaks on every text it was tried on, but it is another program, so a rare paragraph may break at another word.
- A switch that cannot change anything here is still accepted, and the manual page of the command lists it under "accepted, with no effect here" with the reason.

Not tested: Safari itself, phones (only the layout at phone width was checked), and screen readers. Firefox, Edge and WebKit, the engine of Safari, were tested on Linux: see What was tested.

## Known limits

- Fourteen operations share a name with an everyday command. The operation is then the command `chef-NAME`: `chef-diff`, `chef-gunzip`, `chef-gzip`, `chef-head`, `chef-return`, `chef-sleep`, `chef-sort`, `chef-split`, `chef-strings`, `chef-sum`, `chef-tail`, `chef-tar`, `chef-unzip`, `chef-zip`.
- Some commands carry the names of well-known programs, such as `xortool`, `pngcheck`, `binwalk`, `exiftool`, `zbarimg`, `tesseract`, `7z`, `ndisasm` and `readelf`, so that students find them. They are small tools written for this terminal, or they hand the work to a CyberChef operation. They are not those programs, they share no code with them, and they know only a few of their options.
- `factor` gives up after ten seconds on a number whose prime factors are all large, and says what is left.
- CyberChef turns a text result into bytes by its own rule: one byte for each letter when all letters fit in one byte, UTF-8 otherwise. The screen shows both the right way. A file made with `>` holds the bytes CyberChef gave.
- A few operations can run for a very long time on some inputs, as they do in CyberChef. Ctrl+C stops them.
- One byte array of an operation holds 512 MB at most. An operation that asks for more stops and says so. This keeps an operation with the wrong kind of input from using up the memory of the computer.
- `curl` and `wget` can fetch only what the browser allows a page to fetch from another site.
- On the lab network the terminal answers ping and sends pings, and that is all. A packet larger than 1,472 bytes of data is not sent, and one that arrives in pieces is not put together.
- `ping` works between tabs of one browser on one computer. It needs Web Locks and BroadcastChannel in the browser. Chrome, Edge, Firefox and WebKit were tested.
- A private window forgets the files when it closes.

## License

The files written for this project are under the GNU General Public License, version 2 or later. See [LICENSE](LICENSE).

CyberChef is by GCHQ, under the Apache License 2.0, Crown Copyright. xterm.js is under the MIT license. [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) has the details. To cite this work, use [CITATION.cff](CITATION.cff) or the Cite this repository button.

CyberChef is a project of GCHQ. Kali Linux is a trademark of OffSec. This project is a course resource. It is not an official website of LaGuardia Community College or CUNY, and it is not affiliated with or endorsed by GCHQ or OffSec.
