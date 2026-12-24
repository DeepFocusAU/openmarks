import { fromArrayBuffer, fromBlob, type GeoTIFFImage } from "geotiff";
import { converter, definition, isDegrees, metresAt, readPrj, toWorld, type World } from "./project.ts";
import { DEEPEST, type Box } from "./surface.ts";
import { DataError } from "./table.ts";
import { TILE } from "./tiles.ts";

/** Grids of heights or other values, and pictures, that know where they are: GeoTIFFs, Esri ASCII grids, and pictures with a world file. */
export interface Raster {
  /** A measured grid has one number for each cell. A picture is drawn as it is. */
  picture: boolean;
  width: number;
  height: number;
  /** Null when the file doesn't say, so a person has to. */
  epsg: number | null;
  /** From a cell to a position: x = a col + b row + c, y = d col + e row + f. */
  place: [number, number, number, number, number, number];
  /** The first position, for guessing the system. */
  corner: [number, number];
  /** Rows of cells, one array for each band. A picture has four: red, green, blue and how solid it is. */
  read: (left: number, top: number, right: number, bottom: number) => Promise<ArrayLike<number>[]>;
  /** The file's mark for "nothing here". */
  empty: number | null;
}

async function openTiff(file: Blob, world: string | undefined): Promise<Raster> {
  let image: GeoTIFFImage;
  try {
    // Only browsers can read a file piece by piece, which matters when it's bigger than the memory. The tests can't.
    image = await (await (typeof FileReader === "undefined" ? fromArrayBuffer(await file.arrayBuffer()) : fromBlob(file))).getImage();
  } catch {
    throw new DataError("This TIFF can't be read. It may be damaged, or use a kind of compression OpenSurvey doesn't know.");
  }
  const dir = image.fileDirectory, keys = image.getGeoKeys() as Record<string, number> | null;
  const named = [keys?.ProjectedCSTypeGeoKey, keys?.GeographicTypeGeoKey].find((c) => c && c !== 32767) ?? null;
  if (named && !definition(named)) throw new DataError(`This file uses a coordinate system OpenSurvey doesn't know (EPSG:${named}).`);
  let place: Raster["place"];
  const m = dir.hasTag("ModelTransformation") ? Array.from((await dir.loadValue("ModelTransformation")) as ArrayLike<number>) : null;
  if (m) place = [m[0]!, m[1]!, m[3]!, m[4]!, m[5]!, m[7]!];
  else if (world) place = readWorld(world);
  else try {
    const [ox, oy] = image.getOrigin() as [number, number], [rx, ry] = image.getResolution() as [number, number];
    place = [rx, 0, ox, 0, ry, oy];
  } catch {
    throw new DataError("This TIFF doesn't say where it is. If a .tfw file came with it, choose both files together.");
  }
  // This key puts the position at the middle of the first cell instead of its corner.
  if (keys?.GTRasterTypeGeoKey === 2 && !(world && !m)) shiftHalf(place);
  const samples = image.getSamplesPerPixel(), bits = image.getBitsPerSample(0) as number, format = image.getSampleFormat(0) as number;
  const picture = samples >= 3 || (bits <= 8 && format === 1), empty = image.getGDALNoData();
  if (picture && bits !== 8) throw new DataError("Only pictures with 8 bits for each colour can be shown.");
  const palette = dir.hasTag("ColorMap") && dir.getValue("PhotometricInterpretation") === 3 ? Array.from((await dir.loadValue("ColorMap")) as ArrayLike<number>) : null;
  const inverted = dir.getValue("PhotometricInterpretation") === 0, width = image.getWidth(), height = image.getHeight(), n = (palette?.length ?? 0) / 3;
  return {
    picture, width, height, epsg: named, place, corner: at(place, 0, 0), empty: picture ? null : empty,
    async read(left, top, right, bottom) {
      const bands = (await image.readRasters({ window: [left, top, right, bottom] })) as unknown as ArrayLike<number>[];
      if (!picture) return [bands[0]!];
      const first = bands[0]!, size = first.length, out = Array.from({ length: 4 }, () => new Uint8ClampedArray(size));
      for (let i = 0; i < size; i++) {
        const v = first[i]!, blank = empty !== null && v === empty && (samples < 3 || (bands[1]![i] === v && bands[2]![i] === v));
        for (let k = 0; k < 3; k++) out[k]![i] = palette ? palette[v + k * n]! >> 8 : samples < 3 ? (inverted ? 255 - v : v) : bands[k]![i]!;
        out[3]![i] = blank ? 0 : samples === 4 ? bands[3]![i]! : samples === 2 ? bands[1]![i]! : 255;
      }
      return out;
    },
  };
}
const at = ([a, b, c, d, e, f]: Raster["place"], x: number, y: number): [number, number] => [a * x + b * y + c, d * x + e * y + f];
function shiftHalf(p: Raster["place"]) {
  p[2] -= (p[0] + p[1]) / 2;
  p[5] -= (p[3] + p[4]) / 2;
}
/** Six lines of numbers that say where a picture goes, measured from the middle of its first cell. */
function readWorld(text: string): Raster["place"] {
  const [a, d, b, e, c, f] = text.trim().split(/\s+/).map((v) => Number(v.replace(",", "."))) as [number, number, number, number, number, number];
  if (![a, b, c, d, e, f].every(Number.isFinite) || !(a * e - b * d)) throw new DataError("The world file beside this picture isn't valid.");
  const p: Raster["place"] = [a, b, c, d, e, f];
  shiftHalf(p);
  return p;
}
async function openPicture(file: Blob, world: string | undefined): Promise<Raster> {
  if (!world) throw new DataError("An ordinary picture doesn't say where it is. Choose its world file (.jgw, .pgw or .wld) together with it, or export it as a GeoTIFF.");
  const map = await createImageBitmap(file).catch(() => { throw new DataError("This picture can't be read."); }), place = readWorld(world), { width, height } = map;
  return {
    picture: true, width, height, epsg: null, place, corner: at(place, 0, 0), empty: null,
    async read(left, top, right, bottom) {
      const w = right - left, h = bottom - top, c = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true })!;
      c.drawImage(map, -left, -top);
      const { data } = c.getImageData(0, 0, w, h), out = Array.from({ length: 4 }, () => new Uint8ClampedArray(w * h));
      for (let i = 0; i < w * h; i++) for (let k = 0; k < 4; k++) out[k]![i] = data[i * 4 + k]!;
      return out;
    },
  };
}
/** The text grids that ArcGIS and many hydrographic programs write. */
async function openAscii(file: Blob): Promise<Raster> {
  if (file.size > 400e6) throw new DataError("This text grid is too big for a browser. Export it as a GeoTIFF instead.");
  const text = await file.text(), head: Record<string, number> = {}, line = /^\s*([a-z_]+)\s+(\S+)\s*\r?\n/gim;
  let start = 0;
  for (let m = line.exec(text); m && m.index === start; m = line.exec(text)) {
    head[m[1]!.toLowerCase()] = Number(m[2]);
    start = line.lastIndex;
  }
  const { ncols: width = 0, nrows: height = 0 } = head, dx = head.cellsize ?? head.dx ?? 0, dy = head.cellsize ?? head.dy ?? 0, empty = head.nodata_value ?? null;
  const middle = "xllcenter" in head, x = (head.xllcorner ?? head.xllcenter ?? NaN) - (middle ? dx / 2 : 0), y = (head.yllcorner ?? head.yllcenter ?? NaN) - (middle ? dy / 2 : 0);
  if (!(width > 0 && height > 0 && dx > 0 && dy > 0 && Number.isFinite(x + y))) throw new DataError("The first lines of this grid file aren't valid.");
  const cells = new Float32Array(width * height).fill(NaN), number = /\S+/g;
  number.lastIndex = start;
  for (let i = 0; i < cells.length; i++) {
    const m = number.exec(text);
    if (!m) throw new DataError("This grid file ends too early. Part of it may be missing.");
    cells[i] = Number(m[0]);
  }
  const place: Raster["place"] = [dx, 0, x, 0, -dy, y + height * dy];
  return {
    picture: false, width, height, epsg: null, place, corner: [x, y], empty,
    async read(left, top, right, bottom) {
      const out = new Float32Array((right - left) * (bottom - top));
      for (let r = top; r < bottom; r++) out.set(cells.subarray(r * width + left, r * width + right), (r - top) * (right - left));
      return [out];
    },
  };
}
export const isAscii = (head: string) => /^\s*ncols\s+\d+/i.test(head);

