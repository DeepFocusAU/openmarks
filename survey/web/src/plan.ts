import { bearing, distance, type LngLat } from "../../../shared/geo.ts";

/** Lines to steer along when looking for something. Each runs from one end to the other in the order it's meant to be followed. */
export interface Ask {
  /** Metres between lines. */
  apart: number;
  /** Degrees from north that the lines run, or null for whichever needs the fewest. */
  way: number | null;
  /** Metres to go past the edge, for turning and for a towed sonar to settle. */
  past: number;
  /** Also at right angles. */
  cross: boolean;
}
export interface Plan { lines: LngLat[][]; way: number; /** Metres along the lines, and between them. */ along: number; between: number }
export const MOST_LINES = 500;
const RAD = Math.PI / 180, M = 111_195;

/** Metres east and north of a place, which is close enough to flat for an area someone can search. */
const flat = (at: LngLat) => {
  const k = Math.cos(at[1] * RAD) * M;
  return { to: ([x, y]: LngLat): [number, number] => [(x - at[0]) * k, (y - at[1]) * M], from: ([x, y]: [number, number]): LngLat => [at[0] + x / k, at[1] + y / M] };
};
const length = (l: LngLat[]) => l.slice(1).reduce((s, p, i) => s + distance(l[i]!, p), 0);
const done = (lines: LngLat[][], way: number): Plan => ({ lines, way, along: lines.reduce((s, l) => s + length(l), 0), between: lines.slice(1).reduce((s, l, i) => s + distance(lines[i]!.at(-1)!, l[0]!), 0) });

/** Straight lines side by side over an area. */
export function sweep(ring: LngLat[], ask: Ask): Plan {
  const at: LngLat = [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length], f = flat(at), points = ring.map(f.to);
  /** How far each corner is along a line that runs this way, and to its right. */
  const turned = (way: number) => { const s = Math.sin(way * RAD), c = Math.cos(way * RAD); return points.map(([x, y]) => [x * s + y * c, x * c - y * s] as const); };
  const wide = (way: number) => { const v = turned(way).map((p) => p[1]); return Math.max(...v) - Math.min(...v); };
  // The narrowest way across always has a side of the shape along it.
  const way = ask.way ?? ring.map((p, i) => bearing(p, ring[(i + 1) % ring.length]!) % 180).filter((w, i) => distance(ring[i]!, ring[(i + 1) % ring.length]!) > 1).reduce((a, b) => (wide(b) < wide(a) - 0.5 ? b : a), 0);
  const over = (way: number, last: [number, number] | null) => {
    const p = turned(way), v = p.map((q) => q[1]), low = Math.min(...v), high = Math.max(...v), many = Math.max(1, Math.ceil((high - low) / ask.apart - 0.02)), s = Math.sin(way * RAD), c = Math.cos(way * RAD), out: [number, number][][] = [];
    if (many > MOST_LINES) throw new Error(`That would be ${many.toLocaleString("en-AU")} lines. Put them further apart, or choose a smaller area.`);
    const back = (a: number, b: number): [number, number] => [a * s + b * c, a * c - b * s];
    for (let i = 0; i < many; i++) {
      // Spread so that the first and the last are as far inside the edges as each other.
      const y = (low + high) / 2 + (i - (many - 1) / 2) * ask.apart, cuts: number[] = [];
      p.forEach(([a0, b0], k) => { const [a1, b1] = p[(k + 1) % p.length]!; if (b0 > y !== b1 > y) cuts.push(a0 + ((y - b0) / (b1 - b0)) * (a1 - a0)); });
      cuts.sort((a, b) => a - b);
      const parts: [number, number][] = [];
      for (let k = 0; k + 1 < cuts.length; k += 2) {
        const from = cuts[k]! - ask.past, to = cuts[k + 1]! + ask.past, before = parts.at(-1);
        // Parts that would run into each other are one line.
        if (before && from <= before[1]) before[1] = to;
        else parts.push([from, to]);
      }
      out.push(...((i % 2 ? parts.reverse().map(([a, b]) => [back(b, y), back(a, y)]) : parts.map(([a, b]) => [back(a, y), back(b, y)])) as [number, number][][]));
    }
    // Starts from the corner that's closest to where the ones before it ended.
    if (last && out.length) {
      const far = (q: [number, number]) => Math.hypot(q[0] - last[0], q[1] - last[1]), turn = (l: [number, number][][]) => [...l].reverse().map((x) => [...x].reverse()), swap = (l: [number, number][][]) => l.map((x) => [...x].reverse());
      return [out, turn(out), swap(out), turn(swap(out))].reduce((a, b) => (far(b[0]![0]!) < far(a[0]![0]!) ? b : a));
    }
    return out;
  };
  const first = over(way, null), all = ask.cross ? [...first, ...over((way + 90) % 180, first.at(-1)?.[1] ?? null)] : first;
  return done(all.map((l) => l.map(f.from)), way);
}
/** One line that winds outwards in squares from a place, for when that's the likeliest spot. */
export function winding(at: LngLat, reach: number, ask: Ask): Plan {
  const f = flat(at), way = ask.way ?? 0, s = Math.sin(way * RAD), c = Math.cos(way * RAD), line: [number, number][] = [[0, 0]];
  if (reach / ask.apart > MOST_LINES / 4) throw new Error("That would be too many turns. Put the lines further apart, or search a smaller area.");
  let a = 0, b = 0;
  for (let leg = 0; Math.max(Math.abs(a), Math.abs(b)) < reach; leg++) {
    const far = (Math.floor(leg / 2) + 1) * ask.apart;
    if (leg % 4 === 0) a += far;
    else if (leg % 4 === 1) b += far;
    else if (leg % 4 === 2) a -= far;
    else b -= far;
    line.push([a * s + b * c, a * c - b * s]);
  }
  return done([line.map(f.from)], way);
}
export const box = (at: LngLat, reach: number, way: number): LngLat[] => {
  const f = flat(at), s = Math.sin(way * RAD) * reach, c = Math.cos(way * RAD) * reach;
  return ([[1, 1], [1, -1], [-1, -1], [-1, 1]] as const).map(([a, b]) => f.from([a * s + b * c, a * c - b * s]));
};

