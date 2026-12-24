import mlcontour from "maplibre-contour";
import { zipSync, type Zippable } from "fflate";
import { tilesIn } from "../../../../shared/depths.ts";
import { paint, ramp, SIDE } from "../map/draw.ts";
import { EARTH } from "./project.ts";
import { lngLat, type Kept, type Stored } from "./stored.ts";
import { simplify } from "./surface.ts";
import { TILE } from "./tiles.ts";

/** Survey layers as files for other software: Google Earth, and anything that reads GeoTIFF. */
export interface Out {
  name: string;
  about: string;
  kind: "depth" | "value" | "image";
  unit: string;
  colours: readonly string[];
  from: number;
  to: number;
  /** Between contour lines, or 0 for none. */
  every: number;
  /** Rings around the survey. */
  outline: [number, number][][];
}
type Line = [number, number][];
/** Squares across the picture, at most, each way or so. */
const MOST = 64;
const esc = (s: string) => s.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD]/g, "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
/** The finest zoom that takes no more than so many tiles. */
function zoomFor(k: Kept, most: number) {
  let z = k.maxzoom;
  while (z > k.minzoom && tilesIn(k.bounds, z).count > most) z--;
  return z;
}

/** Lines of equal height, by height. Those that go around come back to where they began. */
export async function contourLines(s: Stored, every: number): Promise<Map<number, Line[]>> {
  const z = zoomFor(s.of, 9), side = TILE * 2 ** z, [w, n, e, b] = s.box, left = Math.floor(w * side) - 1, top = Math.floor(n * side) - 1, width = Math.ceil(e * side) - left + 1, height = Math.ceil(b * side) - top + 1;
  let v: Float32Array = await s.window(z, left, top, width, height), soft: Float32Array = new Float32Array(v.length);
  const out = new Map<number, Line[]>();
  // Averaged with the samples around it, as single readings would make every line a scribble.
  for (let go = 0; go < 3; go++, [v, soft] = [soft, v]) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    soft[y * width + x] = NaN;
    if (v[y * width + x] !== v[y * width + x]) continue;
    let sum = 0, all = 0;
    for (let j = Math.max(0, y - 1); j <= Math.min(height - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(width - 1, x + 1); i++) {
      const q = v[j * width + i]!, k = (j === y ? 2 : 1) * (i === x ? 2 : 1);
      if (q === q) (sum += q * k), (all += k);
    }
    soft[y * width + x] = sum / all;
  }
  const FINE = 16, tile = new mlcontour.HeightTile(width, height, (x, y) => v[y * width + x]! / every);
  for (const [level, lines] of Object.entries(mlcontour.generateIsolines(1, tile, (width - 1) * FINE, 0))) {
    const kept: Line[] = [];
    for (const l of lines) {
      const p: Line = [];
      let long = 0;
      for (let i = 0; i < l.length; i += 2) {
        p.push([l[i]!, l[i + 1]!]);
        if (i) long += Math.hypot(l[i]! - l[i - 2]!, l[i + 1]! - l[i - 1]!);
      }
      // Specks that go around a sample or two say nothing.
      if (long < 10 * FINE) continue;
      const a = p[0]!, z1 = p.at(-1)!, ring = Math.hypot(a[0] - z1[0], a[1] - z1[1]) < 2, thin = ring ? simplify(p.slice(0, -1), 4) : [...simplify(p, 4), z1];
      kept.push([...thin, ...(ring ? [thin[0]!] : [])].map(([x, y]) => lngLat(z, left + x / FINE + 0.5, top + y / FINE + 0.5)));
    }
    if (kept.length) out.set(Number((Number(level) * every).toPrecision(6)), kept);
  }
  return new Map([...out].sort((a, b) => b[0] - a[0]));
}

