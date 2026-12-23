import { heightToColour } from "../shared/depths.ts";

/** Heights stored as colours: metres = red x 256 + green + blue / 256 - 32768. Pure black means no data. */
export { decodeTerrarium, TILE } from "../shared/depths.ts";

export function encodeTerrarium(values: Float32Array): Buffer {
  const out = Buffer.alloc(values.length * 3);
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (Number.isNaN(v)) continue;
    const n = heightToColour(v);
    out[i * 3] = n >> 16;
    out[i * 3 + 1] = (n >> 8) & 255;
    out[i * 3 + 2] = n & 255;
  }
  return out;
}
