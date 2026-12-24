import { metresAt, type World } from "./project.ts";
import type { Log, Sample } from "./sonar.ts";
import type { Box } from "./surface.ts";
import { DataError } from "./table.ts";
import { TILE } from "./tiles.ts";

const RAD = Math.PI / 180;
/** Where the sonar went, evened out. Everything is listed in the order the pings were made. */
export interface Track {
  /** Which entries of the log's `nav` these are. */
  which: number[];
  x: Float64Array;
  y: Float64Array;
  /** Degrees from north that it was moving. */
  course: Float32Array;
  /** Which unbroken run each belongs to. */
  run: Int32Array;
}
/**
 * A plotter gives a position a few times a second and only to the nearest metre or so, while pings are far closer together.
 * This spreads the pings between the positions, and then evens out the steps that are left.
 */
export function track(log: Log, which: number[], to: (x: number, y: number) => World, layback = 0): Track {
  const { nav } = log, n = which.length, px = new Float64Array(n), py = new Float64Array(n), x = new Float64Array(n), y = new Float64Array(n), course = new Float32Array(n), run = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const [a, b] = to(nav.x[which[i]!]!, nav.y[which[i]!]!);
    if (!(a >= 0 && a < 1 && b >= 0 && b < 1)) throw new DataError("Some of the positions in this log aren't on the map. Check the coordinate system.");
    px[i] = a;
    py[i] = b;
  }
  const metres = metresAt(py[0] ?? 0.5);
  const flush = (from: number, end: number) => {
    // Straight lines between the places where the position changed. After the last of them it's taken to have kept going for as long as the one before.
    let last = from, before = from;
    for (let i = from + 1; i <= end; i++) {
      if (i < end && px[i] === px[last] && py[i] === py[last]) continue;
      for (let k = last; k < i; k++) {
        const t = i < end ? (k - last) / (i - last) : last > before ? 1 + Math.min(1, (k - last) / (last - before)) : 0, a = i < end ? last : before, b = i < end ? i : last;
        x[k] = px[a]! + (px[b]! - px[a]!) * t;
        y[k] = py[a]! + (py[b]! - py[a]!) * t;
      }
      before = last;
      last = i;
    }
    const time = (i: number) => nav.t[which[i]!]!, wide = Math.max(1, Math.min(60, Math.round((3000 * (end - from)) / Math.max(1, time(end - 1) - time(from)) / 2) || 3));
    for (const v of [x, y]) {
      const sum = new Float64Array(end - from + 1);
      for (let i = from; i < end; i++) sum[i - from + 1] = sum[i - from]! + (v[i]! - v[from]!);
      const first = v[from]!;
      // The window shrinks at the ends, so that they stay in place.
      for (let i = from; i < end; i++) {
        const r = Math.min(wide, i - from, end - 1 - i);
        v[i] = first + (sum[i - from + r + 1]! - sum[i - from - r]!) / (2 * r + 1);
      }
    }
    for (let i = from; i < end; i++) {
      let a = i, b = i;
      while ((a > from || b < end - 1) && Math.hypot(x[b]! - x[a]!, y[b]! - y[a]!) * metres < 2 && b - a < 400) {
        if (a > from) a--;
        if (b < end - 1) b++;
      }
      course[i] = (Math.atan2(x[b]! - x[a]!, -(y[b]! - y[a]!)) / RAD + 360) % 360;
    }
    if (layback) for (let i = from; i < end; i++) {
      x[i]! -= (Math.sin(course[i]! * RAD) * layback) / metres;
      y[i]! += (Math.cos(course[i]! * RAD) * layback) / metres;
    }
  };
  let from = 0, runs = 0;
  for (let i = 1; i <= n; i++) {
    const t = i < n ? nav.t[which[i]!]! - nav.t[which[i - 1]!]! : 0;
    if (i === n || Math.hypot(px[i]! - px[i - 1]!, py[i]! - py[i - 1]!) * metres > 60 || t > 20_000 || t < -5000) {
      flush(from, i);
      runs++;
      from = i;
    }
    if (i < n) run[i] = runs;
  }
  return { which, x, y, course, run };
}

