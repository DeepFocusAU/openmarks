import { level, spikes, without, type Corrected, type Corrections } from "./correct.ts";
import { contents, sides, soundings } from "./logs.ts";
import { boxOf, Gridder, hull, Outline, pyramid, shrink, shrinkPicture, spread, Squares, summary, surfaceZoom, usualGap, type Box, type Numbers } from "./surface.ts";
import { converter, fromWorld, guessSystem, isDegrees, metresAt, readPrj } from "./project.ts";
import { isAscii, openRaster, Warp, type Raster } from "./raster.ts";
import { maker, Stored, type Get, type Kept, type Making } from "./stored.ts";
import { readLog, systemOf, type System } from "./sonar.ts";
import { DataError, guessRoles, readPoints, sniff, type Points, type Roles, type Table } from "./table.ts";
import { encodeGrid, encodePoints, TILE, type Column, type Layer, type Tile } from "./tiles.ts";

/** Turns files from a survey into everything the map needs. Runs apart from the page, so nobody has to wait for it. */

export type Kind = "depth" | "value" | "image";
export interface Named { name: string; data: Blob }
/** What a file turned out to be, for a person to check before it's loaded. */
export type Look =
  | { form: "points"; table: Table; roles: Roles; epsg: number | null; kind: Kind; down: boolean; files: string[] }
  | { form: "grid"; epsg: number | null; known: boolean; kind: Kind; down: boolean; width: number; height: number; files: string[] }
  | { form: "picture"; epsg: number | null; known: boolean; kind: "image"; width: number; height: number; files: string[] }
  | { form: "log"; system: string; epsg: number | null; known: boolean; kind: "depth"; depths: boolean; sides: boolean; echo: boolean; dated: boolean; timed: boolean; from: number | null; files: string[] };
/** What to take from a sonar's log. */
export type Part = "depths" | "sides" | "echo";
export interface Choices extends Corrections {
  epsg: number;
  kind: Kind;
  /** The file has depths as positive numbers. */
  down: boolean;
  /** How many metres one of the file's units is, for depths. */
  metres: number;
  /** What values are in, such as nT. */
  unit: string;
  roles?: Roles;
  /** Join points this many metres apart. Null works it out. */
  gap: number | null;
  part?: Part;
  /** The sonar was mounted the other way around. */
  swap?: boolean;
  /** How far a towed sonar was behind the position in its log, in metres. */
  layback?: number;
  /** Its files are kept with something else that's loaded from them. */
  borrowed?: boolean;
}
/** Something to work out from data that's already loaded, instead of from files. */
export interface Derive { from: Kept & { unit: string }; making: Making; made: string }
export interface Facts {
  numbers: Numbers | null;
  unit: string;
  /** West, south, east and north. */
  bounds: [number, number, number, number];
  minzoom: number;
  maxzoom: number;
  /** The zoom the points are kept at, or null when there are none. */
  points: number | null;
  columns: Column[];
  /** Square metres covered. */
  area: number;
  spacing: number;
  gap: number | null;
  epsg: number;
  ignored: number;
  files: { name: string; size: number }[];
  corrected?: Corrected;
  /** How it was worked out, when it didn't come from a file. */
  made?: string;
  /** How a side scan was laid out, for opening its recording again. */
  laid?: { swap: boolean; layback: number };
}
export interface Result { facts: Facts; boundary: [number, number][][] }
export interface Job {
  keep: (tile: Tile) => Promise<void>;
  /** What is happening, and how far along it is from 0 to 1. */
  progress: (step: string, fraction: number) => void;
  encode: (picture: Uint8ClampedArray, side: number) => Promise<Uint8Array>;
  stopped: () => boolean;
}

