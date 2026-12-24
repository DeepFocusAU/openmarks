import { TILE, type Grid } from "../../../../shared/depths.ts";

/** Pictures of survey measurements, worked out sample by sample. */

/** 1024 colours from the first of a scale to its last. */
export function ramp(colours: readonly string[]): Uint8Array {
  const rgb = colours.map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))), out = new Uint8Array(1024 * 3);
  for (let i = 0; i < 1024; i++) {
    const at = (i / 1023) * (rgb.length - 1), k = Math.min(rgb.length - 2, Math.floor(at)), f = at - k;
    for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(rgb[k]![c]! * (1 - f) + rgb[k + 1]![c]! * f);
  }
  return out;
}
export const colourAt = (r: Uint8Array, v: number, from: number, to: number) => Math.max(0, Math.min(1023, Math.round(((v - from) / (to - from || 1)) * 1023))) * 3;

export const SIDE = TILE + 2;
type Fetch = (x: number, y: number) => Promise<Grid>;
/** Copies the samples from (x0, y0), which can lie across several tiles. Null when all are empty. */
async function cut(tile: Fetch, x0: number, y0: number, w: number, h: number): Promise<Float32Array | null> {
  const parts: Promise<[number, number, Grid]>[] = [];
  for (let ty = Math.floor(y0 / TILE); ty * TILE < y0 + h; ty++) for (let tx = Math.floor(x0 / TILE); tx * TILE < x0 + w; tx++) parts.push(tile(tx, ty).then((g) => [tx, ty, g]));
  const found = await Promise.all(parts);
  if (found.every((f) => !f[2])) return null;
  const out = new Float32Array(w * h).fill(NaN);
  for (const [tx, ty, g] of found) {
    if (!g) continue;
    const left = Math.max(x0, tx * TILE), right = Math.min(x0 + w, (tx + 1) * TILE);
    for (let y = Math.max(y0, ty * TILE); y < Math.min(y0 + h, (ty + 1) * TILE); y++) {
      const from = (y - ty * TILE) * TILE + left - tx * TILE;
      out.set(g.subarray(from, from + right - left), (y - y0) * w + left - x0);
    }
  }
  return out;
}

/** A tile with one more sample all round, so that shading runs on across its edges. Past the finest zoom, it's a smooth curve through the samples there are. */
export async function patch(tile: (z: number, x: number, y: number) => Promise<Grid>, maxzoom: number, z: number, x: number, y: number): Promise<Float32Array | null> {
  if (z <= maxzoom) return cut((tx, ty) => tile(z, tx, ty), x * TILE - 1, y * TILE - 1, SIDE, SIDE);
  const k = 2 ** (z - maxzoom), start = (t: number) => (t * TILE - 0.5) / k - 0.5, x0 = Math.floor(start(x)) - 1, y0 = Math.floor(start(y)) - 1;
  const span = Math.ceil(SIDE / k) + 4, from = await cut((tx, ty) => tile(maxzoom, tx, ty), x0, y0, span, span);
  if (!from) return null;
  const weights = (t: number, origin: number) => {
    const at = new Int32Array(SIDE), w = new Float32Array(SIDE * 4);
    for (let i = 0; i < SIDE; i++) {
      const p = start(t) + i / k - origin, c = Math.floor(p), f = p - c;
      at[i] = c - 1;
      w.set([f * (-0.5 + f * (1 - 0.5 * f)), 1 + f * f * (-2.5 + 1.5 * f), f * (0.5 + f * (2 - 1.5 * f)), f * f * (-0.5 + 0.5 * f)], i * 4);
    }
    return { at, w };
  };
  const cx = weights(x, x0), cy = weights(y, y0), out = new Float32Array(SIDE * SIDE);
  // Across first, then down, which is far less work than both at once. Gaps spread by a sample or two, and are then filled from the nearest one.
  const across = new Float32Array(SIDE * span);
  for (let r = 0; r < span; r++) for (let c = 0; c < SIDE; c++) {
    const a = r * span + cx.at[c]!, i = c * 4;
    across[r * SIDE + c] = from[a]! * cx.w[i]! + from[a + 1]! * cx.w[i + 1]! + from[a + 2]! * cx.w[i + 2]! + from[a + 3]! * cx.w[i + 3]!;
  }
  for (let r = 0; r < SIDE; r++) for (let c = 0; c < SIDE; c++) {
    const a = cy.at[r]! * SIDE + c, i = r * 4;
    let v = across[a]! * cy.w[i]! + across[a + SIDE]! * cy.w[i + 1]! + across[a + 2 * SIDE]! * cy.w[i + 2]! + across[a + 3 * SIDE]! * cy.w[i + 3]!;
    if (v !== v) {
      const nx = Math.round((start(x) + c / k) - x0), ny = Math.round((start(y) + r / k) - y0);
      v = from[ny * span + nx]!;
    }
    out[r * SIDE + c] = v;
  }
  return out;
}

