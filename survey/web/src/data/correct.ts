import { metresAt } from "./project.ts";
import { Squares, type Spread } from "./surface.ts";
import { DataError, type Points } from "./table.ts";

/** Puts right what gets into every depth: how high the water was, how deep the sounder hangs, and echoes from fish, bubbles and nothing at all. */
export interface Corrections {
  /** How far the sounder is below the water, in metres. Added to every depth. */
  offset?: number;
  /** One height above datum for the whole survey, or a table of times and heights as it was typed. */
  tide?: string;
  /** Hours the tide table's clock is ahead of the file's. */
  ahead?: number;
  /** The day, for files that only have the time. */
  day?: string;
  /** Leave out depths that nothing around them agrees with. */
  clean?: boolean;
}
/** What was done, to show beside the data. */
export interface Corrected { offset?: number; tide?: string; spikes?: number }

const NUMBER = /^[+-]?\d*\.?\d+$/, HOUR = 3600_000;
/** Reads times and heights in most of the ways tide tables write them. Days come before months, as they do in Australia. */
export function readTide(text: string): { level: number } | { times: [time: number, height: number][] } | null {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  const one = lines.length === 1 && /^([+-]?\d*\.?\d+)\s*m?$/i.exec(lines[0]!);
  if (one) return { level: Number(one[1]) };
  const times: [number, number][] = [];
  let day = NaN;
  for (const [n, line] of lines.entries()) {
    const iso = /(\d{4})-(\d\d?)-(\d\d?)/.exec(line), local = iso ? null : /(\d\d?)\/(\d\d?)\/(\d{4}|\d\d)\b/.exec(line);
    if (iso) day = Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    else if (local) day = Date.UTC(Number(local[3]) + (local[3]!.length === 2 ? 2000 : 0), Number(local[2]) - 1, Number(local[1]));
    let rest = line.replace((iso ?? local)?.[0] ?? "", " ").replace(/^\s*T/, " ");
    const clock = /(\d\d?):(\d\d)(?::(\d\d(?:\.\d+)?))?\s*(am|pm)?/i.exec(rest);
    if (clock) rest = rest.replace(clock[0], " ");
    const height = rest.split(/[\s,;]+/).map((w) => w.replace(/m$/i, "")).find((w) => NUMBER.test(w));
    if (!clock || height === undefined) {
      // A day on a line of its own goes with the times under it, and a first line without numbers is a heading.
      if (((iso || local) && !clock && height === undefined) || (n === 0 && !clock)) continue;
      throw new DataError(`OpenSurvey can't read this line of the tide table: “${line.slice(0, 60)}”. Each line needs a date, a time and a height in metres.`);
    }
    if (Number.isNaN(day)) throw new DataError("The tide table needs dates as well as times.");
    const hour = (Number(clock[1]) % (clock[4] ? 12 : 24)) + (/pm/i.test(clock[4] ?? "") ? 12 : 0);
    times.push([day + hour * HOUR + Number(clock[2]) * 60_000 + Number(clock[3] ?? 0) * 1000, Number(height)]);
  }
  if (times.length < 2) throw new DataError("The tide table needs at least two times and heights.");
  return { times: times.sort((a, b) => a[0] - b[0]) };
}
/** The height of the tide at a time, or NaN outside the table. Between a high and a low it follows the usual curve, which is slow at both ends. */
export function tideAt(times: [number, number][], t: number): number {
  let a = 0, b = times.length - 1;
  if (!(t >= times[0]![0] - HOUR / 2 && t <= times[b]![0] + HOUR / 2)) return NaN;
  while (b - a > 1) {
    const m = (a + b) >> 1;
    if (times[m]![0] <= t) a = m;
    else b = m;
  }
  const [t0, h0] = times[a]!, [t1, h1] = times[b]!, u = Math.min(1, Math.max(0, (t - t0) / (t1 - t0 || 1)));
  return h0 + (h1 - h0) * (t1 - t0 > 2 * HOUR ? (1 - Math.cos(Math.PI * u)) / 2 : u);
}

