import { DataError } from "./table.ts";

/**
 * Reads what fish finders and side scan sonars record: Lowrance SL2 and SL3, Humminbird SON, Triton XTF and EdgeTech JSF, and NMEA sentences from a plotter.
 * None of the makers of fish finders publish their formats. What's known of them comes from the sllib, PINGverter and pyxtf projects.
 */
export interface Nav {
  /** Longitude and latitude, or metres when the log uses a grid. */
  x: number[];
  y: number[];
  /** Milliseconds since 1970, or since the log began when it has no date. NaN when unknown. */
  t: number[];
  /** Metres from the sonar to the seabed, and NaN when it isn't known. */
  high: number[];
  /** Metres from the surface to the sonar. */
  under: number[];
  /** Where the sonar points, in degrees from north. NaN when there's no compass. */
  heading: number[];
  /** Knots. */
  speed: number[];
  temperature: number[];
  /** How strongly the seabed answered, from 0 to 255. */
  echo: number[];
  /** Which of the log's sounders this came from. */
  channel: number[];
}
/** The echoes on one side from one ping. Each array has one entry for each. */
export interface Beams {
  nav: number[];
  /** -1 for port and 1 for starboard. */
  side: number[];
  file: number[];
  at: number[];
  count: number[];
  /** Metres from the sonar to the last echo. */
  range: number[];
  /** Whether the furthest echo is written first. */
  outside: boolean[];
  /** Whether distances are already along the seabed. */
  flat: boolean[];
  /** Low and high frequency are recorded together by some sonars, and only one can be drawn. */
  band: number[];
}
export type Sample = "u8" | "u16" | "u32" | "f32" | "i16pair";
export interface Log { system: string; degrees: boolean; dated: boolean; nav: Nav; beams: Beams; sample: Sample; files: Blob[] }

const nav = (): Nav => ({ x: [], y: [], t: [], high: [], under: [], heading: [], speed: [], temperature: [], echo: [], channel: [] });
const beams = (): Beams => ({ nav: [], side: [], file: [], at: [], count: [], range: [], outside: [], flat: [], band: [] });
const DEG = 180 / Math.PI, FEET = 0.3048;

/** Reads a file from start to end, a few megabytes at a time. */
class Tape {
  private view = new DataView(new ArrayBuffer(0));
  private from = 0;
  constructor(readonly blob: Blob) {}
  /** A look at so many bytes from here, or null past the end. */
  async at(offset: number, length: number): Promise<DataView | null> {
    if (offset + length > this.blob.size) return null;
    if (offset < this.from || offset + length > this.from + this.view.byteLength) {
      this.from = offset;
      this.view = new DataView(await this.blob.slice(offset, offset + Math.max(length, 4 << 20)).arrayBuffer());
    }
    return new DataView(this.view.buffer, offset - this.from, length);
  }
}
type Watch = { progress?: (fraction: number) => void; stopped?: () => boolean; /** Stop after so many pings, for a first look. */ limit?: number };
type Add = (n: Partial<Record<keyof Nav, number>> & { x: number; y: number }) => number;
const adder = (n: Nav): Add => (p) => {
  for (const k of Object.keys(n) as (keyof Nav)[]) n[k].push(p[k] ?? (k === "under" || k === "channel" ? 0 : NaN));
  return n.x.length - 1;
};
function beam(b: Beams, nav: number, side: -1 | 1, file: number, at: number, count: number, range: number, outside = false, flat = false, band = 0) {
  if (!(count > 8 && range > 0.5 && range < 2000)) return;
  b.nav.push(nav), b.side.push(side), b.file.push(file), b.at.push(at), b.count.push(count), b.range.push(range), b.outside.push(outside), b.flat.push(flat), b.band.push(band);
}
/** Keeps track of how far along a set of files is, now and then. */
const ticker = (files: Blob[], w: Watch) => {
  const total = files.reduce((n, f) => n + f.size, 0) || 1;
  let n = 0;
  return (file: number, at: number) => {
    if (++n % 2000) return;
    if (w.stopped?.()) throw new DataError("Stopped.");
    w.progress?.((files.slice(0, file).reduce((a, f) => a + f.size, 0) + at) / total);
  };
};
const enough = (n: Nav, w: Watch) => w.limit !== undefined && n.x.length >= w.limit;

