import { Mosaic, track, type Track } from "./mosaic.ts";
import { converter, metresAt } from "./project.ts";
import type { Log } from "./sonar.ts";
import { DataError, type Points } from "./table.ts";
import type { Column } from "./tiles.ts";

const EMPTY = "There are no depths in this log.";
/** The pings of the sounder that has the depths. That's the main one, unless another has far more. */
function sounder({ nav }: Log): number[] {
  const by = new Map<number, number[]>();
  nav.high.forEach((h, i) => {
    if (!(h > 0)) return;
    const list = by.get(nav.channel[i]!);
    if (list) list.push(i);
    else by.set(nav.channel[i]!, [i]);
  });
  const most = Math.max(0, ...[...by.values()].map((l) => l.length));
  return [...by].sort((a, b) => a[0] - b[0]).find(([, l]) => l.length > most / 2)?.[1] ?? [];
}
const middle = (list: number[]) => list.sort((a, b) => a - b)[list.length >> 1] ?? NaN;
const mean = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : NaN);

/** What a log has in it, for a first look. */
export const contents = (log: Log) => {
  const list = sounder(log), { nav } = log;
  // Without the depth of a towed sonar itself, how high it was says nothing about how deep the water is.
  const towed = log.beams.nav.length > 0 && (log.system === "XTF" || log.system === "EdgeTech");
  return { depths: list.length > 5 && (!towed || list.filter((i) => nav.under[i]! > 0).length > list.length / 2), sides: log.beams.nav.length > 20, echo: list.filter((i) => nav.echo[i]! >= 0).length > list.length / 2 };
};

/**
 * The depths along the track, as points on the map. Sounders ping many times over the same patch, so each point is the middle one of those within a short way.
 * `echo` takes how strongly the bottom answered instead.
 */
export function soundings(log: Log, epsg: number, echo: boolean): Points {
  const { nav } = log, tr = track(log, sounder(log), converter(epsg).to), n = tr.which.length;
  if (!n) throw new DataError(EMPTY);
  const scale = metresAt(tr.y[0]!), usual = middle(tr.which.map((i) => nav.high[i]!)), step = Math.min(3, Math.max(0.4, usual * 0.04)) / scale;
  const out = { x: [] as number[], y: [] as number[], z: [] as number[], t: [] as number[], speed: [] as number[], temperature: [] as number[], echo: [] as number[] };
  for (let i = 0; i < n; ) {
    let end = i + 1;
    while (end < n && tr.run[end] === tr.run[i] && Math.hypot(tr.x[end]! - tr.x[i]!, tr.y[end]! - tr.y[i]!) < step) end++;
    const which = tr.which.slice(i, end), m = (i + end - 1) >> 1, strong = mean(which.map((k) => nav.echo[k]!).filter((v) => v === v)), deep = middle(which.map((k) => nav.high[k]! + nav.under[k]!));
    if (!echo || strong === strong) {
      out.x.push(tr.x[m]!);
      out.y.push(tr.y[m]!);
      out.z.push(echo ? strong : -deep);
      out.t.push(nav.t[tr.which[m]!]!);
      out.speed.push(mean(which.map((k) => nav.speed[k]!).filter((v) => v === v)));
      out.temperature.push(mean(which.map((k) => nav.temperature[k]!).filter((v) => v === v)));
      out.echo.push(echo ? -deep : strong);
    }
    i = end;
  }
  if (!out.x.length) throw new DataError(EMPTY);
  const extra: [Column, number[]][] = [[{ name: "Time", kind: log.dated ? "date" : "clock" }, out.t], [{ name: "Speed (knots)", kind: "number" }, out.speed], [{ name: "Water temperature (°C)", kind: "number" }, out.temperature], [{ name: echo ? "Height (m)" : "Bottom echo (0 to 255)", kind: "number" }, out.echo]];
  const kept = extra.filter(([, v]) => v.some((x) => x === x));
  return {
    count: out.x.length, ignored: 0, x: Float64Array.from(out.x), y: Float64Array.from(out.y), z: Float32Array.from(out.z), columns: kept.map(([c]) => c),
    values: kept.map(([c, v]) => (c.kind === "number" ? Float32Array.from(v) : Float64Array.from(v))),
  };
}

export interface Sides { mosaic: Mosaic; points: Points }
/** The side scan picture, ready to be drawn, with the sonar's path beside it. */
export async function sides(log: Log, epsg: number, o: { swap: boolean; layback: number }): Promise<Sides> {
  const all = [...new Set(log.beams.nav)].sort((a, b) => a - b), tr: Track = track(log, all, converter(epsg).to, o.layback), towed = log.system === "XTF" || log.system === "EdgeTech";
  const mosaic = new Mosaic(log, tr, { compass: towed, swap: o.swap });
  await mosaic.prepare();
  const scale = metresAt(tr.y[0]!), kept: { i: number; high: number }[] = [];
  // A point for every half metre or so is plenty to know where it went.
  let last = -1;
  for (const p of mosaic.path.sort((a, b) => a.i - b.i)) if (last < 0 || tr.run[last] !== tr.run[p.i] || Math.hypot(tr.x[p.i]! - tr.x[last]!, tr.y[p.i]! - tr.y[last]!) * scale > 0.5) kept.push(p), (last = p.i);
  const t = kept.map((p) => log.nav.t[all[p.i]!]!), timed = t.some((v) => v === v);
  return {
    mosaic, points: {
      count: kept.length, ignored: 0, x: Float64Array.from(kept, (p) => tr.x[p.i]!), y: Float64Array.from(kept, (p) => tr.y[p.i]!), z: Float32Array.from(kept, () => NaN),
      columns: [{ name: HEIGHT, kind: "number" }, ...(timed ? [{ name: "Time", kind: log.dated ? ("date" as const) : ("clock" as const) }] : [])], values: [Float32Array.from(kept, (p) => p.high || NaN), ...(timed ? [Float64Array.from(t)] : [])],
    },
  };
}
/** The column that measuring a shadow needs. */
export const HEIGHT = "Sonar above the seabed (m)";
