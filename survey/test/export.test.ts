import { expect, test } from "vitest";
import { distance } from "../../shared/geo.ts";
import { inspect, load, type Choices, type Job } from "../web/src/data/load.ts";
import { contourLines, geotiff, kml } from "../web/src/data/export.ts";
import { usualEvery } from "../web/src/data/project.ts";
import { Stored } from "../web/src/data/stored.ts";
import type { Tile } from "../web/src/data/tiles.ts";
import { place } from "./logs.ts";

const grids = () => {
  const tiles = new Map<string, Uint8Array>(), j: Job = { keep: async ([l, z, x, y, d]: Tile) => void (l === "grid" && tiles.set(`${z}/${x}/${y}`, d)), progress: () => {}, encode: async (p) => new Uint8Array(p), stopped: () => false };
  return { j, tiles };
};
const kept = async (files: { name: string; data: Blob }[]) => {
  const { j, tiles } = grids(), { epsg } = await inspect(files, place(0, 0)), r = await load(files, { epsg: epsg!, kind: "depth", down: false, metres: 1, unit: "", gap: null } satisfies Choices, j);
  return { facts: r.facts, s: new Stored({ id: 1, ...r.facts }, async (z, x, y) => tiles.get(`${z}/${x}/${y}`) ?? null) };
};
// A round hill: 20 m down at its top, and a metre deeper for every 5 m away from it.
const lines = ["lon,lat,z"];
for (let n = -100; n <= 100; n += 2) for (let e = -100; e <= 100; e += 2) lines.push([...place(e, n).map((v) => v.toFixed(8)), (-20 - Math.hypot(e, n) / 5).toFixed(3)].join(","));
const hill = () => kept([{ name: "hill.csv", data: new Blob([lines.join("\n")]) }]);

test("contour lines are where the depth is", async () => {
  const { s } = await hill(), found = await contourLines(s, 5), top = place(0, 0);
  expect([...found.keys()]).toEqual(expect.arrayContaining([-25, -30, -35]));
  for (const [level, r] of [[-25, 25], [-30, 50], [-35, 75]] as const) {
    const [ring] = found.get(level)!;
    expect(found.get(level)).toHaveLength(1);
    expect(ring![0]).toEqual(ring!.at(-1));
    for (const p of ring!) expect(Math.abs(distance(p, top) - r)).toBeLessThan(1.5);
  }
  const text = kml({ name: "A & B", about: "", kind: "depth", unit: "", colours: [], from: 0, to: 1, every: 5, outline: [] }, found, []);
  expect(text).toContain("A &amp; B");
  expect(text).toContain("<name>25 m</name>");
  // The line goes on to its last point when it isn't a ring.
  for (const l of found.get(-40) ?? []) expect(l.length).toBeGreaterThan(1);
});
test("lines are a round number apart", () => {
  expect([3, 12, 40, 100, 900, 0.8].map(usualEvery)).toEqual([0.2, 1, 5, 10, 50, 0.05]);
});
test("a GeoTIFF of a survey loads again as the same survey", async () => {
  const a = await hill(), tiff = await geotiff(a.s, () => {}, () => false), b = await kept([{ name: "hill.tif", data: new Blob([tiff as BlobPart]) }]);
  expect(b.facts.epsg).toBe(3857);
  expect(b.facts.numbers!.max).toBeCloseTo(a.facts.numbers!.max, 0);
  expect(b.facts.numbers!.min).toBeCloseTo(a.facts.numbers!.min, 0);
  a.facts.bounds.forEach((v, i) => expect(b.facts.bounds[i]).toBeCloseTo(v, 4));
  const found = await contourLines(b.s, 5);
  for (const p of found.get(-30)![0]!) expect(Math.abs(distance(p, place(0, 0)) - 50)).toBeLessThan(1.5);
});
