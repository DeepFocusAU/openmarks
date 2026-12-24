/** Writes points in the format the map reads: Mapbox Vector Tiles. */
export interface Dot { id: number; x: number; y: number; props: Record<string, string | number> }

class Writer {
  private b = new Uint8Array(1 << 16);
  n = 0;
  private room(k: number) {
    if (this.n + k <= this.b.length) return;
    const b = new Uint8Array(Math.max(this.b.length * 2, this.n + k));
    b.set(this.b);
    this.b = b;
  }
  int(v: number) {
    this.room(10);
    while (v > 127) {
      this.b[this.n++] = (v % 128) | 128;
      v = Math.floor(v / 128);
    }
    this.b[this.n++] = v;
  }
  bytes(tag: number, d: Uint8Array) {
    this.int(tag * 8 + 2);
    this.int(d.length);
    this.room(d.length);
    this.b.set(d, this.n);
    this.n += d.length;
  }
  field(tag: number, v: number) {
    this.int(tag * 8);
    this.int(v);
  }
  double(tag: number, v: number) {
    this.int(tag * 8 + 1);
    this.room(8);
    new DataView(this.b.buffer).setFloat64(this.n, v, true);
    this.n += 8;
  }
  done = () => this.b.slice(0, this.n);
}
const EXTENT = 4096, text = new TextEncoder(), zig = (v: number) => (v < 0 ? -v * 2 - 1 : v * 2);
export function pointTile(name: string, dots: Dot[]): Uint8Array {
  const layer = new Writer(), keys = new Map<string, number>(), values = new Map<string | number, number>();
  const at = <T>(m: Map<T, number>, k: T) => m.get(k) ?? (m.set(k, m.size), m.size - 1);
  layer.bytes(1, text.encode(name));
  for (const d of dots) {
    const f = new Writer(), tags = new Writer(), shape = new Writer();
    for (const [k, v] of Object.entries(d.props)) tags.int(at(keys, k)), tags.int(at(values, v));
    shape.int(9);
    shape.int(zig(Math.round(d.x * EXTENT)));
    shape.int(zig(Math.round(d.y * EXTENT)));
    f.field(1, d.id);
    f.bytes(2, tags.done());
    f.field(3, 1);
    f.bytes(4, shape.done());
    layer.bytes(2, f.done());
  }
  for (const k of keys.keys()) layer.bytes(3, text.encode(k));
  for (const v of values.keys()) {
    const w = new Writer();
    if (typeof v === "string") w.bytes(1, text.encode(v));
    else w.double(3, v);
    layer.bytes(4, w.done());
  }
  layer.field(5, EXTENT);
  layer.field(15, 2);
  const out = new Writer();
  out.bytes(3, layer.done());
  return out.done();
}
