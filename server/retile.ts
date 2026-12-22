import Database from "better-sqlite3";
import type { GeoTIFFImage } from "geotiff";
import { deflateRawSync, inflateRawSync } from "node:zlib";

const SIDE = 512;
type Values = Float32Array | Float64Array | Int8Array | Uint8Array | Int16Array | Uint16Array | Int32Array | Uint32Array;
type Ctor = { new (n: number): Values; new (b: ArrayBuffer): Values };
const TYPES: Record<string, Ctor> = { Float32Array, Float64Array, Int8Array, Uint8Array, Int16Array, Uint16Array, Int32Array, Uint32Array } as never;

/** Files stored in full-width rows can only be read a whole row at a time, which is hopeless for square areas of a wide survey. */
export const needsRetiling = (image: GeoTIFFImage) => !image.isTiled && image.getWidth() > 4 * SIDE;

/** Copies such a file into square blocks in one pass from top to bottom, leaving out blocks of a single repeated value. */
export async function retile(image: GeoTIFFImage, path: string, onProgress?: (fraction: number) => void) {
  const width = image.getWidth(), height = image.getHeight(), bands = image.getSamplesPerPixel();
  const across = Math.ceil(width / SIDE);
  const db = new Database(path);
  try {
    db.pragma("journal_mode = OFF");
    db.pragma("synchronous = OFF");
    db.exec("CREATE TABLE blocks (band INTEGER, x INTEGER, y INTEGER, fill REAL, data BLOB, PRIMARY KEY (band, x, y)) WITHOUT ROWID; CREATE TABLE info (type TEXT)");
    const insert = db.prepare("INSERT INTO blocks VALUES (?, ?, ?, ?, ?)");
    let named = false;
    for (let y = 0; y * SIDE < height; y++) {
      const top = y * SIDE, rows = Math.min(SIDE, height - top);
      const data = (await image.readRasters({ window: [0, top, width, top + rows] })) as unknown as Values[];
      if (!named) db.prepare("INSERT INTO info VALUES (?)").run(data[0]!.constructor.name);
      named = true;
      const Type = data[0]!.constructor as unknown as Ctor;
      db.transaction(() => {
        for (let b = 0; b < bands; b++) for (let x = 0; x < across; x++) {
          const left = x * SIDE, cols = Math.min(SIDE, width - left), block = new Type(SIDE * SIDE);
          const first = data[b]![left]!;
          let same = true;
          for (let r = 0; r < rows; r++) {
            const row = data[b]!.subarray(r * width + left, r * width + left + cols);
            block.set(row as never, r * SIDE);
            if (same) same = row.every((v: number) => Object.is(v, first));
          }
          insert.run(b, x, y, same && !Number.isNaN(first) ? first : null, same && !Number.isNaN(first) ? null : deflateRawSync(new Uint8Array(block.buffer), { level: 1 }));
        }
      })();
      onProgress?.((top + rows) / height);
    }
  } finally {
    db.close();
  }
}

export class Blocks {
  private db: Database.Database;
  private Type: Ctor;
  private bands: number;
  constructor(path: string) {
    this.db = new Database(path, { readonly: true });
    this.Type = TYPES[(this.db.prepare("SELECT type FROM info").get() as { type: string }).type]!;
    this.bands = (this.db.prepare("SELECT max(band) + 1 AS n FROM blocks").get() as { n: number }).n;
  }
  /** The same result as reading that window from the original file. */
  read(left: number, top: number, right: number, bottom: number): ArrayLike<number>[] {
    const w = right - left, get = this.db.prepare("SELECT fill, data FROM blocks WHERE band = ? AND x = ? AND y = ?");
    return Array.from({ length: this.bands }, (_, band) => {
      const out = new this.Type(w * (bottom - top));
      for (let y = Math.floor(top / SIDE); y * SIDE < bottom; y++) for (let x = Math.floor(left / SIDE); x * SIDE < right; x++) {
        const { fill, data } = get.get(band, x, y) as { fill: number | null; data: Buffer | null };
        const from = Math.max(left, x * SIDE), to = Math.min(right, (x + 1) * SIDE);
        let block: Values | null = null;
        if (data) {
          const raw = inflateRawSync(data);
          block = new this.Type(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer);
        }
        for (let r = Math.max(top, y * SIDE); r < Math.min(bottom, (y + 1) * SIDE); r++) {
          const at = (r - top) * w + from - left;
          if (block) out.set(block.subarray((r - y * SIDE) * SIDE + from - x * SIDE, (r - y * SIDE) * SIDE + to - x * SIDE) as never, at);
          else out.fill(fill!, at, at + to - from);
        }
      }
      return out;
    });
  }
  close() {
    this.db.close();
  }
}
