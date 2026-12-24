import { expect, it } from "vitest";
import { distance, type LngLat } from "../../shared/geo.ts";
import { box, lineFile, sweep, winding } from "../web/src/plan.ts";

const at: LngLat = [151.3, -33.8], ask = { apart: 50, way: null, past: 0, cross: false };
it("covers an area so that nowhere is more than half the spacing from a line", () => {
  const ring = box(at, 400, 27), p = sweep(ring, ask);
  expect(p.lines).toHaveLength(16);
  expect(Math.min(Math.abs(p.way - 27), Math.abs(p.way - 117))).toBeLessThan(0.5);
  expect(p.along).toBeGreaterThan(16 * 799);
  expect(p.along).toBeLessThan(16 * 802);
  // Turning from one line to the next is only as far as the space between them.
  expect(p.between).toBeLessThan(15 * 51);
});
it("runs along a long area, past its edge when asked", () => {
  const f = 1 / (111_195 * Math.cos(33.8 / 57.29578)), long: LngLat[] = [[151, -33.8], [151 + 1000 * f, -33.8], [151 + 1000 * f, -33.8 + 100 / 111_195], [151, -33.8 + 100 / 111_195]], p = sweep(long, { ...ask, past: 30 });
  expect(p.lines).toHaveLength(2);
  expect(distance(p.lines[0]![0]!, p.lines[0]![1]!)).toBeCloseTo(1060, -1);
  expect(sweep(long, { ...ask, cross: true }).lines).toHaveLength(22);
});
it("leaves out what isn't in the area", () => {
  const s = 0.01, u: LngLat[] = [[151, -33], [151 + 3 * s, -33], [151 + 3 * s, -33 + 3 * s], [151 + 2 * s, -33 + 3 * s], [151 + 2 * s, -33 + s], [151 + s, -33 + s], [151 + s, -33 + 3 * s], [151, -33 + 3 * s]];
  const p = sweep(u, { ...ask, apart: 200, way: 90 });
  // Two arms and a base, with 17 lines in all and 11 of them in two parts.
  expect(p.lines.length).toBeGreaterThan(17);
  for (const l of p.lines) for (const q of l) expect(q[0]).toBeGreaterThan(150.9999);
  expect(() => sweep(u, { ...ask, apart: 1 })).toThrow(/further apart/);
});
it("winds outwards", () => {
  const p = winding(at, 200, ask), [line] = p.lines as [LngLat[]];
  expect(line[0]).toEqual(at);
  expect(line.slice(1).map((q, i) => Math.round(distance(line[i]!, q) / 50)).slice(0, 6)).toEqual([1, 1, 2, 2, 3, 3]);
  expect(Math.max(...line.map((q) => distance(at, q)))).toBeLessThan(290);
});
it("writes files that plotters read", async () => {
  const { lines } = sweep(box(at, 100, 0), ask), gpx = await lineFile("A & B", lines, "route").text();
  expect(gpx).toContain("<name>A &amp; B</name>");
  expect(gpx.match(/<rtept /g)).toHaveLength(lines.length * 2);
  expect((await lineFile("A", lines, "track").text()).match(/<trkseg>/g)).toHaveLength(lines.length);
});