/** Browns, from shadow to the strongest echo, because eyes tell more of those apart than greys. */
const BRONZE = [[8, 5, 3], [62, 34, 12], [133, 80, 26], [204, 143, 62], [246, 209, 132], [255, 250, 226]] as const;
export const TONES = Uint8ClampedArray.from({ length: 256 * 3 }, (_, i) => {
  const at = (Math.floor(i / 3) / 255) * (BRONZE.length - 1), k = Math.min(BRONZE.length - 2, Math.floor(at));
  return BRONZE[k]![i % 3]! + (BRONZE[k + 1]![i % 3]! - BRONZE[k]![i % 3]!) * (at - k);
});
const SIZE: Record<Sample, number> = { u8: 1, u16: 2, u32: 4, f32: 4, i16pair: 4 };

interface Segment { a: number; b: number; line: number }
const BINS = 160, MOST = 6000;
/** Lays the two sides of a side scan sonar along the seabed, as one picture. */
export class Mosaic {
  readonly z: number;
  readonly box: Box;
  /** Metres across one sample of the picture. */
  readonly cell: number;
  private readonly side: number;
  private readonly segments: Segment[] = [];
  private readonly at = new Map<string, number[]>();
  /** How high the sonar was at each echo, in metres. */
  readonly high: Float32Array;
  /** Where each entry of the log's `nav` is on the track. */
  readonly spot = new Map<number, number>();
  private gains: [Float32Array, Float32Array] = [new Float32Array(BINS), new Float32Array(BINS)];
  private readonly turned: [boolean, boolean] = [false, false];
  private readonly cache = new Map<number, Float32Array>();
  private readonly metres: number;
  readonly list: number[];

