import { fromWorld, metresAt, toWorld, type World } from "./project.ts";
import { decodeGrid, TILE } from "./tiles.ts";

/** Reads back the surface that was made from a survey, to work something new out of it. */
export interface Kept { id: number; minzoom: number; maxzoom: number; bounds: [number, number, number, number] }
export type Get = (z: number, x: number, y: number) => Promise<Uint8Array | null>;

const HELD = 48;
export class Stored {
  private readonly held = new Map<string, Promise<Float32Array | null>>();
  /** Metres that the width of the world is worth where this is. */
  readonly metres: number;
  readonly box: [number, number, number, number];
  constructor(readonly of: Kept, private readonly get: Get) {
    const [w, s, e, n] = of.bounds, [x0, y1] = toWorld(w, s), [x1, y0] = toWorld(e, n);
    this.box = [x0, y0, x1, y1];
    this.metres = metresAt((y0 + y1) / 2);
  }
  /** Metres across one sample. */
  cell = (z: number) => this.metres / (TILE * 2 ** z);
  tile(z: number, x: number, y: number): Promise<Float32Array | null> {
    const k = 2 ** z, [w, n, e, s] = this.box;
    if (z < this.of.minzoom || z > this.of.maxzoom || x + 1 <= w * k - 0.1 || x >= e * k + 0.1 || y + 1 <= n * k - 0.1 || y >= s * k + 0.1) return Promise.resolve(null);
    const key = `${z}/${x}/${y}`;
    let t = this.held.get(key);
    if (t) this.held.delete(key);
    else t = this.get(z, x, y).then((b) => b && decodeGrid(b));
    this.held.set(key, t);
    if (this.held.size > HELD) this.held.delete(this.held.keys().next().value!);
    return t;
  }
  /** The squares that have something in them, found from the coarsest down. */
  async tiles(z: number): Promise<[number, number][]> {
    const k = 2 ** this.of.minzoom, [w, n, e, s] = this.box;
    let list: [number, number][] = [];
    for (let y = Math.floor(n * k); y <= Math.floor(s * k); y++) for (let x = Math.floor(w * k); x <= Math.floor(e * k); x++) list.push([x, y]);
    for (let at = this.of.minzoom; ; at++) {
      const next: [number, number][] = [], here: [number, number][] = [];
      for (const [x, y] of list) {
        const t = await this.tile(at, x, y);
        if (!t) continue;
        here.push([x, y]);
        // Only quarters that aren't empty are looked into.
        const quarter = [false, false, false, false];
        for (let i = 0; i < t.length; i++) if (t[i] === t[i]) quarter[(i % TILE >= TILE / 2 ? 1 : 0) + (i >= t.length / 2 ? 2 : 0)] = true;
        quarter.forEach((has, q) => { if (has) next.push([x * 2 + (q & 1), y * 2 + (q >> 1)]); });
      }
      if (at >= z) return here;
      if (at === z - 1) return next;
      list = next;
    }
  }
  /** Any rectangle of samples, given by its place among all those of a zoom. NaN where there's nothing. */
  async window(z: number, left: number, top: number, w: number, h: number): Promise<Float32Array> {
    const out = new Float32Array(w * h).fill(NaN);
    for (let ty = Math.floor(top / TILE); ty * TILE < top + h; ty++) for (let tx = Math.floor(left / TILE); tx * TILE < left + w; tx++) {
      const t = await this.tile(z, tx, ty);
      if (!t) continue;
      const x0 = Math.max(left, tx * TILE), x1 = Math.min(left + w, (tx + 1) * TILE);
      for (let y = Math.max(top, ty * TILE); y < Math.min(top + h, (ty + 1) * TILE); y++) out.set(t.subarray((y - ty * TILE) * TILE + x0 - tx * TILE, (y - ty * TILE) * TILE + x1 - tx * TILE), (y - top) * w + x0 - left);
    }
    return out;
  }
  /** The same at zooms finer than it's kept at, or coarser than that, from the nearest there is. */
  async like(z: number, left: number, top: number, w: number, h: number): Promise<Float32Array> {
    if (z >= this.of.minzoom && z <= this.of.maxzoom) return this.window(z, left, top, w, h);
    if (z < this.of.minzoom) return new Float32Array(w * h).fill(NaN);
    const k = 2 ** (z - this.of.maxzoom), x0 = Math.floor(left / k) - 1, y0 = Math.floor(top / k) - 1, sw = Math.ceil(w / k) + 4, sh = Math.ceil(h / k) + 4;
    return stretch(await this.window(this.of.maxzoom, x0, y0, sw, sh), sw, sh, (left + 0.5) / k - 0.5 - x0, (top + 0.5) / k - 0.5 - y0, 1 / k, w, h);
  }
  /**
   * The seabed as it would be without anything small on it: a flat but tilted sheet laid through everything within `radius` metres of each sample.
   * Being tilted, it doesn't mistake a slope for something, even at the edge of a survey.
   */
  async around(z: number, left: number, top: number, w: number, h: number, radius: number): Promise<Float32Array> {
    const down = Math.min(z - this.of.minzoom, Math.max(0, Math.floor(Math.log2(radius / 4 / this.cell(z))))), k = 2 ** down, zb = z - down, r = Math.max(1, Math.round(radius / this.cell(zb))), pad = r + 3;
    const x0 = Math.floor(left / k) - pad, y0 = Math.floor(top / k) - pad, sw = Math.ceil(w / k) + 2 * pad + 2, sh = Math.ceil(h / k) + 2 * pad + 2;
    return stretch(sheet(await this.window(zb, x0, y0, sw, sh), sw, sh, r), sw, sh, (left + 0.5) / k - 0.5 - x0, (top + 0.5) / k - 0.5 - y0, 1 / k, w, h);
  }
}
export const lngLat = (z: number, x: number, y: number): [number, number] => fromWorld([x / (TILE * 2 ** z), y / (TILE * 2 ** z)] as World);

