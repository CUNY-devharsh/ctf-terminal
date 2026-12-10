# Third-party software

The files written for this project are under the GNU General Public License, version 2 or later. See [LICENSE](LICENSE).

The site this repository publishes also contains software by other people. This file names that software, who made it, and its license. Each entry was checked against the project's own license file and package file on December 10, 2026.

## What the site hands to a visitor

| Software | Used for | By | License | Source |
| --- | --- | --- | --- | --- |
| CyberChef 11.7.0, the official web build of the release (`CyberChef_2380912b8dc8bff57db7bee5826f03ce1ea9cbba.zip`, SHA-256 `8860c4eea8b35e6a1d2ab1ad34a207494787fdce4141f7b60b8b3837fb3a7acd`) | Does the work of every operation command. The site also serves it whole, as the CyberChef page | GCHQ. Crown copyright 2016 | Apache License 2.0 | https://github.com/gchq/CyberChef |
| The libraries inside the CyberChef build | Parts of CyberChef | Their authors, named in the notices that come with the build | Each has its own license, named in the same notices | The 30 files ending in `.LICENSE.txt` in `cyberchef/`, `cyberchef/assets/` and `cyberchef/modules/` on the site |
| `OperationConfig.json` and `Categories.json` from the npm package cyberchef 11.7.0 | The list of operations, their options and their descriptions | GCHQ. Crown copyright 2016 | Apache License 2.0 | https://www.npmjs.com/package/cyberchef |
| xterm.js 6.0.0 | Terminal on the page | The xterm.js authors, SourceLair Private Company, Christopher Jeffrey | MIT | https://github.com/xtermjs/xterm.js |
| xterm.js fit addon 0.11.0 | Fits the terminal to its box | The xterm.js authors | MIT | https://github.com/xtermjs/xterm.js/tree/master/addons/addon-fit |

The site serves the license texts beside the programs: `cyberchef/LICENSE-CyberChef.txt`, `xterm/LICENSE-xterm.txt` and `xterm/LICENSE-addon-fit.txt`. The file `cyberchef/SOURCE.txt` names the exact CyberChef build and lists the files this project adds to that folder.

## How CyberChef is used

CyberChef is not changed, and none of its code is copied into the files of this project.

The build downloads the official web build from the CyberChef release page and checks its SHA-256. The official build keeps its recipe worker as a text constant inside `assets/main.js`. The build of this site writes that text, unchanged, to the file `cyberchef/ChefWorker.js`. The terminal starts the worker from that file and sends it the same messages the CyberChef page sends: where its files are, a recipe to bake, and a request for a result in another form.

Six files are added to the `cyberchef/` folder: `ChefWorker.js`, the two JSON files named above, `LICENSE-CyberChef.txt`, `build.json` and `SOURCE.txt`. The files of the official build that end in `.br` and `.gz` and are packed copies of other files are left out. Everything else is kept.

The help pages of the operation commands, and the texts that the Commands panel shows for the operations, are CyberChef's own descriptions of its operations. The page reads them from `OperationConfig.json` when it runs.

## Tools used to build and test

These are not part of the site.

| Software | Used for | By | License | Source |
| --- | --- | --- | --- | --- |
| acorn 8.19.0 | Finds the worker inside `assets/main.js` when the site is built | The acorn contributors. Maintainers: Marijn Haverbeke, Ingvar Stepanyan, Adrian Heine | MIT | https://github.com/acornjs/acorn |
| playwright-core 1.65.2 | Drives Chrome in the tests | Microsoft Corporation | Apache License 2.0 | https://github.com/microsoft/playwright |

## Names

Some commands of the terminal carry the names of well-known programs, such as `xortool`, `pngcheck`, `binwalk`, `exiftool`, `zbarimg`, `tesseract`, `7z`, `ndisasm`, `readelf`, `hashid` and the standard Unix commands. The names are there so that students find the tool they know. Each such command is written for this terminal, or hands its work to a CyberChef operation. None of them is that program, and none contains its code.

CyberChef is a project of GCHQ. Kali Linux is a trademark of OffSec. The prompt of this terminal looks like the prompt of Kali Linux so that it is familiar to students who use Kali. No Kali software is part of this site.

This project is a course resource. It is not an official website of LaGuardia Community College or CUNY, and it is not affiliated with or endorsed by GCHQ or OffSec.
