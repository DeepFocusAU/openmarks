import { tilesIn } from "../../../shared/depths.ts";
import type { ChartLayer } from "../../../shared/types.ts";
import type { Area, AreaSize } from "../phone/maps.ts";
import { fetchLand, forget, LAND, LAND_HOST, land, sizes, tileKey } from "./charts.ts";
import { all, get, keys, transact } from "./db.ts";
import { ask, jsonOf } from "./site.ts";

/** Copies areas of the chart onto the phone, one at a time. What has arrived is kept, so a stopped download carries on from there. */
interface Saved extends Omit<Area, "stale"> {
  /** The layers already copied. */
  layers: string[];
  /** How far into the next layer the download got. */
  reached: { id: string; after: string; bytes: number } | null;
}
const MAX_LAND_TILES = 6000, LAND_TILE_BYTES = 40_000;

let areas: Saved[] = [], current: number | null = null, working = false, layerIds: string[] = [];
let tell: (list: Area[]) => void = () => {};
export const onAreas = (fn: typeof tell) => void (tell = fn);
export const list = (): Area[] => areas.map(({ layers, reached: _, ...a }) => ({ ...a, stale: a.state === "done" && layerIds.some((id) => !layers.includes(id)) }));

export async function load() {
  // Any that were running when the app was closed carry on.
  areas = (await all<Saved>("areas")).map((a) => (a.state === "downloading" ? { ...a, state: "waiting" } : a));
}
export function setLayerIds(ids: string[]) {
  layerIds = ids;
  tell(list());
}
const find = (id: number) => areas.find((a) => a.id === id);
async function change(id: number, set: Partial<Saved>) {
  const a = find(id);
  if (!a) return;
  Object.assign(a, set);
  await transact(["areas"], "readwrite", (s) => void s("areas").put({ ...a }));
}

function landZoom(bounds: ChartLayer["bounds"]) {
  let total = 0;
  for (let z = 0; z <= 14; z++) if ((total += tilesIn(bounds, z).count) > MAX_LAND_TILES) return z - 1;
  return 14;
}
const landTiles = (bounds: ChartLayer["bounds"], zoom: number) => Array.from({ length: zoom + 1 }, (_, z) => tilesIn(bounds, z).count).reduce((a, b) => a + b, 0);

