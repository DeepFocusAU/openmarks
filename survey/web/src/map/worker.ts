import mlcontour from "maplibre-contour";
import { combine, depthsAt, type Grid, type Survey, TILE, tilesIn } from "../../../../shared/depths.ts";
import { decode, Lru, picture } from "../../../../web/src/heights.ts";
import { answer, type Call } from "../rpc.ts";
import { HEIGHT } from "../data/heights.ts";
import { decodeGrid, decodePoints, type Column, type PointTile } from "../data/tiles.ts";
import { colourAt, paint, patch, ramp, unstep } from "./draw.ts";
import { pointTile, type Dot } from "./mvt.ts";

/** Draws the map's survey layers, away from the page so that it never waits: colours, contour lines, 3D and the points themselves. */
export interface Drawn {
  id: number;
  kind: "depth" | "value" | "image";
  minzoom: number;
  maxzoom: number;
  bounds: [number, number, number, number];
  /** The zoom its points are kept at. */
  points: number | null;
  columns: Column[];
  spacing: number;
  /** From 0, which is hidden, to 1. */
  opacity: number;
  /** Drawn over the others, because its survey is open. */
  top: boolean;
  colours: readonly string[];
  /** The values at the first and last colour. */
  from: number;
  to: number;
}
export interface Scene { sets: Drawn[]; relief: number; light: number; base: { url: string; maxzoom: number; bounds: [number, number, number, number]; id: string } | null }

/** How many decoded tiles are held, of a megabyte each. */
const HELD = ((navigator as { deviceMemory?: number }).deviceMemory ?? 4) < 4 ? 40 : 120;
let scene: Scene = { sets: [], relief: 0.6, light: 315, base: null };
let ramps = new Map<number, Uint8Array>();
const grids = new Lru<Promise<Grid>>(HELD), dots = new Lru<Promise<PointTile | null>>(60);
let merged = new Lru<Promise<Float32Array>>(24), contours: InstanceType<typeof mlcontour.LocalDemManager>;

class Missing extends Error { status = 404; }
async function get(url: string): Promise<Uint8Array | null> {
  const r = await fetch(url).catch(() => { throw new Missing("Can't be reached."); });
  if (r.status === 404 || r.status === 204) return null;
  if (!r.ok) throw new Missing(`Error ${r.status}`);
  const b = new Uint8Array(await r.arrayBuffer());
  return b.length ? b : null;
}
/** Remembers a tile, unless it couldn't be had. */
function held<T>(lru: Lru<Promise<T>>, key: string, make: () => Promise<T>): Promise<T> {
  let hit = lru.get(key);
  if (!hit) {
    lru.set(key, (hit = make()));
    hit.catch(() => lru.delete(key));
  }
  return hit;
}
/** Out of reach, a phone draws what it has. Only when it has nothing does the tile fail, which leaves the coarser one in its place. */
async function had<T>(parts: Promise<T | null>[]): Promise<(T | null)[]> {
  if (!PHONE) return Promise.all(parts);
  const all = await Promise.allSettled(parts), lost = all.find((p) => p.status === "rejected");
  const got = all.map((p) => (p.status === "fulfilled" ? p.value : null));
  if (lost && got.every((g) => g === null)) throw lost.reason;
  return got;
}
const inside = (bounds: Drawn["bounds"], z: number, x: number, y: number) => {
  const r = tilesIn(bounds, z);
  return x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
};
const url = (d: Drawn, layer: string, z: number, x: number, y: number) => `/tiles/survey/${d.id}/${layer}/${z}/${x}/${y}`;
const gridOf = (d: Drawn) => (z: number, x: number, y: number): Promise<Grid> =>
  z < d.minzoom || !inside(d.bounds, z, x, y) ? Promise.resolve(null) : held(grids, `${d.id}/${z}/${x}/${y}`, () => get(url(d, "grid", z, x, y)).then((b) => b && decodeGrid(b)));

/** Pictures go on top, and finer surveys over coarser ones. */
const ORDER = { depth: 0, value: 1, image: 2 };
const visible = () => scene.sets.filter((d) => d.opacity > 0);
const here = (z: number, x: number, y: number) => visible().filter((d) => d.minzoom <= z && d.maxzoom > 0 && inside(d.bounds, z, x, y))
  .sort((a, b) => Number(a.top) - Number(b.top) || ORDER[a.kind] - ORDER[b.kind] || b.spacing - a.spacing);

