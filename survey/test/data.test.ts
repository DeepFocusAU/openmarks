import { describe, expect, test } from "vitest";
import { distance } from "../../shared/geo.ts";
import { toUtm } from "../../shared/utm.ts";
import { inspect, load, type Choices, type Job, type Look } from "../web/src/data/load.ts";
import { converter, fromWorld, readPrj, toWorld } from "../web/src/data/project.ts";
import { guessRoles, sniff } from "../web/src/data/table.ts";
import { decodeGrid, decodePoints, encodeGrid, TILE, type Tile } from "../web/src/data/tiles.ts";

const SYDNEY: [number, number] = [151.25, -34.05];
const file = (name: string, text: string | Uint8Array) => ({ name, data: new Blob([text as BlobPart]) });
function job() {
  const tiles: Tile[] = [], steps: number[] = [];
  const j: Job = { keep: async (t) => void tiles.push(t), progress: (_, f) => void steps.push(f), encode: async (p) => new Uint8Array(p), stopped: () => false };
  return { j, tiles, steps };
}
const choose = (l: Look, more: Partial<Choices> = {}): Choices => ({ epsg: l.epsg!, kind: l.kind, down: "down" in l && l.down, metres: 1, unit: "", gap: null, ...(l.form === "points" && { roles: l.roles }), ...more });
/** Reads the surface at a place, from the finest tiles. */
async function height(tiles: Tile[], z: number, lng: number, lat: number) {
  const [x, y] = toWorld(lng, lat).map((v) => v * 2 ** z) as [number, number], t = tiles.find((t) => t[0] === "grid" && t[1] === z && t[2] === Math.floor(x) && t[3] === Math.floor(y));
  return t ? (await decodeGrid(t[4]))[Math.floor((y % 1) * TILE) * TILE + Math.floor((x % 1) * TILE)]! : NaN;
}

describe("coordinate systems", () => {
  test("MGA2020 agrees with OpenMarks' own UTM", () => {
    const u = toUtm(-34.05, 151.25)!, [lng, lat] = fromWorld(converter(7856).to(u.easting, u.northing));
    expect(distance([lng, lat], SYDNEY)).toBeLessThan(0.01);
  });
  test("the older datums are moved the right way", () => {
    const u = toUtm(-34.05, 151.25)!, now = fromWorld(converter(7856).to(u.easting, u.northing));
    // Australia has gone about 1.8 m to the north east since 1994.
    const then = fromWorld(converter(28356).to(u.easting, u.northing));
    expect(distance(now, then)).toBeCloseTo(1.75, 0);
    expect(then[0]).toBeGreaterThan(now[0]);
    expect(then[1]).toBeGreaterThan(now[1]);
    // An AGD66 position is about 200 m further north east on a GPS.
    const old = fromWorld(converter(20256).to(u.easting, u.northing));
    expect(distance(now, old)).toBeGreaterThan(195);
    expect(distance(now, old)).toBeLessThan(230);
    expect(old[0]).toBeGreaterThan(now[0]);
    expect(old[1]).toBeGreaterThan(now[1]);
  });
  test("goes there and back", () => {
    for (const epsg of [4326, 4283, 7856, 28356, 20256, 3857, 3308]) {
      const c = converter(epsg), p = toWorld(...SYDNEY), there = c.from(p), back = c.to(...there);
      expect(distance(fromWorld(back), SYDNEY)).toBeLessThan(0.01);
    }
  });
  test("reads .prj files", () => {
    expect(readPrj('PROJCS["GDA_1994_MGA_Zone_56",GEOGCS["GCS_GDA_1994",...')).toBe(28356);
    expect(readPrj('PROJCS["GDA2020 / MGA zone 55",GEOGCS["GDA2020",AUTHORITY["EPSG","7844"]],AUTHORITY["EPSG","7855"]]')).toBe(7855);
    expect(readPrj('PROJCS["WGS_1984_UTM_Zone_56S",GEOGCS[')).toBe(32756);
    expect(readPrj('GEOGCS["GCS_WGS_1984",DATUM')).toBe(4326);
  });
});

