import { fromWorld, metresAt, type World } from "./project.ts";
import { TILE } from "./tiles.ts";

/**
 * Turns scattered points into a surface that can be drawn at any zoom, one square at a time, so that a survey of any shape or length fits in memory.
 */
const MARGIN = 128, WIDE = TILE + 2 * MARGIN;
/** Points can be this many samples apart and still be joined. It has to fit inside the margin. */
const REACH = 96;
export const DEEPEST = 20;
const MOST_TILES = 2500;

/** Positions sorted by the map square they're in. */
export class Squares {
  readonly order: Uint32Array;
  readonly list: { x: number; y: number; from: number; to: number }[] = [];
  private readonly at = new Map<number, number>();
  constructor(readonly z: number, xs: Float64Array, ys: Float64Array) {
    const side = 2 ** z, n = xs.length, which = new Uint32Array(n), counts: number[] = [];
    for (let i = 0; i < n; i++) {
      const x = Math.floor(xs[i]! * side), y = Math.floor(ys[i]! * side), key = y * side + x;
      let k = this.at.get(key);
      if (k === undefined) {
        this.at.set(key, (k = counts.length));
        counts.push(0);
        this.list.push({ x, y, from: 0, to: 0 });
      }
      counts[k]!++;
      which[i] = k;
    }
    let sum = 0;
    this.list.forEach((s, k) => {
      s.from = s.to = sum;
      sum += counts[k]!;
    });
    this.order = new Uint32Array(n);
    for (let i = 0; i < n; i++) this.order[this.list[which[i]!]!.to++] = i;
  }
  get(x: number, y: number) {
    const k = this.at.get(y * 2 ** this.z + x);
    return k === undefined ? undefined : this.list[k];
  }
}

export interface Spread {
  /** Metres between neighbouring points, and between the lines of a survey made in lines. */
  spacing: number;
  lines: number;
}
/** Always the same for the same points, so loading a file twice gives the same result. */
function dice(seed: number) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}
/** Measures how far apart points are. */
export function spread(xs: Float64Array, ys: Float64Array): Spread {
  const n = xs.length, random = dice(7);
  if (n < 2) return { spacing: 1, lines: 1 };
  // Finds squares that hold a handful of points each.
  let z = 14, squares = new Squares(z, xs, ys);
  for (let i = 0; i < 6; i++) {
    const each = n / squares.list.length, next = Math.min(32, Math.max(0, z + Math.round(Math.log2(each / 8) / 2)));
    if (next === z) break;
    squares = new Squares((z = next), xs, ys);
  }
  const side = 2 ** z, scale = metresAt(ys[0]!);
  /** The distance to the nearest point that isn't in the same place, or Infinity beyond so many squares. */
  const nearest = (x: number, y: number, rings: number) => {
    const cx = Math.floor(x * side), cy = Math.floor(y * side);
    let best = Infinity;
    for (let r = 0; r <= rings && best > ((r - 1) / side) ** 2; r++) for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i += Math.abs(j) === r ? 1 : 2 * r || 1) {
      const s = squares.get(cx + i, cy + j);
      if (s) for (let k = s.from; k < s.to; k++) {
        const p = squares.order[k]!, d = (xs[p]! - x) ** 2 + (ys[p]! - y) ** 2;
        if (d < best && d > 1e-22) best = d;
      }
    }
    return Math.sqrt(best) * scale;
  };
  const middle = (list: number[]) => list.sort((a, b) => a - b)[list.length >> 1] ?? 0;
  const pick = () => Math.floor(random() * n);
  const spacing = middle(Array.from({ length: Math.min(n, 1500) }, () => { const p = pick(); return nearest(xs[p]!, ys[p]!, 40); }).filter(Number.isFinite)) || 1;
  // Anywhere between two points is inside the survey, and on average a quarter of the gap between lines away from one.
  const gaps = Array.from({ length: 800 }, () => { const a = pick(), b = pick(), t = random(); return nearest(xs[a]! + (xs[b]! - xs[a]!) * t, ys[a]! + (ys[b]! - ys[a]!) * t, 60); });
  const lines = middle(gaps) * 4;
  return { spacing, lines: Number.isFinite(lines) ? Math.max(spacing, lines) : spacing * 10 };
}
/** How far apart points can be, in metres, and still have the seabed between them filled in. */
export const usualGap = (s: Spread) => Number(Math.min(Math.max(1.5 * s.lines, 3 * s.spacing), 60 * s.spacing).toPrecision(2));

