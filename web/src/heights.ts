import { decodeTerrarium, heightToColour, TILE } from "../../shared/depths.ts";

/** Reading and writing depth tiles in a worker. The iPhone app and OpenSurvey both use this. */
export class Lru<V> {
  private map = new Map<string, V>();
  private max: number;
  constructor(max: number) { this.max = max; }
  get(k: string) {
    const v = this.map.get(k);
    if (v !== undefined) {
      this.map.delete(k);
      this.map.set(k, v);
    }
    return v;
  }
  set(k: string, v: V) {
    this.map.set(k, v);
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
  }
  delete(k: string) { this.map.delete(k); }
  clear() { this.map.clear(); }
}

/** Some privacy settings make a browser alter the pixels it reads back, which here would be wrong depths. */
let altered: boolean | undefined;
function canvasAlters() {
  if (altered !== undefined) return altered;
  const g = new OffscreenCanvas(8, 8).getContext("2d", { willReadFrequently: true })!;
  for (let i = 0; i < 64; i++) {
    g.fillStyle = `rgb(${i * 4},${i * 4 + 1},${i * 4 + 2})`;
    g.fillRect(i % 8, i >> 3, 1, 1);
  }
  const { data } = g.getImageData(0, 0, 8, 8);
  return (altered = Array.from({ length: 64 }, (_, i) => i).some((i) => [0, 1, 2].some((c) => data[i * 4 + c] !== i * 4 + c)));
}
export async function decode(webp: ArrayBuffer): Promise<Float32Array> {
  const bitmap = await createImageBitmap(new Blob([webp]), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  try {
    if (bitmap.width !== TILE || bitmap.height !== TILE) throw new Error("A chart tile has the wrong size.");
    if (!canvasAlters()) {
      const g = new OffscreenCanvas(TILE, TILE).getContext("2d", { willReadFrequently: true })!;
      g.drawImage(bitmap, 0, 0);
      return decodeTerrarium(g.getImageData(0, 0, TILE, TILE).data, 4);
    }
    const frame = new VideoFrame(bitmap, { timestamp: 0 });
    try {
      if (!/^(RGB|BGR)[AX]$/.test(frame.format ?? "")) throw new Error("This phone's privacy settings stop depths from being read.");
      const out = new Uint8Array(frame.allocationSize()), [plane] = await frame.copyTo(out), swap = frame.format!.startsWith("BGR");
      const rgb = new Uint8Array(TILE * TILE * 3);
      for (let i = 0; i < TILE * TILE; i++) {
        const p = plane!.offset + Math.floor(i / TILE) * plane!.stride + (i % TILE) * 4;
        rgb[i * 3] = out[p + (swap ? 2 : 0)]!;
        rgb[i * 3 + 1] = out[p + 1]!;
        rgb[i * 3 + 2] = out[p + (swap ? 0 : 2)]!;
      }
      return decodeTerrarium(rgb, 3);
    } finally {
      frame.close();
    }
  } finally {
    bitmap.close();
  }
}

/** Heights as a picture the map can read. Unknown cells become sea level, which the chart draws as see-through. */
export function picture(heights: Float32Array): ImageData {
  const out = new ImageData(TILE, TILE), { data } = out;
  for (let i = 0, p = 0; i < heights.length; i++, p += 4) {
    const v = heights[i]!, n = heightToColour(Number.isNaN(v) ? 0 : v);
    data[p] = n >> 16;
    data[p + 1] = (n >> 8) & 255;
    data[p + 2] = n & 255;
    data[p + 3] = 255;
  }
  return out;
}