// Lowrance works in metres on a sphere as big as the Earth is through the poles.
const LOWRANCE = 6356752.3142;
/** Where each value is in a frame of an SL2 and an SL3 file. */
const FRAMES = {
  2: { head: 144, size: 28, channel: 32, bytes: 34, least: 40, most: 44, clock: 60, depth: 64, speed: 100, temperature: 104, x: 108, y: 112, course: 120, flags: 132, time: 140 },
  3: { head: 168, size: 8, channel: 12, bytes: 44, least: 20, most: 24, clock: 40, depth: 48, speed: 84, temperature: 88, x: 92, y: 96, course: 104, flags: 116, time: 124 },
} as const;
async function lowrance(files: Blob[], w: Watch): Promise<Log> {
  const n = nav(), b = beams(), add = adder(n), tick = ticker(files, w);
  let dated = true;
  for (const [f, blob] of files.entries()) {
    const tape = new Tape(blob), top = await tape.at(0, 8), kind = top?.getUint16(0, true), F = kind === 2 || kind === 3 ? FRAMES[kind] : null;
    if (!F) throw new DataError(kind === 1 ? "This is an older Lowrance SLG log, which OpenSurvey can't read. Set the sounder to record SL2 or SL3, or export it to CSV." : "This isn't a Lowrance log that OpenSurvey can read.");
    let at = 8, start = 0, lost = 0;
    for (;;) {
      const d = await tape.at(at, F.head);
      if (!d || enough(n, w)) break;
      const size = d.getUint16(F.size, true), channel = d.getUint16(F.channel, true);
      if (d.getUint32(0, true) !== at || size < F.head) {
        // Part of the file is damaged, so look for the next frame.
        if (++lost > 5_000_000) break;
        at++;
        continue;
      }
      tick(f, at);
      const get = (o: number) => d.getFloat32(o, true), flags = d.getUint16(F.flags, true), bytes = Math.min(kind === 3 ? d.getUint32(F.bytes, true) : d.getUint16(F.bytes, true), size - F.head);
      if (start === 0) {
        start = d.getUint32(F.clock, true);
        if (start < 1e9 || start > 4e9) (start = 1), (dated = false);
      }
      const ex = d.getInt32(F.x, true), ey = d.getInt32(F.y, true), depth = get(F.depth) * FEET, least = get(F.least) * FEET, most = get(F.most) * FEET, down = channel < 3;
      if ((flags & 0x10 || ex) && channel <= 5) {
        const samples = down && depth > 0 && most > least && bytes ? await tape.at(at + F.head, bytes) : null;
        const i = add({
          x: (ex / LOWRANCE) * DEG, y: (2 * Math.atan(Math.exp(ey / LOWRANCE)) - Math.PI / 2) * DEG, t: (dated ? start * 1000 : 0) + d.getUint32(F.time, true), high: depth > 0 && depth < 12000 ? depth : NaN,
          // Its compass is often missing or not set up, but the way it's moving is always there.
          speed: flags & 2 ? get(F.speed) : NaN, temperature: flags & 4 ? get(F.temperature) : NaN, channel,
          ...(samples && { echo: strength(samples, (depth - least) / (most - least)) }),
        });
        const range = Math.max(Math.abs(least), Math.abs(most));
        if (channel === 3) beam(b, i, -1, f, at + F.head, bytes, range, true);
        else if (channel === 4) beam(b, i, 1, f, at + F.head, bytes, range);
        else if (channel === 5) {
          const half = bytes >> 1;
          beam(b, i, -1, f, at + F.head, half, range, true);
          beam(b, i, 1, f, at + F.head + half, half, range);
        }
      }
      at += size;
    }
  }
  return { system: "Lowrance", degrees: true, dated, nav: n, beams: b, sample: "u8", files };
}
/** The average echo from just under the seabed. */
function strength(d: DataView, down: number): number {
  const from = Math.round(down * d.byteLength), to = Math.min(d.byteLength, from + Math.max(6, Math.round(d.byteLength * 0.03)));
  let sum = 0;
  for (let i = Math.max(0, from); i < to; i++) sum += d.getUint8(i);
  return to - from > 3 ? sum / (to - from) : NaN;
}

