import { DEPTH_UNITS, type DepthUnit } from "../shared/types.ts";
import { fromFile, type GeoTIFF, type GeoTIFFImage } from "geotiff";
import proj4 from "proj4";
import { Blocks, needsRetiling, retile } from "./retile.ts";
import { HALF, metresPerPixel } from "./tiler.ts";
import { TILE } from "./terrarium.ts";

export type LayerKind = "depth" | "image";
export type Area = { kind: "depth"; values: Float32Array } | { kind: "image"; values: Uint8ClampedArray };
export interface RasterInfo {
  kind: LayerKind;
  width: number;
  height: number;
  epsg: number;
  maxzoom: number;
  bounds: [number, number, number, number];
}

/** The coordinate systems Australian and global surveys commonly use. */
export function projection(epsg: number): string | null {
  if ([4326, 4283, 7844, 4979, 4939, 7843].includes(epsg)) return "+proj=longlat +datum=WGS84 +no_defs";
  if ([3857, 900913, 3785].includes(epsg)) return "EPSG:3857";
  const utm = (zone: number, south: boolean) => `+proj=utm +zone=${zone}${south ? " +south" : ""} +ellps=GRS80 +units=m +no_defs`;
  if (epsg >= 28346 && epsg <= 28359) return utm(epsg - 28300, true); // MGA94
  if (epsg >= 7846 && epsg <= 7859) return utm(epsg - 7800, true); // MGA2020
  if (epsg >= 32701 && epsg <= 32760) return utm(epsg - 32700, true); // WGS 84, south
  if (epsg >= 32601 && epsg <= 32660) return utm(epsg - 32600, false); // WGS 84, north
  if (epsg === 3577 || epsg === 9473) return "+proj=aea +lat_1=-18 +lat_2=-36 +lat_0=0 +lon_0=132 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs";
  if (epsg === 3308 || epsg === 8058) return "+proj=lcc +lat_1=-30.75 +lat_2=-35.75 +lat_0=-33.25 +lon_0=147 +x_0=9300000 +y_0=4500000 +ellps=GRS80 +units=m +no_defs";
  if (epsg === 3111 || epsg === 7899) return "+proj=lcc +lat_1=-36 +lat_2=-38 +lat_0=-37 +lon_0=145 +x_0=2500000 +y_0=2500000 +ellps=GRS80 +units=m +no_defs";
  return null;
}

export class RasterError extends Error {}
export interface RasterOptions {
  /** Used when the file doesn't name its coordinate system. */
  epsg?: number;
  /** For files that store depth as a positive number. */
  positiveDepths?: boolean;
  /** Metres, unless this says otherwise. */
  unit?: DepthUnit;
  /** A copy made by `rearrange`, to read from instead of the file itself. */
  blocks?: string;
}

/** Heights outside this range are treated as gaps, because some files don't declare their empty value. */
const believable = (v: number) => v > -12000 && v < 9000;

export class Raster {
  info: RasterInfo;
  private image: GeoTIFFImage;
  private tiff: GeoTIFF;
  private toSource: (p: [number, number]) => [number, number];
  private inverse: [number, number, number, number, number, number];
  private noData: number | null;
  private palette: number[] | null;
  /** Turns what the file holds into metres, upwards. */
  private scale: number;
  private blocks: Blocks | null;

  private constructor(tiff: GeoTIFF, image: GeoTIFFImage, info: RasterInfo, m: number[], opts: RasterOptions, palette: number[] | null) {
    this.tiff = tiff;
    this.image = image;
    this.info = info;
    this.noData = image.getGDALNoData();
    this.palette = palette;
    this.blocks = opts.blocks ? new Blocks(opts.blocks) : null;
    this.scale = (opts.positiveDepths ? -1 : 1) * DEPTH_UNITS[opts.unit ?? "m"];
    const [a, b, c, d, e, f] = m as [number, number, number, number, number, number];
    const det = a * e - b * d;
    this.inverse = [e / det, -b / det, (b * f - c * e) / det, -d / det, a / det, (c * d - a * f) / det];
    this.toSource = proj4("EPSG:3857", projection(info.epsg)!).forward;
  }

