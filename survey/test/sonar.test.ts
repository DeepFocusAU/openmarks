import { describe, expect, test } from "vitest";
import { inspect, load, type Choices, type Job } from "../web/src/data/load.ts";
import { readTide, spikes, tideAt } from "../web/src/data/correct.ts";
import { metresAt, toWorld } from "../web/src/data/project.ts";
import { decodeGrid, decodePoints, TILE, type Tile } from "../web/src/data/tiles.ts";
import { distance } from "../../shared/geo.ts";
import { reopen } from "../web/src/data/load.ts";
import { Waterfall } from "../web/src/data/waterfall.ts";
import { BEGAN, humminbird, jsf, MIDDLE, nmea, place, sl, THING, voyage, xtf } from "./logs.ts";

const file = (name: string, data: string | Uint8Array) => ({ name, data: new Blob([data as BlobPart]) });
function job() {
  const tiles: Tile[] = [], j: Job = { keep: async (t) => void tiles.push(t), progress: () => {}, encode: async (p) => new Uint8Array(p), stopped: () => false };
  return { j, tiles };
}
const choices = (more: Partial<Choices>): Choices => ({ epsg: 4326, kind: "depth", down: false, metres: 1, unit: "", gap: null, ...more });
const spot = (z: number, e: number, n: number) => {
  const [x, y] = toWorld(...place(e, n)).map((v) => v * 2 ** z) as [number, number];
  return { x: Math.floor(x), y: Math.floor(y), i: Math.floor((y % 1) * TILE) * TILE + Math.floor((x % 1) * TILE) };
};
/** How bright the picture is around a place, or null where there's none. */
function bright(tiles: Tile[], z: number, e: number, n: number): number | null {
  let sum = 0, count = 0;
  for (const de of [-0.3, 0, 0.3]) for (const dn of [-0.3, 0, 0.3]) {
    const s = spot(z, e + de, n + dn), t = tiles.find((t) => t[0] === "picture" && t[1] === z && t[2] === s.x && t[3] === s.y);
    if (t?.[4][s.i * 4 + 3]) (sum += t[4][s.i * 4]! + t[4][s.i * 4 + 1]!), count++;
  }
  return count ? sum / count : null;
}