/** Samples a grid between its values. Beside a gap the values that are there count for all of it. */
function stretch(v: Float32Array, sw: number, sh: number, fromX: number, fromY: number, step: number, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let y = 0, o = 0; y < h; y++) {
    const fy = Math.min(sh - 1.001, Math.max(0, fromY + y * step)), j = Math.floor(fy), b = fy - j;
    for (let x = 0; x < w; x++, o++) {
      const fx = Math.min(sw - 1.001, Math.max(0, fromX + x * step)), i = j * sw + Math.floor(fx), a = fx - Math.floor(fx);
      let s = 0, t = 0;
      const add = (q: number, k: number) => { if (q === q) (s += q * k), (t += k); };
      add(v[i]!, (1 - a) * (1 - b));
      add(v[i + 1]!, a * (1 - b));
      add(v[i + sw]!, (1 - a) * b);
      add(v[i + sw + 1]!, a * b);
      out[o] = t > 0.01 ? s / t : NaN;
    }
  }
  return out;
}
/** The height at each sample of the plane that fits best through all those within `r` of it, square by square. */
function sheet(v: Float32Array, w: number, h: number, r: number): Float32Array {
  // Running totals make the size of the square not matter.
  const N = 9, W = w + 1, sums = Array.from({ length: N }, () => new Float64Array(W * (h + 1)));
  let middle = 0, n = 0;
  for (const q of v) if (q === q) (middle += q), n++;
  middle /= n || 1;
  const row = new Float64Array(N);
  for (let y = 0; y < h; y++) {
    row.fill(0);
    for (let x = 0; x < w; x++) {
      const q = v[y * w + x]! - middle, X = x - w / 2, Y = y - h / 2;
      if (q === q) {
        const all = [1, X, Y, X * X, X * Y, Y * Y, q, q * X, q * Y];
        for (let k = 0; k < N; k++) row[k]! += all[k]!;
      }
      const i = (y + 1) * W + x + 1;
      for (let k = 0; k < N; k++) sums[k]![i] = sums[k]![i - W]! + row[k]!;
    }
  }
  const out = new Float32Array(w * h).fill(NaN), t = new Float64Array(N);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), y0 = Math.max(0, y - r) * W, y1 = Math.min(h, y + r + 1) * W;
    for (let k = 0; k < N; k++) t[k] = sums[k]![y1 + x1]! - sums[k]![y0 + x1]! - sums[k]![y1 + x0]! + sums[k]![y0 + x0]!;
    const c = t[0]!;
    if (c < 0.5) continue;
    // Measured from the sample itself, so that the answer is just the plane's height there.
    const X = x - w / 2, Y = y - h / 2, mx = t[1]! / c, my = t[2]! / c, mq = t[6]! / c, xx = t[3]! / c - mx * mx, xy = t[4]! / c - mx * my, yy = t[5]! / c - my * my, qx = t[7]! / c - mq * mx, qy = t[8]! / c - mq * my, det = xx * yy - xy * xy;
    out[y * w + x] = middle + mq + (c > 5 && det > 0.02 * (xx + yy) ** 2 ? ((qx * yy - qy * xy) * (X - mx) + (qy * xx - qx * xy) * (Y - my)) / det : 0);
  }
  return out;
}