/** Humminbird writes a folder for each recording, with a file for each sounder and a .DAT beside it. */
async function humminbird(files: { name: string; data: Blob }[], w: Watch): Promise<Log> {
  const n = nav(), b = beams(), add = adder(n), sons = files.filter((f) => /\.son$/i.test(f.name)), blobs = sons.map((f) => f.data), tick = ticker(blobs, w);
  if (!sons.length) throw new DataError("Choose the recording's .SON files too. They're in the folder with the same name as the .DAT file.");
  const clocks = new Map<string, number>();
  for (const f of files) if (/\.dat$/i.test(f.name) && f.data.size >= 24) clocks.set(f.name.replace(/\.dat$/i, "").toLowerCase(), new DataView(await f.data.slice(20, 24).arrayBuffer()).getInt32(0));
  // Its .DAT file says when a recording began, and has the same name as the folder.
  const began = (name: string) => clocks.get(/^(.*) \S+$/.exec(name)?.[1]?.toLowerCase() ?? "") ?? (clocks.size === 1 ? [...clocks.values()][0]! : 0), dated = sons.every((f) => began(f.name) > 1e9);
  for (const [f, { name, data }] of sons.entries()) {
    const clock = dated ? began(name) : 0, tape = new Tape(data), first = n.x.length;
    let at = 0;
    for (;;) {
      const start = await tape.at(at, 67);
      if (!start || (w.limit !== undefined && n.x.length - first >= w.limit)) break;
      if (start.getUint32(0) !== 0xc0deab21) {
        at++;
        continue;
      }
      tick(f, at);
      const d = (await tape.at(at, Math.min(200, data.size - at)))!, v = tags(d);
      if (!v) {
        at += 4;
        continue;
      }
      const { head: size, count } = v, ex = v[130] ?? 0, ey = v[131] ?? 0, which = v[80] ?? Number(/B00(\d)/i.exec(name)?.[1] ?? 0), depth = (v[135] ?? 0) / 10;
      if (ex || ey) {
        const i = add({
          x: (ex / 6378388) * DEG, y: Math.atan(Math.tan(2 * Math.atan(Math.exp(ey / 6378388)) - Math.PI / 2) * 1.0067642927) * DEG, t: clock * 1000 + (v[129] ?? NaN),
          high: depth > 0 ? depth : NaN, heading: v[132] === undefined ? NaN : (v[132] & 65535) / 10, speed: v[133] === undefined ? NaN : ((v[133] & 65535) / 10) * 1.94384, channel: which,
        });
        // One echo covers a fixed distance, which follows from the size of the transducer.
        if (which === 2 || which === 3) beam(b, i, which === 2 ? -1 : 1, f, at + size, count, count * HUMMINBIRD);
      }
      at += size + count;
    }
  }
  return { system: "Humminbird", degrees: true, dated, nav: n, beams: b, sample: "u8", files: blobs };
}
const HUMMINBIRD = (2 / Math.PI) * Math.asin(1500 / (0.108 * 455_000));
/** A ping's header is a list of values, each after a byte that says what it is. Newer models have more of them. */
function tags(d: DataView): (Record<number, number> & { head: number; count: number }) | null {
  const out: Record<number, number> = {};
  for (let at = 4; at + 5 < d.byteLength; ) {
    const tag = d.getUint8(at);
    if (tag === 160) return d.getUint8(at + 5) === 33 ? Object.assign(out, { head: at + 6, count: d.getUint32(at + 1) }) : null;
    const wide = tag >= 128;
    if (!wide && !(tag >= 80 && tag <= 87)) return null;
    out[tag] = wide ? d.getInt32(at + 1) : d.getUint8(at + 1);
    at += wide ? 5 : 2;
  }
  return null;
}