export async function size(bounds: ChartLayer["bounds"]): Promise<AreaSize> {
  const layers = await sizes(bounds.join());
  if (!layers) throw new Error("Downloading needs a connection to your OpenMarks website.");
  const zoom = landZoom(bounds);
  return { depthBytes: layers.reduce((n, l) => n + l.bytes, 0), landBytes: landTiles(bounds, zoom) * LAND_TILE_BYTES, landZoom: zoom };
}
export async function add(name: string, bounds: ChartLayer["bounds"]) {
  const { depthBytes, landBytes } = await size(bounds), room = await navigator.storage?.estimate?.().catch(() => null);
  if (room?.quota && depthBytes + landBytes > room.quota - (room.usage ?? 0)) throw new Error("There isn't enough free space on this phone for that area. Zoom in and choose a smaller one.");
  const a: Omit<Saved, "id"> = { name, bounds, state: "waiting", progress: 0, bytes: 0, landZoom: landZoom(bounds), error: null, layers: [], reached: null };
  const id = (await transact<IDBValidKey>(["areas"], "readwrite", (s) => s("areas").add(a))) as number;
  areas.push({ ...a, id });
  start();
}
export async function resume(id: number) {
  await change(id, { state: "waiting", error: null });
  start();
}
export async function stop(id: number) {
  await change(id, { state: "stopped", error: null });
  tell(list());
}
export async function removeArea(id: number) {
  const gone = find(id);
  if (!gone) return;
  areas = areas.filter((a) => a !== gone);
  await transact(["areas"], "readwrite", (s) => void s("areas").delete(id));
  tell(list());
  // One being copied right now is cleaned up by the copying itself, so that it can't put tiles back afterwards.
  if (current !== id) await clean();
}
/** Removes the tiles that no area needs any more. */
async function clean() {
  const cache = new Map<number, ReturnType<typeof tilesIn>[]>();
  const wanted = (key: IDBValidKey) => {
    const [z, x, y] = String(key).split("/").slice(-3).map(Number) as [number, number, number];
    let ranges = cache.get(z);
    if (!ranges) cache.set(z, (ranges = areas.map((a) => tilesIn(a.bounds, z))));
    return ranges.some((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1);
  };
  const old = (await keys("tiles")).filter((k) => !wanted(k));
  for (let i = 0; i < old.length; i += 2000) await transact(["tiles"], "readwrite", (s) => { for (const k of old.slice(i, i + 2000)) s("tiles").delete(k); });
  forget();
}
/** Stops everything, for signing out. */
export async function clearAreas() {
  areas = [];
  while (working) await new Promise((r) => setTimeout(r, 50));
}
/** The website is back in reach, so downloads that lost it can carry on. */
export async function nudge() {
  for (const a of areas) if (a.state === "stopped" && a.error) await change(a.id, { state: "waiting", error: null });
  start();
}

function start() {
  tell(list());
  if (working || !areas.some((a) => a.state === "waiting")) return;
  working = true;
  void (async () => {
    try {
      for (let a; (a = areas.find((a) => a.state === "waiting")); ) await run(a);
    } finally {
      working = false;
    }
    tell(list());
  })();
}

class Stopped extends Error {}
class Lost extends Error {}
async function run(a: Saved) {
  current = a.id;
  await change(a.id, { state: "downloading", error: null });
  for (let tries = 1; ; tries++) {
    try {
      await copy(a);
      await change(a.id, { state: "done", progress: 1 });
      break;
    } catch (e) {
      if (e instanceof Stopped) break;
      if (e instanceof Lost && tries < 4) {
        await new Promise((r) => setTimeout(r, 3000 * tries));
        if (find(a.id)?.state === "downloading") continue;
        break;
      }
      if (!(e instanceof Lost)) console.warn("Download stopped", e);
      await change(a.id, { state: "stopped", error: e instanceof Lost ? "The connection was lost. It will carry on when your OpenMarks website is in reach." : "There may not be enough space on this phone." }).catch(() => {});
      break;
    }
  }
  current = null;
  if (!find(a.id)) await clean();
  forget();
  tell(list());
}

async function copy(a: Saved) {
  const bounds = a.bounds.join(), layers = await sizes(bounds);
  if (!layers) throw new Lost("size");
  const total = Math.max(1, layers.reduce((n, l) => n + l.bytes, 0) + landTiles(a.bounds, a.landZoom) * LAND_TILE_BYTES);
  if (a.reached && (a.layers.includes(a.reached.id) || !layers.some((l) => l.id === a.reached!.id))) a.reached = null;
  // Progress counts the land map by its usual size, and `bytes` is what really arrived.
  let gone = layers.filter((l) => a.layers.includes(l.id)).reduce((n, l) => n + l.bytes, 0) + (a.reached?.bytes ?? 0), bytes = gone, told = 0;
  const report = async () => {
    if (find(a.id)?.state !== "downloading") throw new Stopped();
    if (Date.now() - told < 700) return;
    told = Date.now();
    await change(a.id, { progress: Math.min(0.99, gone / total), bytes });
    tell(list());
  };
  for (const { id } of layers) {
    if (a.layers.includes(id)) continue;
    for (let more = true; more; ) {
      await report();
      const r = await ask("GET", `/api/sync/pack/${encodeURIComponent(id)}?bounds=${bounds}${a.reached ? `&after=${a.reached.after}` : ""}`, { wait: 120_000 });
      if (r.status === 404) break; // removed from the website a moment ago
      if (r.status !== 200) throw new Lost(`pack ${r.status}`);
      const length = new DataView(r.body).getUint32(0);
      const head = JSON.parse(new TextDecoder().decode(new Uint8Array(r.body, 4, length))) as { more: boolean; tiles: [number, number, number, number][] };
      let at = 4 + length;
      const here = a.reached;
      let last = here?.after, got = here?.bytes ?? 0;
      // Together, so that the place reached always matches what's stored.
      if (at + head.tiles.reduce((n, t) => n + t[3], 0) !== r.body.byteLength) throw new Lost("short pack");
      await transact(["tiles", "areas"], "readwrite", (s) => {
        for (const [z, x, y, n] of head.tiles) {
          s("tiles").put(r.body.slice(at, at + n), tileKey(id, z, x, y));
          at += n;
          got += n;
          last = `${z}/${x}/${y}`;
        }
        if (find(a.id)) s("areas").put({ ...a, reached: last ? { id, after: last, bytes: got } : null });
      });
      gone += got - (here?.bytes ?? 0);
      bytes += got - (here?.bytes ?? 0);
      a.reached = last ? { id, after: last, bytes: got } : null;
      more = head.more;
    }
    await change(a.id, { layers: [...a.layers, id], reached: null });
  }
  await copyLand(a, report, (n) => { gone += LAND_TILE_BYTES; bytes += n; });
  await change(a.id, { bytes });
}

async function copyLand(a: Saved, report: () => Promise<void>, arrived: (bytes: number) => void) {
  const page = (url: string) => land(url).catch(() => { throw new Lost(url); });
  const read = async <T>(url: string) => JSON.parse(new TextDecoder().decode(await page(url))) as T;
  const style = await read<{ sprite?: string; glyphs: string }>(`${LAND_HOST}/styles/positron`);
  // The lettering and symbols the style needs. Latin and the usual punctuation cover Australian names.
  const fonts = new Set(["Noto Sans Regular", ...[...JSON.stringify(style).matchAll(/"text-font":\["([^"]+)"/g)].map((m) => m[1]!)]);
  const extras = [
    ...(style.sprite ? [".json", ".png", "@2x.json", "@2x.png"].map((end) => style.sprite + end) : []),
    ...[...fonts].flatMap((f) => ["0-255", "256-511", "8192-8447"].map((range) => style.glyphs.replace("{fontstack}", encodeURIComponent(f)).replace("{range}", range))),
  ];
  for (const url of extras) await page(url);
  const [template] = (await read<{ tiles: string[] }>(`${LAND_HOST}/planet`)).tiles;
  for (let z = 0; z <= a.landZoom; z++) {
    const r = tilesIn(a.bounds, z), todo: [number, number][] = [];
    for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) todo.push([x, y]);
    for (let i = 0; i < todo.length; i += 48) {
      await report();
      const batch = todo.slice(i, i + 48), fresh: [string, ArrayBuffer][] = [], had: ArrayBuffer[] = [];
      await Promise.all(Array.from({ length: 6 }, async () => {
        for (let t; (t = batch.pop()); ) {
          const [x, y] = t, key = tileKey(LAND, z, x, y), here = await get<ArrayBuffer>("tiles", key);
          if (here) { had.push(here); continue; }
          const data = (await get<{ data: ArrayBuffer }>("seen", key))?.data ?? (await fetchLand(template!.replace("{z}", `${z}`).replace("{x}", `${x}`).replace("{y}", `${y}`)));
          if (!data) throw new Lost(`land ${z}/${x}/${y}`);
          fresh.push([key, data]);
        }
      }));
      await transact(["tiles"], "readwrite", (s) => { for (const [k, d] of fresh) s("tiles").put(d, k); });
      for (const d of [...had, ...fresh.map((f) => f[1])]) arrived(d.byteLength);
    }
  }
}