export interface Search {
  /** How far it has to stand out, in metres or in the readings' own unit. */
  least: number;
  /** Shortest and longest, in metres. */
  from: number;
  to: number;
  what: "up" | "down" | "both";
}
export interface Find {
  at: [number, number];
  /** How far it stands out from the seabed around it. Negative for a hollow. For readings, the whole swing from lowest to highest. */
  rise: number;
  /** Its highest point, or the reading furthest from normal. */
  top: number;
  length: number;
  width: number;
  /** Which way it lies, in degrees from north, below 180. */
  bearing: number;
}
export const MOST_FINDS = 500;
/** Looks for things that stand out from the seabed around them, or readings that stand out from those around them. */
export async function find(s: Stored, o: Search, readings: boolean, tell: (f: number) => void, stopped: () => boolean): Promise<{ list: Find[]; total: number }> {
  // Small things are looked for against the seabed close by, and large ones against more of it, so that a wreck beside a reef isn't taken for part of it.
  const sizes = [o.to];
  while (sizes.at(-1)! / 2.2 > o.from * 1.5 && sizes.length < 6) sizes.push(sizes.at(-1)! / 2.2);
  const all: Find[] = [];
  for (const [i, to] of sizes.entries()) all.push(...(await scan(s, { ...o, to, from: i === sizes.length - 1 ? o.from : to / 3 }, readings, (f) => tell((i + f) / sizes.length), stopped)));
  const worth = (f: Find) => Math.abs(f.rise) * Math.sqrt(f.length * f.width), across = Math.cos((s.of.bounds[1] * Math.PI) / 180) * 111_320, kept: Find[] = [], near = new Map<string, Find[]>();
  // The same thing found at two sizes counts once.
  for (const f of all.sort((a, b) => worth(b) - worth(a))) {
    const x = f.at[0] * across, y = f.at[1] * 110_950, cx = Math.floor(x / o.to), cy = Math.floor(y / o.to);
    let twice = false;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) twice ||= !!near.get(`${cx + i}/${cy + j}`)?.some((g) => Math.hypot(g.at[0] * across - x, g.at[1] * 110_950 - y) < Math.max(f.length, g.length) * 0.75);
    if (twice) continue;
    kept.push(f);
    const key = `${cx}/${cy}`, there = near.get(key);
    if (there) there.push(f);
    else near.set(key, [f]);
  }
  return { list: kept.slice(0, MOST_FINDS), total: kept.length };
}
async function scan(s: Stored, o: Search, readings: boolean, tell: (f: number) => void, stopped: () => boolean): Promise<Find[]> {
  let z = s.of.minzoom;
  while (z < s.of.maxzoom && s.cell(z) > o.from / 4) z++;
  // Something as long as the longest has to fit beside the square being looked at.
  while (z > s.of.minzoom && (o.to * 1.3) / s.cell(z) > 300) z--;
  const cell = s.cell(z), pad = Math.min(300, Math.ceil((o.to * 1.3) / cell)), size = TILE + 2 * pad, tiles = await s.tiles(z), found: Find[] = [], seen = new Uint8Array(size * size);
  for (const [n, [tx, ty]] of tiles.entries()) {
    tell(n / tiles.length);
    if (stopped()) throw new Error("Stopped.");
    const left = tx * TILE - pad, top = ty * TILE - pad, v = await s.window(z, left, top, size, size), base = await s.around(z, left, top, size, size, o.to);
    for (let i = 0; i < v.length; i++) base[i] = v[i]! - base[i]!;
    seen.fill(0);
    const here: (Find & { x: number; y: number; mine: boolean })[] = [], stack: number[] = [];
    const starts: number[] = [];
    for (let i = 0; i < v.length; i++) if (Math.abs(base[i]!) >= o.least * 0.8 && (readings || o.what === "both" || (o.what === "up") === base[i]! > 0)) starts.push(i);
    // The highest first, each reaching down to well above the seabed around it, so that one thing doesn't run into the next.
    for (const i of starts.sort((a, b) => Math.abs(base[b]!) - Math.abs(base[a]!))) {
      if (seen[i]) continue;
      const d = base[i]!, sign = d > 0 ? 1 : -1, low = Math.max(o.least, Math.abs(d)) * 0.4;
      const cells: number[] = [];
      let edge = false, peak = i;
      stack.push(i);
      seen[i] = 1;
      while (stack.length) {
        const c = stack.pop()!, x = c % size, y = (c - x) / size;
        cells.push(c);
        if (base[c]! * sign > base[peak]! * sign) peak = c;
        if (!x || !y || x === size - 1 || y === size - 1) {
          edge = true;
          continue;
        }
        for (const q of [c - 1, c + 1, c - size, c + size, c - size - 1, c - size + 1, c + size - 1, c + size + 1]) if (!seen[q] && base[q]! * sign >= low) (seen[q] = 1), stack.push(q);
      }
      if (edge || cells.length < 3) continue;
      let sw = 0, mx = 0, my = 0, xx = 0, xy = 0, yy = 0;
      for (const c of cells) {
        const w = Math.abs(base[c]!), x = c % size, y = Math.floor(c / size);
        sw += w;
        mx += w * x;
        my += w * y;
      }
      mx /= sw;
      my /= sw;
      for (const c of cells) {
        const x = (c % size) - mx, y = Math.floor(c / size) - my;
        xx += x * x;
        xy += x * y;
        yy += y * y;
      }
      // Its longest direction, and how far it reaches along and across that.
      const turn = Math.atan2(2 * xy, xx - yy) / 2, ux = Math.cos(turn), uy = Math.sin(turn), along = [Infinity, -Infinity], across = [Infinity, -Infinity];
      for (const c of cells) {
        const x = (c % size) - mx, y = Math.floor(c / size) - my, a = x * ux + y * uy, b = y * ux - x * uy;
        along[0] = Math.min(along[0]!, a), (along[1] = Math.max(along[1]!, a)), (across[0] = Math.min(across[0]!, b)), (across[1] = Math.max(across[1]!, b));
      }
      const length = (along[1]! - along[0]! + 1) * cell, width = (across[1]! - across[0]! + 1) * cell;
      if (length > o.to || (!readings && length < o.from)) continue;
      // Measured again from the seabed close around it, because the first sheet was pulled up by the thing itself.
      const reach = (length / cell / 2) * 1.35 + 2, ring: number[] = [];
      for (let a = 0; a < 64; a++) for (const k of [1, 1.2]) {
        const x = Math.round(mx + Math.cos((a / 32) * Math.PI) * reach * k), y = Math.round(my + Math.sin((a / 32) * Math.PI) * reach * k), q = x >= 0 && y >= 0 && x < size && y < size ? base[y * size + x]! : NaN;
        if (q === q) ring.push(q);
      }
      ring.sort((a, b) => a - b);
      const rise = base[peak]! - (ring.length > 20 ? ring[ring.length >> 1]! : 0), px = peak % size, py = Math.floor(peak / size);
      if (rise * sign < o.least && !readings) continue;
      const own = (x: number, y: number) => x >= pad && y >= pad && x < pad + TILE && y < pad + TILE;
      here.push({ at: lngLat(z, left + mx + 0.5, top + my + 0.5), rise, top: v[peak]!, length, width, bearing: ((90 + (turn * 180) / Math.PI + 360) % 180), x: px, y: py, mine: own(px, py) });
    }
    if (!readings) found.push(...here.filter((f) => f.mine));
    else {
      // Iron pulls the field up on one side and down on the other, so a high and a low close together are one thing.
      const rest = here.sort((a, b) => Math.abs(b.rise) - Math.abs(a.rise)), used = new Set<object>();
      for (const f of rest) {
        if (used.has(f)) continue;
        used.add(f);
        const pair = rest.find((g) => !used.has(g) && g.rise * f.rise < 0 && Math.abs(g.rise) > Math.abs(f.rise) * 0.15 && Math.hypot(g.x - f.x, g.y - f.y) * cell < o.to);
        if (pair) used.add(pair);
        const swing = Math.abs(f.rise) + Math.abs(pair?.rise ?? 0);
        if (!f.mine || swing < o.least) continue;
        const [x, y] = pair ? [(f.x + pair.x) / 2, (f.y + pair.y) / 2] : [f.x, f.y], length = Math.max(f.length, pair ? Math.hypot(f.x - pair.x, f.y - pair.y) * cell + (f.length + pair.length) / 2 : 0);
        if (length >= o.from) found.push({ at: lngLat(z, left + x + 0.5, top + y + 0.5), rise: swing, top: f.top, length, width: f.width, bearing: f.bearing });
      }
    }
  }
  return found;
}

