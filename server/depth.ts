import Database from "better-sqlite3";
import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import sharp from "sharp";
import type { DepthSample, DepthSource } from "../shared/types.ts";

/**
 * Depth data lives in one MBTiles file per survey, holding 512 px "terrarium" tiles in which
 * pure black means no data. Files are combined at request time, finest first, so adding a
 * region means adding a file.
 */
export const TILE = 512;
/** Deepest zoom served. Finer than any source, so the map never stretches a coarse tile next to a fine one. */
export const MAX_ZOOM = 15;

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

export function encodeTerrarium(values: Float32Array): Buffer {
  const out = Buffer.alloc(values.length * 3);
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (Number.isNaN(v)) continue;
    const n = Math.max(1, Math.min(0xffffff, Math.round((v + 32768) * 256)));
    out[i * 3] = n >> 16;
    out[i * 3 + 1] = (n >> 8) & 255;
    out[i * 3 + 2] = n & 255;
  }
  return out;
}

export function decodeTerrarium(rgb: Uint8Array, channels: number): Float32Array {
  const out = new Float32Array(rgb.length / channels);
  for (let i = 0, p = 0; i < out.length; i++, p += channels) {
    const n = (rgb[p]! << 16) | (rgb[p + 1]! << 8) | rgb[p + 2]!;
    out[i] = n === 0 ? NaN : n / 256 - 32768;
  }
  return out;
}

export function project(lng: number, lat: number, z: number): [number, number] {
  const size = TILE * 2 ** z;
  const s = Math.sin((Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180);
  return [((lng + 180) / 360) * size, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size];
}

type Grid = Float32Array | null;

class Source {
  info: DepthSource;
  minzoom: number;
  private db: Database.Database;
  private cache = new Lru<Promise<Grid>>(160);

  constructor(path: string) {
    this.db = new Database(path, { readonly: true, fileMustExist: true });
    const meta = Object.fromEntries(
      (this.db.prepare("SELECT name, value FROM metadata").all() as { name: string; value: string }[]).map((r) => [r.name, r.value]));
    this.minzoom = Number(meta.minzoom);
    this.info = {
      id: basename(path, ".mbtiles"), name: meta.name ?? basename(path), attribution: meta.attribution ?? "",
      datum: meta.datum ?? "", maxzoom: Number(meta.maxzoom), bounds: (meta.bounds ?? "-180,-85,180,85").split(",").map(Number) as DepthSource["bounds"],
    };
  }

  tile(z: number, x: number, y: number): Promise<Grid> {
    const key = `${z}/${x}/${y}`;
    let hit = this.cache.get(key);
    if (!hit) {
      const row = this.db.prepare("SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?")
        .get(z, x, 2 ** z - 1 - y) as { tile_data: Buffer } | undefined;
      hit = row
        ? sharp(row.tile_data).raw().toBuffer({ resolveWithObject: true }).then(({ data, info }) => decodeTerrarium(data, info.channels))
        : Promise.resolve(null);
      this.cache.set(key, hit);
    }
    return hit;
  }

  /** Bilinear samples at tile-pixel positions of zoom z. A sample is NaN where its nearest cell is empty. */
  async sample(z: number, xs: Float64Array, ys: Float64Array): Promise<Float32Array> {
    const out = new Float32Array(xs.length).fill(NaN);
    const tiles = new Map<number, Grid>();
    const n = 2 ** z;
    const need = new Set<number>();
    for (let i = 0; i < xs.length; i++) {
      const x0 = Math.floor(xs[i]! - 0.5), y0 = Math.floor(ys[i]! - 0.5);
      for (const cy of [y0, y0 + 1]) for (const cx of [x0, x0 + 1]) {
        const tx = Math.floor(cx / TILE), ty = Math.floor(cy / TILE);
        if (tx >= 0 && ty >= 0 && tx < n && ty < n) need.add(ty * n + tx);
      }
    }
    await Promise.all([...need].map(async (k) => tiles.set(k, await this.tile(z, k % n, Math.floor(k / n)))));
    const at = (cx: number, cy: number) => {
      const tx = Math.floor(cx / TILE), ty = Math.floor(cy / TILE);
      if (tx < 0 || ty < 0 || tx >= n || ty >= n) return NaN;
      const g = tiles.get(ty * n + tx);
      return g ? g[(cy - ty * TILE) * TILE + (cx - tx * TILE)]! : NaN;
    };
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i]! - 0.5, y = ys[i]! - 0.5;
      if (Number.isNaN(at(Math.round(x), Math.round(y)))) continue;
      const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
      let sum = 0, weight = 0;
      const add = (v: number, w: number) => {
        if (!Number.isNaN(v)) {
          sum += v * w;
          weight += w;
        }
      };
      add(at(x0, y0), (1 - fx) * (1 - fy));
      add(at(x0 + 1, y0), fx * (1 - fy));
      add(at(x0, y0 + 1), (1 - fx) * fy);
      add(at(x0 + 1, y0 + 1), fx * fy);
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

export class Depth {
  private sources: Source[];
  private pngs = new Lru<Promise<Buffer>>(400);

  constructor(dir: string) {
    this.sources = existsSync(dir)
      ? readdirSync(dir).filter((f) => f.endsWith(".mbtiles")).map((f) => new Source(join(dir, f))).sort((a, b) => b.info.maxzoom - a.info.maxzoom)
      : [];
  }
  get info(): DepthSource[] {
    return this.sources.map((s) => s.info);
  }

  tile(z: number, x: number, y: number): Promise<Buffer> {
    const key = `${z}/${x}/${y}`;
    let png = this.pngs.get(key);
    if (!png) {
      png = this.render(z, x, y);
      this.pngs.set(key, png);
    }
    return png;
  }

  private async render(z: number, x: number, y: number): Promise<Buffer> {
    const out = new Float32Array(TILE * TILE).fill(NaN);
    for (const s of this.sources) {
      const g = await s.grid(z, x, y);
      if (!g) continue;
      let gaps = 0;
      for (let i = 0; i < out.length; i++) if (Number.isNaN(out[i]!) && Number.isNaN((out[i] = g[i]!))) gaps++;
      if (!gaps) break;
    }
    // The map draws sea level and above as see-through, so unknown areas show the plain base map.
    for (let i = 0; i < out.length; i++) if (Number.isNaN(out[i]!)) out[i] = 0;
    return sharp(encodeTerrarium(out), { raw: { width: TILE, height: TILE, channels: 3 } }).png({ compressionLevel: 6 }).toBuffer();
  }

  async sample(points: [number, number][]): Promise<DepthSample[]> {
    const out: DepthSample[] = points.map(() => ({ elevation: null, source: null }));
    for (const s of this.sources) {
      const todo = out.flatMap((o, i) => (o.elevation === null ? [i] : []));
      if (!todo.length) break;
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
