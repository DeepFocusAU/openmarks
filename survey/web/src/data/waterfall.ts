import { TONES, type Mosaic, type Track } from "./mosaic.ts";
import { fromWorld, metresAt, toWorld, type World } from "./project.ts";
import type { Log } from "./sonar.ts";

export interface About { /** Metres from the start to the end of the recording. */ along: number; /** Metres to the furthest echo on each side. */ range: number }
/** A part of the picture: rows from `top`, each `cell` metres wide and high to a dot, with the sonar in the middle. */
export interface Piece { top: number; rows: number; width: number; cell: number; flat: boolean; bright: number }
export interface Spot {
  at: [number, number];
  /** Metres along the seabed from under the sonar, below zero to port. */
  off: number;
  /** Metres from the sonar to the seabed under it. */
  high: number;
  /** Metres of water, when the log can tell. */
  depth: number | null;
  /** When, in milliseconds since 1970. */
  t: number | null;
}
const RAD = Math.PI / 180;
/**
 * A side scan recording as it came in, one row after another, newest at the top so that starboard is on the right.
 * Rows are spaced by how far the sonar moved, not by time, so things have their true shape whatever the speed was.
 * Places in it are given in metres: `x` from the middle, below zero to port, and `y` down from the top.
 */
export class Waterfall {
  readonly about: About;
  /** How far along each point of the track is. */
  private readonly far: Float64Array;
  /** The echoes of each side in order, and how far along each is. */
  private readonly sides: [{ list: number[]; far: Float64Array }, { list: number[]; far: Float64Array }];
  private readonly metres: number;
  constructor(private readonly log: Log, private readonly mosaic: Mosaic, private readonly tr: Track) {
    const n = tr.which.length, { side, range } = log.beams;
    this.metres = metresAt(tr.y[0]!);
    this.far = new Float64Array(n);
    // Where the recording was broken off, a gap of a metre shows it.
    for (let i = 1; i < n; i++) this.far[i] = this.far[i - 1]! + (tr.run[i] === tr.run[i - 1] ? Math.hypot(tr.x[i]! - tr.x[i - 1]!, tr.y[i]! - tr.y[i - 1]!) * this.metres : 1);
    this.sides = ([-1, 1] as const).map((s) => { const list = mosaic.list.filter((i) => side[i] === s).sort((a, b) => mosaic.spot.get(log.beams.nav[a]!)! - mosaic.spot.get(log.beams.nav[b]!)!); return { list, far: Float64Array.from(list, (i) => this.far[mosaic.spot.get(log.beams.nav[i]!)!]!) }; }) as typeof this.sides;
    const ranges = mosaic.list.map((i) => range[i]!).sort((a, b) => a - b);
    this.about = { along: this.far[n - 1]!, range: ranges[Math.floor(ranges.length * 0.98)]! };
  }
  /** The echoes on either side of a place along the track, and how far it is from the first to the second. */
  private around(side: 0 | 1, d: number): [number, number, number] | null {
    const { list, far } = this.sides[side], { nav } = this.log.beams, { spot } = this.mosaic;
    if (!list.length) return null;
    const k = last(far, d), a = Math.max(0, k), b = Math.min(list.length - 1, k + 1), run = (i: number) => this.tr.run[spot.get(nav[list[i]!]!)!];
    if (run(a) !== run(b) || far[b]! - far[a]! > 8) {
      const near = d - far[a]! < far[b]! - d ? a : b;
      return Math.abs(d - far[near]!) < 0.5 ? [list[near]!, list[near]!, 0] : null;
    }
    return [list[a]!, list[b]!, far[b]! > far[a]! ? Math.min(1, Math.max(0, (d - far[a]!) / (far[b]! - far[a]!))) : 0];
  }
  /** Colours for part of the picture, as RGBA. */
  async strip({ top, rows, width, cell, flat, bright }: Piece): Promise<ArrayBuffer> {
    const out = new Uint8ClampedArray(rows * width * 4), pairs = Array.from({ length: rows }, (_, r) => { const d = this.about.along - (top + r + 0.5) * cell; return d < -cell ? [null, null] : ([0, 1] as const).map((s) => this.around(s, d)); });
    const v = await this.mosaic.echoes([...new Set(pairs.flat().flatMap((p) => (p ? [p[0], p[1]] : [])))], cell, flat), half = width / 2;
    for (let r = 0; r < rows; r++) for (const s of [0, 1] as const) {
      const p = pairs[r]![s];
      if (!p) continue;
      const a = v.get(p[0])!, b = v.get(p[1])!, t = p[2];
      for (let g = 0; g < half; g++) {
        const x = s ? half + g : half - 1 - g, va = a[g] ?? NaN, vb = b[g] ?? NaN, q = va === va && vb === vb ? va * (1 - t) + vb * t : va === va ? va : vb;
        if (q !== q) continue;
        const o = (r * width + x) * 4, tone = Math.min(255, Math.round(255 * Math.min(1, q * 0.42 * bright) ** 0.75)) * 3;
        out[o] = TONES[tone]!;
        out[o + 1] = TONES[tone + 1]!;
        out[o + 2] = TONES[tone + 2]!;
        out[o + 3] = 255;
      }
    }
    return out.buffer;
  }
  /** What's at a place in the picture laid flat. */
  where(x: number, y: number): Spot | null {
    const s = x < 0 ? 0 : 1, p = this.around(s, this.about.along - y);
    if (!p) return null;
    const [a, b, t] = p, { nav } = this.log, { spot } = this.mosaic, i = spot.get(this.log.beams.nav[a]!)!, j = spot.get(this.log.beams.nav[b]!)!, mix = (u: number, v: number) => u + (v - u) * t, [ax, ay] = this.mosaic.across(a), [bx, by] = this.mosaic.across(b), n = this.tr.which[t < 0.5 ? i : j]!, high = this.mosaic.high[t < 0.5 ? a : b]! || 0, off = Math.abs(x) / this.metres;
    const towed = this.log.system === "XTF" || this.log.system === "EdgeTech", under = nav.under[n]!;
    return {
      at: fromWorld([mix(this.tr.x[i]!, this.tr.x[j]!) + mix(ax, bx) * off, mix(this.tr.y[i]!, this.tr.y[j]!) + mix(ay, by) * off] as World), off: x, high,
      depth: high > 0 && (under > 0 || !towed) ? high + (under || 0) : null, t: this.log.dated && nav.t[n]! === nav.t[n] ? nav.t[n]! : null,
    };
  }
  /** Every place in the picture laid flat where something on the map went by. */
  seen(at: [number, number]): [number, number][] {
    const [px, py] = toWorld(...at), out: [number, number][] = [], { tr, far, about: { along, range } } = this;
    let before = NaN;
    for (let i = 0; i < far.length; i++) {
      const h = this.mosaic.heading(i) * RAD, dx = (px - tr.x[i]!) * this.metres, dy = (py - tr.y[i]!) * this.metres, ahead = dx * Math.sin(h) - dy * Math.cos(h), off = dx * Math.cos(h) + dy * Math.sin(h);
      // It goes by when it's no longer ahead.
      if (before > 0 && ahead <= 0 && before - ahead < 10 && tr.run[i] === tr.run[i - 1] && Math.abs(off) < range) {
        const x = this.mosaic.starboard * off;
        out.push([x, along - (far[i - 1]! + (far[i]! - far[i - 1]!) * (before / (before - ahead)))]);
      }
      before = ahead;
    }
    return out;
  }
}
/** The last entry that isn't above `v`, or -1. */
function last(list: Float64Array, v: number) {
  let a = 0, b = list.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (list[m]! <= v) a = m + 1;
    else b = m;
  }
  return a - 1;
}