export interface Figures { min: number; max: number; mean: number; /** Square metres with something measured, and in all. */ measured: number; area: number; /** Cubic metres between the seabed and a level: what stands above it, and the room below it. */ above: number; below: number; level: number }
/** Works out figures for everything inside a ring. The level is halfway down unless it's given. */
export async function figures(s: Stored, ring: [number, number][], level: number | null): Promise<Figures | null> {
  const w = ring.map((p) => toWorld(...p)), xs = w.map((p) => p[0]), ys = w.map((p) => p[1]), box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const;
  let z = s.of.maxzoom;
  while (z > s.of.minzoom && (box[2] - box[0]) * (box[3] - box[1]) * (TILE * 2 ** z) ** 2 > 3e6) z--;
  const side = TILE * 2 ** z, left = Math.floor(box[0] * side), top = Math.floor(box[1] * side), width = Math.max(1, Math.ceil(box[2] * side) - left), height = Math.max(1, Math.ceil(box[3] * side) - top);
  if (width * height > 2e7) return null;
  const v = await s.window(z, left, top, width, height), cells: number[] = [], one = s.cell(z) ** 2;
  let all = 0;
  for (let y = 0; y < height; y++) {
    const py = (top + y + 0.5) / side, cuts: number[] = [];
    w.forEach(([ax, ay], i) => {
      const [bx, by] = w[(i + 1) % w.length]!;
      if (ay > py !== by > py) cuts.push((ax + ((py - ay) / (by - ay)) * (bx - ax)) * side - left);
    });
    cuts.sort((a, b) => a - b);
    for (let k = 0; k + 1 < cuts.length; k += 2) for (let x = Math.max(0, Math.ceil(cuts[k]! - 0.5)); x < Math.min(width, cuts[k + 1]! - 0.5); x++) {
      all++;
      const q = v[y * width + x]!;
      if (q === q) cells.push(q);
    }
  }
  if (!cells.length) return null;
  let min = Infinity, max = -Infinity, sum = 0;
  for (const q of cells) (min = Math.min(min, q)), (max = Math.max(max, q)), (sum += q);
  const mean = sum / cells.length, at = level ?? mean;
  let above = 0, below = 0;
  for (const q of cells) if (q > at) above += q - at;
  else below += at - q;
  return { min, max, mean, measured: cells.length * one, area: all * one, above: above * one, below: below * one, level: at };
}