export interface Paint {
  ramp: Uint8Array;
  /** The values at the first and last colour. */
  from: number;
  to: number;
  /** Light and shade, from 0 to 1, and the bearing it comes from. */
  relief: number;
  light: number;
  /** Metres that one sample covers. */
  cell: number;
  /** How many metres of height one unit counts for. */
  height: number;
}
/** Colours a patch by its values, lit from one side. */
export function paint(p: Float32Array, o: Paint): ImageData {
  const out = new ImageData(TILE, TILE), { data } = out, a = (o.light * Math.PI) / 180, lx = Math.sin(a), ly = -Math.cos(a), slope = o.height / (2 * o.cell);
  for (let y = 0, q = 0; y < TILE; y++) for (let x = 0; x < TILE; x++, q += 4) {
    const i = (y + 1) * SIDE + x + 1, v = p[i]!;
    if (v !== v) continue;
    const c = colourAt(o.ramp, v, o.from, o.to);
    let shade = 0;
    if (o.relief) {
      const w = p[i - 1]!, e = p[i + 1]!, n = p[i - SIDE]!, s = p[i + SIDE]!;
      const dx = ((e === e ? e : v) - (w === w ? w : v)) * slope, dy = ((s === s ? s : v) - (n === n ? n : v)) * slope;
      // Facing the light is brighter. Steepness levels off, so a wall isn't all black.
      shade = -(dx * lx + dy * ly) / Math.sqrt(1 + dx * dx + dy * dy) * o.relief;
    }
    for (let k = 0; k < 3; k++) {
      const b = o.ramp[c + k]!;
      data[q + k] = shade > 0 ? b + (255 - b) * shade * 0.75 : b * (1 + shade * 0.85);
    }
    data[q + 3] = 255;
  }
  return out;
}

/**
 * The chart's depths come in steps of 3 cm or more, which up close would turn a gentle slope into terraces and its contour lines into stairs.
 * This averages over the neighbours, but never moves a height by more than half its step, so nothing real is lost.
 */
export function unstep(from: Float32Array, reach = 4): Float32Array {
  const along = (src: Float32Array, next: number, line: number) => {
    const out = new Float32Array(src.length);
    for (let l = 0; l < TILE; l++) {
      let sum = 0, n = 0;
      const add = (i: number, sign: number) => {
        const v = i >= 0 && i < TILE ? src[l * line + i * next]! : NaN;
        if (v === v) sum += v * sign, n += sign;
      };
      for (let i = 0; i < reach; i++) add(i, 1);
      for (let i = 0; i < TILE; i++) {
        add(i + reach, 1);
        add(i - reach - 1, -1);
        out[l * line + i * next] = n ? sum / n : NaN;
      }
    }
    return out;
  };
  const smooth = along(along(from, 1, TILE), TILE, 1);
  return from.map((v, i) => {
    const deep = Math.abs(v), half = deep < 200 ? 1 / 64 : deep < 1000 ? 1 / 16 : 1 / 4;
    return v === v ? Math.max(v - half, Math.min(v + half, smooth[i]!)) : v;
  });
}