async function view({ z, x, y }: { z: number; x: number; y: number }, { abort }: Call): Promise<ImageBitmap | null> {
  const list = here(z, x, y), paints = ramps;
  if (!list.length) return null;
  const canvas = new OffscreenCanvas(TILE, TILE), g = canvas.getContext("2d")!, one = new OffscreenCanvas(TILE, TILE), og = one.getContext("2d")!;
  const cell = (40075016.7 / 2 ** z / TILE) * Math.cos(Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** z))));
  let any = false;
  const parts = await had<Float32Array | ImageBitmap>(list.map(async (d) => {
    if (d.kind !== "image") return patch(gridOf(d), d.maxzoom, z, x, y);
    const up = Math.max(0, z - d.maxzoom), b = await get(url(d, "picture", z - up, x >> up, y >> up));
    return b && createImageBitmap(new Blob([b as BlobPart]));
  }));
  if (abort.aborted) return null;
  list.forEach((d, i) => {
    const p = parts[i];
    if (!p) return;
    any = true;
    g.globalAlpha = d.opacity;
    if (p instanceof ImageBitmap) {
      const k = 2 ** Math.max(0, z - d.maxzoom), size = p.width / k;
      g.drawImage(p, (x % k) * size, (y % k) * size, size, size, 0, 0, TILE, TILE);
      p.close();
      return;
    }
    // Values have no height, so their spread of colours stands in for one.
    const span = Math.abs(d.to - d.from) || 1;
    og.putImageData(paint(p, { ramp: paints.get(d.id)!, from: d.from, to: d.to, relief: scene.relief, light: scene.light, cell, height: d.kind === "depth" ? Math.min(6, Math.max(1, cell / 6 + 1)) : (cell * 15) / span }), 0, 0);
    g.drawImage(one, 0, 0);
  });
  return any ? canvas.transferToImageBitmap() : null;
}

/** The chart's own depths, as one more survey under the others. */
const base = (): Survey[] => {
  const b = scene.base;
  return b ? [{
    info: { id: b.id, maxzoom: b.maxzoom, bounds: b.bounds }, minzoom: 0,
    tile: (z, x, y) => held(grids, `base/${z}/${x}/${y}`, () => get(b.url.replace("{z}", `${z}`).replace("{x}", `${x}`).replace("{y}", `${y}`)).then(async (d) => { const h = d && (await decode(d.buffer as ArrayBuffer)); return h && z === b.maxzoom ? unstep(h) : h; })),
  }] : [];
};
const depthSets = () => visible().filter((d) => d.kind === "depth").sort((a, b) => a.spacing - b.spacing);
const surveys = (): Survey[] => depthSets().map((d) => ({ info: { id: `survey-${d.id}`, maxzoom: d.maxzoom, bounds: d.bounds }, minzoom: d.minzoom, tile: gridOf(d) }));
const heights = (z: number, x: number, y: number) => held(merged, `${z}/${x}/${y}`, async () => {
  if (!PHONE) return combine([...surveys(), ...base()], z, x, y);
  let some = false, lost: unknown;
  const out = await combine([...surveys(), ...base()].map((s) => ({ ...s, tile: (...at: [number, number, number]) => s.tile(...at).then((g) => { some ||= !!g; return g; }, (e: unknown) => { lost = e; return null; }) })), z, x, y);
  if (lost && !some) throw lost;
  return out;
});

function reset() {
  merged = new Lru(24);
  contours = new mlcontour.LocalDemManager({
    demUrlPattern: "{z}/{x}/{y}", cacheSize: 24, encoding: "terrarium", maxzoom: 20, sparse: true, timeoutMs: 60_000,
    getTile: async (at) => ({ data: (await heights(...(at.split("/").map(Number) as [number, number, number]))) as unknown as Blob }),
    decodeImage: async (h) => ({ width: TILE, height: TILE, data: (h as unknown as Float32Array).map((v) => (Number.isNaN(v) ? 0 : v)) }),
  });
}
reset();

