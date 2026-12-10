#!/usr/bin/env bash
# Builds the site into a folder: the page from docs/, xterm.js from npm, and
# the official CyberChef web build, pinned by version and SHA-256 in
# tools/versions.env.
#
#   bash tools/build-site.sh SITE_FOLDER
#
# Needs: bash, curl, unzip, sha256sum, Node.js 20 or later with npm.
# Set CYBERCHEF_ZIP to a file you already have to skip the download. The
# SHA-256 check still runs.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SITE="${1:?usage: bash tools/build-site.sh SITE_FOLDER}"
# shellcheck source=versions.env
. "$ROOT/tools/versions.env"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$SITE"
SITE="$(cd "$SITE" && pwd)"

echo "== 1/5 the page"
cp -r "$ROOT/docs/." "$SITE/"
touch "$SITE/.nojekyll"

echo "== 2/5 xterm.js $XTERM_VERSION"
(cd "$WORK" && npm pack --silent "@xterm/xterm@$XTERM_VERSION" "@xterm/addon-fit@$FIT_VERSION" >/dev/null \
  && mkdir xterm fit && tar xzf xterm-xterm-*.tgz -C xterm && tar xzf xterm-addon-fit-*.tgz -C fit)
mkdir -p "$SITE/xterm"
cp "$WORK/xterm/package/lib/xterm.js" "$WORK/xterm/package/css/xterm.css" "$WORK/fit/package/lib/addon-fit.js" "$SITE/xterm/"
cp "$WORK/xterm/package/LICENSE" "$SITE/xterm/LICENSE-xterm.txt"
cp "$WORK/fit/package/LICENSE" "$SITE/xterm/LICENSE-addon-fit.txt"

echo "== 3/5 CyberChef $CYBERCHEF_VERSION, the official build"
ZIP="${CYBERCHEF_ZIP:-$WORK/cyberchef.zip}"
if [ ! -f "$ZIP" ]; then
  curl -fsSL --retry 3 -o "$ZIP" "https://github.com/gchq/CyberChef/releases/download/v$CYBERCHEF_VERSION/$CYBERCHEF_ASSET"
fi
echo "$CYBERCHEF_SHA256  $ZIP" | sha256sum -c -
rm -rf "$SITE/cyberchef"
mkdir -p "$SITE/cyberchef"
unzip -q "$ZIP" -d "$SITE/cyberchef"
# GitHub Pages compresses files itself, so the packed copies of other files
# are not needed. A .gz file that is not a copy stays: the language data of
# the text recognition operation is one.
find "$SITE/cyberchef" \( -name '*.br' -o -name '*.gz' \) -print0 | while IFS= read -r -d '' packed; do
  if [ -e "${packed%.*}" ]; then rm "$packed"; fi
done
rm -f "$SITE/cyberchef/index.html.br" "$SITE/cyberchef/index.html.gz"

echo "== 4/5 the list of operations of the same version"
(cd "$WORK" && npm pack --silent "cyberchef@$CYBERCHEF_VERSION" >/dev/null && mkdir chefpkg && tar xzf cyberchef-*.tgz -C chefpkg)
cp "$WORK/chefpkg/package/src/core/config/OperationConfig.json" "$WORK/chefpkg/package/src/core/config/Categories.json" "$SITE/cyberchef/"
cp "$WORK/chefpkg/package/LICENSE" "$SITE/cyberchef/LICENSE-CyberChef.txt"

echo "== 5/5 the worker, taken out of assets/main.js unchanged"
(cd "$ROOT/tools" && npm ci --silent --no-audit --no-fund)
node "$ROOT/tools/extract-worker.mjs" "$SITE/cyberchef" > "$WORK/worker.json"
node "$ROOT/tools/check-build.mjs" "$SITE/cyberchef" "$CYBERCHEF_VERSION" "$CYBERCHEF_ASSET" "$CYBERCHEF_SHA256" "$WORK/worker.json"
du -sh "$SITE"
