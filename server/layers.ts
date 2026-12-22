import Database from "better-sqlite3";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import sharp from "sharp";
import type { ChartLayer, DepthSample } from "../shared/types.ts";
import { decodeTerrarium, encodeTerrarium, TILE } from "./terrarium.ts";

/**
 * Depth data lives in one MBTiles file per survey, holding 512 px "terrarium" tiles in which
 * pure black means no data. Files are combined at request time, finest first, so adding a
 * region means adding a file.
 */
/** Smooth curves between coarse samples are drawn by the server up to at least this zoom. */
const MIN_TOP_ZOOM = 15;

class Lru<V> {
  private map = new Map<string, V>();
  private max: number;
  constructor(max: number) {
    this.max = max;
  }
  get(k: string): V | undefined {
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
}

export function project(lng: number, lat: number, z: number): [number, number] {
  const size = TILE * 2 ** z;
  const s = Math.sin((Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180);
  return [((lng + 180) / 360) * size, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size];
}

/** An area to download, down to a zoom. */
export interface TileBox { bounds: ChartLayer["bounds"]; maxzoom: number }

type Grid = Float32Array | null;

class Source {
  info: ChartLayer;
  readonly path: string;
  minzoom: number;
  private db: Database.Database;
  private cache = new Lru<Promise<Grid>>(160);

  constructor(path: string) {
    this.path = path;
    this.db = new Database(path, { readonly: true, fileMustExist: true });
    const meta = Object.fromEntries(
      (this.db.prepare("SELECT name, value FROM metadata").all() as { name: string; value: string }[]).map((r) => [r.name, r.value]));
    this.minzoom = Number(meta.minzoom);
    this.info = {
      id: basename(path, ".mbtiles"), name: meta.name ?? basename(path), attribution: meta.attribution ?? "",
      datum: meta.datum ?? "", kind: meta.kind === "image" ? "image" : "depth", added: meta.added ?? null, maxzoom: Number(meta.maxzoom), bounds: (meta.bounds ?? "-180,-85,180,85").split(",").map(Number) as ChartLayer["bounds"],
    };
  }

  /** The tiles that touch an area, zoom by zoom in a fixed order, optionally from a place reached earlier. */
  *within({ bounds: [w, s, e, n], maxzoom }: TileBox, after: [number, number, number] | null = null): Generator<{ z: number; x: number; y: number; bytes: number }> {
    const [bw, bs, be, bn] = this.info.bounds;
    if (bw > e || be < w || bs > n || bn < s) return;
    const find = this.db.prepare(`SELECT tile_column AS x, tile_row AS row, length(tile_data) AS bytes FROM tiles WHERE zoom_level = ? AND tile_column BETWEEN ? AND ?
      AND tile_row BETWEEN ? AND ? AND (tile_column > ? OR (tile_column = ? AND tile_row > ?)) ORDER BY tile_column, tile_row`);
    for (let z = after?.[0] ?? 0; z <= Math.min(maxzoom, this.info.maxzoom); z++) {
      const top = 2 ** z - 1, at = (v: number) => Math.max(0, Math.min(top, Math.floor(v / TILE)));
      const [x0, y0] = project(w, n, z).map(at) as [number, number], [x1, y1] = project(e, s, z).map(at) as [number, number];
      const resume = after?.[0] === z ? after : null;
      const from = resume?.[1] ?? -1, fromRow = resume ? top - resume[2] : -1;
      for (const t of find.all(z, x0, x1, top - y1, top - y0, from, from, fromRow) as { x: number; row: number; bytes: number }[]) yield { z, x: t.x, y: top - t.row, bytes: t.bytes };
    }
  }

  raw(z: number, x: number, y: number): Buffer | null {
    const row = this.db.prepare("SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?")
      .get(z, x, 2 ** z - 1 - y) as { tile_data: Buffer } | undefined;
    return row?.tile_data ?? null;
  }
  close() {
    this.db.close();
  }

  tile(z: number, x: number, y: number): Promise<Grid> {
    const key = `${z}/${x}/${y}`;
    let hit = this.cache.get(key);
    if (!hit) {
      const data = this.raw(z, x, y);
      hit = data
        ? sharp(data).raw().toBuffer({ resolveWithObject: true }).then(({ data, info }) => decodeTerrarium(data, info.channels))
        : Promise.resolve(null);
      this.cache.set(key, hit);
    }
    return hit;
  }

  /**
   * Heights at tile-pixel positions of zoom z, on a smooth curve through the survey's own values
   * (Catmull-Rom), or a straight line beside gaps. NaN where the nearest cell is empty.
   */
  async sample(z: number, xs: Float64Array, ys: Float64Array): Promise<Float32Array> {
    const out = new Float32Array(xs.length).fill(NaN);
    const n = 2 ** z;
    const tiles = new Map<number, Grid>();
    const need = new Set<number>();
    for (let i = 0; i < xs.length; i++) {
      const x0 = Math.floor(xs[i]! - 0.5), y0 = Math.floor(ys[i]! - 0.5);
      for (const cy of [y0 - 1, y0 + 2]) for (const cx of [x0 - 1, x0 + 2]) {
        const tx = Math.floor(cx / TILE), ty = Math.floor(cy / TILE);
        if (tx >= 0 && ty >= 0 && tx < n && ty < n) need.add(ty * n + tx);
      }
    }
    await Promise.all([...need].map(async (k) => tiles.set(k, await this.tile(z, k % n, Math.floor(k / n)))));
    let lastKey = -1, last: Grid = null;
    const at = (cx: number, cy: number) => {
      const tx = Math.floor(cx / TILE), ty = Math.floor(cy / TILE);
      if (tx < 0 || ty < 0 || tx >= n || ty >= n) return NaN;
      const key = ty * n + tx;
      if (key !== lastKey) {
        lastKey = key;
        last = tiles.get(key) ?? null;
      }
      return last ? last[(cy - ty * TILE) * TILE + (cx - tx * TILE)]! : NaN;
    };
    const wx = new Float64Array(4), wy = new Float64Array(4);
    const curve = (w: Float64Array, t: number) => {
      w[0] = t * (-0.5 + t * (1 - 0.5 * t));
      w[1] = 1 + t * t * (-2.5 + 1.5 * t);
      w[2] = t * (0.5 + t * (2 - 1.5 * t));
      w[3] = t * t * (-0.5 + 0.5 * t);
    };
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i]! - 0.5, y = ys[i]! - 0.5;
      const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
      curve(wx, fx);
      curve(wy, fy);
      let sum = 0;
      for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) sum += at(x0 - 1 + c, y0 - 1 + r) * wx[c]! * wy[r]!;
      if (!Number.isNaN(sum)) {
        out[i] = sum;
        continue;
      }
      if (Number.isNaN(at(Math.round(x), Math.round(y)))) continue;
      sum = 0;
      let weight = 0;
      for (let r = 0; r < 2; r++) for (let c = 0; c < 2; c++) {
        const v = at(x0 + c, y0 + r), w = (c ? fx : 1 - fx) * (r ? fy : 1 - fy);
        if (!Number.isNaN(v)) {
          sum += v * w;
          weight += w;
        }
      }
      if (weight > 0) out[i] = sum / weight;
    }
    return out;
  }

  /** One tile of this source, enlarged from the finest available zoom when asked for more. */
  async grid(z: number, x: number, y: number): Promise<Grid> {
    if (z < this.minzoom) return null;
    if (z <= this.info.maxzoom) return this.tile(z, x, y);
    const k = 2 ** (z - this.info.maxzoom);
    if (!(await this.tile(this.info.maxzoom, Math.floor(x / k), Math.floor(y / k)))) return null;
    const xs = new Float64Array(TILE * TILE), ys = new Float64Array(TILE * TILE);
    for (let r = 0, i = 0; r < TILE; r++) for (let c = 0; c < TILE; c++, i++) {
      xs[i] = (x * TILE + c + 0.5) / k;
      ys[i] = (y * TILE + r + 0.5) / k;
    }
    return this.sample(this.info.maxzoom, xs, ys);
  }
}

