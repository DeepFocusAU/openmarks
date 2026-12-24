import { fromWorld, metresAt, toWorld } from "../web/src/data/project.ts";

/**
 * A made-up patch of seabed and the logs that different sonars would write going over it, since real logs belong to the people who recorded them.
 * Places are in metres east and north of the middle.
 */
export const MIDDLE: [number, number] = [151.25, -34.05];
export const place = (e: number, n: number): [number, number] => {
  const [x, y] = toWorld(...MIDDLE), m = metresAt(y);
  return fromWorld([x + e / m, y - n / m]);
};
export const DEPTH = 20, RANGE = 60, SOUND = 1500;
/** A bright thing 4 m across and 3 m high, and a ripple that runs north east. */
export const THING = { e: 30, n: 10 };
const strength = (e: number, n: number) => (Math.hypot(e - THING.e, n - THING.n) < 2 ? 235 : 70 + 25 * Math.sin((e + n) / 3) + (Math.abs(n + 60) < 1 ? 60 : 0));
export interface Ping { e: number; n: number; course: number; ms: number; depth: number }
/** North along one line, then back south along another 40 m to the east. */
export function voyage(speed = 2, rate = 8, half = 100): Ping[] {
  const out: Ping[] = [], step = speed / rate;
  let ms = 0;
  const go = (e: number, n: number, course: number) => { out.push({ e, n, course, ms: Math.round(ms), depth: DEPTH + n / 50 }); ms += 1000 / rate; };
  for (let n = -half; n < half; n += step) go(0, n, 0);
  for (let a = 0; a < Math.PI; a += step / 20) go(20 - 20 * Math.cos(a), half + 20 * Math.sin(a), (a * 180) / Math.PI);
  for (let n = half; n > -half; n -= step) go(40, n, 180);
  return out;
}
/** What one side hears, from the nearest echo to the furthest: water, then the bottom, and nothing from behind the thing. */
export function side(p: Ping, which: -1 | 1, count: number, range = RANGE): Uint8Array {
  const out = new Uint8Array(count), a = ((p.course + 90) * Math.PI) / 180, dx = Math.sin(a) * which, dy = Math.cos(a) * which;
  let dark = 0;
  for (let i = 0; i < count; i++) {
    const s = ((i + 0.5) / count) * range;
    if (s <= p.depth) {
      out[i] = 3;
      continue;
    }
    const g = Math.sqrt(s * s - p.depth ** 2), e = p.e + dx * g, n = p.n + dy * g, v = strength(e, n);
    // Quieter further out, as real ones are.
    out[i] = g < dark && v !== 235 ? 4 : v * (1 - (0.6 * s) / range);
    if (v === 235) dark = (g * p.depth) / (p.depth - 3);
  }
  return out;
}
const START = Date.UTC(2024, 0, 5, 1, 30) / 1000;
export const BEGAN = START * 1000;
const RAD = Math.PI / 180;
const join = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) out.set(p, at), (at += p.length);
  return out;
};