  constructor(private readonly log: Log, private readonly tr: Track, private readonly o: { compass: boolean; swap: boolean }) {
    const b = log.beams, bands = new Map<number, number>();
    for (const v of b.band) bands.set(v, (bands.get(v) ?? 0) + 1);
    // Two frequencies cover the same ground, and the higher shows more.
    const band = Math.max(...[...bands].filter(([, c]) => c > b.band.length / 5).map(([v]) => v));
    tr.which.forEach((n, i) => this.spot.set(n, i));
    this.list = b.band.flatMap((v, i) => (v === band && this.spot.has(b.nav[i]!) ? [i] : []));
    if (this.list.length < 10) throw new DataError("There are no side scan echoes in this log.");
    this.metres = metresAt(tr.y[0]!);
    this.high = this.heights();
    const steps: number[] = [], last: (number | undefined)[] = [], lines = [0, 0];
    let count = 0;
    const begun = [0, 0];
    for (const i of this.list) {
      const s = b.side[i]! < 0 ? 0 : 1, before = last[s];
      last[s] = i;
      if (before === undefined) continue;
      const p = this.spot.get(b.nav[before]!)!, q = this.spot.get(b.nav[i]!)!, d = Math.hypot(tr.x[q]! - tr.x[p]!, tr.y[q]! - tr.y[p]!) * this.metres, turn = angle(this.heading(q), this.heading(p));
      if (tr.run[p] !== tr.run[q] || d > 8 || Math.abs(turn) > 12 || Math.abs(b.range[i]! - b.range[before]!) > b.range[i]! * 0.2) {
        lines[s] = ++count;
        begun[s] = q;
        continue;
      }
      // One line ends where it has turned away from how it started, so that going back over the same ground doesn't blur it.
      if (Math.abs(angle(this.heading(q), this.heading(begun[s]!))) > 35) (lines[s] = ++count), (begun[s] = q);
      if (d > 0) steps.push(d);
      this.segments.push({ a: before, b: i, line: lines[s]! * 2 + s });
    }
    if (!this.segments.length) throw new DataError("The sonar didn't move while this was recorded, so there's nothing to lay out.");
    steps.sort((x, y) => x - y);
    const ranges = this.list.map((i) => b.range[i]!).sort((x, y) => x - y), range = ranges[ranges.length >> 1]!, along = steps[Math.floor(steps.length * 0.6)] ?? 0.2, across = (range / (b.count[this.list[0]!]! || 1000)) * 3;
    const cell = Math.min(1, Math.max(0.04, along / 2, across));
    this.z = Math.min(20, Math.max(0, Math.round(Math.log2(this.metres / (TILE * cell)))));
    this.side = TILE * 2 ** this.z;
    this.cell = this.metres / this.side;
    let box: Box = [1, 1, 0, 0];
    this.segments.forEach((s, k) => {
      const xs: number[] = [], ys: number[] = [];
      for (const i of [s.a, s.b]) {
        const p = this.spot.get(b.nav[i]!)!, [dx, dy] = this.across(i), far = (this.reach(i) / this.metres);
        xs.push(tr.x[p]!, tr.x[p]! + dx * far);
        ys.push(tr.y[p]!, tr.y[p]! + dy * far);
      }
      const [w, n, e, t] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      box = [Math.min(box[0], w), Math.min(box[1], n), Math.max(box[2], e), Math.max(box[3], t)];
      const c = 2 ** this.z;
      for (let y = Math.floor(n * c); y <= Math.floor(t * c); y++) for (let x = Math.floor(w * c); x <= Math.floor(e * c); x++) {
        const key = `${x}/${y}`, there = this.at.get(key);
        if (there) there.push(k);
        else this.at.set(key, [k]);
      }
    });
    this.box = box;
    if (this.at.size > 60_000) throw new DataError("This log covers too much ground to lay out at once. Load it in parts.");
  }
  get tiles() {
    return [...this.at.keys()].map((k) => k.split("/").map(Number) as [number, number]);
  }
  heading(p: number): number {
    const h = this.o.compass ? this.log.nav.heading[this.tr.which[p]!]! : NaN;
    return h === h ? h : this.tr.course[p]!;
  }
  /** -1 when the sides were recorded the wrong way around. */
  get starboard() {
    return this.o.swap ? -1 : 1;
  }
  /** Which way a side looks, in shares of the world for each metre. */
  across(i: number): [number, number] {
    const h = this.heading(this.spot.get(this.log.beams.nav[i]!)!) * RAD, s = this.log.beams.side[i]! * (this.o.swap ? -1 : 1);
    return [Math.cos(h) * s, Math.sin(h) * s];
  }
  private reach(i: number) {
    const r = this.log.beams.range[i]!, h = this.high[i] || 0;
    return this.log.beams.flat[i] ? r : Math.sqrt(Math.max(0, r * r - h * h));
  }
  /** How high the sonar was at each ping. A wrong reading here and there is replaced by the middle one of those around it. */
  private heights() {
    const { nav, beams } = this.log, out = new Float32Array(beams.nav.length);
    let good: number[] = [];
    for (const i of this.list) {
      const v = nav.high[beams.nav[i]!]!;
      if (v > 0) good.push(v);
      if (good.length > 21) good.shift();
      out[i] = good.length ? [...good].sort((a, b) => a - b)[good.length >> 1]! : NaN;
    }
    good = [];
    return out;
  }
  /** Reads the echoes of one side and spreads them evenly over the seabed, without the water between the sonar and it. */
  private open(list: number[]) {
    return this.fetch(list, this.cache, (i, raw, from) => this.lay(i, raw, from));
  }
  private async fetch(list: number[], cache: Map<number, Float32Array>, lay: (i: number, raw: DataView, from: number) => Float32Array) {
    const { beams: b, files, sample } = this.log, bytes = SIZE[sample], want = list.filter((i) => !cache.has(i)).sort((p, q) => b.file[p]! - b.file[q]! || b.at[p]! - b.at[q]!);
    for (let k = 0; k < want.length; ) {
      // Echoes that lie close together in the file are fetched together.
      let end = k + 1;
      const first = want[k]!, from = b.at[first]!;
      while (end < want.length && b.file[want[end]!] === b.file[first] && b.at[want[end]!]! - from < 6 << 20) end++;
      const last = want[end - 1]!, raw = new DataView(await files[b.file[first]!]!.slice(from, b.at[last]! + b.count[last]! * bytes).arrayBuffer());
      for (; k < end; k++) cache.set(want[k]!, lay(want[k]!, raw, b.at[want[k]!]! - from));
    }
    // The oldest go first, but never one that's needed now.
    const now = new Set(list);
    if (cache.size > MOST) for (const i of cache.keys()) if (!now.has(i) && cache.delete(i) && cache.size <= MOST) break;
  }
  private heard = { cell: 0, flat: false, cache: new Map<number, Float32Array>() };
  /** Echoes from the sonar outwards, `cell` metres apart. Unless they're laid flat, that's straight through the water, as they were heard. Gains even out near and far. */
  async echoes(list: number[], cell: number, flat: boolean): Promise<Map<number, Float32Array>> {
    if (this.heard.cell !== cell || this.heard.flat !== flat) this.heard = { cell, flat, cache: new Map() };
    const { cache } = this.heard;
    await this.fetch(list, cache, (i, raw, from) => {
      const v = this.lay(i, raw, from, cell, flat), gain = this.gains[this.log.beams.side[i]! < 0 ? 0 : 1], h = this.log.beams.flat[i] ? 0 : this.high[i] || 0, far = this.reach(i);
      for (let g = 0; g < v.length; g++) {
        const s = (g + 0.5) * cell, u = (flat ? s : Math.sqrt(Math.max(0, s * s - h * h))) / far;
        v[g]! /= gain[Math.min(BINS - 1, Math.floor(u * BINS))]!;
      }
      return v;
    });
    return cache;
  }
  private lay(i: number, raw: DataView, from: number, cell = this.cell, flat = true): Float32Array {
    const { beams: b, sample } = this.log, n = b.count[i]!, bytes = SIZE[sample], range = b.range[i]!, size = Math.max(1, Math.ceil((flat ? this.reach(i) : range) / cell)), sum = new Float32Array(size), hits = new Uint16Array(size), h = b.flat[i] || !flat ? 0 : this.high[i] || 0, s = b.side[i]! < 0 ? 0 : 1, outside = b.outside[i]! !== this.turned[s];
    const read = sample === "u8" ? (o: number) => raw.getUint8(o) : sample === "u16" ? (o: number) => raw.getUint16(o, true) : sample === "u32" ? (o: number) => raw.getUint32(o, true) : sample === "f32" ? (o: number) => Math.abs(raw.getFloat32(o, true)) : (o: number) => Math.hypot(raw.getInt16(o, true), raw.getInt16(o + 2, true));
    for (let k = 0; k < n; k++) {
      const slant = ((k + 0.5) / n) * range;
      if (slant <= h) continue;
      const g = Math.floor(Math.sqrt(slant * slant - h * h) / cell);
      if (g >= size) break;
      sum[g]! += read(from + (outside ? n - 1 - k : k) * bytes);
      hits[g]!++;
    }
    for (let g = 0, last = NaN; g < size; g++) last = sum[g] = hits[g] ? sum[g]! / hits[g]! : last;
    return sum;
  }
  /** When the log doesn't say how high the sonar was, the first strong echo does: before it there's only water. */
  private async sound() {
    const b = this.log.beams, { sample, files } = this.log, bytes = SIZE[sample], found: number[] = [], tape = new Map<number, { from: number; view: DataView }>();
    const read = sample === "u8" ? (d: DataView, o: number) => d.getUint8(o) : sample === "u16" ? (d: DataView, o: number) => d.getUint16(o, true) : sample === "u32" ? (d: DataView, o: number) => d.getUint32(o, true) : sample === "f32" ? (d: DataView, o: number) => Math.abs(d.getFloat32(o, true)) : (d: DataView, o: number) => Math.hypot(d.getInt16(o, true), d.getInt16(o + 2, true));
    // The port side may be written either way round, so the starboard side is used for both.
    const star = this.list.filter((i) => b.side[i]! > 0);
    for (const i of star.length ? star : this.list) {
      const f = b.file[i]!, at = b.at[i]!, n = b.count[i]!, size = n * bytes;
      let t = tape.get(f);
      if (!t || at < t.from || at + size > t.from + t.view.byteLength) tape.set(f, (t = { from: at, view: new DataView(await files[f]!.slice(at, at + Math.max(size, 4 << 20)).arrayBuffer()) }));
      const w = Math.max(3, Math.round(n / 150)), blocks = Math.floor(n / w), v = new Float32Array(blocks);
      for (let k = 0; k < blocks; k++) {
        let s = 0;
        for (let j = 0; j < w; j++) s += read(t.view, at - t.from + (b.outside[i] ? n - 1 - k * w - j : k * w + j) * bytes);
        v[k] = s / w;
      }
      const usual = v.reduce((a, x) => a + x, 0) / blocks;
      let quiet = v[3]!, k = 4;
      for (; k < blocks * 0.8; k++) {
        if (v[k]! > quiet * 2.5 && v[k]! > usual * 0.5 && v[k + 1]! > usual * 0.5) break;
        quiet += (v[k]! - quiet) * 0.2;
      }
      found.push(i);
      this.high[i] = k < blocks * 0.8 ? ((k * w) / n) * b.range[i]! : NaN;
    }
    // One wrong echo is outvoted by the pings around it.
    const raw = found.map((i) => this.high[i]!);
    found.forEach((i, k) => {
      const near = raw.slice(Math.max(0, k - 20), k + 21).filter((v) => v === v).sort((p, q) => p - q);
      this.high[i] = near[near.length >> 1] ?? 0;
    });
    let last = this.high[found[0]!]!;
    if (star.length) for (const i of this.list) if (b.side[i]! > 0) last = this.high[i]!;
    else this.high[i] = last;
  }
  /** Finds how strong echoes usually are at each distance, so that near and far look alike. */
  async prepare() {
    if (this.list.filter((i) => this.high[i]! > 0).length < this.list.length / 2 && !this.log.beams.flat[this.list[0]!]) await this.sound();
    const b = this.log.beams, some = [-1, 1].flatMap((s) => { const one = this.list.filter((i) => b.side[i] === s), step = Math.max(1, Math.floor(one.length / 800)); return one.filter((_, k) => k % step === 0); }), profiles = () => [0, 1].map((s) => {
      const sum = new Float64Array(BINS), hits = new Float64Array(BINS);
      for (const i of some) if ((b.side[i]! < 0 ? 0 : 1) === s) {
        const v = this.cache.get(i)!, k = BINS / v.length;
        for (let g = 0; g < v.length; g++) if (v[g] === v[g]) (sum[Math.floor(g * k)]! += v[g]!), hits[Math.floor(g * k)]!++;
      }
      return Float32Array.from(sum, (v, i) => (hits[i] ? v / hits[i]! : NaN));
    }) as [Float32Array, Float32Array];
    await this.open(some);
    let [port, star] = profiles();
    // Not every maker writes the port side from the outside in. Both sides look out over the same kind of seabed, so they should be alike.
    if (this.log.system === "XTF" && likeness(port, star) < likeness(Float32Array.from(port).reverse(), star) - 0.1) {
      this.turned[0] = true;
      this.cache.clear();
      await this.open(some);
      [port, star] = profiles();
    }
    this.gains = [even(port), even(star)];
    // Every ping can also be louder or softer as a whole, but that's often the seabed itself, so it's left alone.
  }