/** The zoom that shows everything points this far apart can, without keeping more squares than are useful. */
export function surfaceZoom(xs: Float64Array, ys: Float64Array, spacing: number, gap: number): number {
  const scale = metresAt(ys[0]!), sample = Math.max(spacing / 1.3, gap / REACH);
  let z = Math.min(DEEPEST, Math.max(0, Math.round(Math.log2(scale / (TILE * sample)))));
  while (z > 0 && scale / (TILE * 2 ** z) < gap / REACH) z--;
  for (; z > 0; z--) {
    const side = 2 ** z, used = new Set<number>();
    for (let i = 0; i < xs.length && used.size <= MOST_TILES; i++) used.add(Math.floor(ys[i]! * side) * side + Math.floor(xs[i]! * side));
    if (used.size <= MOST_TILES) break;
  }
  return z;
}

/** Distance to the nearest marked sample, in samples, from two sweeps. Within a few hundredths of the true distance. */
function distances(near: (i: number) => boolean, out: Float32Array) {
  const D = Math.SQRT2, w = WIDE;
  for (let i = 0; i < out.length; i++) out[i] = near(i) ? 0 : 1e6;
  for (let y = 0, i = 0; y < w; y++) for (let x = 0; x < w; x++, i++) {
    let d = out[i]!;
    if (!d) continue;
    if (x) d = Math.min(d, out[i - 1]! + 1);
    if (y) {
      d = Math.min(d, out[i - w]! + 1);
      if (x) d = Math.min(d, out[i - w - 1]! + D);
      if (x < w - 1) d = Math.min(d, out[i - w + 1]! + D);
    }
    out[i] = d;
  }
  for (let y = w - 1, i = w * w - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--, i--) {
    let d = out[i]!;
    if (!d) continue;
    if (x < w - 1) d = Math.min(d, out[i + 1]! + 1);
    if (y < w - 1) {
      d = Math.min(d, out[i + w]! + 1);
      if (x) d = Math.min(d, out[i + w - 1]! + D);
      if (x < w - 1) d = Math.min(d, out[i + w + 1]! + D);
    }
    out[i] = d;
  }
}

/** Draws the surface through points, one square at a time. */
export class Gridder {
  readonly squares: Squares;
  private readonly sum = new Float32Array(WIDE * WIDE);
  private readonly n = new Float32Array(WIDE * WIDE);
  private readonly a = new Float32Array(WIDE * WIDE);
  private readonly b = new Float32Array(WIDE * WIDE);
  private readonly levels: { size: number; v: Float32Array; w: Float32Array }[];
  private readonly reach: number;