async function xtf(files: Blob[], w: Watch): Promise<Log> {
  const n = nav(), b = beams(), add = adder(n), tick = ticker(files, w);
  let degrees = true, sample: Sample | null = null;
  for (const [f, blob] of files.entries()) {
    const tape = new Tape(blob), top = await tape.at(0, 1024);
    if (!top || top.getUint8(0) !== 123) throw new DataError("This isn't an XTF file that OpenSurvey can read.");
    const units = top.getUint16(164, true), channels = Array.from({ length: 6 }, (_, i) => { const o = 256 + i * 128; return { type: top.getUint8(o), flat: top.getUint16(o + 2, true) === 2, bytes: top.getUint16(o + 6, true), format: top.getUint8(o + 74) }; });
    const all = [166, 168, 172].reduce((a, o) => a + top.getUint16(o, true), 0) + top.getUint8(170) + top.getUint8(171) + top.getUint8(174);
    let at = 1024 * Math.max(1, Math.ceil((256 + 128 * all) / 1024));
    for (;;) {
      const d = await tape.at(at, 14);
      if (!d || enough(n, w)) break;
      const size = d.getUint32(10, true);
      if (d.getUint16(0, true) !== 0xface || size < 14) {
        at++;
        continue;
      }
      tick(f, at);
      const h = d.getUint8(2) === 0 && size >= 320 ? await tape.at(at, Math.min(size, blob.size - at)) : null;
      if (h) {
        const get = (o: number) => h.getFloat32(o, true), far = (o: number) => h.getFloat64(o, true), towed = !!(far(160) || far(168)), y = far(towed ? 160 : 128), x = far(towed ? 168 : 136);
        if ((x || y) && Number.isFinite(x + y)) {
          degrees &&= units === 3 || (Math.abs(x) <= 180 && Math.abs(y) <= 90);
          const year = h.getUint16(14, true), t = year > 1970 ? Date.UTC(year, h.getUint8(16) - 1, h.getUint8(17), h.getUint8(18), h.getUint8(19), h.getUint8(20), h.getUint8(21) * 10) : NaN, compass = get(212) || get(124);
          const i = add({ x, y, t, high: get(196) > 0 ? get(196) : NaN, under: get(192) > 0 ? get(192) : 0, heading: compass > 0 && compass <= 360 ? compass : NaN, speed: get(152) || get(120) || NaN, temperature: get(64) || NaN });
          let o = 256;
          for (let k = h.getUint16(4, true); k > 0 && o + 64 <= h.byteLength; k--) {
            const number = h.getUint16(o, true), c = channels[number] ?? channels[0]!, count = h.getUint32(o + 42, true), is: Sample = c.format === 5 ? "f32" : c.bytes === 1 ? "u8" : c.bytes === 4 ? "u32" : "u16";
            const seconds = get(o + 16), range = get(o + 4) || (seconds > 0 ? seconds * 750 : 0);
            if (o + 64 + count * c.bytes > h.byteLength) break;
            if (c.type === 1 || c.type === 2) {
              sample ??= is;
              if (sample === is) beam(b, i, c.type === 1 ? -1 : 1, f, at + o + 64, count, range, c.type === 1, c.flat, number >> 1);
            }
            o += 64 + count * c.bytes;
          }
        }
      }
      at += size;
    }
  }
  return { system: "XTF", degrees, dated: true, nav: n, beams: b, sample: sample ?? "u8", files };
}

async function jsf(files: Blob[], w: Watch): Promise<Log> {
  const n = nav(), b = beams(), add = adder(n), tick = ticker(files, w);
  let degrees = true, sample: Sample | null = null;
  for (const [f, blob] of files.entries()) {
    const tape = new Tape(blob);
    let at = 0;
    for (;;) {
      const d = await tape.at(at, 16);
      if (!d || enough(n, w)) break;
      const size = d.getInt32(12, true);
      if (d.getUint16(0, true) !== 0x1601 || size < 0) {
        at++;
        continue;
      }
      tick(f, at);
      const channel = d.getUint8(8), band = d.getUint8(7), h = d.getUint16(4, true) === 80 && band >= 20 && channel < 2 && size > 240 ? await tape.at(at + 16, 240) : null;
      if (h) {
        const units = h.getInt16(88, true), valid = h.getUint16(30, true), format = h.getInt16(34, true), pair = format === 1 || format === 9;
        const scale = units === 2 ? 600_000 : units === 1 ? 1000 : units === 4 ? 100 : 10, count = h.getUint16(114, true) + (((h.getUint16(16, true) >> 8) & 15) << 16), sound = h.getFloat32(148, true), ms = h.getUint32(200, true);
        const x = h.getInt32(80, true) / scale, y = h.getInt32(84, true) / scale, high = h.getInt32(144, true) / 1000, under = h.getInt32(136, true) / 1000, heading = h.getUint16(172, true) / 100;
        if (x || y) {
          if (units !== 2) degrees = false;
          const i = add({ x, y, t: h.getInt32(0, true) * 1000 + (ms % 1000), high: high > 0 ? high : NaN, under: under > 0 ? under : 0, heading: valid & 8 || heading ? heading : NaN, speed: h.getInt16(194, true) / 10, channel });
          const is: Sample = pair ? "i16pair" : "u16";
          sample ??= is;
          if (sample === is) beam(b, i, channel ? 1 : -1, f, at + 256, Math.min(count, (size - 240) / (pair ? 4 : 2)), (count * h.getUint32(116, true) * (sound > 1300 && sound < 1700 ? sound : 1500)) / 2e9, false, false, band);
        }
      }
      at += 16 + size;
    }
  }
  return { system: "EdgeTech", degrees, dated: true, nav: n, beams: b, sample: sample ?? "u16", files };
}