const logs = { sl2: [file("a.sl2", sl(2))], sl3: [file("a.sl3", sl(3))], humminbird: humminbird(), xtf: [file("a.xtf", xtf())], jsf: [file("a.jsf", jsf())] };
describe.each(Object.entries(logs))("%s", (name, files) => {
  test("is recognised", async () => {
    const l = await inspect(files, MIDDLE);
    expect(l).toMatchObject({ form: "log", depths: true, sides: true, known: true, dated: true, epsg: 4326 });
    if (l.form === "log") expect(Math.abs(l.from! - BEGAN)).toBeLessThan(2000);
  });
  test("lays what it saw in the right place", async () => {
    const { j, tiles } = job(), r = await load(files, choices({ kind: "image", part: "sides" }), j), z = r.facts.maxzoom, at = (e: number, n: number) => bright(tiles, z, e, n);
    expect(r.facts.spacing).toBeLessThan(0.7);
    // It's seen from the first line on the right and from the second, going the other way, on the right again. Both have to agree.
    const thing = at(THING.e, THING.n)!, near = [[10, 0], [-10, 0], [0, 10], [0, -10]].map(([e, n]) => at(THING.e + e!, THING.n + n!)!);
    for (const v of near) expect(thing).toBeGreaterThan(v * 1.3);
    expect(at(-30, THING.n)!).toBeLessThan(thing / 1.3);
    // Out of its range, and a line of something across the seabed that has to come out straight.
    expect(at(-75, 0)).toBeNull();
    expect(at(-25, -60)!).toBeGreaterThan(at(-25, -55)! * 1.15);
    const path = await decodePoints(tiles.find((t) => t[0] === "points")![4]);
    expect(path.columns[0]![0]).toBeGreaterThan(17.5);
    expect(path.columns[0]![0]).toBeLessThan(22.5);
  });
  test("gives the depths", async () => {
    const { j, tiles } = job(), r = await load(files, choices({ part: "depths", clean: true }), j), z = r.facts.maxzoom, towed = name === "xtf" || name === "jsf" ? 12 : 0;
    const s = spot(z, 0, 50), t = tiles.find((t) => t[0] === "grid" && t[1] === z && t[2] === s.x && t[3] === s.y)!;
    expect((await decodeGrid(t[4]))[s.i]).toBeCloseTo(-21 - towed, 0);
    expect(r.facts.columns[0]).toEqual({ name: "Time", kind: "date" });
    expect(r.facts.numbers!.count).toBeGreaterThan(400);
    expect(r.facts.corrected!.spikes).toBe(0);
  });
});
test("a port side written the other way around is noticed", async () => {
  const { j, tiles } = job(), r = await load([file("a.xtf", xtf({ flip: true }))], choices({ kind: "image", part: "sides" }), j), z = r.facts.maxzoom;
  expect(bright(tiles, z, -25, -60)!).toBeGreaterThan(bright(tiles, z, -25, -55)! * 1.15);
});
test("the height of a sonar that didn't record it comes from its first echo", async () => {
  const { j, tiles } = job(), r = await load([file("a.xtf", xtf({ altitude: false }))], choices({ kind: "image", part: "sides" }), j);
  const path = await decodePoints(tiles.find((t) => t[0] === "points")![4]);
  for (const v of path.columns[0] as Float32Array) expect(Math.abs(v - 20)).toBeLessThan(3);
  expect(bright(tiles, r.facts.maxzoom, THING.e, THING.n)!).toBeGreaterThan(bright(tiles, r.facts.maxzoom, THING.e + 10, THING.n)! * 1.3);
});
test("damage in the middle of a log doesn't lose the rest", async () => {
  const l = await load([file("a.sl2", sl(2, undefined, 777))], choices({ part: "depths" }), job().j), whole = await load(logs.sl2, choices({ part: "depths" }), job().j);
  // Frames say where they are in the file, and these still do.
  expect(l.facts.numbers!.count).toBe(whole.facts.numbers!.count);
});
test("a log too long to hold at once", async () => {
  const { j, tiles } = job(), r = await load([file("a.sl2", sl(2, voyage(2, 8, 500)))], choices({ kind: "image", part: "sides" }), j);
  expect(bright(tiles, r.facts.maxzoom, THING.e, THING.n)!).toBeGreaterThan(bright(tiles, r.facts.maxzoom, THING.e + 10, THING.n)! * 1.3);
}, 20_000);
test("how strongly the bottom echoes", async () => {
  const r = await load(logs.sl2, choices({ part: "echo", kind: "value" }), job().j);
  expect(r.facts.numbers!.mean).toBeGreaterThan(150);
});
test("NMEA sentences", async () => {
  const files = [file("trip.txt", nmea())], l = await inspect(files, MIDDLE), { j, tiles } = job();
  expect(l).toMatchObject({ form: "log", system: "NMEA", depths: true, sides: false, dated: true });
  const r = await load(files, choices({ part: "depths", tide: "1.2" }), j), z = r.facts.maxzoom, s = spot(z, 0, 50), t = tiles.find((t) => t[0] === "grid" && t[1] === z && t[2] === s.x && t[3] === s.y)!;
  // 21 m under the sounder, which is half a metre down, less the tide.
  expect((await decodeGrid(t[4]))[s.i]).toBeCloseTo(-20.3, 0);
  expect(r.facts.corrected).toMatchObject({ tide: "1.2 m" });
});
test("the recording can be looked through, and what's in it is on the map where it was", async () => {
  for (const [name, bytes] of [["a.sl2", sl(2)], ["a.xtf", xtf()]] as const) {
    const { log, mosaic, track } = await reopen([{ name, data: new Blob([bytes as BlobPart]) }], { swap: false, layback: 0 }, () => {}), f = new Waterfall(log, mosaic, track), at = place(THING.e, THING.n), seen = f.seen(at);
    // Once to starboard on the way north, and once to starboard on the way back.
    expect(seen.length).toBeGreaterThanOrEqual(2);
    const cell = 0.25, width = 480, rows = Math.ceil(f.about.along / cell), px = new Uint8ClampedArray(await f.strip({ top: 0, rows, width, cell, flat: true, bright: 1 }));
    for (const [x, y] of seen) {
      const light = (a: number, b: number) => { let s = 0; for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) s += px[((Math.round(b / cell) + j) * width + Math.round(a / cell + width / 2) + i) * 4 + 1]!; return s / 25; };
      expect(light(x, y), `${name} at ${x}`).toBeGreaterThan(light(x, y + 12) * 1.2);
      const w = f.where(x, y)!;
      expect(distance(w.at, at)).toBeLessThan(1.5);
      expect(w.high).toBeGreaterThan(15);
    }
    // As it was heard, there's water in the middle.
    const raw = new Uint8ClampedArray(await f.strip({ top: 400, rows: 1, width, cell, flat: false, bright: 1 }));
    expect(raw[(width / 2 + 20) * 4 + 1]!).toBeLessThan(60);
  }
});
test("half a Humminbird recording says what's missing", async () => {
  await expect(inspect([logs.humminbird[0]!], MIDDLE)).rejects.toThrow(/\.SON/);
  expect(await inspect(logs.humminbird.slice(1), MIDDLE)).toMatchObject({ form: "log", dated: false });
});

