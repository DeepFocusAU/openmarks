import sharp from "sharp";
import type { Area } from "./raster.ts";
import { decodeTerrarium, encodeTerrarium, TILE } from "./terrarium.ts";

export const HALF = Math.PI * 6378137;
/** Tiles per side worked on together. */
export const BLOCK = 4;
export const metresPerPixel = (z: number) => (2 * HALF) / (TILE * 2 ** z);

export interface TileOut { x: number; y: number; data: Buffer }

/** Cuts a block of heights or RGBA pixels into tiles, leaving out the empty ones. */
export async function cut(area: Area, bx: number, by: number, n: number): Promise<TileOut[]> {
  const out: TileOut[] = [];
  const side = n * TILE;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    let data: Buffer | null = null;
    if (area.kind === "depth") {
      const t = new Float32Array(TILE * TILE);
      let any = false;
      for (let y = 0; y < TILE; y++) {
        const row = area.values.subarray((r * TILE + y) * side + c * TILE, (r * TILE + y) * side + (c + 1) * TILE);
        t.set(row, y * TILE);
        any ||= row.some((v) => !Number.isNaN(v));
      }
      if (any) data = await depthTile(t);
    } else {
      const t = new Uint8ClampedArray(TILE * TILE * 4);
      let any = false;
      for (let y = 0; y < TILE; y++) {
        const at = ((r * TILE + y) * side + c * TILE) * 4;
        const row = area.values.subarray(at, at + TILE * 4);
        t.set(row, y * TILE * 4);
        for (let i = 3; i < row.length && !any; i += 4) any = row[i]! > 0;
      }
      if (any) data = await imageTile(t);
    }
    if (data) out.push({ x: bx * n + c, y: by * n + r, data });
  }
  return out;
}

export const depthTile = (v: Float32Array) =>
  sharp(encodeTerrarium(v), { raw: { width: TILE, height: TILE, channels: 3 } }).webp({ lossless: true, effort: 0 }).toBuffer();
const imageTile = (v: Uint8ClampedArray) =>
  sharp(v, { raw: { width: TILE, height: TILE, channels: 4 } }).webp({ quality: 86, alphaQuality: 100, effort: 2 }).toBuffer();

/** Averages up to four tiles into the one above them. `children` holds [column, row] offsets of 0 or 1. */
export async function shrink(kind: Area["kind"], children: { dx: number; dy: number; data: Uint8Array }[]): Promise<Buffer> {
  const half = TILE / 2;
  if (kind === "image") {
    const parts = await Promise.all(children.map(async (c) => ({
      input: await sharp(c.data).resize(half, half).png().toBuffer(), left: c.dx * half, top: c.dy * half,
    })));
    return sharp({ create: { width: TILE, height: TILE, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite(parts).webp({ quality: 86, alphaQuality: 100, effort: 2 }).toBuffer();
  }
  const out = new Float32Array(TILE * TILE).fill(NaN);
  for (const c of children) {
    const { data, info } = await sharp(c.data).raw().toBuffer({ resolveWithObject: true });
    const v = decodeTerrarium(data, info.channels);
    for (let y = 0; y < half; y++) for (let x = 0; x < half; x++) {
      let sum = 0, n = 0;
      for (const i of [2 * y * TILE + 2 * x, 2 * y * TILE + 2 * x + 1, (2 * y + 1) * TILE + 2 * x, (2 * y + 1) * TILE + 2 * x + 1]) {
        const h = v[i]!;
        if (!Number.isNaN(h)) {
          sum += h;
          n++;
        }
      }
      if (n) out[(c.dy * half + y) * TILE + c.dx * half + x] = sum / n;
    }
  }
  return depthTile(out);
}