const pointsOf = (d: Drawn, x: number, y: number) => held(dots, `${d.id}/${x}/${y}`, () => get(url(d, "points", d.points!, x, y)).then((b) => b && decodePoints(b)));
/** The points in a square of the map. Each knows which data set, tile and place in it to look for the rest of its details. */
async function points({ z, x, y }: { z: number; x: number; y: number }): Promise<ArrayBuffer> {
  const out: Dot[] = [], paints = ramps;
  await had(visible().filter((d) => d.points !== null && z >= d.points && inside(d.bounds, z, x, y)).map(async (d) => {
    const up = z - d.points!, k = 2 ** up, tx = Math.floor(x / k), ty = Math.floor(y / k), t = await pointsOf(d, tx, ty), r = paints.get(d.id)!;
    if (!t) return null;
    for (let i = 0; i < t.count; i++) {
      const px = t.x[i]! * k - (x - tx * k), py = t.y[i]! * k - (y - ty * k);
      if (px < 0 || px >= 1 || py < 0 || py >= 1) continue;
      const v = t.v[i]!, c = colourAt(r, v, d.from, d.to);
      out.push({ id: i + 1, x: px, y: py, props: { s: d.id, x: tx, y: ty, i, c: v === v ? `#${[0, 1, 2].map((q) => r[c + q]!.toString(16).padStart(2, "0")).join("")}` : "#6b7a86" } });
    }
    return true;
  }));
  return pointTile("points", out).buffer as ArrayBuffer;
}
export interface PointInfo { set: number; lng: number; lat: number; value: number | null; details: { name: string; value: number | string; kind: Column["kind"] }[] }
async function point({ s, x, y, i }: { s: number; x: number; y: number; i: number }): Promise<PointInfo | null> {
  const d = scene.sets.find((d) => d.id === s), t = d && (await pointsOf(d, x, y));
  if (!t) return null;
  const n = 2 ** d.points!, v = t.v[i]!;
  return {
    set: s, value: v === v ? v : null, lng: ((x + t.x[i]!) / n) * 360 - 180, lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + t.y[i]!)) / n))) * 180) / Math.PI,
    details: d.columns.map((c, k) => ({ name: c.name, kind: c.kind, value: t.columns[k]![i]! })),
  };
}

export interface Shadow { height: number; high: number; set: number }
/**
 * How tall something is from the shadow behind it in a side scan picture. The sonar's own height, the shadow's end and the thing make two triangles of the same shape.
 * The ping that saw it is the one the line points straight back to.
 */
async function shadow({ a, b }: { a: [number, number]; b: [number, number] }): Promise<Shadow | null> {
  const cos = Math.cos((a[1] * Math.PI) / 180) * 111_320, flat = (p: [number, number]): [number, number] => [(p[0] - a[0]) * cos, (p[1] - a[1]) * 110_950], [bx, by] = flat(b), long = Math.hypot(bx, by);
  if (!(long > 0.1 && long < 300)) return null;
  let best: Shadow | null = null, least = Infinity;
  for (const d of visible().filter((d) => d.kind === "image" && d.points !== null)) {
    const k = d.columns.findIndex((c) => c.name === HEIGHT), n = 2 ** d.points!, reach = 300 / cos / 360, at = (p: [number, number]) => [(p[0] / 360 + 0.5) * n, (0.5 - Math.log(Math.tan(Math.PI / 4 + (p[1] * Math.PI) / 360)) / (2 * Math.PI)) * n] as const, [ax, ay] = at(a), r = reach * n;
    if (k < 0) continue;
    for (let y = Math.floor(ay - r); y <= Math.floor(ay + r); y++) for (let x = Math.floor(ax - r); x <= Math.floor(ax + r); x++) {
      const t = inside(d.bounds, d.points!, x, y) ? await pointsOf(d, x, y).catch(() => null) : null;
      if (t) for (let i = 0; i < t.count; i++) {
        const lng = ((x + t.x[i]!) / n) * 360 - 180, lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + t.y[i]!)) / n))) * 180) / Math.PI, [px, py] = flat([lng, lat]), high = (t.columns[k] as Float32Array)[i]!;
        // How far along the line and beside it the ping is. It has to be on the far side of the thing from the shadow.
        const along = (px * bx + py * by) / long, beside = Math.abs(px * by - py * bx) / long, back = -along;
        if (!(back > 0) || !(high > 0) || beside > 2 + back * 0.05) continue;
        const score = beside + back * 0.02;
        if (score < least) (least = score), (best = { set: d.id, high, height: (high * long) / (back + long) });
      }
    }
  }
  return best;
}

answer({
  shadow,
  scene(next: Scene) {
    scene = next;
    ramps = new Map(next.sets.map((d) => [d.id, ramp(d.colours)]));
    reset();
  },
  view,
  dem: async ({ z, x, y }: { z: number; x: number; y: number }) => createImageBitmap(picture(await heights(z, x, y)), { colorSpaceConversion: "none", premultiplyAlpha: "none" }),
  contours: ({ z, x, y, options }: { z: number; x: number; y: number; options: Parameters<typeof contours.fetchContourTile>[3] }, { abort }: Call) => {
    const c = new AbortController();
    abort.addEventListener("abort", () => c.abort());
    return contours.fetchContourTile(z, x, y, options, c);
  },
  points, point,
  /** Null where none of the surveys being shown has a depth. */
  depths: ({ at }: { at: [number, number][] }) => depthsAt(PHONE ? surveys().map((s) => ({ ...s, tile: (z: number, x: number, y: number) => s.tile(z, x, y).catch(() => null) })) : surveys(), at),
  forget() {
    for (const l of [grids, dots]) l.clear();
    reset();
  },
});