const ending = (name: string) => /\.([^.]+)$/.exec(name.toLowerCase())?.[1] ?? "";
const BESIDE = new Set(["idx", "tfw", "tifw", "jgw", "jpgw", "pgw", "pngw", "wld", "prj", "xml", "aux", "ovr", "cpg", "qpj"]);
const RAW: Record<string, string> = {
  xtf: "side scan", jsf: "side scan", slg: "sounder", dat: "sounder", all: "multibeam", kmall: "multibeam", s7k: "multibeam", gsf: "multibeam", hsx: "multibeam", bag: "BAG grid", las: "lidar", laz: "lidar", nc: "NetCDF grid", grd: "Surfer grid",
};
const isTiff = (b: Uint8Array) => (b[0] === 0x49 && b[1] === 0x49) || (b[0] === 0x4d && b[1] === 0x4d);
async function form(f: Named): Promise<"tiff" | "picture" | "ascii" | "points" | System> {
  const start = new Uint8Array(await f.data.slice(0, 4096).arrayBuffer());
  if (isTiff(start) && (start[2] === 42 || start[3] === 42 || start[2] === 43 || start[3] === 43)) return "tiff";
  if (["jpg", "jpeg", "png", "webp"].includes(ending(f.name))) return "picture";
  const system = systemOf(f.name, start);
  if (system) return system;
  if (ending(f.name) === "dat" && f.data.size <= 200 && start.includes(0)) throw new DataError("This looks like the first part of a Humminbird recording. Choose the .SON files in the folder with the same name as well.");
  if (start.includes(0)) {
    const raw = RAW[ending(f.name)];
    throw new DataError(raw ? `${f.name} is a ${raw} file, which OpenSurvey can't read directly. Export it from the survey software as XYZ, CSV or a GeoTIFF, then load that.` : `OpenSurvey can't read ${f.name}. It loads XYZ and CSV points, text grids, GeoTIFFs, and pictures with a world file.`);
  }
  return isAscii(new TextDecoder().decode(start)) ? "ascii" : "points";
}
async function main(files: Named[]) {
  const humminbird = files.some((f) => ending(f.name) === "son"), real = files.filter((f) => !BESIDE.has(ending(f.name)) && !(humminbird && ending(f.name) === "dat"));
  if (!real.length) throw new DataError("Choose the survey file itself as well.");
  const forms = await Promise.all(real.map(form));
  if (new Set(forms).size > 1 || (real.length > 1 && ["tiff", "picture", "ascii"].includes(forms[0]!))) throw new DataError("Load grids and pictures one at a time. Several sonar logs from the same make can be loaded together, and so can files of points with the same columns.");
  const text = async (test: RegExp) => files.find((f) => test.test(f.name))?.data.text();
  return { real, form: forms[0]!, beside: { world: await text(/\.(tfw|tifw|jgw|jpgw|pgw|pngw|wld)$/i), prj: await text(/\.prj$/i) } };
}
const isLog = (f: string): f is System => !["tiff", "picture", "ascii", "points"].includes(f);
const names = (fs: Named[]) => fs.map((f) => f.name);
const depthLike = /depth|bathy|xyz|sound|elev|\bz\b/i;

/** `near` is where the map is, which settles the zone when a file leaves it out. */
export async function inspect(files: Named[], near: [number, number]): Promise<Look> {
  const { real, form, beside } = await main(files);
  if (isLog(form)) {
    const log = await readLog(form, form === "humminbird" ? files : real.slice(0, 1), { limit: 4000 }), known = log.degrees, { nav } = log, times = nav.t.filter((t) => t === t);
    return { form: "log", kind: "depth", system: log.system, known, epsg: known ? 4326 : guessSystem(nav.x[0]!, nav.y[0]!, near), dated: log.dated, timed: times.length > 0, from: log.dated ? times[0] ?? null : null, files: names(real), ...contents(log) };
  }
  if (form === "points") {
    const table = sniff(await real[0]!.data.slice(0, 1 << 17).text()), roles = guessRoles(table), row = table.rows.map((r) => [Number(r[roles.x]), Number(r[roles.y]), Number(r[roles.z])]);
    const name = (table.columns[roles.z]?.name ?? "").replace(/[_.]/g, " "), values = row.map((r) => r[2]!).filter(Number.isFinite);
    const field = /\b(nt|gamma|magnetic|residual|anomaly|field|tmi|intensity|amplitude|backscatter|mag)\b/i.test(name) || values.some((v) => Math.abs(v) > 12000);
    return { form: "points", table, roles, epsg: (beside.prj && readPrj(beside.prj)) || guessSystem(row[0]![0]!, row[0]![1]!, near), kind: field ? "value" : "depth", down: !field && values.filter((v) => v > 0).length * 2 > values.length, files: names(real) };
  }
  const r = await openRaster(real[0]!.data, form, beside), base = { epsg: r.epsg ?? guessSystem(...r.corner, near), known: r.epsg !== null, width: r.width, height: r.height, files: names(real) };
  if (r.picture) return { form: "picture", kind: "image", ...base };
  return { form: "grid", kind: "depth", down: await mostlyPositive(r), ...base };
}
async function mostlyPositive(r: Raster) {
  let up = 0, all = 0;
  for (const [u, v] of [[0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]] as const) {
    const x = Math.floor(u * (r.width - 1)), y = Math.floor(v * (r.height - 1));
    const [band] = await r.read(Math.max(0, x - 32), Math.max(0, y - 32), Math.min(r.width, x + 33), Math.min(r.height, y + 33));
    for (let i = 0; i < band!.length; i++) if (band![i] !== r.empty && Math.abs(band![i]!) < 12000 && band![i] !== -9999) all++, (up += band![i]! > 0 ? 1 : 0);
  }
  return up * 2 > all;
}