/** Several tiles in one picture, and where it goes. */
interface Piece { png: Uint8Array; west: number; north: number; east: number; south: number }
async function pieces(z: number, squares: [number, number][], draw: (x: number, y: number) => Promise<ImageData | ImageBitmap | null>, tell: (f: number) => void, stopped: () => boolean): Promise<Piece[]> {
  const groups = new Map<string, [number, number][]>(), out: Piece[] = [], wide = 2;
  for (const [x, y] of squares) {
    const key = `${Math.floor(x / wide)}/${Math.floor(y / wide)}`, g = groups.get(key);
    if (g) g.push([x, y]);
    else groups.set(key, [[x, y]]);
  }
  let done = 0;
  for (const [key, list] of groups) {
    const [gx, gy] = key.split("/").map((v) => Number(v) * wide) as [number, number], c = new OffscreenCanvas(TILE * wide, TILE * wide), g = c.getContext("2d")!;
    let any = false;
    for (const [x, y] of list) {
      if (stopped()) throw new Error("Stopped.");
      const p = await draw(x, y);
      if (p) {
        any = true;
        if (p instanceof ImageData) g.putImageData(p, (x - gx) * TILE, (y - gy) * TILE);
        else g.drawImage(p, (x - gx) * TILE, (y - gy) * TILE, TILE, TILE);
      }
      tell(++done / squares.length);
    }
    if (!any) continue;
    const [west, north] = lngLat(z, gx * TILE, gy * TILE), [east, south] = lngLat(z, (gx + wide) * TILE, (gy + wide) * TILE);
    out.push({ png: new Uint8Array(await (await c.convertToBlob({ type: "image/png" })).arrayBuffer()), west, north, east, south });
  }
  return out;
}