/** Every chart layer in a folder: depth surveys, which are combined into one, and images. */
export class Layers {
  private sources: Source[] = [];
  private tiles = new Lru<Promise<Buffer>>(500);
  readonly dir: string;
  /** Changes whenever the layers do, so that browsers know to fetch new tiles. */
  version = 0;

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
    this.reload();
  }
  reload() {
    for (const s of this.sources) s.close();
    this.sources = [];
    for (const f of readdirSync(this.dir).filter((f) => f.endsWith(".mbtiles"))) {
      try {
        this.sources.push(new Source(join(this.dir, f)));
      } catch (e) {
        console.error(`Skipped ${f}, which can't be read:`, (e as Error).message);
      }
    }
    // Finest first, and the newest first where two are equally fine.
    this.sources.sort((a, b) => b.info.maxzoom - a.info.maxzoom || (b.info.added ?? "").localeCompare(a.info.added ?? ""));
    this.tiles = new Lru(500);
    this.version = Date.now();
  }
  get info(): ChartLayer[] {
    return this.sources.map((s) => s.info);
  }
  private get depths() {
    return this.sources.filter((s) => s.info.kind === "depth");
  }
  get maxzoom() {
    return Math.max(MIN_TOP_ZOOM, ...this.depths.map((s) => s.info.maxzoom));
  }
  remove(id: string): boolean {
    const s = this.sources.find((x) => x.info.id === id);
    if (!s) return false;
    s.close();
    this.sources = this.sources.filter((x) => x !== s);
    rmSync(s.path, { force: true });
    this.reload();
    return true;
  }
  close() {
    for (const s of this.sources) s.close();
  }

  image(id: string, z: number, x: number, y: number): Buffer | null {
    return this.sources.find((s) => s.info.id === id && s.info.kind === "image")?.raw(z, x, y) ?? null;
  }

  raw(id: string, z: number, x: number, y: number): Buffer | null {
    return this.sources.find((s) => s.info.id === id)?.raw(z, x, y) ?? null;
  }
  size(box: TileBox): { layers: { id: string; tiles: number; bytes: number }[] } {
    return {
      layers: this.sources.map((s) => {
        let tiles = 0, bytes = 0;
        for (const t of s.within(box)) [tiles, bytes] = [tiles + 1, bytes + t.bytes];
        return { id: s.info.id, tiles, bytes };
      }),
    };
  }
  /** As many tiles as fit in `limit` bytes, and always at least one. */
  pack(id: string, box: TileBox, after: [number, number, number] | null, limit: number) {
    const s = this.sources.find((s) => s.info.id === id);
    if (!s) return null;
    const tiles: { z: number; x: number; y: number; data: Buffer }[] = [];
    let total = 0;
    for (const t of s.within(box, after)) {
      if (tiles.length && total + t.bytes > limit) return { tiles, more: true };
      tiles.push({ ...t, data: s.raw(t.z, t.x, t.y)! });
      total += t.bytes;
    }
    return { tiles, more: false };
  }

  depthTile(z: number, x: number, y: number): Promise<Buffer> {
    const key = `${z}/${x}/${y}`;
    let tile = this.tiles.get(key);
    if (!tile) {
      tile = this.render(z, x, y);
      this.tiles.set(key, tile);
    }
    return tile;
  }

  private async render(z: number, x: number, y: number): Promise<Buffer> {
    const out = new Float32Array(TILE * TILE).fill(NaN);
    for (const s of this.depths) {
      const g = await s.grid(z, x, y);
      if (!g) continue;
      let gaps = 0;
      for (let i = 0; i < out.length; i++) if (Number.isNaN(out[i]!) && Number.isNaN((out[i] = g[i]!))) gaps++;
      if (!gaps) break;
    }
    // The map draws sea level and above as see-through, so unknown areas show the plain base map.
    for (let i = 0; i < out.length; i++) if (Number.isNaN(out[i]!)) out[i] = 0;
    return sharp(encodeTerrarium(out), { raw: { width: TILE, height: TILE, channels: 3 } }).webp({ lossless: true, effort: 0 }).toBuffer();
  }

  async sample(points: [number, number][]): Promise<DepthSample[]> {
    const out: DepthSample[] = points.map(() => ({ elevation: null, source: null }));
    for (const s of this.depths) {
      const [w, south, e, n] = s.info.bounds;
      const todo = out.flatMap((o, i) => {
        const [lng, lat] = points[i]!;
        return o.elevation === null && lng >= w && lng <= e && lat >= south && lat <= n ? [i] : [];
      });
      if (!todo.length) continue;
      const z = s.info.maxzoom;
      const at = todo.map((i) => project(points[i]![0], points[i]![1], z));
      const v = await s.sample(z, Float64Array.from(at, (p) => p[0]), Float64Array.from(at, (p) => p[1]));
      todo.forEach((i, k) => {
        if (!Number.isNaN(v[k]!)) out[i] = { elevation: Math.round(v[k]! * 100) / 100, source: s.info.id };
      });
    }
    return out;
  }
}