  constructor(private readonly xs: Float64Array, private readonly ys: Float64Array, private readonly vs: Float32Array, readonly z: number, gap: number) {
    this.squares = new Squares(z, xs, ys);
    this.reach = Math.min(REACH, gap / (metresAt(ys[0]!) / (TILE * 2 ** z)));
    const count = Math.min(8, Math.max(2, Math.ceil(Math.log2(this.reach + 1)) + 1));
    this.levels = Array.from({ length: count }, (_, i) => {
      const size = WIDE >> (i + 1);
      return { size, v: new Float32Array(size * size), w: new Float32Array(size * size) };
    });
  }
  /** Squares that have points in them, or near enough to be filled from next door. */
  get tiles(): [number, number][] {
    const out = new Map<string, [number, number]>();
    for (const { x, y } of this.squares.list) for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) out.set(`${x + i}/${y + j}`, [x + i, y + j]);
    return [...out.values()];
  }

  leaf(tx: number, ty: number): Float32Array | null {
    const { sum, n, a, b, xs, ys, vs, squares } = this, side = TILE * 2 ** this.z, left = tx * TILE - MARGIN, top = ty * TILE - MARGIN;
    sum.fill(0);
    n.fill(0);
    let any = false;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const s = squares.get(tx + i, ty + j);
      if (s) for (let k = s.from; k < s.to; k++) {
        const p = squares.order[k]!, x = Math.floor(xs[p]! * side) - left, y = Math.floor(ys[p]! * side) - top;
        if (x < 0 || y < 0 || x >= WIDE || y >= WIDE) continue;
        sum[y * WIDE + x]! += vs[p]!;
        n[y * WIDE + x]!++;
        any = true;
      }
    }
    if (!any) return null;
    // Closes the gaps between points without growing past the edge of the survey: everything within reach is added, then the same is taken off the outside.
    const r = this.reach / 2;
    distances((i) => n[i]! > 0, a);
    distances((i) => a[i]! > r, b);
    for (let i = 0; i < b.length; i++) b[i] = n[i] || b[i]! >= Math.max(1, r) ? 1 : 0;
    distances((i) => b[i]! > 0, a);
    // Points on their own are drawn a little wider, so that they can be seen.
    const inside = (i: number) => a[i]! < 1.6;

    this.fill();
    const out = new Float32Array(TILE * TILE);
    any = false;
    for (let y = 0, o = 0; y < TILE; y++) for (let x = 0, i = (y + MARGIN) * WIDE + MARGIN; x < TILE; x++, i++, o++) {
      out[o] = inside(i) ? sum[i]! : NaN;
      any ||= inside(i);
    }
    return any ? out : null;
  }

  /** Works out every empty sample from those around it: averages over wider and wider squares, then smoothly back in. Leaves the result in `sum`. */
  private fill() {
    const { sum, n, levels } = this;
    for (let i = 0; i < sum.length; i++) if (n[i]) {
      sum[i]! /= n[i]!;
      n[i] = 1;
    }
    let v: Float32Array = sum, w: Float32Array = n, size = WIDE;
    for (const l of levels) {
      for (let y = 0, o = 0; y < l.size; y++) for (let x = 0, i = y * 2 * size; x < l.size; x++, o++, i += 2) {
        const w0 = w[i]!, w1 = w[i + 1]!, w2 = w[i + size]!, w3 = w[i + size + 1]!, t = w0 + w1 + w2 + w3;
        l.v[o] = t ? (v[i]! * w0 + v[i + 1]! * w1 + v[i + size]! * w2 + v[i + size + 1]! * w3) / t : 0;
        l.w[o] = Math.min(1, t);
      }
      ({ v, w, size } = l);
    }
    for (let k = levels.length - 1; k >= 0; k--) {
      const from = levels[k]!, to = k ? levels[k - 1]! : { size: WIDE, v: sum, w: n }, S = from.size;
      for (let y = 0, o = 0; y < to.size; y++) {
        const fy = Math.max(0, Math.min(S - 1, y / 2 - 0.25)), y0 = Math.min(S - 2, Math.floor(fy)), v1 = fy - y0;
        for (let x = 0; x < to.size; x++, o++) {
          if (to.w[o]) continue;
          const fx = Math.max(0, Math.min(S - 1, x / 2 - 0.25)), x0 = Math.min(S - 2, Math.floor(fx)), u = fx - x0, i = y0 * S + x0;
          const wa = from.w[i] ? (1 - u) * (1 - v1) : 0, wb = from.w[i + 1] ? u * (1 - v1) : 0, wc = from.w[i + S] ? (1 - u) * v1 : 0, wd = from.w[i + S + 1] ? u * v1 : 0, t = wa + wb + wc + wd;
          if (!t) continue;
          to.v[o] = (from.v[i]! * wa + from.v[i + 1]! * wb + from.v[i + S]! * wc + from.v[i + S + 1]! * wd) / t;
          // Known now, but unlike a measured one it can still be evened out.
          to.w[o] = FILLED;
        }
      }
      this.even(to.v, to.w, to.size);
    }
  }
  /** Settles what was filled in to a smooth sheet stretched between the measured samples, which stay as they are. */
  private even(v: Float32Array, w: Float32Array, size: number) {
    // Overshooting a little gets there in far fewer rounds.
    for (let round = 0; round < 8; round++) for (let y = 1; y < size - 1; y++) for (let x = 1, i = y * size + 1; x < size - 1; x++, i++) {
      if (w[i] === FILLED && w[i - 1] && w[i + 1] && w[i - size] && w[i + size]) v[i]! += 1.4 * ((v[i - 1]! + v[i + 1]! + v[i - size]! + v[i + size]!) / 4 - v[i]!);
    }
  }
}
const FILLED = 0.5;

