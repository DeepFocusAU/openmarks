import { beforeAll, describe, expect, test } from "vitest";
import { distance } from "../../shared/geo.ts";
import { derive, load, type Facts, type Job } from "../web/src/data/load.ts";
import { figures, find, Stored } from "../web/src/data/stored.ts";
import type { Tile } from "../web/src/data/tiles.ts";
import { place } from "./logs.ts";

type Set1 = { id: number; tiles: Map<string, Uint8Array>; facts: Facts };
function job() {
  const tiles = new Map<string, Uint8Array>(), j: Job = { keep: async ([l, z, x, y, d]: Tile) => void (l === "grid" && tiles.set(`${z}/${x}/${y}`, d)), progress: () => {}, encode: async (p) => new Uint8Array(p), stopped: () => false };
  return { j, tiles };
}
const getter = (s: Set1) => async (z: number, x: number, y: number) => s.tiles.get(`${z}/${x}/${y}`) ?? null;
const open = (s: Set1) => new Stored({ id: s.id, ...s.facts }, getter(s));
/** A survey of a patch 400 m across, with a reading every so many metres. */
async function survey(id: number, height: (e: number, n: number) => number, kind: "depth" | "value" = "depth", step = 1): Promise<Set1> {
  const lines = ["lon,lat,z"];
  for (let n = -200; n <= 200; n += step) for (let e = -200; e <= 200; e += step) lines.push([...place(e, n).map((v) => v.toFixed(8)), height(e, n).toFixed(3)].join(","));
  const { j, tiles } = job(), r = await load([{ name: "a.csv", data: new Blob([lines.join("\n")]) }], { epsg: 4326, kind, down: false, metres: 1, unit: kind === "value" ? "nT" : "", gap: null }, j);
  return { id, tiles, facts: r.facts };
}
/** A slope of one in ten with ripples on it, a wreck 40 m by 10 m lying north east, a small rock, a hole, and a long reef. */
const slope = (e: number, n: number) => -40 + e / 10 + 0.1 * Math.sin(n * 2);
const wreck = (e: number, n: number) => { const x = e - 60, y = n - 50, a = (x + y) / Math.SQRT2, b = (y - x) / Math.SQRT2; return Math.abs(a) < 20 && Math.abs(b) < 5 ? 4 : 0; };
const seabed = (e: number, n: number) => slope(e, n) + wreck(e, n) + (Math.hypot(e + 100, n + 80) < 4 ? 2.5 : 0) - (Math.hypot(e + 50, n - 120) < 6 ? 3 : 0) + (Math.abs(n + 150) < 6 ? 5 : 0);
let one: Set1;
beforeAll(async () => { one = await survey(1, seabed); });
const near = (a: [number, number], e: number, n: number) => distance(a, place(e, n));

describe("looking for targets", () => {
  test("finds what stands up, with its size and which way it lies", async () => {
    const { list, total } = await find(open(one), { least: 1.5, from: 4, to: 80, what: "up" }, false, () => {}, () => false);
    expect(total).toBe(2);
    const [w, rock] = list as [typeof list[0], typeof list[0]];
    expect(near(w.at, 60, 50)).toBeLessThan(2);
    expect(w.rise).toBeGreaterThan(3.3);
    expect(w.rise).toBeLessThan(5.5);
    expect(w.length).toBeGreaterThan(35);
    expect(w.length).toBeLessThan(47);
    expect(w.width).toBeLessThan(17);
    expect(Math.abs(w.bearing - 45)).toBeLessThan(6);
    expect(near(rock.at, -100, -80)).toBeLessThan(2);
    expect(rock.rise).toBeCloseTo(2.6, 0);
  });
  test("and holes only when asked", async () => {
    const { list } = await find(open(one), { least: 1.5, from: 4, to: 80, what: "down" }, false, () => {}, () => false);
    expect(list.length).toBe(1);
    expect(near(list[0]!.at, -50, 120)).toBeLessThan(2);
    expect(list[0]!.rise).toBeLessThan(-2.4);
  });
  test("a high and a low side by side in magnetometer readings are one thing", async () => {
    const lump = (e: number, n: number, x: number, y: number, k: number) => k * Math.exp(-((e - x) ** 2 + (n - y) ** 2) / 200);
    const m = await survey(2, (e, n) => 57000 + e / 5 + lump(e, n, 20, 40, 120) + lump(e, n, 20, 10, -60) + lump(e, n, -120, -100, 30), "value", 5);
    const { list } = await find(open(m), { least: 15, from: 5, to: 100, what: "both" }, true, () => {}, () => false);
    expect(list.length).toBe(2);
    expect(near(list[0]!.at, 20, 25)).toBeLessThan(6);
    expect(list[0]!.rise).toBeGreaterThan(140);
    expect(near(list[1]!.at, -120, -100)).toBeLessThan(6);
  });
});
describe("working out new layers", () => {
  const made = async (d: Omit<Parameters<typeof derive>[0], "from" | "made">, others: Set1[] = []) => {
    const { j, tiles } = job(), r = await derive({ from: { ...one.facts, id: 1, unit: "m" }, made: "x", ...d } as Parameters<typeof derive>[0], (id) => getter([one, ...others].find((s) => s.id === id)!), j);
    return { id: 9, tiles, facts: r.facts };
  };
  const at = async (s: Set1, e: number, n: number) => (await figures(open(s), [[e - 1.5, n - 1.5], [e + 1.5, n - 1.5], [e + 1.5, n + 1.5], [e - 1.5, n + 1.5]].map(([x, y]) => place(x!, y!)), null))!.mean;
  test("relief takes the slope away", async () => {
    const r = await made({ making: { make: "relief", radius: 40 } });
    expect(await at(r, 60, 50)).toBeGreaterThan(2.5);
    for (const [e, n] of [[0, 0], [150, 0], [-190, 40], [195, 195]] as const) expect(Math.abs(await at(r, e, n))).toBeLessThan(0.5);
  });
  test("slope in degrees", async () => {
    const r = await made({ making: { make: "slope" } });
    // One in ten is 5.7 degrees, and the ripples add a little.
    expect(await at(r, 150, 0)).toBeGreaterThan(5);
    expect(await at(r, 150, 0)).toBeLessThan(12);
  });
  test("what changed between two surveys, of different detail", async () => {
    const later = await survey(3, (e, n) => slope(e, n) - (Math.hypot(e, n) < 30 ? 1 : 0), "depth", 3);
    const r = await made({ making: { make: "difference", other: { id: 3, ...later.facts } } }, [later]);
    expect(await at(r, 0, 0)).toBeCloseTo(1, 0);
    expect(await at(r, 60, 50)).toBeCloseTo(4, 0);
    expect(Math.abs(await at(r, 150, 100))).toBeLessThan(0.2);
  });
});
test("figures for an area", async () => {
  const f = (await figures(open(one), [[100, 80], [180, 80], [180, 180], [100, 180]].map(([e, n]) => place(e!, n!)), -30))!;
  expect(f.area).toBeGreaterThan(7900);
  expect(f.area).toBeLessThan(8100);
  expect(f.measured).toBeCloseTo(f.area, -2);
  expect(f.mean).toBeCloseTo(-26, 1);
  // 4 m on average between the seabed and 30 m down.
  expect(f.above).toBeGreaterThan(31_500);
  expect(f.above).toBeLessThan(32_500);
  expect(f.below).toBeLessThan(50);
});
