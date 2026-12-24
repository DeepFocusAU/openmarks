/** How the measurements of a survey are kept: as squares of the Web Mercator map, 512 samples across. */
export const TILE = 512;
const EMPTY = -32768;

async function pass(bytes: Uint8Array, through: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(through as ReadableWritablePair<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>)).arrayBuffer());
}
const pack = (b: Uint8Array) => pass(b, new CompressionStream("gzip"));
const unpack = (b: Uint8Array) => pass(b, new DecompressionStream("gzip"));

/**
 * Heights or other values, with NaN for gaps. Each is a whole number of steps from the lowest in the tile, written as its difference from the sample
 * before it, high bytes apart from low ones, because that compresses to about a fifth.
 * `step` is the smallest difference worth keeping, such as 0.01 for depths in metres.
 */
export async function encodeGrid(values: Float32Array, step: number): Promise<Uint8Array> {
  let low = Infinity, high = -Infinity;
  for (const v of values) if (v === v) {
    if (v < low) low = v;
    if (v > high) high = v;
  }
  const by = Math.max(step, (high - low) / 65000) || 1, n = values.length, out = new Uint8Array(16 + n * 2), head = new DataView(out.buffer);
  head.setUint32(0, 0x53475231); // "SGR1"
  head.setFloat32(4, by);
  head.setFloat64(8, low);
  let last = 0;
  for (let i = 0; i < n; i++) {
    const v = values[i]!, q = v === v ? Math.round((v - low) / by) - 32500 : EMPTY, d = (q - last) & 65535;
    out[16 + i] = d >> 8;
    out[16 + n + i] = d & 255;
    last = q;
  }
  return pack(out);
}
export async function decodeGrid(bytes: Uint8Array): Promise<Float32Array> {
  const raw = await unpack(bytes), head = new DataView(raw.buffer);
  if (head.getUint32(0) !== 0x53475231) throw new Error("That tile isn't one of OpenSurvey's.");
  const by = head.getFloat32(4), low = head.getFloat64(8), n = (raw.length - 16) / 2, out = new Float32Array(n);
  let q = 0;
  for (let i = 0; i < n; i++) {
    q = ((q + ((raw[16 + i]! << 8) | raw[16 + n + i]!)) << 16) >> 16;
    out[i] = q === EMPTY ? NaN : low + (q + 32500) * by;
  }
  return out;
}

/** What was recorded at each point besides its position. Times are milliseconds: since 1970, or since midnight when there was no date. */
export interface Column { name: string; kind: "number" | "date" | "clock" | "text" }
export interface PointTile {
  count: number;
  /** Across and down the tile, from 0 to 1. */
  x: Float64Array;
  y: Float64Array;
  /** What the points are coloured by: the depth as a height, or the value. */
  v: Float32Array;
  columns: (Float32Array | Float64Array | string[])[];
}
const FINE = 2 ** 32 - 1;
export async function encodePoints(t: PointTile): Promise<Uint8Array> {
  const parts: ArrayBufferView[] = [Uint32Array.from(t.x, (v) => v * FINE), Uint32Array.from(t.y, (v) => v * FINE), t.v];
  const words = t.columns.map((c) => {
    if (!Array.isArray(c)) {
      parts.push(c);
      return c instanceof Float64Array ? 8 : 4;
    }
    // Each different word is kept once.
    const list = [...new Set(c)], at = new Map(list.map((w, i) => [w, i]));
    parts.push(Uint32Array.from(c, (w) => at.get(w)!));
    return list;
  });
  const text = new TextEncoder().encode(JSON.stringify({ count: t.count, columns: words }));
  // Bytes that mean the same thing go together, which compresses far better.
  const split = parts.map((p) => {
    const b = new Uint8Array(p.buffer, p.byteOffset, p.byteLength), size = (p as Uint32Array).BYTES_PER_ELEMENT, n = b.length / size, out = new Uint8Array(b.length);
    for (let i = 0; i < n; i++) for (let k = 0; k < size; k++) out[k * n + i] = b[i * size + k]!;
    return out;
  });
  const all = new Uint8Array(4 + text.length + split.reduce((n, p) => n + p.length, 0));
  new DataView(all.buffer).setUint32(0, text.length);
  all.set(text, 4);
  let at = 4 + text.length;
  for (const p of split) all.set(p, at), (at += p.length);
  return pack(all);
}
export async function decodePoints(bytes: Uint8Array): Promise<PointTile> {
  const raw = await unpack(bytes), size = new DataView(raw.buffer).getUint32(0);
  const { count, columns } = JSON.parse(new TextDecoder().decode(raw.subarray(4, 4 + size))) as { count: number; columns: (4 | 8 | string[])[] };
  let at = 4 + size;
  const next = (width: number) => {
    const out = new Uint8Array(count * width);
    for (let i = 0; i < count; i++) for (let k = 0; k < width; k++) out[i * width + k] = raw[at + k * count + i]!;
    at += count * width;
    return out.buffer;
  };
  const place = () => Float64Array.from(new Uint32Array(next(4)), (v) => v / FINE);
  const x = place(), y = place(), v = new Float32Array(next(4));
  return { count, x, y, v, columns: columns.map((c) => (c === 4 ? new Float32Array(next(4)) : c === 8 ? new Float64Array(next(8)) : Array.from(new Uint32Array(next(4)), (i) => c[i]!))) };
}

export type Layer = "grid" | "points" | "picture";
export type Tile = [layer: Layer, z: number, x: number, y: number, data: Uint8Array];
/** Several tiles as one upload: a length, that much JSON saying what they are, then the tiles. */
export function bundle(tiles: Tile[]): Uint8Array {
  const list = new TextEncoder().encode(JSON.stringify(tiles.map(([l, z, x, y, d]) => [l, z, x, y, d.length])));
  const out = new Uint8Array(4 + list.length + tiles.reduce((n, t) => n + t[4].length, 0));
  new DataView(out.buffer).setUint32(0, list.length);
  out.set(list, 4);
  let at = 4 + list.length;
  for (const t of tiles) out.set(t[4], at), (at += t[4].length);
  return out;
}
