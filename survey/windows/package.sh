#!/usr/bin/env bash
# Builds a folder that runs OpenSurvey on a 64-bit Windows computer. Usage: survey/windows/package.sh <output folder>
set -euo pipefail
VERSION=v1.14.2 SUM=41c624cd52fa164fd503d5dc021b0abe2e013d0669f983bdade2702633ef8123
root=$(cd "$(dirname "$0")/../.." && pwd); out=$(realpath -m "$1")
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
[ -e "$out" ] && { echo "$out already exists." >&2; exit 1; }
cd "$root" && npm run build:survey
survey/package.sh "$work/app"
mkdir -p "$work/app/windows" "$work/app/php/ext" "$work/php" "$out/pieces"
cp survey/windows/{Caddyfile,launch.php} "$work/app/windows/"
# FrankenPHP is a web server with PHP in it, both open source.
zip=${FRANKENPHP_ZIP:-$work/php.zip}
[ -f "$zip" ] || curl -fsSLo "$zip" "https://github.com/php/frankenphp/releases/download/$VERSION/frankenphp-windows-x86_64.zip"
echo "$SUM  $zip" | sha256sum -c -
unzip -q "$zip" -d "$work/php"
cp "$work"/php/{frankenphp,php}.exe "$work"/php/*.dll "$work/php/license.txt" "$work/app/php/"
rm "$work"/app/php/{php8apache2_4,php8phpdbg}.dll
cp survey/windows/php.ini "$work/app/php/"
for e in $(sed -n 's/^extension = //p' survey/windows/php.ini); do cp "$work/php/ext/php_$e.dll" "$work/app/php/ext/"; done
(cd "$work/app" && zip -qr9 "$work/app.zip" .)
split -b 24000000 -d "$work/app.zip" "$out/pieces/app.zip."
cp survey/windows/*.cmd survey/windows/README.txt "$out/"
