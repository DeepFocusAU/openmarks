#!/bin/sh
# Makes the two folders to put on a PHP web host: public (the site's own folder) and openmarks (beside it, where nobody can browse).
# Usage: php/package.sh <output folder>. Run "npm run build" and then "npm run build:iphone" first.
set -eu
out=$1
cd "$(dirname "$0")/.."
[ -f dist/index.html ] && [ -f dist/app/index.html ] || { echo "Run npm run build and then npm run build:iphone first."; exit 1; }
mkdir "$out" "$out/openmarks" "$out/openmarks/places"
cp -R dist "$out/public"
cp php/public/index.php php/public/download.php php/public/.htaccess php/public/.user.ini "$out/public/"
cp -R php/start.php php/cli.php php/src "$out/openmarks/"
cp server/places/au.tsv.gz "$out/openmarks/places/"
echo "Ready in $out"