const esc = (s: string) => s.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD]/g, "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!), n = (v: number) => v.toFixed(7);
export type LineFormat = "route" | "track" | "kml";
export function lineFile(name: string, lines: LngLat[][], format: LineFormat): Blob {
  if (format === "kml") return new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${esc(name)}</name><Style id="l"><LineStyle><color>ff7e2eff</color><width>2</width></LineStyle></Style>\n${lines.map((l, i) => `<Placemark><name>Line ${i + 1}</name><styleUrl>#l</styleUrl><LineString><tessellate>1</tessellate><coordinates>${l.map((p) => `${n(p[0])},${n(p[1])}`).join(" ")}</coordinates></LineString></Placemark>`).join("\n")}\n</Document></kml>\n`], { type: "application/vnd.google-earth.kml+xml" });
  const point = (tag: string, p: LngLat, called = "") => `<${tag} lat="${n(p[1])}" lon="${n(p[0])}">${called && `<name>${esc(called)}</name>`}</${tag}>`;
  // Plotters show the names of a route's points, and most only have room for a short one.
  const body = format === "route" ? `<rte><name>${esc(name)}</name>\n${lines.flatMap((l, i) => l.map((p, k) => point("rtept", p, lines.length > 1 ? `L${i + 1}${k ? "B" : "A"}` : `P${k + 1}`))).join("\n")}\n</rte>` : `<trk><name>${esc(name)}</name>\n${lines.map((l) => `<trkseg>${l.map((p) => point("trkpt", p)).join("")}</trkseg>`).join("\n")}\n</trk>`;
  return new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="OpenSurvey" xmlns="http://www.topografix.com/GPX/1/1">\n${body}\n</gpx>\n`], { type: "application/gpx+xml" });
}
