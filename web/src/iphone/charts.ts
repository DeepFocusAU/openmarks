import mlcontour from "maplibre-contour";
import { combine, decodeTerrarium, depthsAt, type Grid, heightToColour, type Survey, TILE, tilesIn } from "../../../shared/depths.ts";
import type { ChartLayer } from "../../../shared/types.ts";
import { get, keys, oldest, put, remove, transact } from "./db.ts";
import { ask, askTile, away } from "./site.ts";

export const LAND = "land";
export const LAND_HOST = "https://tiles.openfreemap.org";
const LAND_TILE = /\/planet\/[^/]+\/(\d+)\/(\d+)\/(\d+)\.pbf$/;
/** How much of what was only looked at is kept. Downloaded areas have no limit. */
const SEEN_BYTES = 200e6;
export const tileKey = (src: string, z: number, x: number, y: number) => `${src}/${z}/${x}/${y}`;

/** What the map treats as "nothing there", rather than as a fault. */
export class Missing extends Error { status = 404; }
const missing = () => new Missing("Not on this phone.");

class Lru<V> {
  private map = new Map<string, V>();
  private max: number;
  constructor(max: number) { this.max = max; }
  get(k: string) {
    const v = this.map.get(k);
    if (v !== undefined) {
      this.map.delete(k);
      this.map.set(k, v);
    }
    return v;
  }
  set(k: string, v: V) {
    this.map.set(k, v);
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
  }
  delete(k: string) { this.map.delete(k); }
}