/** Sentences that plotters and sounders send each other. A depth belongs to the position before it. */
async function nmea(files: Blob[], w: Watch): Promise<Log> {
  const n = nav(), add = adder(n);
  let day = NaN, ms = NaN, temperature = NaN, speed = NaN, heading = NaN, at: { x: number; y: number } | null = null;
  const place = (lat: string, ns: string, lng: string, ew: string) => {
    const one = (v: string) => { const p = v.indexOf(".") < 0 ? v.length : v.indexOf("."); return Number(v.slice(0, p - 2)) + Number(v.slice(p - 2)) / 60; };
    return lat && lng ? { x: one(lng) * (ew === "W" ? -1 : 1), y: one(lat) * (ns === "S" ? -1 : 1) } : null;
  };
  const clock = (v: string) => (/^\d{6}/.test(v) ? (Number(v.slice(0, 2)) * 3600 + Number(v.slice(2, 4)) * 60 + Number(v.slice(4))) * 1000 : NaN);
  for (const blob of files) for (const line of (await blob.slice(0, w.limit ? w.limit * 200 : blob.size).text()).split(/\r?\n/)) {
    const m = /[$!]([A-Z]{2}[A-Z]{3},[^*]*)/.exec(line);
    if (!m) continue;
    const p = m[1]!.split(","), kind = p[0]!.slice(2);
    if (kind === "RMC" && p[2] === "A") {
      const date = p[9] ?? "";
      if (date.length === 6) day = Date.UTC(2000 + Number(date.slice(4)), Number(date.slice(2, 4)) - 1, Number(date.slice(0, 2)));
      [ms, at, speed, heading] = [clock(p[1]!), place(p[3]!, p[4]!, p[5]!, p[6]!), Number(p[7] || NaN), Number(p[8] || NaN)];
    } else if (kind === "GGA" && p[6] !== "0") [ms, at] = [clock(p[1]!), place(p[2]!, p[3]!, p[4]!, p[5]!) ?? at];
    else if (kind === "GLL" && p[6] !== "V") [ms, at] = [clock(p[5] ?? ""), place(p[1]!, p[2]!, p[3]!, p[4]!) ?? at];
    else if (kind === "MTW") temperature = Number(p[1] || NaN);
    else if (kind === "DBT" || kind === "DPT") {
      const deep = Number((kind === "DBT" ? p[3] : p[1]) || NaN), offset = kind === "DPT" ? Number(p[2] || 0) : 0;
      if (at && deep > 0) add({ ...at, t: Number.isNaN(day) ? ms : day + ms, high: deep, under: Math.max(0, offset), speed, temperature, heading });
    }
  }
  if (!n.x.length) throw new DataError("There are no depths with a position in this file. It needs a position (RMC, GGA or GLL) and a depth (DBT or DPT).");
  return { system: "NMEA", degrees: true, dated: !Number.isNaN(day), nav: n, beams: beams(), sample: "u8", files };
}

export type System = "lowrance" | "humminbird" | "xtf" | "jsf" | "nmea";
/** Which kind of log a file is, from its first bytes. */
export function systemOf(name: string, start: Uint8Array): System | null {
  const d = new DataView(start.buffer, start.byteOffset, start.byteLength);
  if (start.length < 16) return null;
  if (d.getUint32(0) === 0xc0deab21) return "humminbird";
  if (/\.sl[g23]$/i.test(name) && d.getUint16(0, true) <= 3) return "lowrance";
  if (start[0] === 123 && /\.xtf$/i.test(name)) return "xtf";
  if (d.getUint16(0, true) === 0x1601) return "jsf";
  return !start.includes(0) && /^[^\n]*[$!][A-Z]{2}(RMC|GGA|GLL|DBT|DPT|VTG|GSA|GSV|HDG|MTW|ZDA|DBS|HDT|VHW),/m.test(new TextDecoder().decode(start)) ? "nmea" : null;
}
/** `files` are the logs, and for a Humminbird also the .DAT beside them. */
export async function readLog(system: System, files: { name: string; data: Blob }[], w: Watch = {}): Promise<Log> {
  const blobs = files.map((f) => f.data), log = await (system === "humminbird" ? humminbird(files, w) : system === "lowrance" ? lowrance(blobs, w) : system === "xtf" ? xtf(blobs, w) : system === "jsf" ? jsf(blobs, w) : nmea(blobs, w));
  if (!log.nav.x.length) throw new DataError("There are no positions in this log. The sonar may not have had a GPS fix.");
  return log;
}