export async function load(files: Named[], c: Choices, job: Job): Promise<Result> {
  const { real, form, beside } = await main(files);
  const about = { files: real.map((f) => ({ name: f.name, size: f.data.size })), epsg: c.epsg, unit: c.kind === "depth" ? "m" : c.unit, columns: [] as Column[], points: null, gap: null, ignored: 0 };
  const scale = c.kind === "depth" ? (c.down ? -1 : 1) * c.metres : 1;
  if (isLog(form)) return logged(form, files, real, c, about, job);
  return form === "points" ? points(real, c, scale, about, job) : raster(await openRaster(real[0]!.data, form, beside), c, scale, about, job);
}
type About = Pick<Facts, "files" | "epsg" | "unit" | "columns" | "points" | "gap" | "ignored" | "corrected">;
const boundsOf = ([w, n, e, s]: Box): Facts["bounds"] => [...fromWorld([w, s]), ...fromWorld([e, n])];
/** The smallest difference in depth or value worth keeping. */
const fineness = (kind: Kind, n: Numbers) => (kind === "depth" ? 0.01 : (n.max - n.min) / 60000 || 1e-6);

async function points(files: Named[], c: Choices, scale: number, about: About, job: Job): Promise<Result> {
  const table = sniff(await files[0]!.data.slice(0, 1 << 17).text()), roles = c.roles ?? guessRoles(table);
  const p = await readPoints(files.map((f) => f.data), table, roles, (f) => job.progress("Reading the points", f * 0.25), job.stopped);
  const { to } = converter(c.epsg), n = p.count, { x: xs, y: ys, z: vs } = p, degrees = isDegrees(c.epsg);
  for (let i = 0; i < n; i++) {
    if (degrees && (Math.abs(ys[i]!) > 85 || Math.abs(xs[i]!) > 180)) throw new DataError("Some of these positions aren't degrees. Check which columns are the position, and the coordinate system.");
    const [x, y] = to(xs[i]!, ys[i]!);
    if (!(x >= 0 && x < 1 && y >= 0 && y < 1)) throw new DataError("Some of these positions aren't on the map. Check which columns are the position, and the coordinate system.");
    xs[i] = x;
    ys[i] = y;
    vs[i]! *= scale;
    if (i % 200_000 === 0) job.progress("Placing the points", 0.25 + (i / n) * 0.1);
  }
  return placed(p, roles.z >= 0, c, about, job);
}

/** A side scan log, ready to be looked through ping by ping. */
export async function reopen(files: Named[], o: { swap: boolean; layback: number }, tell: (f: number) => void) {
  for (const f of files) {
    const system = systemOf(f.name, new Uint8Array(await f.data.slice(0, 64).arrayBuffer()));
    if (!system || system === "nmea") continue;
    const log = await readLog(system, system === "humminbird" ? files : [f], { progress: tell }), { mosaic, track } = await sides(log, 4326, o);
    return { log, mosaic, track };
  }
  throw new DataError("The recording wasn't kept with this survey.");
}

async function logged(system: System, files: Named[], real: Named[], c: Choices, about: About, job: Job): Promise<Result> {
  const log = await readLog(system, system === "humminbird" ? files : real, { progress: (f) => job.progress("Reading the log", f * 0.3), stopped: job.stopped });
  if (c.part !== "sides") return placed(soundings(log, c.epsg, c.part === "echo"), true, c, about, job);
  job.progress("Working out where the sonar went", 0.3);
  const { mosaic: m, points: path } = await sides(log, c.epsg, { swap: !!c.swap, layback: c.layback ?? 0 }), outline = new Outline(m.box, m.z), kept = await squares(path, job, 0.3, 0.05);
  const minzoom = await pictures(m.z, m.tiles, m.box, (x, y) => m.picture(x, y), outline, job, 0.35);
  return { facts: { ...about, laid: { swap: !!c.swap, layback: c.layback ?? 0 }, numbers: null, points: kept, columns: path.columns, bounds: boundsOf(m.box), minzoom, maxzoom: m.z, spacing: m.cell, area: outline.covered }, boundary: outline.rings() };
}