/** Changes heights, which are negative under water, in place. */
export function level(p: Points, c: Corrections): Corrected {
  const done: Corrected = {}, offset = c.offset ?? 0, tide = c.tide?.trim() ? readTide(c.tide) : null;
  if (offset) done.offset = offset;
  let up = 0, times: [number, number][] | null = null, clock: ArrayLike<number> | null = null, base = 0;
  if (tide && "level" in tide) (up = tide.level), (done.tide = `${tide.level} m`);
  else if (tide) {
    times = tide.times;
    const dated = p.columns.findIndex((x) => x.kind === "date"), i = dated >= 0 ? dated : p.columns.findIndex((x) => x.kind === "clock");
    if (i < 0) throw new DataError("A tide table needs a time for each point, and this file has none. Enter one height for the whole survey instead.");
    clock = p.values[i] as Float64Array;
    if (dated < 0) {
      base = Date.parse(`${c.day ?? ""}T00:00:00Z`);
      if (Number.isNaN(base)) throw new DataError("This file has times but no dates. Enter the day of the survey to use a tide table.");
    }
    done.tide = `table of ${times.length} heights`;
  }
  const ahead = (c.ahead ?? 0) * HOUR;
  let low = Infinity, high = -Infinity;
  for (let i = 0; i < p.count; i++) {
    if (times) {
      const t = clock![i]! + base + ahead;
      // A point without a time gets the tide of the one before it.
      if (t === t) {
        up = tideAt(times, t);
        if (up !== up) throw new DataError(`The tide table doesn't cover ${new Date(t).toISOString().slice(0, 16).replace("T", " ")}, when some of these points were measured. Check its dates and time zone.`);
        low = Math.min(low, up);
        high = Math.max(high, up);
      }
    }
    p.z[i]! += up - offset;
  }
  if (times && low <= high) done.tide += `, ${low.toFixed(2)} to ${high.toFixed(2)} m`;
  return done;
}

/** Which points to leave out: those far from everything around them that no neighbour agrees with. A mast or a wreck returns several echoes, so it stays. */
export function spikes(xs: Float64Array, ys: Float64Array, vs: Float32Array, s: Spread, tell: (f: number) => void): Uint8Array {
  const out = new Uint8Array(xs.length), scale = metresAt(ys[0] ?? 0.5), reach = Math.max(4 * s.spacing, 0.5), z = Math.min(26, Math.max(0, Math.floor(Math.log2(scale / reach)))), q = new Squares(z, xs, ys), near: number[] = [], r2 = (reach / scale) ** 2;
  for (const [k, sq] of q.list.entries()) {
    if (k % 5000 === 0) tell(k / q.list.length);
    const around: number[] = [];
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const o = q.get(sq.x + i, sq.y + j);
      if (o) for (let m = o.from, step = Math.max(1, Math.floor((o.to - o.from) / 60)); m < o.to; m += step) around.push(q.order[m]!);
    }
    if (around.length < 6) continue;
    const all = around.map((i) => vs[i]!).sort((a, b) => a - b), middle = all[all.length >> 1]!, off = all.map((v) => Math.abs(v - middle)).sort((a, b) => a - b)[all.length >> 1]!, least = Math.max(0.4, Math.abs(middle) * 0.025);
    for (let m = sq.from; m < sq.to; m++) {
      const p = q.order[m]!, v = vs[p]!;
      // Most points are plainly fine, and only the rest are looked at closely.
      if (Math.abs(v - middle) < Math.max(least, 3 * off)) continue;
      near.length = 0;
      let friends = 0;
      for (const o of around) if (o !== p && (xs[o]! - xs[p]!) ** 2 + (ys[o]! - ys[p]!) ** 2 < r2) {
        near.push(vs[o]!);
        if (Math.abs(vs[o]! - v) < Math.max(least, Math.abs(v - middle) * 0.25)) friends++;
      }
      if (near.length < 5 || friends > 1) continue;
      near.sort((a, b) => a - b);
      const mid = near[near.length >> 1]!, spread = near[Math.floor(near.length * 0.8)]! - near[Math.floor(near.length * 0.2)]!;
      if (Math.abs(v - mid) > Math.max(least, 2 * spread)) out[p] = 1;
    }
  }
  return out;
}
/** The points that are left. */
export function without(p: Points, out: Uint8Array): Points {
  const keep = new Uint32Array(out.reduce((n, v) => n + 1 - v, 0));
  for (let i = 0, k = 0; i < out.length; i++) if (!out[i]) keep[k++] = i;
  const pick = <T extends Float32Array | Float64Array>(a: T) => (a.constructor as Float64ArrayConstructor).from(keep, (i) => a[i]!) as T;
  return { ...p, count: keep.length, x: pick(p.x), y: pick(p.y), z: pick(p.z), values: p.values.map((v) => (Array.isArray(v) ? Array.from(keep, (i) => v[i]!) : pick(v))) };
}