  static async open(path: string, opts: RasterOptions = {}): Promise<Raster> {
    let tiff: GeoTIFF, image: GeoTIFFImage;
    try {
      tiff = await fromFile(path);
      image = await tiff.getImage();
    } catch {
      throw new RasterError("This file isn't a GeoTIFF that can be read.");
    }
    const dir = image.fileDirectory;
    const keys = image.getGeoKeys() as Record<string, number> | null;
    const named = [keys?.ProjectedCSTypeGeoKey, keys?.GeographicTypeGeoKey].find((c) => c && c !== 32767);
    const epsg = named ?? opts.epsg;
    const transform = dir.hasTag("ModelTransformation") ? Array.from((await dir.loadValue("ModelTransformation")) as ArrayLike<number>) : null;
    let m: number[];
    if (transform) m = [transform[0]!, transform[1]!, transform[3]!, transform[4]!, transform[5]!, transform[7]!];
    else {
      try {
        const [ox, oy] = image.getOrigin() as [number, number], [rx, ry] = image.getResolution() as [number, number];
        m = [rx, 0, ox, 0, ry, oy];
      } catch {
        throw new RasterError("This TIFF has no position information, so it can't be placed on the chart.");
      }
    }
    // GTRasterTypeGeoKey 2 places the origin at the middle of the first cell instead of its corner.
    if (keys?.GTRasterTypeGeoKey === 2) {
      m[2]! -= (m[0]! + m[1]!) / 2;
      m[5]! -= (m[3]! + m[4]!) / 2;
    }
    if (!epsg) throw new RasterError("This file doesn't say which coordinate system it uses. Choose one and try again.");
    const def = projection(epsg);
    if (!def) throw new RasterError(`This file uses a coordinate system OpenMarks doesn't know (EPSG:${epsg}).`);

    const width = image.getWidth(), height = image.getHeight(), samples = image.getSamplesPerPixel();
    const bits = image.getBitsPerSample(0), format = image.getSampleFormat(0);
    const kind: LayerKind = samples >= 3 || (bits <= 8 && format === 1) ? "image" : "depth";
    if (kind === "image" && bits !== 8) throw new RasterError("Only 8-bit images can be shown.");
    const paletted = dir.hasTag("ColorMap") && dir.getValue("PhotometricInterpretation") === 3;
    const palette = paletted ? Array.from((await dir.loadValue("ColorMap")) as ArrayLike<number>) : null;

    const toLngLat = proj4(def, "EPSG:4326").forward;
    let [w, s, e, n] = [180, 90, -180, -90];
    for (let i = 0; i <= 20; i++) for (const [px, py] of [[i / 20, 0], [i / 20, 1], [0, i / 20], [1, i / 20]] as const) {
      const X = px * width, Y = py * height;
      const [lng, lat] = toLngLat([m[0]! * X + m[1]! * Y + m[2]!, m[3]! * X + m[4]! * Y + m[5]!]) as [number, number];
      [w, s, e, n] = [Math.min(w, lng), Math.min(s, lat), Math.max(e, lng), Math.max(n, lat)];
    }
    if (![w, s, e, n].every(Number.isFinite) || w < -181 || e > 181 || s < -90.5 || n > 90.5) throw new RasterError("The position information in this file doesn't make sense.");
    [s, n] = [Math.max(s, -85), Math.min(n, 85)];
    const geographic = def.includes("longlat");
    const cell = Math.hypot(m[0]!, m[3]!) * (geographic ? 111320 : epsg === 3857 ? Math.cos((((s + n) / 2) * Math.PI) / 180) : 1);
    // The first zoom at which a tile pixel is no bigger than about one cell of the file.
    const ground = Math.cos((((s + n) / 2) * Math.PI) / 180);
    let maxzoom = 0;
    while (maxzoom < 18 && metresPerPixel(maxzoom) * ground > cell * 1.25) maxzoom++;
    return new Raster(tiff, image, { kind, width, height, epsg, maxzoom, bounds: [w, s, e, n] }, m, opts, palette);
  }

  /** Makes a faster copy at `path` if this file needs one. */
  async rearrange(path: string, onProgress: (fraction: number) => void): Promise<boolean> {
    if (!needsRetiling(this.image)) return false;
    await retile(this.image, path, onProgress);
    return true;
  }
  close() {
    this.blocks?.close();
    return this.tiff.close();
  }

  /** Reprojects one square of Web Mercator pixels. Returns null when the file has nothing there. */
  async read(z: number, x0: number, y0: number, size: number): Promise<Area | null> {
    const res = metresPerPixel(z), { width, height, kind } = this.info;
    const [a, b, c, d, e, f] = this.inverse;
    // Exact positions on a coarse grid, with straight lines between: far cheaper, and accurate to a tiny part of a pixel.
    const STEP = 32, n = size / STEP + 1;
    const gx = new Float64Array(n * n), gy = new Float64Array(n * n);
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const [X, Y] = this.toSource([(x0 + i * STEP) * res - HALF, HALF - (y0 + j * STEP) * res]);
      const px = a * X + b * Y + c, py = d * X + e * Y + f, k = j * n + i;
      gx[k] = px;
      gy[k] = py;
      [minX, minY, maxX, maxY] = [Math.min(minX, px), Math.min(minY, py), Math.max(maxX, px), Math.max(maxY, py)];
    }
    const left = Math.max(0, Math.floor(minX) - 2), top = Math.max(0, Math.floor(minY) - 2);
    const right = Math.min(width, Math.ceil(maxX) + 2), bottom = Math.min(height, Math.ceil(maxY) + 2);
    if (left >= right || top >= bottom || !(await this.hasData(left, top, right, bottom))) return null;
    const w = right - left, h = bottom - top;
    const bands = this.blocks ? this.blocks.read(left, top, right, bottom) : ((await this.image.readRasters({ window: [left, top, right, bottom] })) as unknown as ArrayLike<number>[]);
    const position = (r: number, q: number): [number, number] => {
      const j = Math.floor(r / STEP), i = Math.floor(q / STEP), v = (r - j * STEP + 0.5) / STEP, u = (q - i * STEP + 0.5) / STEP, k = j * n + i;
      const mix = (g: Float64Array) => (g[k]! * (1 - u) + g[k + 1]! * u) * (1 - v) + (g[k + n]! * (1 - u) + g[k + n + 1]! * u) * v;
      return [mix(gx) - left - 0.5, mix(gy) - top - 0.5];
    };