/** The points themselves are kept in squares small enough to open at once, and shown from that zoom in. Gives that zoom. */
async function squares(p: Points, job: Job, from: number, share: number): Promise<number> {
  const { x: xs, y: ys, z: vs } = p, box = boxOf(xs, ys);
  let z = 0, squares: Squares;
  const step = Math.max(0, Math.floor(Math.log2(1 / Math.max(box[2] - box[0], box[3] - box[1], 2 ** -DEEP))));
  for (z = Math.min(DEEP, step); ; z++) {
    squares = new Squares(z, xs, ys);
    if (z >= DEEP || squares.list.every((q) => q.to - q.from <= 6000)) break;
  }
  const side = 2 ** z;
  for (const [k, q] of squares.list.entries()) {
    const which = squares.order.subarray(q.from, q.to), pick = <T extends Float32Array | Float64Array>(a: T, make: (i: number) => number = (i) => a[i]!) => (a.constructor as Float64ArrayConstructor).from(which, make) as T;
    await job.keep(["points", z, q.x, q.y, await encodePoints({ count: which.length, x: pick(xs, (i) => xs[i]! * side - q.x), y: pick(ys, (i) => ys[i]! * side - q.y), v: pick(vs), columns: p.values.map((v) => (Array.isArray(v) ? Array.from(which, (i) => v[i]!) : pick(v))) })]);
    job.progress("Sorting the points", from + (k / squares.list.length) * share);
    if (job.stopped()) throw new DataError("Stopped.");
  }
  return z;
}

/** Points in their place in the world, with depths as heights. */
async function placed(p: Points, measured: boolean, c: Choices, about: About, job: Job): Promise<Result> {
  if (measured && c.kind === "depth") {
    const corrected = level(p, c);
    if (c.clean) {
      const out = spikes(p.x, p.y, p.z, spread(p.x, p.y), (f) => job.progress("Looking for spikes", 0.35 + f * 0.05)), n = out.reduce((a, b) => a + b, 0);
      corrected.spikes = n;
      if (n) p = without(p, out);
    }
    if (Object.keys(corrected).length) about = { ...about, corrected };
  }
  const { x: xs, y: ys, z: vs } = p, box = boxOf(xs, ys), s = spread(xs, ys), gap = c.gap ?? usualGap(s), numbers = measured ? summary(vs) : null;
  if ((box[2] - box[0]) * metresAt(box[1]) > 3e6) throw new DataError("These points are spread over thousands of kilometres. Check which columns are the position, and the coordinate system.");
  const z = await squares(p, job, 0.4, 0.1);
  const facts = { ...about, numbers, points: z, columns: p.columns, ignored: p.ignored, spacing: s.spacing, bounds: boundsOf(box) };
  if (!numbers) return { facts: { ...facts, minzoom: 0, maxzoom: 0, area: 0 }, boundary: [hull(xs, ys)].filter((r) => r.length > 2) };

  const max = surfaceZoom(xs, ys, s.spacing, gap), grid = new Gridder(xs, ys, vs, max, gap), outline = new Outline(box, max), fine = fineness(c.kind, numbers);
  const low = await surface(grid.tiles, max, box, (x, y) => grid.leaf(x, y), outline, fine, 0.5, job);
  const rings = outline.rings();
  // Lines too far apart to be joined would make an outline of threads.
  const boundary = rings.length && rings.length <= 25 ? rings : [hull(xs, ys)].filter((r) => r.length > 2);
  return { facts: { ...facts, minzoom: low, maxzoom: max, gap, area: outline.covered }, boundary };
}
const DEEP = 24;

