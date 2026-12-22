/** Heights stored as colours: metres = red x 256 + green + blue / 256 - 32768. Pure black means no data. */
export const TILE = 512;

/** Finer steps than the surveys can measure would only make the tiles bigger. */
const stepFor = (depth: number) => (depth < 200 ? 1 / 32 : depth < 1000 ? 1 / 8 : 1 / 2);

export function encodeTerrarium(values: Float32Array): Buffer {
  const out = Buffer.alloc(values.length * 3);
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (Number.isNaN(v)) continue;
    const step = stepFor(Math.abs(v));
    const n = Math.max(1, Math.min(0xffffff, Math.round((Math.round(v / step) * step + 32768) * 256)));
    out[i * 3] = n >> 16;
    out[i * 3 + 1] = (n >> 8) & 255;
    out[i * 3 + 2] = n & 255;
  }
  return out;
}

export function decodeTerrarium(rgb: Uint8Array, channels: number): Float32Array {
  const out = new Float32Array(rgb.length / channels);
  for (let i = 0, p = 0; i < out.length; i++, p += channels) {
    const n = (rgb[p]! << 16) | (rgb[p + 1]! << 8) | rgb[p + 2]!;
    out[i] = n === 0 ? NaN : n / 256 - 32768;
  }
  return out;
}