/** `beside` is any world file and .prj that were chosen with it. */
export async function openRaster(file: Blob, kind: "tiff" | "picture" | "ascii", beside: { world?: string; prj?: string }): Promise<Raster> {
  const r = await (kind === "tiff" ? openTiff(file, beside.world) : kind === "picture" ? openPicture(file, beside.world) : openAscii(file));
  r.epsg ??= beside.prj ? readPrj(beside.prj) : null;
  return r;
}

const STEP = 32, N = TILE / STEP + 1;
/** Reads a raster as squares of the map. */
export class Warp {
  readonly z: number;
  readonly box: Box;
  /** Metres across one cell. */
  readonly cell: number;
  private readonly inverse: [number, number, number, number, number, number];
  private readonly from: (p: World) => [number, number];
  private readonly blocks = new Map<string, Promise<ArrayLike<number>[]>>();
  /** `scale` turns the file's numbers into metres upwards. */
  constructor(private readonly r: Raster, epsg: number, private readonly scale = 1) {
    const { to, from } = converter(epsg), [a, b, c, d, e, f] = r.place, det = a * e - b * d;
    this.from = from;
    this.inverse = [e / det, -b / det, (b * f - c * e) / det, -d / det, a / det, (c * d - a * f) / det];
    let [w, n, x, s] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i <= 20; i++) for (const [u, v] of [[i / 20, 0], [i / 20, 1], [0, i / 20], [1, i / 20]] as const) {
      const [px, py] = at(r.place, u * r.width, v * r.height);
      if (isDegrees(epsg) && (Math.abs(px) > 180.01 || Math.abs(py) > 90)) throw new DataError("These positions aren't degrees. Choose the coordinate system the file uses.");
      const [wx, wy] = to(px, py);
      [w, n, x, s] = [Math.min(w, wx), Math.min(n, wy), Math.max(x, wx), Math.max(s, wy)];
    }
    if (![w, n, x, s].every(Number.isFinite) || w < 0 || n < 0 || x > 1 || s > 1) throw new DataError("Those positions aren't on the map. Check the coordinate system.");
    this.box = [w, n, x, s];
    const middle = at(r.place, r.width / 2, r.height / 2), next = at(r.place, r.width / 2 + 1, r.height / 2), p = to(...middle), q = to(...next);
    this.cell = Math.hypot(p[0] - q[0], p[1] - q[1]) * metresAt(p[1]);
    // The first zoom whose samples are no bigger than about one cell.
    this.z = Math.min(DEEPEST, Math.max(0, Math.ceil(Math.log2(metresAt(p[1]) / (TILE * this.cell * 1.25)))));
  }
  get tiles(): [number, number][] {
    const s = 2 ** this.z, [w, n, e, b] = this.box.map((v) => Math.min(s - 1, Math.floor(v * s))) as Box, out: [number, number][] = [];
    if ((e - w + 1) * (b - n + 1) > 60_000) throw new DataError("This file covers too much detail to load at once. Cut it into smaller parts, or make a copy with bigger cells.");
    for (let y = n; y <= b; y++) for (let x = w; x <= e; x++) out.push([x, y]);
    return out;
  }
  /** Parts of the file are kept for a while, because neighbouring squares need the same ones. */
  private block(x: number, y: number, w: number, h: number) {
    const key = `${x}/${y}`;
    let b = this.blocks.get(key);
    this.blocks.delete(key);
    b ??= this.r.read(x * w, y * h, Math.min(this.r.width, (x + 1) * w), Math.min(this.r.height, (y + 1) * h));
    this.blocks.set(key, b);
    if (this.blocks.size > 48) this.blocks.delete(this.blocks.keys().next().value!);
    return b;
  }
  private async window(left: number, top: number, right: number, bottom: number) {
    const size = 1024, out: (Float32Array | Uint8ClampedArray)[] = [], w = right - left, jobs: Promise<void>[] = [];
    for (let y = Math.floor(top / size); y * size < bottom; y++) for (let x = Math.floor(left / size); x * size < right; x++) jobs.push(this.block(x, y, size, size).then((bands) => {
      const bw = Math.min(this.r.width, (x + 1) * size) - x * size, l = Math.max(left, x * size), r = Math.min(right, (x + 1) * size), t = Math.max(top, y * size), b = Math.min(bottom, (y + 1) * size, this.r.height);
      bands.forEach((band, k) => {
        const to = (out[k] ??= this.r.picture ? new Uint8ClampedArray(w * (bottom - top)) : new Float32Array(w * (bottom - top)));
        for (let q = t; q < b; q++) for (let i = (q - y * size) * bw + l - x * size, o = (q - top) * w + l - left, n = r - l; n > 0; n--) to[o++] = band[i++]!;
      });
    }));
    await Promise.all(jobs);
    return out;
  }

  private async sample(tx: number, ty: number) {
    const side = TILE * 2 ** this.z, [a, b, c, d, e, f] = this.inverse, { width, height } = this.r, gx = new Float64Array(N * N), gy = new Float64Array(N * N);
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    // Exact positions on a coarse grid, with straight lines between: far quicker, and out by a tiny part of a sample.
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const [X, Y] = this.from([(tx * TILE + i * STEP) / side, (ty * TILE + j * STEP) / side]), px = a * X + b * Y + c, py = d * X + e * Y + f, k = j * N + i;
      gx[k] = px;
      gy[k] = py;
      [x0, y0, x1, y1] = [Math.min(x0, px), Math.min(y0, py), Math.max(x1, px), Math.max(y1, py)];
    }
    const left = Math.max(0, Math.floor(x0) - 2), top = Math.max(0, Math.floor(y0) - 2), right = Math.min(width, Math.ceil(x1) + 2), bottom = Math.min(height, Math.ceil(y1) + 2);
    if (!(left < right && top < bottom)) return null;
    const bands = await this.window(left, top, right, bottom);
    const place = (r: number, q: number): [number, number] => {
      const j = Math.floor(r / STEP), i = Math.floor(q / STEP), v = (r - j * STEP + 0.5) / STEP, u = (q - i * STEP + 0.5) / STEP, k = j * N + i;
      const mix = (g: Float64Array) => (g[k]! * (1 - u) + g[k + 1]! * u) * (1 - v) + (g[k + N]! * (1 - u) + g[k + N + 1]! * u) * v;
      return [mix(gx) - left - 0.5, mix(gy) - top - 0.5];
    };
    return { bands, place, w: right - left, h: bottom - top };
  }
  async values(tx: number, ty: number): Promise<Float32Array | null> {
    const s = await this.sample(tx, ty);
    if (!s) return null;
    const { w, h, place } = s, band = s.bands[0]!, out = new Float32Array(TILE * TILE).fill(NaN), { empty } = this.r, gap = empty === null ? NaN : Math.fround(empty);
    const get = (x: number, y: number) => {
      if (x < 0 || y < 0 || x >= w || y >= h) return NaN;
      const v = band[y * w + x]!;
      // Not every file says which number means nothing, but these are all far from anything that's measured.
      return v === gap || Math.abs(v) > 1e9 || v === -32768 || v === -9999 || v === -99999 ? NaN : v;
    };
    let any = false;
    for (let r = 0, o = 0; r < TILE; r++) for (let q = 0; q < TILE; q++, o++) {
      const [x, y] = place(r, q), i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j;
      const [p0, p1, p2, p3] = [get(i, j), get(i + 1, j), get(i, j + 1), get(i + 1, j + 1)];
      let value = p0 * (1 - u) * (1 - v) + p1 * u * (1 - v) + p2 * (1 - u) * v + p3 * u * v;
      // At an edge or a gap, the nearest cell.
      if (value !== value) value = get(Math.round(x), Math.round(y));
      if (value === value) (out[o] = value * this.scale), (any = true);
    }
    return any ? out : null;
  }
  async picture(tx: number, ty: number): Promise<Uint8ClampedArray | null> {
    const s = await this.sample(tx, ty);
    if (!s) return null;
    const { w, h, place, bands } = s, out = new Uint8ClampedArray(TILE * TILE * 4);
    let any = false;
    for (let r = 0, o = 0; r < TILE; r++) for (let q = 0; q < TILE; q++, o += 4) {
      const [px, py] = place(r, q), x = Math.round(px), y = Math.round(py);
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      for (let k = 0; k < 4; k++) out[o + k] = bands[k]![y * w + x]!;
      any ||= out[o + 3]! > 0;
    }
    return any ? out : null;
  }
}