/** Channel 0 has the depth and an echo straight down, and 5 has both sides. Positions are whole metres and only change once a second. */
export function sl(kind: 2 | 3, pings = voyage(), junk = 0): Uint8Array {
  const parts: Uint8Array[] = [], top = new Uint8Array(8);
  new DataView(top.buffer).setUint16(0, kind, true);
  parts.push(top);
  let at = 8, fix = pings[0]!, index = 0;
  const F = kind === 2 ? { head: 144, size: 28, channel: 32, bytes: 34, index: 36, least: 40, most: 44, clock: 60, depth: 64, speed: 100, temp: 104, e: 108, n: 112, course: 120, flags: 132, time: 140 } : { head: 168, size: 8, channel: 12, bytes: 44, index: 16, least: 20, most: 24, clock: 40, depth: 48, speed: 84, temp: 88, e: 92, n: 96, course: 104, flags: 116, time: 124 };
  for (const [k, p] of pings.entries()) {
    if (p.ms - fix.ms >= 1000) fix = p;
    const [lng, lat] = place(fix.e, fix.n), R = 6356752.3142;
    const down = new Uint8Array(400).map((_, i) => ((i / 400) * 40 > p.depth ? 180 : 5)), both = join([side(p, -1, 700).reverse(), side(p, 1, 700)]);
    for (const [channel, samples] of [[0, down], [5, both]] as const) {
      const b = new Uint8Array(F.head + samples.length), d = new DataView(b.buffer), f = (o: number, v: number) => d.setFloat32(o, v, true);
      d.setUint32(0, at, true);
      d.setUint16(F.size, b.length, true);
      d.setUint16(F.channel, channel, true);
      if (kind === 3) d.setUint32(F.bytes, samples.length, true);
      else d.setUint16(F.bytes, samples.length, true);
      d.setUint32(F.index, index++, true);
      f(F.least, channel === 5 ? -RANGE / 0.3048 : 0);
      f(F.most, (channel === 5 ? RANGE : 40) / 0.3048);
      d.setUint32(F.clock, START, true);
      f(F.depth, p.depth / 0.3048);
      f(F.speed, 3.9);
      f(F.temp, 19.5);
      d.setInt32(F.e, Math.round(lng * RAD * R), true);
      d.setInt32(F.n, Math.round(R * Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2))), true);
      f(F.course, p.course * RAD);
      d.setUint16(F.flags, 0x10 | 0x80 | 6, true);
      d.setUint32(F.time, p.ms, true);
      b.set(samples, F.head);
      parts.push(b);
      at += b.length;
    }
    // A stretch that was spoilt when it was written.
    if (junk && k === 50) parts.push(new Uint8Array(junk).fill(7)), (at += junk);
  }
  return join(parts);
}

export function humminbird(pings = voyage()): { name: string; data: Blob }[] {
  const dat = new Uint8Array(64);
  new DataView(dat.buffer).setInt32(20, START);
  const beam = 0.0194365, count = Math.floor(RANGE / beam), R = 6378388;
  const son = (which: number) => join(pings.flatMap((p, i) => {
    const [lng, lat] = place(p.e, p.n), t = Math.atan(Math.tan(lat * RAD) / 1.0067642927), samples = which === 1 ? new Uint8Array(200).fill(50) : side(p, which === 2 ? -1 : 1, count, count * beam);
    const h = new Uint8Array(67), d = new DataView(h.buffer);
    d.setUint32(0, 0xc0deab21);
    const long = (o: number, tag: number, v: number) => (h[o] = tag, d.setInt32(o + 1, v)), pair = (o: number, tag: number, a: number, b: number) => (h[o] = tag, d.setUint16(o + 1, a), d.setUint16(o + 3, b));
    long(4, 0x80, i);
    long(9, 0x81, p.ms);
    long(14, 0x82, Math.round(lng * RAD * R));
    long(19, 0x83, Math.round(R * Math.log(Math.tan(Math.PI / 4 + t / 2))));
    pair(24, 0x84, 1, Math.round(p.course * 10));
    pair(29, 0x85, 1, 20);
    long(34, 0x87, Math.round(p.depth * 10));
    h[39] = 0x50, (h[40] = which);
    h[41] = 0x51, (h[42] = 0);
    long(43, 0x92, 455);
    h[48] = 0x53, (h[49] = 1), (h[50] = 0x54), (h[51] = 0), (h[52] = 0x56), (h[53] = 0);
    h[54] = 0x57, (h[55] = 0);
    long(56, 0x95, 0);
    long(61, 0xa0, samples.length);
    h[66] = 0x21;
    return [h, samples];
  }));
  return [{ name: "Rec00012.DAT", data: new Blob([dat]) }, ...[1, 2, 3].map((n) => ({ name: `B00${n}.SON`, data: new Blob([son(n) as BlobPart]) }))];
}