async function surface(tiles: [number, number][], z: number, box: Box, leaf: (x: number, y: number) => Float32Array | null | Promise<Float32Array | null>, outline: Outline, fine: number, from: number, job: Job, seen?: (tile: Float32Array) => void) {
  return pyramid<Float32Array>({
    z, tiles, box, shrink,
    async leaf(x, y) {
      if (job.stopped()) throw new DataError("Stopped.");
      const t = await leaf(x, y);
      if (t) seen?.(t);
      return t;
    },
    async keep(z, x, y, tile) {
      if (z === outline.z) outline.add(x, y, (i) => tile[i] === tile[i]);
      await job.keep(["grid", z, x, y, await encodeGrid(tile, fine)]);
    },
    progress: (f) => job.progress("Drawing the surface", from + f * (1 - from)),
  });
}

const pictures = (z: number, tiles: [number, number][], box: Box, leaf: (x: number, y: number) => Uint8ClampedArray | null | Promise<Uint8ClampedArray | null>, outline: Outline, job: Job, from: number) =>
  pyramid<Uint8ClampedArray>({
    z, tiles, box, shrink: shrinkPicture,
    leaf(x, y) {
      if (job.stopped()) throw new DataError("Stopped.");
      return leaf(x, y);
    },
    async keep(z, x, y, tile) {
      if (z === outline.z) outline.add(x, y, (i) => tile[i * 4 + 3]! > 0);
      await job.keep(["picture" satisfies Layer, z, x, y, await job.encode(tile, TILE)]);
    },
    progress: (f) => job.progress("Preparing the picture", from + f * (1 - from)),
  });

async function raster(r: Raster, c: Choices, scale: number, about: About, job: Job): Promise<Result> {
  if (r.picture !== (c.kind === "image")) throw new DataError(r.picture ? "This file is a picture, so it has no depths or values." : "This file has measurements, not a picture.");
  const w = new Warp(r, c.epsg, scale), outline = new Outline(w.box, w.z), facts = { ...about, bounds: boundsOf(w.box), maxzoom: w.z, spacing: w.cell };
  if (r.picture) {
    const minzoom = await pictures(w.z, w.tiles, w.box, (x, y) => w.picture(x, y), outline, job, 0);
    return { facts: { ...facts, numbers: null, minzoom, area: outline.covered }, boundary: outline.rings() };
  }
  return gridded(w.tiles, w.z, w.box, (x, y) => w.values(x, y), c.kind === "depth" ? 0.01 : 0, facts, r.width * r.height, outline, job);
}
/** A surface that's already in squares. */
async function gridded(tiles: [number, number][], z: number, box: Box, leaf: (x: number, y: number) => Float32Array | null | Promise<Float32Array | null>, fine: number, facts: Omit<Facts, "numbers" | "minzoom" | "area">, count: number | null, outline: Outline, job: Job): Promise<Result> {
  // The range isn't known until everything has been read, so a sample of each square is put aside for it.
  const some: number[] = [], every = tiles.length > 400 ? 409 : 101;
  let all = 0;
  const minzoom = await surface(tiles, z, box, leaf, outline, fine, 0, job, (t) => {
    let low = Infinity, high = -Infinity;
    for (let i = 0; i < t.length; i++) {
      const v = t[i]!;
      if (v !== v) continue;
      all++;
      if (v < low) low = v;
      if (v > high) high = v;
      if (i % every === 0) some.push(v);
    }
    if (low <= high) some.push(low, high);
  });
  if (!some.length) throw new DataError("There are no measurements in this file.");
  return { facts: { ...facts, numbers: { ...summary(Float32Array.from(some)), count: count ?? all }, minzoom, area: outline.covered }, boundary: outline.rings() };
}
/** Makes a new surface from one that's kept, or from two. */
export async function derive(d: Derive, get: (id: number) => Get, job: Job): Promise<Result> {
  const s = new Stored(d.from, get(d.from.id)), other = d.making.make === "difference" ? new Stored(d.making.other, get(d.making.other.id)) : null, z = d.from.maxzoom, outline = new Outline(s.box, z);
  job.progress("Looking at what there is", 0);
  const facts = { files: [], epsg: 4326, unit: d.making.make === "slope" ? "°" : d.from.unit, columns: [], points: null, gap: null, ignored: 0, bounds: d.from.bounds, maxzoom: z, spacing: s.cell(z), made: d.made };
  return gridded(await s.tiles(z), z, s.box, maker(s, other, d.making), d.making.make === "slope" ? 0.05 : d.from.unit === "m" ? 0.01 : 0, facts, null, outline, job).catch((e: Error) => {
    throw d.making.make === "difference" && /no measurements/.test(e.message) ? new DataError("These two don't cover any of the same ground.") : e;
  });
}
