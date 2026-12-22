/** Writes android/app/src/test/resources/depths.bin.gz: a made-up survey, and what the website draws from it. Run with: node test/phone-depths.ts */
import Database from "better-sqlite3";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import sharp from "sharp";
import { Layers, project } from "../server/layers.ts";
import { encodeTerrarium, TILE } from "../server/terrarium.ts";

const dir = mkdtempSync(join(tmpdir(), "depths-"));
const out: Buffer[] = [];
const int = (...v: number[]) => { const b = Buffer.alloc(4 * v.length); v.forEach((n, i) => b.writeInt32BE(n, i * 4)); out.push(b); };
const double = (...v: number[]) => { const b = Buffer.alloc(8 * v.length); v.forEach((n, i) => b.writeDoubleBE(n, i * 8)); out.push(b); };

async function survey(id: string, maxzoom: number, bounds: number[], at: [number, number][], height: (px: number, py: number) => number) {
  const db = new Database(join(dir, `${id}.mbtiles`));
  db.exec("CREATE TABLE metadata (name TEXT, value TEXT); CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB)");
  for (const [k, v] of Object.entries({ name: id, minzoom: maxzoom, maxzoom, bounds: bounds.join() })) db.prepare("INSERT INTO metadata VALUES (?, ?)").run(k, String(v));
  for (const [x, y] of at) {
    const rgb = encodeTerrarium(Float32Array.from({ length: TILE * TILE }, (_, i) => height(x * TILE + (i % TILE), y * TILE + Math.floor(i / TILE))));
    db.prepare("INSERT INTO tiles VALUES (?, ?, ?, ?)").run(maxzoom, x, 2 ** maxzoom - 1 - y, await sharp(rgb, { raw: { width: TILE, height: TILE, channels: 3 } }).webp({ lossless: true }).toBuffer());
    int(id === "fine" ? 1 : 0, maxzoom, x, y);
    out.push(rgb);
  }
  db.close();
}
const [fx, fy] = project(151.3, -33.8, 6).map((v) => Math.floor(v / TILE)) as [number, number], [cx, cy] = project(151.3, -33.8, 3).map((v) => Math.floor(v / TILE)) as [number, number];
int(3);
await survey("fine", 6, [145, -40, 155, -28], [[fx, fy], [fx + 1, fy]], (x, y) => ((x >> 5) + (y >> 6)) % 7 === 0 ? NaN : -40 - 30 * Math.sin(x / 9) * Math.cos(y / 13) - (x % 512) / 10);
await survey("coarse", 3, [90, -60, 172, -8], [[cx, cy]], (x, y) => (x % 97 < 6 ? NaN : -1500 + 1400 * Math.sin(x / 40) + y / 9));
const layers = new Layers(dir);
const grids: [number, number, number][] = [[6, fx, fy], [8, fx * 4 + 3, fy * 4 + 1], [7, fx * 2 + 3, fy * 2]];
int(grids.length);
for (const g of grids) {
  int(...g);
  out.push(await sharp(await layers.depthTile(...g)).removeAlpha().raw().toBuffer());
}
const spots = Array.from({ length: 400 }, (_, i): [number, number] => [146 + ((i * 37) % 400) / 45, -39 + ((i * 53) % 400) / 40]);
int(spots.length);
(await layers.sample(spots)).forEach((s, i) => double(...spots[i]!, s.elevation ?? NaN));
layers.close();
const to = join(import.meta.dirname, "../android/app/src/test/resources");
mkdirSync(to, { recursive: true });
writeFileSync(join(to, "depths.bin.gz"), gzipSync(Buffer.concat(out), { level: 9 }));
