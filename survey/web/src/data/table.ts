import type { Column } from "./tiles.ts";

/** Reads points from text files, such as XYZ and CSV, whatever order their columns are in. */
export interface Table {
  /** What separates the columns, where a space means any run of spaces or tabs. */
  separator: "," | "\t" | ";" | " ";
  /** Lines before the first measurement. */
  skip: number;
  columns: Column[];
  /** The first few lines, for a person to check. */
  rows: string[][];
}
export interface Roles { x: number; y: number; z: number }
export class DataError extends Error {}

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const CLOCK = /^\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?$/;
const isDate = (s: string) => /^\d{4}-\d\d-\d\d([T ]\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)?)?$/i.test(s);
const readClock = (s: string) => s.split(":").reduce((t, p, i) => t + Number(p) * [3600_000, 60_000, 1000][i]!, 0);
/** A time without a zone is taken as UTC, so that it reads back the way it was written. */
const readDate = (s: string) => {
  const t = s.replace(" ", "T");
  return Date.parse(/T/.test(t) && !/(Z|[+-]\d\d:?\d\d)$/i.test(t) ? `${t}Z` : t);
};
const GAPS = new Set(["", "nan", "null", "na", "n/a", "*", "-", "none"]);

function split(line: string, by: Table["separator"]): string[] {
  if (by === " ") return line.trim().split(/\s+/);
  if (!line.includes('"')) return line.split(by).map((s) => s.trim());
  const out: string[] = [];
  let word = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === '"') {
      if (quoted && line[i + 1] === '"') word += line[++i];
      else quoted = !quoted;
    } else if (c === by && !quoted) {
      out.push(word.trim());
      word = "";
    } else word += c;
  }
  return [...out, word.trim()];
}
const isNote = (line: string) => /^\s*($|#|\/\/|%|!)/.test(line);

/** Works out how a file is laid out from its beginning. */
export function sniff(text: string): Table {
  // The last line may have been cut off.
  const lines = text.split(/\r\n|\r|\n/).slice(0, 200);
  if (lines.length > 1) lines.pop();
  const real = lines.filter((l) => !isNote(l));
  const measured = (cells: string[]) => cells.filter((c) => NUMBER.test(c)).length >= 2;
  const separator = ([",", "\t", ";", " "] as const).find((s) => {
    const rows = real.slice(-40).map((l) => split(l, s));
    return rows.length > 0 && rows.filter(measured).length >= rows.length / 2;
  });
  if (!separator) throw new DataError("OpenSurvey can't find rows of numbers in this file. It reads text files with one point on each line, such as XYZ or CSV.");
  const first = lines.findIndex((l) => !isNote(l) && measured(split(l, separator)));
  const rows = lines.slice(first).filter((l) => !isNote(l)).map((l) => split(l, separator)).filter(measured);
  const width = Math.max(...rows.slice(0, 50).map((r) => r.length));
  // The names are on the last line above the numbers that has enough of them, which may be written as a note.
  let names: string[] = [];
  for (let i = first - 1; i >= 0 && !names.length; i--) {
    const cells = split(lines[i]!.replace(/^\s*(#|\/\/|%|!)\s*/, ""), separator);
    if (cells.length === width && cells.some((c) => /[a-z]/i.test(c))) names = cells;
  }
  const columns = Array.from({ length: width }, (_, i): Column => {
    const cells = rows.map((r) => r[i] ?? "").filter((c) => !GAPS.has(c.toLowerCase())), all = (test: (s: string) => boolean) => cells.length > 0 && cells.every(test);
    return { name: names[i] || `Column ${i + 1}`, kind: !cells.length || all((c) => NUMBER.test(c)) ? "number" : all((c) => CLOCK.test(c)) ? "clock" : all(isDate) ? "date" : "text" };
  });
  return { separator, skip: first, columns, rows: rows.slice(0, 5) };
}

const X = /^(x|lon|lng|long|longitude|east|easting|e)\b|longitude|easting/i, Y = /^(y|lat|latitude|north|northing|n)\b|latitude|northing/i;
const Z = /^(z|depth|dep|elev|elevation|height|alt|altitude|water ?depth)\b|depth|elevation|corrected/i, FIELD = /\b(intensity|amplitude|backscatter|value)\b/i;
/** A magnetometer's height above the seabed is often in the file too, but isn't what was being measured. */
const MAGNETIC = /\b(nt|gamma|magnetic|magnetometer|residual|anomaly|total ?field|field|tmi|mag)\b/i;
/** Which columns hold the position and the measurement, as far as their names and numbers say. */
export function guessRoles(t: Table): Roles {
  const numbers = t.columns.map((c, i) => ({ i, name: c.name.replace(/[_.]/g, " "), v: Number(t.rows[0]?.[i]) })).filter((c) => t.columns[c.i]!.kind === "number");
  const named = (test: RegExp, not: number[]) => numbers.find((c) => test.test(c.name) && !not.includes(c.i))?.i;
  let x = named(X, []), y = named(Y, x === undefined ? [] : [x]);
  if (x === undefined || y === undefined) {
    [x, y] = [numbers[0]?.i, numbers[1]?.i];
    const [a, b] = [numbers[0]?.v ?? 0, numbers[1]?.v ?? 0];
    // Without names, latitude first shows in its size, and northings south of the equator are the larger of the two.
    if ((Math.abs(b) > 90 && Math.abs(b) <= 180 && Math.abs(a) <= 90) || (a > 1e6 && b > 1e5 && b < 1e6)) [x, y] = [y, x];
  }
  if (x === undefined || y === undefined) throw new DataError("This file needs at least two columns of numbers for the position.");
  const depth = named(MAGNETIC, [x, y]) ?? named(Z, [x, y]) ?? named(FIELD, [x, y]), rest = numbers.find((c) => c.i !== x && c.i !== y)?.i;
  return { x, y, z: depth ?? rest ?? -1 };
}

/** Grows as it's filled, because nobody knows how many points a file has. */
class Numbers {
  data: Float64Array | Float32Array;
  constructor(private readonly Kind: Float64ArrayConstructor | Float32ArrayConstructor) {
    this.data = new Kind(1 << 16);
  }
  set(i: number, v: number) {
    if (i >= this.data.length) {
      const next = new this.Kind(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[i] = v;
  }
}
export const MOST_POINTS = 25_000_000;
export interface Points {
  count: number;
  /** Lines that weren't points. */
  ignored: number;
  x: Float64Array;
  y: Float64Array;
  z: Float32Array;
  /** The other columns, in the order they were in the file. */
  columns: Column[];
  values: (Float64Array | Float32Array | string[])[];
}

/** Reads every point. The files are read a piece at a time, so they can be bigger than the memory there is for them. */
export async function readPoints(files: Blob[], table: Table, roles: Roles, progress: (fraction: number) => void, stopped: () => boolean = () => false): Promise<Points> {
  const { separator, columns } = table, others = columns.map((_, i) => i).filter((i) => i !== roles.x && i !== roles.y && i !== roles.z);
  const x = new Numbers(Float64Array), y = new Numbers(Float64Array), z = new Numbers(Float32Array);
  // Seven digits aren't enough for a northing or a time, but are for most other things.
  const wide = (i: number) => columns[i]!.kind !== "number" || table.rows.some((r) => Math.abs(Number(r[i])) >= 1e5);
  const kept = others.map((i) => (columns[i]!.kind === "text" ? [] as string[] : new Numbers(wide(i) ? Float64Array : Float32Array)));
  const words = new Map<string, string>();
  const total = files.reduce((n, f) => n + f.size, 0) || 1;
  let count = 0, ignored = 0, done = 0;
  const least = Math.max(roles.x, roles.y, roles.z) + 1;
  const take = (line: string) => {
    if (isNote(line)) return;
    const cells = split(line, separator);
    const px = cells.length >= least ? Number(cells[roles.x] || NaN) : NaN, py = Number(cells[roles.y] || NaN), pz = roles.z < 0 ? 0 : Number(cells[roles.z] || NaN);
    if (!(px === px && py === py && pz === pz)) return void ignored++;
    if (count >= MOST_POINTS) throw new DataError(`This has more than ${MOST_POINTS / 1e6} million points, which is too many for a browser. Load it in parts, or as a grid such as a GeoTIFF.`);
    x.set(count, px);
    y.set(count, py);
    z.set(count, pz);
    others.forEach((c, i) => {
      const s = cells[c] ?? "", to = kept[i]!;
      if (Array.isArray(to)) {
        // The same word is only held once, however many points have it.
        let w = words.get(s);
        if (w === undefined) words.set((w = s), s);
        to.push(w);
      } else {
        const kind = columns[c]!.kind;
        to.set(count, GAPS.has(s.toLowerCase()) ? NaN : kind === "clock" ? readClock(s) : kind === "date" ? readDate(s) : Number(s));
      }
    });
    count++;
  };
  for (const [n, file] of files.entries()) {
    const reader = file.stream().getReader(), decoder = new TextDecoder();
    let rest = "", line = 0;
    for (;;) {
      const { done: end, value } = await reader.read();
      const text = rest + (end ? "" : decoder.decode(value, { stream: true })), lines = text.split(/\r\n|\r|\n/);
      rest = end ? "" : lines.pop()!;
      // A return at the very end may be the first half of a line ending.
      for (const l of lines) if (line++ >= (n === 0 ? table.skip : 0)) take(l);
      if (end) break;
      done += value.length;
      progress(done / total);
      if (stopped()) {
        await reader.cancel();
        throw new DataError("Stopped.");
      }
    }
  }
  if (!count) throw new DataError("There are no points in this file with these columns.");
  return {
    count, ignored, x: x.data.subarray(0, count) as Float64Array, y: y.data.subarray(0, count) as Float64Array, z: z.data.subarray(0, count) as Float32Array,
    columns: others.map((i) => columns[i]!), values: kept.map((k) => (Array.isArray(k) ? k : k.data.subarray(0, count))),
  };
}