/** Some privacy settings make a browser alter the pixels it reads back, which here would be wrong depths. */
let altered: boolean | undefined;
function canvasAlters() {
  if (altered !== undefined) return altered;
  const g = new OffscreenCanvas(8, 8).getContext("2d", { willReadFrequently: true })!;
  for (let i = 0; i < 64; i++) {
    g.fillStyle = `rgb(${i * 4},${i * 4 + 1},${i * 4 + 2})`;
    g.fillRect(i % 8, i >> 3, 1, 1);
  }
  const { data } = g.getImageData(0, 0, 8, 8);
  return (altered = Array.from({ length: 64 }, (_, i) => i).some((i) => [0, 1, 2].some((c) => data[i * 4 + c] !== i * 4 + c)));
}
export async function decode(webp: ArrayBuffer): Promise<Float32Array> {
  const bitmap = await createImageBitmap(new Blob([webp]), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  try {
    if (bitmap.width !== TILE || bitmap.height !== TILE) throw new Error("A chart tile has the wrong size.");
    if (!canvasAlters()) {
      const g = new OffscreenCanvas(TILE, TILE).getContext("2d", { willReadFrequently: true })!;
      g.drawImage(bitmap, 0, 0);
      return decodeTerrarium(g.getImageData(0, 0, TILE, TILE).data, 4);
    }
    const frame = new VideoFrame(bitmap, { timestamp: 0 });
    try {
      if (!/^(RGB|BGR)[AX]$/.test(frame.format ?? "")) throw new Error("This phone's privacy settings stop depths from being read.");
      const out = new Uint8Array(frame.allocationSize()), [plane] = await frame.copyTo(out), swap = frame.format!.startsWith("BGR");
      const rgb = new Uint8Array(TILE * TILE * 3);
      for (let i = 0; i < TILE * TILE; i++) {
        const p = plane!.offset + Math.floor(i / TILE) * plane!.stride + (i % TILE) * 4;
        rgb[i * 3] = out[p + (swap ? 2 : 0)]!;
        rgb[i * 3 + 1] = out[p + 1]!;
        rgb[i * 3 + 2] = out[p + (swap ? 0 : 2)]!;
      }
      return decodeTerrarium(rgb, 3);
    } finally {
      frame.close();
    }
  } finally {
    bitmap.close();
  }
}

/** Heights as a picture the map can read. Unknown cells become sea level, which the chart draws as see-through. */
export function picture(heights: Float32Array): ImageData {
  const out = new ImageData(TILE, TILE), { data } = out;
  for (let i = 0, p = 0; i < heights.length; i++, p += 4) {
    const v = heights[i]!, n = heightToColour(Number.isNaN(v) ? 0 : v);
    data[p] = n >> 16;
    data[p + 1] = (n >> 8) & 255;
    data[p + 2] = n & 255;
    data[p + 3] = 255;
  }
  return out;
}

/** A tile that was looked at is kept, and makes way when there are many. */
let seen: Promise<{ bytes: number; count: number }> | undefined, trimming: Promise<void> = Promise.resolve();
async function keepSeen(key: string, data: ArrayBuffer) {
  const now = await (seen ??= get<{ bytes: number; count: number }>("kv", "seen").then((s) => s ?? { bytes: 0, count: 0 }));
  now.bytes += data.byteLength;
  now.count++;
  await transact(["seen", "kv"], "readwrite", (s) => { s("seen").put({ data, at: Date.now() }, key); s("kv").put({ ...now }, "seen"); });
  if (now.bytes < SEEN_BYTES) return;
  const third = Math.ceil(now.count / 3);
  now.bytes *= 2 / 3;
  now.count -= third;
  trimming = trimming.then(async () => remove("seen", await oldest(third))).then(() => {});
  await trimming;
}
export const forgetSeen = () => { seen = undefined; };

/** Null if it isn't on the phone. An empty one means the survey has nothing there. */
export async function stored(key: string): Promise<ArrayBuffer | null> {
  return (await get<ArrayBuffer>("tiles", key)) ?? (await get<{ data: ArrayBuffer }>("seen", key))?.data ?? null;
}

let layers: ChartLayer[] = [];
const inside = (l: ChartLayer, z: number, x: number, y: number) => {
  const r = tilesIn(l.bounds, z);
  return z <= l.maxzoom && x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
};
async function raw(l: ChartLayer, z: number, x: number, y: number): Promise<ArrayBuffer | "empty"> {
  if (!inside(l, z, x, y)) return "empty";
  const key = tileKey(l.id, z, x, y);
  let data = await stored(key);
  if (!data) {
    if (away()) throw missing();
    const r = await askTile(`/api/sync/tile/${encodeURIComponent(l.id)}/${z}/${x}/${y}`);
    if (r.status !== 200 && r.status !== 204) throw missing();
    data = r.body;
    // A full phone can still show the chart.
    await keepSeen(key, data).catch(() => {});
  }
  return data.byteLength ? data : "empty";
}

let decoded = new Lru<Promise<Grid>>(24), drawn = new Lru<Promise<Float32Array>>(24), contours: InstanceType<typeof mlcontour.LocalDemManager>;
/** After new tiles have arrived, what was drawn without them is out of date. */
export function forget() {
  decoded = new Lru(24);
  drawn = new Lru(24);
  contours = new mlcontour.LocalDemManager({
    demUrlPattern: "{z}/{x}/{y}", cacheSize: 24, encoding: "terrarium", maxzoom: topZoom(), sparse: true, timeoutMs: 60_000,
    // Contours are drawn from the heights themselves, so nothing is packed into a picture on the way.
    getTile: async (at) => ({ data: (await heights(...(at.split("/").map(Number) as [number, number, number]))) as unknown as Blob }),
    decodeImage: async (h) => ({ width: TILE, height: TILE, data: (h as unknown as Float32Array).map((v) => (Number.isNaN(v) ? 0 : v)) }),
  });
}
const topZoom = () => Math.max(15, ...layers.filter((l) => l.kind === "depth").map((l) => l.maxzoom));
forget();

export async function setLayers(next: ChartLayer[]) {
  layers = next;
  forget();
  const ids = next.map((l) => l.id).sort(), before = await get<string[]>("kv", "layers");
  if (before?.join("\n") === ids.join("\n")) return;
  // Tiles of surveys that were removed from the website go.
  if (before) for (const store of ["tiles", "seen"] as const)
    await remove(store, (await keys(store)).filter((k) => { const src = String(k).split("/")[0]!; return src !== LAND && !ids.includes(src); }));
  await put("kv", "layers", ids);
}

/** The surveys as they are on this phone, for one question. `lacking` is set if some of the answer couldn't be had. */
function surveys(): { list: Survey[]; lacking: () => boolean } {
  let lacks = false;
  const now = decoded;
  const list = layers.filter((l) => l.kind === "depth").map((l): Survey => ({
    info: l, minzoom: 0,
    tile(z, x, y) {
      const key = tileKey(l.id, z, x, y);
      let hit = now.get(key);
      if (!hit) {
        hit = raw(l, z, x, y).then((d) => (d === "empty" ? null : decode(d)));
        now.set(key, hit);
        hit.catch(() => now.delete(key));
      }
      return hit.catch((e: unknown) => {
        if (!(e instanceof Missing)) throw e;
        lacks = true;
        return null;
      });
    },
  }));
  return { list, lacking: () => lacks };
}

/** The chart asks for each tile several times, for colours, relief, contours and 3D. It's worked out once. */
export function heights(z: number, x: number, y: number): Promise<Float32Array> {
  const key = `${z}/${x}/${y}`, now = drawn;
  let hit = now.get(key);
  if (!hit) {
    const { list, lacking } = surveys();
    hit = combine(list, z, x, y).then((h) => {
      if (!lacking()) return h;
      now.delete(key);
      if (h.every(Number.isNaN)) throw missing();
      return h;
    });
    now.set(key, hit);
    hit.catch(() => now.delete(key));
  }
  return hit;
}
export const depths = (points: [number, number][]) => depthsAt(surveys().list, points);
export const contourTile = (z: number, x: number, y: number, options: Parameters<typeof contours.fetchContourTile>[3]) => contours.fetchContourTile(z, x, y, options, new AbortController());

/** A see-through picture of one pixel. */
const CLEAR = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0)).buffer;
export async function imageTile(id: string, z: number, x: number, y: number): Promise<ArrayBuffer> {
  const l = layers.find((l) => l.id === id);
  if (!l) throw missing();
  const d = await raw(l, z, x, y);
  return d === "empty" ? CLEAR.slice(0) : d;
}