/** Half the size, from four squares side by side. A sample is empty only if all four under it are. */
export function shrink(kids: (Float32Array | null)[]): Float32Array {
  const out = new Float32Array(TILE * TILE).fill(NaN), H = TILE / 2;
  kids.forEach((kid, k) => {
    if (!kid) return;
    const ox = (k & 1) * H, oy = (k >> 1) * H;
    for (let y = 0; y < H; y++) for (let x = 0, i = y * 2 * TILE, o = (oy + y) * TILE + ox; x < H; x++, i += 2, o++) {
      let s = 0, n = 0;
      for (const v of [kid[i]!, kid[i + 1]!, kid[i + TILE]!, kid[i + TILE + 1]!]) if (v === v) (s += v), n++;
      if (n) out[o] = s / n;
    }
  });
  return out;
}
/** The same for a picture, whose see-through parts don't count. */
export function shrinkPicture(kids: (Uint8ClampedArray | null)[]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(TILE * TILE * 4), H = TILE / 2, W = TILE * 4;
  kids.forEach((kid, k) => {
    if (!kid) return;
    const ox = (k & 1) * H, oy = (k >> 1) * H;
    for (let y = 0; y < H; y++) for (let x = 0; x < H; x++) {
      const i = y * 2 * W + x * 8, o = ((oy + y) * TILE + ox + x) * 4, a = kid[i + 3]!, b = kid[i + 7]!, c = kid[i + W + 3]!, d = kid[i + W + 7]!, t = a + b + c + d;
      if (!t) continue;
      for (let q = 0; q < 3; q++) out[o + q] = (kid[i + q]! * a + kid[i + 4 + q]! * b + kid[i + W + q]! * c + kid[i + W + 4 + q]! * d) / t;
      out[o + 3] = t / 4;
    }
  });
  return out;
}

/**
 * Makes every zoom from the finest up, holding only a few squares at a time. `tiles` are the finest squares that may have something in them.
 * Goes no further out than where the whole survey is a speck.
 */
export async function pyramid<T>(o: {
  z: number; tiles: [number, number][]; box: Box;
  leaf: (x: number, y: number) => T | null | Promise<T | null>; shrink: (kids: (T | null)[]) => T; keep: (z: number, x: number, y: number, tile: T) => Promise<void>;
  progress?: (fraction: number) => void;
}): Promise<number> {
  const size = Math.max(o.box[2] - o.box[0], o.box[3] - o.box[1]), low = Math.max(0, Math.min(o.z, Math.floor(Math.log2(64 / (size * TILE || 1))))), used = new Set<string>();
  for (const [x, y] of o.tiles) for (let z = o.z; z >= low; z--) used.add(`${z}/${x >> (o.z - z)}/${y >> (o.z - z)}`);
  let done = 0;
  const make = async (z: number, x: number, y: number): Promise<T | null> => {
    if (!used.has(`${z}/${x}/${y}`)) return null;
    let tile: T | null;
    if (z === o.z) {
      tile = await o.leaf(x, y);
      o.progress?.(++done / o.tiles.length);
    } else {
      const kids: (T | null)[] = [];
      for (let k = 0; k < 4; k++) kids.push(await make(z + 1, x * 2 + (k & 1), y * 2 + (k >> 1)));
      tile = kids.some(Boolean) ? o.shrink(kids) : null;
    }
    if (tile) await o.keep(z, x, y, tile);
    return tile;
  };
  for (const key of [...used].filter((k) => k.startsWith(`${low}/`))) await make(...(key.split("/").map(Number) as [number, number, number]));
  return low;
}
/** West, north, east and south, as fractions of the world. */
export type Box = [number, number, number, number];
export function boxOf(xs: Float64Array, ys: Float64Array): Box {
  let [w, n, e, s] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i]!, y = ys[i]!;
    if (x < w) w = x;
    if (x > e) e = x;
    if (y < n) n = y;
    if (y > s) s = y;
  }
  return [w, n, e, s];
}