describe("corrections", () => {
  test("tide tables", () => {
    expect(readTide("")).toBeNull();
    expect(readTide("1.4 m")).toEqual({ level: 1.4 });
    const h = 3600_000, day = Date.UTC(2024, 0, 5);
    expect(readTide("Date Time Height\n5/1/2024 06:12 1.45\n5/1/24, 12:42 pm, 0.35m")).toEqual({ times: [[day + 6.2 * h, 1.45], [day + 12.7 * h, 0.35]] });
    expect(readTide("2024-01-05\n0:30 0.4\n6:30 1.6\n2024-01-06T00:00 0.5")).toEqual({ times: [[day + 0.5 * h, 0.4], [day + 6.5 * h, 1.6], [day + 24 * h, 0.5]] });
    expect(() => readTide("06:12 1.45\n12:42 0.35")).toThrow(/dates/);
    const t: [number, number][] = [[0, 0], [6 * h, 2]];
    expect(tideAt(t, 3 * h)).toBeCloseTo(1);
    expect(tideAt(t, h)).toBeCloseTo(0.134, 2);
    expect(tideAt(t, 8 * h)).toBeNaN();
  });
  test("a table is used at the time of each point, in its own time zone", async () => {
    // The log began at 1:30 in UTC, which is 12:30 on a clock in Sydney in January.
    const r = await load(logs.sl2, choices({ part: "depths", tide: "2024-01-05 12:00 1\n2024-01-05 13:30 1\n2024-01-05 18:00 2", ahead: 11, offset: 0.5 }), job().j), plain = await load(logs.sl2, choices({ part: "depths" }), job().j);
    expect(r.facts.numbers!.mean - plain.facts.numbers!.mean).toBeCloseTo(0.5, 2);
    await expect(load(logs.sl2, choices({ part: "depths", tide: "2024-01-05 12:00 1\n2024-01-05 13:30 1", ahead: 0 }), job().j)).rejects.toThrow(/doesn't cover 2024-01-05 01:30/);
  });
  test("spikes go, and a mast stays", () => {
    const xs: number[] = [], ys: number[] = [], vs: number[] = [], [x0, y0] = toWorld(...MIDDLE), m = metresAt(y0);
    for (let j = 0; j < 40; j++) for (let i = 0; i < 40; i++) xs.push(x0 + i / m), ys.push(y0 + j / m), vs.push(-30 + Math.sin(i * 7 + j * 3) * 0.1 + i * 0.05);
    vs[10 * 40 + 10] = -12;
    vs[30 * 40 + 5] = -45;
    // Three echoes from the same mast.
    for (const k of [20 * 40 + 20, 20 * 40 + 21, 21 * 40 + 20]) vs[k] = -18;
    const out = spikes(Float64Array.from(xs), Float64Array.from(ys), Float32Array.from(vs), { spacing: 1, lines: 1 }, () => {});
    expect([...out].flatMap((v, i) => (v ? [i] : []))).toEqual([10 * 40 + 10, 30 * 40 + 5]);
  });
});