const hex = (c: string, alpha: string) => `${alpha}${c.slice(5, 7)}${c.slice(3, 5)}${c.slice(1, 3)}`, deg = (v: number) => v.toFixed(8);
export function kml(o: Out, lines: Map<number, Line[]>, pictures: Omit<Piece, "png">[]): string {
  const said = (v: number) => (o.kind === "depth" ? `${+(-v).toFixed(2)} m` : `${v}${o.unit && ` ${o.unit}`}`), run = (l: Line, up = 0) => l.map((p) => `${p[0].toFixed(7)},${p[1].toFixed(7)},${up}`).join(" ");
  const levels = [...lines].map(([v, list]) => `<Placemark><name>${esc(said(v))}</name><styleUrl>#${Math.round(v / o.every) % 5 ? "thin" : "thick"}</styleUrl><MultiGeometry>${list.map((l) => `<LineString><tessellate>1</tessellate><coordinates>${run(l)}</coordinates></LineString>`).join("")}</MultiGeometry></Placemark>`);
  const line = (id: string, colour: string, w: number) => `<Style id="${id}"><LineStyle><color>${colour}</color><width>${w}</width></LineStyle><PolyStyle><fill>0</fill></PolyStyle></Style>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${esc(o.name)}</name><description>${esc(o.about)}</description>
${line("thin", hex("#0d2f4b", "b0"), 1)}${line("thick", hex("#0d2f4b", "ff"), 2)}${line("edge", hex("#ff2e7e", "ff"), 2)}
${pictures.length ? `<Folder><name>Picture</name>\n${pictures.map((p, i) => `<GroundOverlay><name>Part ${i + 1}</name><Icon><href>files/${i + 1}.png</href></Icon><LatLonBox><north>${deg(p.north)}</north><south>${deg(p.south)}</south><east>${deg(p.east)}</east><west>${deg(p.west)}</west></LatLonBox></GroundOverlay>`).join("\n")}\n</Folder>` : ""}
${levels.length ? `<Folder><name>Lines every ${esc(o.kind === "depth" ? `${o.every} m` : `${o.every} ${o.unit}`.trim())}</name>\n${levels.join("\n")}\n</Folder>` : ""}
${o.outline.length ? `<Placemark><name>Edge of the survey</name><styleUrl>#edge</styleUrl><MultiGeometry>${o.outline.map((r) => `<LineString><tessellate>1</tessellate><coordinates>${run([...r, r[0]!])}</coordinates></LineString>`).join("")}</MultiGeometry></Placemark>` : ""}
</Document></kml>
`;
}
/** Everything drawn for a layer, as one file for Google Earth. */
export async function earth(s: Stored, o: Out, picture: (z: number, x: number, y: number) => Promise<ImageBitmap | null>, tell: (f: number) => void, stopped: () => boolean): Promise<Uint8Array> {
  const z = zoomFor(s.of, MOST), r = tilesIn(s.of.bounds, z), colours = ramp(o.colours), cell = s.cell(z), span = Math.abs(o.to - o.from) || 1;
  const squares = o.kind === "image" ? Array.from({ length: r.count }, (_, i): [number, number] => [r.x0 + (i % (r.x1 - r.x0 + 1)), r.y0 + Math.floor(i / (r.x1 - r.x0 + 1))]) : await s.tiles(z);
  const parts = await pieces(z, squares, async (x, y) => o.kind === "image" ? picture(z, x, y)
    : paint(await s.window(z, x * TILE - 1, y * TILE - 1, SIDE, SIDE), { ramp: colours, from: o.from, to: o.to, relief: 0.6, light: 315, cell, height: o.kind === "depth" ? Math.min(6, Math.max(1, cell / 6 + 1)) : (cell * 15) / span }), (f) => tell(f * 0.9), stopped);
  const lines = o.every > 0 && o.kind !== "image" ? await contourLines(s, o.every) : new Map<number, Line[]>();
  const files: Zippable = { "doc.kml": [new TextEncoder().encode(kml(o, lines, parts)), { level: 6 }] };
  parts.forEach((p, i) => { files[`files/${i + 1}.png`] = [p.png, { level: 0 }]; });
  return zipSync(files);
}

const deflate = async (b: Uint8Array) => new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
const GAP = -9999, ROWS = 64;
/** The surface itself, as a grid of numbers in Web Mercator that surveying and mapping software can open. Depths are heights below zero. */
export async function geotiff(s: Stored, tell: (f: number) => void, stopped: () => boolean): Promise<Uint8Array> {
  const z = zoomFor(s.of, 100), side = TILE * 2 ** z, [w, n, e, b] = s.box, left = Math.floor(w * side), top = Math.floor(n * side), width = Math.max(1, Math.ceil(e * side) - left), height = Math.max(1, Math.ceil(b * side) - top), strips: Uint8Array[] = [];
  for (let y = 0; y < height; y += ROWS) {
    if (stopped()) throw new Error("Stopped.");
    const v = await s.window(z, left, top + y, width, Math.min(ROWS, height - y));
    for (let i = 0; i < v.length; i++) if (v[i] !== v[i]) v[i] = GAP;
    strips.push(await deflate(new Uint8Array(v.buffer)));
    tell(y / height);
  }
  const cell = EARTH / side, text = (t: string) => new TextEncoder().encode(`${t}\0`), doubles = (...v: number[]) => new Uint8Array(Float64Array.from(v).buffer), longs = (v: number[]) => new Uint8Array(Uint32Array.from(v).buffer), shorts = (...v: number[]) => new Uint8Array(Uint16Array.from(v).buffer);
  const TAGS = 16, data = 8 + 2 + TAGS * 12 + 4;
  let at = data;
  const put = (b: Uint8Array) => { const from = at; at += b.length + (b.length & 1); return from; };
  const places = strips.map(put), extra: [number, Uint8Array][] = [];
  const S = 3, L = 4, D = 12, A = 2, SIZE = { [S]: 2, [L]: 4, [D]: 8, [A]: 1 } as Record<number, number>;
  // In order of their numbers, as the format asks.
  const entries: [tag: number, type: number, value: Uint8Array][] = [
    [256, L, longs([width])], [257, L, longs([height])], [258, S, shorts(32)], [259, S, shorts(8)], [262, S, shorts(1)], [273, L, longs(places)], [277, S, shorts(1)], [278, L, longs([ROWS])], [279, L, longs(strips.map((p) => p.length))], [284, S, shorts(1)], [339, S, shorts(3)],
    [33550, D, doubles(cell, cell, 0)], [33922, D, doubles(0, 0, 0, left * cell - EARTH / 2, EARTH / 2 - top * cell, 0)],
    // A projected system, cells covering an area, and the system's own number.
    [34735, S, shorts(1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, 3857)], [34737, A, text("WGS 84 / Pseudo-Mercator|")], [42113, A, text(`${GAP}`)],
  ];
  const head = new Uint8Array(data), h = new DataView(head.buffer);
  head.set([0x49, 0x49, 42, 0]);
  h.setUint32(4, 8, true);
  h.setUint16(8, entries.length, true);
  entries.forEach(([tag, type, value], i) => {
    const p = 10 + i * 12;
    h.setUint16(p, tag, true);
    h.setUint16(p + 2, type, true);
    h.setUint32(p + 4, value.length / SIZE[type]!, true);
    if (value.length <= 4) head.set(value, p + 8);
    else {
      const from = put(value);
      extra.push([from, value]);
      h.setUint32(p + 8, from, true);
    }
  });
  const out = new Uint8Array(at);
  out.set(head);
  strips.forEach((p, i) => out.set(p, places[i]!));
  for (const [from, value] of extra) out.set(value, from);
  return out;
}