/** Remembers which parts of the map a survey covers, on a grid of up to about 1,500 squares a side, to draw its outline from. */
export class Outline {
  readonly z: number;
  private readonly left: number;
  private readonly top: number;
  private readonly w: number;
  private readonly h: number;
  private readonly on: Uint8Array;
  private area = 0;
  constructor(box: Box, maxzoom: number) {
    const size = Math.max(box[2] - box[0], box[3] - box[1]) * TILE;
    this.z = Math.max(0, Math.min(maxzoom, Math.floor(Math.log2(1500 / (size || 1e-12)))));
    const side = TILE * 2 ** this.z;
    // Room to spare, because gaps are filled a little past the last point.
    [this.left, this.top] = [Math.floor(box[0] * side) - 8, Math.floor(box[1] * side) - 8];
    [this.w, this.h] = [Math.ceil(box[2] * side) + 9 - this.left, Math.ceil(box[3] * side) + 9 - this.top];
    this.on = new Uint8Array(this.w * this.h);
  }
  add(x: number, y: number, has: (i: number) => boolean) {
    const ox = x * TILE - this.left, oy = y * TILE - this.top;
    for (let r = Math.max(0, 1 - oy); r < TILE && r + oy < this.h - 1; r++) for (let q = Math.max(0, 1 - ox); q < TILE && q + ox < this.w - 1; q++) if (has(r * TILE + q)) {
      const i = (r + oy) * this.w + q + ox;
      if (!this.on[i]) this.area += (metresAt((r + y * TILE) / (TILE * 2 ** this.z)) / (TILE * 2 ** this.z)) ** 2;
      this.on[i] = 1;
    }
  }
  /** In square metres. */
  get covered() {
    return this.area;
  }
  /** The outer edges as rings of longitude and latitude, the biggest first. */
  rings(): [number, number][][] {
    const { w, on } = this, seen = new Uint8Array(on.length), side = TILE * 2 ** this.z, found: { ring: [number, number][]; size: number }[] = [];
    const is = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < this.h && on[y * w + x]! > 0;
    // Walks around each patch with it on the right, starting from its top edge.
    const steps = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const;
    for (let y = 0; y < this.h; y++) for (let x = 0; x < w; x++) {
      if (!is(x, y) || is(x, y - 1) || seen[y * w + x]) continue;
      const ring: [number, number][] = [];
      let [cx, cy, d, size] = [x, y, 0, 0];
      do {
        if (d === 0) seen[cy * w + cx] = 1;
        ring.push([cx, cy]);
        const [dx, dy] = steps[d]!;
        size += cx * dy - cy * dx;
        [cx, cy] = [cx + dx, cy + dy];
        // The two squares ahead of this corner decide where the edge goes.
        const right = d === 0 ? is(cx, cy) : d === 1 ? is(cx - 1, cy) : d === 2 ? is(cx - 1, cy - 1) : is(cx, cy - 1), left = d === 0 ? is(cx, cy - 1) : d === 1 ? is(cx, cy) : d === 2 ? is(cx - 1, cy) : is(cx - 1, cy - 1);
        d = left ? (d + 3) % 4 : right ? d : (d + 1) % 4;
      } while (cx !== x || cy !== y || d !== 0);
      // Holes run the other way.
      if (size > 0) found.push({ ring, size });
    }
    found.sort((a, b) => b.size - a.size);
    return found.filter((f, i) => i < 60 && f.size > found[0]!.size * 0.002).map((f) => simplify(f.ring, 1.1)).filter((r) => r.length > 2)
      .map((r) => r.map(([px, py]) => fromWorld([(px + this.left) / side, (py + this.top) / side] as World).map((v) => Number(v.toFixed(7))) as [number, number]));
  }
}

