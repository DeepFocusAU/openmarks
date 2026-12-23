import type { ChartLayer, DepthSample } from "./types.ts";

/** How depth surveys are combined into one chart. The website and the iPhone app both use this, so that they show the same depths. */
export const TILE = 512;

export function project(lng: number, lat: number, z: number): [number, number] {
  const size = TILE * 2 ** z;
  const s = Math.sin((Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180);
  return [((lng + 180) / 360) * size, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size];
}
/** The tiles of a zoom that touch an area, as the first and last column and row. */
export function tilesIn([w, s, e, n]: ChartLayer["bounds"], z: number): { x0: number; y0: number; x1: number; y1: number; count: number } {
  const top = 2 ** z - 1, at = (v: number) => Math.max(0, Math.min(top, Math.floor(v / TILE)));
  const [x0, y0] = project(w, n, z).map(at) as [number, number], [x1, y1] = project(e, s, z).map(at) as [number, number];
  return { x0, y0, x1, y1, count: (x1 - x0 + 1) * (y1 - y0 + 1) };
}

/** Finer steps than the surveys can measure would only make the tiles bigger. */
const stepFor = (depth: number) => (depth < 200 ? 1 / 32 : depth < 1000 ? 1 / 8 : 1 / 2);
/** A height as a 24-bit colour. Zero, which is black, is left to mean no data. */
export const heightToColour = (v: number) => {
  const step = stepFor(Math.abs(v));
  return Math.max(1, Math.min(0xffffff, Math.round((Math.round(v / step) * step + 32768) * 256)));
};
export function decodeTerrarium(rgb: Uint8Array | Uint8ClampedArray, channels: number): Float32Array {
  const out = new Float32Array(rgb.length / channels);
  for (let i = 0, p = 0; i < out.length; i++, p += channels) {
    const n = (rgb[p]! << 16) | (rgb[p + 1]! << 8) | rgb[p + 2]!;
    out[i] = n === 0 ? NaN : n / 256 - 32768;
  }
  return out;
}

export type Grid = Float32Array | null;
export interface Survey {
  info: Pick<ChartLayer, "id" | "maxzoom" | "bounds">;
  minzoom: number;
  /** The survey's own heights for a tile, NaN where it has none. Null when the whole tile is empty. */
  tile(z: number, x: number, y: number): Promise<Grid>;
}

/**
 * Heights at tile-pixel positions of zoom z, on a smooth curve through the survey's own values
 * (Catmull-Rom), or a straight line beside gaps. NaN where the nearest cell is empty.
 */
async function sample(s: Survey, z: number, xs: Float64Array, ys: Float64Array): Promise<Float32Array> {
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
  await Promise.all([...need].map(async (k) => tiles.set(k, await s.tile(z, k % n, Math.floor(k / n)))));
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

/** One tile of a survey, enlarged from its finest zoom when asked for more. */
async function grid(s: Survey, z: number, x: number, y: number): Promise<Grid> {
  const { maxzoom } = s.info;
  if (z < s.minzoom) return null;
  if (z <= maxzoom) return s.tile(z, x, y);
  const k = 2 ** (z - maxzoom);
  if (!(await s.tile(maxzoom, Math.floor(x / k), Math.floor(y / k)))) return null;
  const xs = new Float64Array(TILE * TILE), ys = new Float64Array(TILE * TILE);
  for (let r = 0, i = 0; r < TILE; r++) for (let c = 0; c < TILE; c++, i++) {
    xs[i] = (x * TILE + c + 0.5) / k;
    ys[i] = (y * TILE + r + 0.5) / k;
  }
  return sample(s, maxzoom, xs, ys);
}

/** One tile of all the surveys together, listed finest first. NaN where none has data. */
export async function combine(surveys: Survey[], z: number, x: number, y: number): Promise<Float32Array> {
  const out = new Float32Array(TILE * TILE).fill(NaN);
  for (const s of surveys) {
    const g = await grid(s, z, x, y);
    if (!g) continue;
    let gaps = 0;
    for (let i = 0; i < out.length; i++) if (Number.isNaN(out[i]!) && Number.isNaN((out[i] = g[i]!))) gaps++;
    if (!gaps) break;
  }
  return out;
}

export async function depthsAt(surveys: Survey[], points: [number, number][]): Promise<DepthSample[]> {
  const out: DepthSample[] = points.map(() => ({ elevation: null, source: null }));
  for (const s of surveys) {
    const [w, south, e, n] = s.info.bounds;
    const todo = out.flatMap((o, i) => {
      const [lng, lat] = points[i]!;
      return o.elevation === null && lng >= w && lng <= e && lat >= south && lat <= n ? [i] : [];
    });
    if (!todo.length) continue;
    const z = s.info.maxzoom;
    const at = todo.map((i) => project(points[i]![0], points[i]![1], z));
    const v = await sample(s, z, Float64Array.from(at, (p) => p[0]), Float64Array.from(at, (p) => p[1]));
    todo.forEach((i, k) => {
      if (!Number.isNaN(v[k]!)) out[i] = { elevation: Math.round(v[k]! * 100) / 100, source: s.info.id };
    });
  }
  return out;
}
