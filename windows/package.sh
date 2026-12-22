#!/usr/bin/env bash
# Builds a folder that runs on a 64-bit Windows computer with nothing else installed.
# Usage: windows/package.sh <output folder> [data folder to include]
set -euo pipefail
NODE=v22.24.0
root=$(cd "$(dirname "$0")/.." && pwd); out=$(realpath -m "$1"); data=${2:+$(realpath "$2")}
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
[ -e "$out" ] && { echo "$out already exists." >&2; exit 1; }
cd "$root" && npm run build
mkdir -p "$work/app" "$out/pieces"
cp -r package.json package-lock.json LICENSE server shared dist "$work/app/"
mkdir "$work/app/windows" && cp windows/launch.ts "$work/app/windows/"
cd "$work/app"
npm ci --omit=dev --os=win32 --cpu=x64 --ignore-scripts --silent
find node_modules/better-sqlite3/prebuilds -type f ! -name 'win32-x64.node' -delete
rm -rf node_modules/better-sqlite3/{deps,src} node_modules/@img/sharp-wasm32
curl -fsSo node.exe "https://nodejs.org/dist/$NODE/win-x64/node.exe"
curl -fsS "https://nodejs.org/dist/$NODE/SHASUMS256.txt" | awk '$2 == "win-x64/node.exe" { print $1 "  node.exe" }' | sha256sum -c -
zip -qr9 "$work/app.zip" .
split -b 24000000 -d "$work/app.zip" "$out/pieces/app.zip."
if [ -n "$data" ]; then
  python3 - "$data" "$out/pieces" <<'PY'
import hashlib, json, pathlib, sqlite3, sys
data, out, files = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), []
copy = out / "copy.db"
src, dst = sqlite3.connect(f"file:{data}/openmarks.db?mode=ro", uri=True), sqlite3.connect(copy)
src.backup(dst)
# The owner picks a password on the first run. Nobody else's sessions or password go with the copy.
dst.execute("DELETE FROM sessions"); dst.execute("UPDATE users SET password_hash = ''"); dst.commit(); dst.execute("VACUUM"); dst.execute("PRAGMA journal_mode = DELETE"); dst.close()
for path, to in [(copy, "data/openmarks.db"), *((p, f"data/depth/{p.name}") for p in sorted((data / "depth").glob("*.mbtiles")))]:
    h, pieces, stem = hashlib.sha256(), [], pathlib.Path(to).name
    with open(path, "rb") as f:
        while chunk := f.read(24_000_000):
            h.update(chunk); pieces.append(f"{stem}.{len(pieces):02d}"); (out / pieces[-1]).write_bytes(chunk)
    files.append({"to": to, "pieces": pieces, "sha256": h.hexdigest()})
copy.unlink()
(out / "pieces.json").write_text(json.dumps(files, indent=1))
PY
fi
cp "$root"/windows/*.cmd "$root/windows/README.txt" "$out/"