export async function fetchLand(url: string): Promise<ArrayBuffer | null> {
  const r = await fetch(url, { signal: AbortSignal.timeout(30_000), credentials: "omit" }).catch(() => null);
  if (r?.ok) return r.arrayBuffer().catch(() => null);
  // Open sea has no tile.
  return r && [204, 404].includes(r.status) && LAND_TILE.test(url) ? new ArrayBuffer(0) : null;
}
/** The land map, from OpenFreeMap. Its tiles are kept by place alone, because their address changes with every release. */
export async function land(url: string): Promise<ArrayBuffer> {
  if (!url.startsWith(`${LAND_HOST}/`)) throw missing();
  const at = LAND_TILE.exec(url);
  if (at) {
    const key = tileKey(LAND, Number(at[1]), Number(at[2]), Number(at[3])), here = await stored(key);
    if (here) return here;
    const data = navigator.onLine ? await fetchLand(url) : null;
    if (!data) throw missing();
    await keepSeen(key, data).catch(() => {});
    return data;
  }
  const page = await get<{ data: ArrayBuffer; at: number }>("pages", url);
  // Only the style and the tile list change under the same address.
  const lasting = !url.includes("/styles/") && !url.endsWith("/planet");
  if (page && (lasting || !navigator.onLine || Date.now() - page.at < 86400_000)) return page.data;
  const fresh = await fetchLand(url);
  if (fresh) await put("pages", url, { data: fresh, at: Date.now() }).catch(() => {});
  if (!fresh && !page) throw missing();
  return fresh ?? page!.data;
}
export const sizes = async (bounds: string) => {
  const r = await ask("GET", `/api/sync/size?bounds=${bounds}`);
  return r.status === 200 ? (JSON.parse(new TextDecoder().decode(r.body)) as { layers: { id: string; tiles: number; bytes: number }[] }).layers : null;
};