  async picture(tx: number, ty: number): Promise<Uint8ClampedArray | null> {
    const segs = (this.at.get(`${tx}/${ty}`) ?? []).map((k) => this.segments[k]!).sort((p, q) => p.line - q.line || p.a - q.a);
    if (!segs.length) return null;
    const { beams: b } = this.log, { side, cell, tr } = this, left = tx * TILE, top = ty * TILE, N = TILE * TILE;
    const sum = new Float32Array(N), hits = new Float32Array(N), near = new Float32Array(N), best = new Float32Array(N), value = new Float32Array(N).fill(NaN);
    const merge = () => {
      for (let i = 0; i < N; i++) if (hits[i]) {
        const q = near[i]! / hits[i]!, v = sum[i]! / hits[i]!;
        // Where lines overlap, the one that saw it best is shown. Mixing them would blur small things.
        if (q > best[i]!) (best[i] = q), (value[i] = v);
        sum[i] = hits[i] = near[i] = 0;
      }
    };
    await this.open([...new Set(segs.flatMap((s) => [s.a, s.b]))]);
    let line = segs[0]!.line;
    for (const s of segs) {
      if (s.line !== line) merge(), (line = s.line);
      const p = this.spot.get(b.nav[s.a]!)!, q = this.spot.get(b.nav[s.b]!)!, va = this.cache.get(s.a)!, vb = this.cache.get(s.b)!, [ax, ay] = this.across(s.a), [bx, by] = this.across(s.b), size = Math.min(va.length, vb.length), gain = this.gains[b.side[s.a]! < 0 ? 0 : 1];
      const x0 = tr.x[p]! * side - left, y0 = tr.y[p]! * side - top, x1 = tr.x[q]! * side - left, y1 = tr.y[q]! * side - top;
      const steps = Math.max(1, Math.ceil(Math.max(Math.hypot(x1 - x0, y1 - y0), Math.hypot(x1 + bx * size - x0 - ax * size, y1 + by * size - y0 - ay * size)) / 0.75));
      for (let k = 0; k < steps; k++) {
        const t = (k + 0.5) / steps, x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t, dx = ax + (bx - ax) * t, dy = ay + (by - ay) * t;
        // Only the part of the line that crosses this square.
        let from = 0, to = size;
        for (const [o, d] of [[x, dx], [y, dy]] as const) {
          if (Math.abs(d) < 1e-6) {
            if (o < 0 || o >= TILE) to = 0;
          } else (from = Math.max(from, Math.min(-o / d, (TILE - o) / d))), (to = Math.min(to, Math.max(-o / d, (TILE - o) / d)));
        }
        for (let g = Math.max(0, Math.floor(from)) + 0.25; g < to; g += 0.75) {
          const j = Math.floor(g), va1 = va[j]!, vb1 = vb[j]!, v = va1 === va1 && vb1 === vb1 ? va1 * (1 - t) + vb1 * t : va1 === va1 ? va1 : vb1;
          if (v !== v) continue;
          const px = Math.floor(x + dx * g), py = Math.floor(y + dy * g);
          if (px < 0 || py < 0 || px >= TILE || py >= TILE) continue;
          const i = py * TILE + px, u = g / size;
          sum[i]! += v / gain[Math.min(BINS - 1, Math.floor(u * BINS))]!;
          near[i]! += u < 0.12 ? 0.1 + u * 7 : 1.05 - u * 0.6;
          hits[i]!++;
        }
      }
    }
    merge();
    const out = new Uint8ClampedArray(N * 4);
    let any = false;
    for (let y = 0, i = 0; y < TILE; y++) for (let x = 0; x < TILE; x++, i++) {
      let v = value[i]!;
      if (v !== v && x && y && x < TILE - 1 && y < TILE - 1) {
        // A pinhole between two pings.
        let s = 0, n = 0;
        for (const o of [-1, 1, -TILE, TILE, -TILE - 1, -TILE + 1, TILE - 1, TILE + 1]) if (value[i + o] === value[i + o]) (s += value[i + o]!), n++;
        if (n > 5) v = s / n;
      }
      if (v !== v) continue;
      any = true;
      const tone = Math.min(255, Math.round(255 * Math.min(1, v * 0.42) ** 0.75)) * 3;
      out[i * 4] = TONES[tone]!;
      out[i * 4 + 1] = TONES[tone + 1]!;
      out[i * 4 + 2] = TONES[tone + 2]!;
      out[i * 4 + 3] = 255;
    }
    return any ? out : null;
  }
  /** How high the sonar was at each ping, which is what it takes to work out how tall something is from its shadow. */
  get path(): { i: number; high: number }[] {
    const out = new Map<number, number>();
    for (const k of this.list) out.set(this.spot.get(this.log.beams.nav[k]!)!, this.high[k]!);
    return [...out].map(([i, high]) => ({ i, high }));
  }
}
const angle = (a: number, b: number) => ((((a - b) % 360) + 540) % 360) - 180;
/** How alike two rows of numbers are in shape, from -1 to 1. */
function likeness(a: Float32Array, b: Float32Array) {
  let n = 0, sa = 0, sb = 0, aa = 0, bb = 0, ab = 0;
  for (let i = 0; i < a.length; i++) if (a[i] === a[i] && b[i] === b[i]) n++, (sa += a[i]!), (sb += b[i]!), (aa += a[i]! ** 2), (bb += b[i]! ** 2), (ab += a[i]! * b[i]!);
  return (ab - (sa * sb) / n) / (Math.sqrt((aa - sa ** 2 / n) * (bb - sb ** 2 / n)) || 1) || 0;
}
/** Smooths the usual strengths, and fills in distances that nothing came from. */
function even(v: Float32Array) {
  const out = new Float32Array(v.length), known = v.filter((x) => x === x && x > 0), all = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 1;
  for (let i = 0; i < v.length; i++) {
    let s = 0, n = 0;
    for (let k = Math.max(0, i - 4); k <= Math.min(v.length - 1, i + 4); k++) if (v[k] === v[k] && v[k]! > 0) (s += v[k]!), n++;
    // A distance with next to no echo isn't turned up until it's only noise.
    out[i] = Math.max(n ? s / n : all, all * 0.12);
  }
  return out;
}
