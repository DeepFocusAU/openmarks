#!/bin/sh
# Makes the two folders to put on a PHP web host: public (the site's own folder) and opensurvey (beside it, where nobody can browse).
# Usage: survey/package.sh <output folder>. Run "npm run build:survey" first.
set -eu
out=$1
cd "$(dirname "$0")/.."
[ -f survey/dist/index.html ] || { echo "Run npm run build:survey first."; exit 1; }
mkdir -p "$out/opensurvey/openmarks/places"
cp -R survey/dist "$out/public"
cp survey/server/public/index.php survey/server/public/.htaccess survey/server/public/.user.ini "$out/public/"
cp -R survey/server/start.php survey/server/cli.php survey/server/src "$out/opensurvey/"
cp -R php/start.php php/src "$out/opensurvey/openmarks/"
cp server/places/au.tsv.gz "$out/opensurvey/openmarks/places/"
echo "Ready in $out"