describe("text files", () => {
  test.each([
    ["151.2 -34.1 22.5\n151.3 -34.2 23\n", " ", { x: 0, y: 1, z: 2 }],
    ["-34.1,151.2,22.5\n-34.2,151.3,23\n", ",", { x: 1, y: 0, z: 2 }],
    ["Line,Time,Easting,Northing,Alt,Residual_nT\nL1,10:22:01,334000,6230000,5.5,12\nL1,10:22:02,334001,6230001,5.4,11\n", ",", { x: 2, y: 3, z: 5 }],
    ["// a note\n# Northing\tEasting\tDepth (m)\n6230000\t334000\t22\n6230001\t334001\t22\n", "\t", { x: 1, y: 0, z: 2 }],
    ["6230000 334000 -22\n6230001 334001 -22\n", " ", { x: 1, y: 0, z: 2 }],
  ])("are understood: %j", (text, separator, roles) => {
    const t = sniff(text);
    expect(t.separator).toBe(separator);
    expect(guessRoles(t)).toEqual(roles);
  });
  test("know a time from a date and a word", () => {
    expect(sniff("Name,Date,Time,x,y,z\na,2019-06-01,10:00:01,151,-34,3\nb,2019-06-01,10:00:02.5,151,-34,3\n").columns.map((c) => c.kind)).toEqual(["text", "date", "clock", "number", "number", "number"]);
  });
  test("raw sonar files are refused with the way out", async () => {
    await expect(inspect([file("line1.xtf", new Uint8Array(500))], SYDNEY)).rejects.toThrow(/side scan file.*Export it/);
    await expect(inspect([file("notes.txt", "hello\nthere\n")], SYDNEY)).rejects.toThrow(/can't find rows/);
  });
});

test("a grid tile comes back as it went, with its gaps", async () => {
  const v = Float32Array.from({ length: TILE * TILE }, (_, i) => (i % 7 ? -30 - Math.sin(i / 900) * 12 : NaN)), out = await decodeGrid(await encodeGrid(v, 0.01));
  for (let i = 0; i < v.length; i += 97) if (v[i] === v[i]) expect(Math.abs(out[i]! - v[i]!)).toBeLessThan(0.0051); else expect(out[i]).toBeNaN();
});

/** A sloping seabed 300 m across with a wreck 4 m high in the middle. */
const E0 = 334000, N0 = 6230000, bed = (e: number, n: number) => 30 + (e - E0) / 50 + (Math.hypot(e - E0 - 150, n - N0 - 150) < 12 ? -4 : 0);
const lngLat = (e: number, n: number) => fromWorld(converter(7856).to(e, n));

test("multibeam points become a surface, an outline and a summary", async () => {
  let text = "Easting,Northing,Depth,Beam,Time\n", count = 0;
  for (let e = 0; e <= 300; e += 1) for (let n = 0; n <= 300; n += 1) {
    // A hole in the data, too wide to fill.
    if (Math.hypot(e - 60, n - 60) < 25) continue;
    text += `${E0 + e + ((n * 7) % 3) / 10},${N0 + n},${bed(E0 + e, N0 + n).toFixed(2)},${n % 256},10:00:${String(n % 60).padStart(2, "0")}\n`;
    count++;
  }
  const files = [file("bay.csv", text)], look = await inspect(files, SYDNEY);
  expect(look).toMatchObject({ form: "points", epsg: 7856, kind: "depth", down: true });
  const { j, tiles, steps } = job(), { facts, boundary } = await load(files, choose(look), j);
  expect(facts.numbers!.count).toBe(count);
  expect(facts.numbers!.max).toBeCloseTo(-28.77, 1);
  expect(facts.spacing).toBeGreaterThan(0.9);
  expect(facts.spacing).toBeLessThan(1.2);
  // About 300 m square less the hole, which is 25 m across its middle.
  expect(facts.area / (300 * 300 - Math.PI * 24 ** 2)).toBeCloseTo(1, 1);
  expect(boundary).toHaveLength(1);
  expect(boundary[0]!.length).toBeLessThan(60);
  expect(await height(tiles, facts.maxzoom, ...lngLat(E0 + 150, N0 + 150))).toBeCloseTo(-29, 1);
  expect(await height(tiles, facts.maxzoom, ...lngLat(E0 + 250.4, N0 + 200.3))).toBeCloseTo(-35, 1);
  expect(await height(tiles, facts.maxzoom, ...lngLat(E0 + 60, N0 + 60))).toBeNaN();
  expect(await height(tiles, facts.maxzoom, ...lngLat(E0 + 310, N0 + 150))).toBeNaN();
  expect(await height(tiles, facts.maxzoom - 2, ...lngLat(E0 + 250.4, N0 + 200.3))).toBeCloseTo(-35, 0);
  // Every point is kept, with all that came with it.
  const kept = await Promise.all(tiles.filter((t) => t[0] === "points").map((t) => decodePoints(t[4])));
  expect(kept.reduce((n, t) => n + t.count, 0)).toBe(count);
  expect(facts.columns).toEqual([{ name: "Beam", kind: "number" }, { name: "Time", kind: "clock" }]);
  expect((kept[0]!.columns[1] as Float64Array)[0]).toBeGreaterThanOrEqual(36_000_000);
  expect(steps.at(-1)).toBe(1);
  expect([...steps].sort((a, b) => a - b)).toEqual(steps);
});

test("magnetometer lines are joined into a map of the field", async () => {
  let text = "Line Easting Northing Mag\n";
  const field = (e: number, n: number) => 57000 + 300 * Math.exp(-(((e - 200) / 40) ** 2 + ((n - 200) / 40) ** 2));
  for (let l = 0; l <= 400; l += 20) for (let n = 0; n <= 400; n += 1) text += `L${l} ${E0 + l} ${N0 + n} ${field(l, n).toFixed(1)}\n`;
  const files = [file("mag.txt", text)], look = await inspect(files, SYDNEY);
  expect(look).toMatchObject({ kind: "value", form: "points" });
  const { j, tiles } = job(), { facts, boundary } = await load(files, choose(look, { unit: "nT" }), j);
  expect(facts.gap).toBeGreaterThan(20);
  expect(facts.gap).toBeLessThan(60);
  expect(boundary).toHaveLength(1);
  // Between the lines, near the peak and away from it.
  expect(Math.abs(await height(tiles, facts.maxzoom, ...lngLat(E0 + 190, N0 + 200)) - field(190, 200))).toBeLessThan(35);
  expect(Math.abs(await height(tiles, facts.maxzoom, ...lngLat(E0 + 50, N0 + 50)) - 57000)).toBeLessThan(2);
  // Zoomed out, the shape is the same.
  expect(Math.abs(await height(tiles, facts.maxzoom - 1, ...lngLat(E0 + 190, N0 + 200)) - field(190, 200))).toBeLessThan(40);
});

test("text grids are placed and turned the right way up", async () => {
  const w = 80, h = 60;
  let text = `ncols ${w}\nnrows ${h}\nxllcorner ${E0}\nyllcorner ${N0}\ncellsize 5\nNODATA_value -9999\n`;
  for (let r = 0; r < h; r++) text += Array.from({ length: w }, (_, c) => (r < 5 ? -9999 : (-20 - (h - r) / 10 - c / 100).toFixed(3))).join(" ") + "\n";
  const prj = file("grid.prj", 'PROJCS["GDA2020_MGA_Zone_56",GEOGCS["GCS_GDA2020"'), files = [file("grid.asc", text), prj], look = await inspect(files, SYDNEY);
  expect(look).toMatchObject({ form: "grid", epsg: 7856, known: true, down: false, width: w });
  const { j, tiles } = job(), { facts, boundary } = await load(files, choose(look), j);
  expect(await height(tiles, facts.maxzoom, ...lngLat(E0 + 200, N0 + 100))).toBeCloseTo(-22.445, 1);
  expect(await height(tiles, facts.maxzoom, ...lngLat(E0 + 200, N0 + 290))).toBeNaN();
  expect(boundary).toHaveLength(1);
  expect(facts.area / (400 * 275)).toBeCloseTo(1, 1);
});

test("a big file is loaded in reasonable time", async () => {
  const lines: string[] = [];
  for (let i = 0; i < 1_000_000; i++) {
    const e = (i % 1000) * 2, n = Math.floor(i / 1000) * 2;
    lines.push(`${E0 + e} ${N0 + n} ${(20 + e / 100 + Math.sin(n / 30)).toFixed(2)}`);
  }
  const files = [file("big.xyz", lines.join("\n"))], t = performance.now(), { j, tiles } = job(), look = await inspect(files, SYDNEY), { facts } = await load(files, choose(look), j);
  console.log(`1,000,000 points in ${Math.round(performance.now() - t)} ms, ${tiles.length} tiles, ${Math.round(tiles.reduce((n, t) => n + t[4].length, 0) / 1e6)} MB`, facts.maxzoom, facts.spacing);
  expect(facts.numbers!.count).toBe(1_000_000);
}, 120_000);

test("GeoTIFFs of depths and pictures are read, whichever way they're stored", async () => {
  const { writeArrayBuffer } = await import("geotiff"), w = 200, h = 150;
  const place = { ModelPixelScale: [2, 2, 0], ModelTiepoint: [0, 0, 0, E0, N0 + 300, 0], GTModelTypeGeoKey: 1, GTRasterTypeGeoKey: 1, ProjectedCSTypeGeoKey: 7856, height: h, width: w };
  const deep = Float32Array.from({ length: w * h }, (_, i) => (i % w < 20 ? -99999 : 20 + Math.floor(i / w) / 10));
  const dem = writeArrayBuffer(deep, { ...place, SampleFormat: [3], BitsPerSample: [32], GDAL_NODATA: "-99999\0" } as never), files = [file("dem.tif", new Uint8Array(dem))], look = await inspect(files, SYDNEY);
  expect(look).toMatchObject({ form: "grid", known: true, epsg: 7856, down: true });
  const a = job(), { facts } = await load(files, choose(look), a.j);
  expect(await height(a.tiles, facts.maxzoom, ...lngLat(E0 + 200, N0 + 101))).toBeCloseTo(-29.95, 1);
  expect(await height(a.tiles, facts.maxzoom, ...lngLat(E0 + 20, N0 + 101))).toBeNaN();
  expect(facts.numbers).toMatchObject({ min: expect.closeTo(-34.9, 1), max: expect.closeTo(-20, 1) });

  const grey = Uint8Array.from({ length: w * h }, (_, i) => (i % w < 100 ? 200 : 50)), pic = [file("mosaic.tif", new Uint8Array(writeArrayBuffer(grey, place as never)))], seen = await inspect(pic, SYDNEY);
  expect(seen).toMatchObject({ form: "picture", kind: "image" });
  const b = job(), r = await load(pic, choose(seen), b.j), [x, y] = toWorld(...lngLat(E0 + 100, N0 + 150)).map((v) => v * 2 ** r.facts.maxzoom) as [number, number];
  const t = b.tiles.find((t) => t[1] === r.facts.maxzoom && t[2] === Math.floor(x) && t[3] === Math.floor(y))!;
  expect([...t[4].slice((Math.floor((y % 1) * TILE) * TILE + Math.floor((x % 1) * TILE)) * 4).slice(0, 4)]).toEqual([200, 200, 200, 255]);
  await expect(load(pic, choose(seen, { kind: "depth" }), job().j)).rejects.toThrow(/picture/);
});