/** Drops corners that are within so far of a straight line. */
export function simplify(ring: [number, number][], tolerance: number): [number, number][] {
  if (ring.length < 5) return ring;
  // A ring has no ends, so it's cut at the corner furthest from the first.
  let far = 0, most = -1;
  ring.forEach(([x, y], i) => {
    const d = (x - ring[0]![0]) ** 2 + (y - ring[0]![1]) ** 2;
    if (d > most) [most, far] = [d, i];
  });
  const line = [...ring, ring[0]!], keep = new Uint8Array(line.length), todo: [number, number][] = [[0, far], [far, line.length - 1]];
  keep[0] = keep[far] = 1;
  while (todo.length) {
    const [a, b] = todo.pop()!, [ax, ay] = line[a]!, [bx, by] = line[b]!, l = Math.hypot(bx - ax, by - ay) || 1;
    let worst = tolerance, at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((line[i]![0] - ax) * (by - ay) - (line[i]![1] - ay) * (bx - ax)) / l;
      if (d > worst) [worst, at] = [d, i];
    }
    if (at > 0) (keep[at] = 1), todo.push([a, at], [at, b]);
  }
  return line.filter((_, i) => keep[i] && i < line.length - 1);
}
/** The tightest ring around everything that has no dents, for surveys that are only lines or scattered points. */
export function hull(xs: Float64Array, ys: Float64Array): [number, number][] {
  // Only the furthest point in each direction can matter, so most are passed over.
  const best = new Map<number, number>();
  for (let k = 0; k < 256; k++) {
    const c = Math.cos((k / 128) * Math.PI), s = Math.sin((k / 128) * Math.PI);
    let top = -Infinity, at = 0;
    for (let i = 0, step = Math.max(1, Math.floor(xs.length / 200_000)); i < xs.length; i += step) {
      const d = xs[i]! * c + ys[i]! * s;
      if (d > top) (top = d), (at = i);
    }
    best.set(at, k);
  }
  return [...best].sort((a, b) => a[1] - b[1]).map(([i]) => fromWorld([xs[i]!, ys[i]!]).map((v) => Number(v.toFixed(7))) as [number, number]);
}

export interface Numbers { count: number; min: number; max: number; mean: number; low: number; high: number; bars: number[] }
/** A summary, with how many fall in each of 40 equal steps from the lowest to the highest. `low` and `high` leave out the last 2% at each end. */
export function summary(vs: Float32Array): Numbers {
  let min = Infinity, max = -Infinity, sum = 0, count = 0;
  for (const v of vs) if (v === v) {
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
    count++;
  }
  if (!count) return { count: 0, min: 0, max: 0, mean: 0, low: 0, high: 0, bars: [] };
  const fine = new Float64Array(4000), k = max > min ? 4000 / (max - min) : 0;
  for (const v of vs) if (v === v) fine[Math.min(3999, Math.floor((v - min) * k))]!++;
  const cut = (share: number) => {
    let n = 0;
    for (let i = 0; i < 4000; i++) if ((n += fine[i]!) >= share * count) return min + ((i + 0.5) / 4000) * (max - min);
    return max;
  };
  return { count, min, max, mean: sum / count, low: cut(0.02), high: cut(0.98), bars: Array.from({ length: 40 }, (_, b) => fine.subarray(b * 100, b * 100 + 100).reduce((a, n) => a + n, 0)) };
}