/** A towed sonar 12 m under the water with a compass, and 16 bit echoes. `flip` writes the port side from the inside out, as some makers do. */
export function xtf(o: { flip?: boolean; altitude?: boolean } = {}, pings = voyage()): Uint8Array {
  const top = new Uint8Array(1024), t = new DataView(top.buffer), count = 1000, parts = [top];
  top[0] = 123;
  t.setUint16(164, 3, true);
  t.setUint16(166, 2, true);
  for (const c of [0, 1]) (top[256 + c * 128] = c + 1), t.setUint16(256 + c * 128 + 2, 1, true), t.setUint16(256 + c * 128 + 6, 2, true), (top[256 + c * 128 + 74] = 3);
  for (const p of pings) {
    const [lng, lat] = place(p.e, p.n), b = new Uint8Array(256 + 2 * (64 + count * 2)), d = new DataView(b.buffer), when = new Date(START * 1000 + p.ms);
    d.setUint16(0, 0xface, true);
    d.setUint16(4, 2, true);
    d.setUint32(10, b.length, true);
    d.setUint16(14, when.getUTCFullYear(), true);
    b.set([when.getUTCMonth() + 1, when.getUTCDate(), when.getUTCHours(), when.getUTCMinutes(), when.getUTCSeconds(), Math.floor(when.getUTCMilliseconds() / 10)], 16);
    d.setFloat64(160, lat, true);
    d.setFloat64(168, lng, true);
    d.setFloat32(192, 12, true);
    if (o.altitude !== false) d.setFloat32(196, p.depth, true);
    d.setFloat32(212, p.course || 360, true);
    for (const c of [0, 1]) {
      const at = 256 + c * (64 + count * 2), v = side(p, c ? 1 : -1, count);
      if (!c && !o.flip) v.reverse();
      d.setUint16(at, c, true);
      d.setFloat32(at + 4, RANGE, true);
      d.setUint32(at + 42, count, true);
      v.forEach((x, i) => d.setUint16(at + 64 + i * 2, x * 40, true));
    }
    parts.push(b);
  }
  return join(parts);
}

export function jsf(pings = voyage()): Uint8Array {
  const count = 1000;
  return join(pings.flatMap((p, ping) => [0, 1].map((c) => {
    const b = new Uint8Array(16 + 240 + count * 2), d = new DataView(b.buffer), at = 16, [lng, lat] = place(p.e, p.n), v = side(p, c ? 1 : -1, count);
    d.setUint16(0, 0x1601, true);
    d.setUint16(4, 80, true);
    b[7] = 20, (b[8] = c);
    d.setInt32(12, 240 + count * 2, true);
    d.setInt32(at, START + Math.floor(p.ms / 1000), true);
    d.setUint32(at + 8, ping, true);
    d.setUint16(at + 30, 0b1111, true);
    d.setInt32(at + 80, Math.round(lng * 600_000), true);
    d.setInt32(at + 84, Math.round(lat * 600_000), true);
    d.setInt16(at + 88, 2, true);
    d.setUint16(at + 114, count, true);
    d.setUint32(at + 116, Math.round((2 * RANGE * 1e9) / SOUND / count), true);
    d.setInt32(at + 136, 12_000, true);
    d.setInt32(at + 144, Math.round(p.depth * 1000), true);
    d.setFloat32(at + 148, SOUND, true);
    d.setUint16(at + 172, Math.round(p.course * 100), true);
    d.setUint32(at + 200, p.ms % 86_400_000, true);
    v.forEach((x, i) => d.setUint16(at + 240 + i * 2, x * 30, true));
    return b;
  })));
}

export function nmea(pings = voyage(2, 1)): string {
  const two = (n: number) => String(n).padStart(2, "0"), dm = (v: number, w: number) => { const a = Math.abs(v), d = Math.floor(a); return `${String(d).padStart(w, "0")}${((a - d) * 60).toFixed(5).padStart(8, "0")}`; };
  return pings.map((p) => {
    const t = new Date(START * 1000 + p.ms), [lng, lat] = place(p.e, p.n), clock = `${two(t.getUTCHours())}${two(t.getUTCMinutes())}${two(t.getUTCSeconds())}.00`;
    return `$GPRMC,${clock},A,${dm(lat, 2)},S,${dm(lng, 3)},E,3.9,${p.course.toFixed(1)},050124,,*00\r\n$SDDPT,${p.depth.toFixed(2)},0.5*00\r\n`;
  }).join("");
}