    if (kind === "image") {
      const out = new Uint8ClampedArray(size * size * 4);
      const palette = this.palette, entries = (palette?.length ?? 0) / 3;
      let any = false;
      for (let r = 0, p = 0; r < size; r++) for (let q = 0; q < size; q++, p += 4) {
        const [sx, sy] = position(r, q);
        const x = Math.round(sx), y = Math.round(sy);
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const i = y * w + x, first = bands[0]![i]!;
        if (this.noData !== null && first === this.noData && (bands.length < 3 || (bands[1]![i] === first && bands[2]![i] === first))) continue;
        if (palette) for (let k = 0; k < 3; k++) out[p + k] = palette[first + k * entries]! >> 8;
        else if (bands.length < 3) out[p] = out[p + 1] = out[p + 2] = first;
        else for (let k = 0; k < 3; k++) out[p + k] = bands[k]![i]!;
        out[p + 3] = bands.length === 4 ? bands[3]![i]! : bands.length === 2 ? bands[1]![i]! : 255;
        any ||= out[p + 3]! > 0;
      }
      return any ? { kind, values: out } : null;
    }

    const src = new Float32Array(w * h);
    const band = bands[0]!, noData = this.noData, { scale } = this;
    let known = false;
    for (let i = 0; i < src.length; i++) {
      const v = band[i]!;
      if (v === noData || !believable(v * scale * Math.sign(scale))) src[i] = NaN;
      else {
        src[i] = v * scale;
        known = true;
      }
    }
    if (!known) return null;
    const out = new Float32Array(size * size).fill(NaN);
    for (let r = 0, p = 0; r < size; r++) for (let q = 0; q < size; q++, p++) {
      const [sx, sy] = position(r, q);
      const nx = Math.round(sx), ny = Math.round(sy);
      if (nx < 0 || ny < 0 || nx >= w || ny >= h || Number.isNaN(src[ny * w + nx]!)) continue;
      const xf = Math.floor(sx), yf = Math.floor(sy), u = sx - xf, v = sy - yf;
      let sum = 0, weight = 0;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const x = xf + dx, y = yf + dy;
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const value = src[y * w + x]!, share = (dx ? u : 1 - u) * (dy ? v : 1 - v);
        if (!Number.isNaN(value)) {
          sum += value * share;
          weight += share;
        }
      }
      out[p] = sum / weight;
    }
    return { kind, values: out };
  }

  private counts: ArrayLike<number> | null = null;
  /** Large surveys are mostly empty, and store their empty parts as zero-length blocks. */
  private async hasData(left: number, top: number, right: number, bottom: number): Promise<boolean> {
    const dir = this.image.fileDirectory;
    this.counts ??= (await dir.loadValue(this.image.isTiled ? "TileByteCounts" : "StripByteCounts")) as ArrayLike<number>;
    const tw = this.image.getTileWidth(), th = this.image.getTileHeight(), across = Math.ceil(this.info.width / tw);
    for (let y = Math.floor(top / th); y <= Math.floor((bottom - 1) / th); y++)
      for (let x = Math.floor(left / tw); x <= Math.floor((right - 1) / tw); x++) if (this.counts[y * across + x]! > 0) return true;
    return false;
  }
}

/** Block indexes that cover the raster at its deepest zoom. */
export function blocksFor(bounds: RasterInfo["bounds"], z: number, n: number): [number, number][] {
  const side = metresPerPixel(z) * TILE * n, last = 2 ** z / n - 1;
  const to = proj4("EPSG:4326", "EPSG:3857").forward;
  const [x0, y0] = to([bounds[0], bounds[1]]) as [number, number], [x1, y1] = to([bounds[2], bounds[3]]) as [number, number];
  const clamp = (v: number) => Math.max(0, Math.min(last, Math.floor(v)));
  const out: [number, number][] = [];
  for (let by = clamp((HALF - y1) / side); by <= clamp((HALF - y0) / side); by++)
    for (let bx = clamp((x0 + HALF) / side); bx <= clamp((x1 + HALF) / side); bx++) out.push([bx, by]);
  return out;
}