export type Making = { make: "relief"; radius: number } | { make: "slope" } | { make: "difference"; other: Kept };
/** One square of something worked out from a surface. */
export function maker(s: Stored, other: Stored | null, m: Making): (x: number, y: number) => Promise<Float32Array | null> {
  const z = s.of.maxzoom;
  return async (x, y) => {
    const own = await s.tile(z, x, y);
    if (!own) return null;
    const left = x * TILE, top = y * TILE;
    let out: Float32Array;
    if (m.make === "slope") {
      const W = TILE + 2, v = await s.window(z, left - 1, top - 1, W, W), cell = s.cell(z);
      out = new Float32Array(TILE * TILE);
      const lean = (a: number, b: number, c: number) => (a === a && c === c ? (c - a) / 2 : a === a ? b - a : c === c ? c - b : NaN);
      for (let r = 0, o = 0; r < TILE; r++) for (let q = 0, i = (r + 1) * W + 1; q < TILE; q++, i++, o++) {
        const dx = lean(v[i - 1]!, v[i]!, v[i + 1]!), dy = lean(v[i - W]!, v[i]!, v[i + W]!);
        out[o] = v[i] === v[i] ? (Math.atan(Math.hypot(dx, dy) / cell) * 180) / Math.PI : NaN;
      }
    } else {
      const from = m.make === "relief" ? await s.around(z, left, top, TILE, TILE, m.radius) : await other!.like(z, left, top, TILE, TILE);
      out = own.map((v, i) => v - from[i]!);
    }
    return out.some((v) => v === v) ? out : null;
  };
}
