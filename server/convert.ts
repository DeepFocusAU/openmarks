import Database from "better-sqlite3";
import { renameSync, rmSync } from "node:fs";
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import type { Job, WorkerInput } from "./convert-worker.ts";
import { blocksFor, Raster, RasterError, type RasterInfo, type RasterOptions } from "./raster.ts";
import { BLOCK, type TileOut } from "./tiler.ts";

type NewJob = Job extends infer J ? (J extends { id: number } ? Omit<J, "id"> : never) : never;

/** Shares work between background threads, so that converting a big file never holds up the chart. */
class Pool {
  private workers: Worker[];
  private waiting = new Map<number, { ok: (t: TileOut[]) => void; fail: (e: Error) => void }>();
  private next = 0;
  constructor(size: number, input: WorkerInput) {
    this.workers = Array.from({ length: size }, () => {
      const w = new Worker(new URL("./convert-worker.ts", import.meta.url), { workerData: input });
      w.on("message", (m: { id: number; tiles?: TileOut[]; error?: string }) => {
        const p = this.waiting.get(m.id)!;
        this.waiting.delete(m.id);
        if (m.tiles) p.ok(m.tiles);
        else p.fail(new Error(m.error));
      });
      w.on("error", (e: unknown) => this.waiting.forEach((p) => p.fail(e instanceof Error ? e : new Error(String(e)))));
      return w;
    });
  }
  /** Runs every job, keeping two queued for each thread, and hands results back as they finish. */
  async run(jobs: Iterable<NewJob>, done: (tiles: TileOut[]) => void) {
    const it = jobs[Symbol.iterator]();
    const lane = async (w: Worker) => {
      for (let j = it.next(); !j.done; j = it.next()) {
        const id = this.next++;
        done(await new Promise<TileOut[]>((ok, fail) => {
          this.waiting.set(id, { ok, fail });
          w.postMessage({ id, ...j.value });
        }));
      }
    };
    await Promise.all(this.workers.flatMap((w) => [lane(w), lane(w)]));
  }
  close() {
    return Promise.all(this.workers.map((w) => w.terminate()));
  }
}

export interface ConvertOptions extends RasterOptions {
  name: string;
  attribution: string;
  onProgress?: (fraction: number) => void;
}

/** Converts a GeoTIFF into an MBTiles file that the chart can use. */
export async function convert(input: string, output: string, opts: ConvertOptions): Promise<RasterInfo> {
  const raster = await Raster.open(input, opts);
  const info = raster.info;
  const copy = `${output}.blocks`;
  rmSync(copy, { force: true });
  let head = 0;
  try {
    if (await raster.rearrange(copy, (p) => opts.onProgress?.(p * 0.4))) head = 0.4;
  } catch (e) {
    rmSync(copy, { force: true });
    throw e;
  } finally {
    await raster.close();
  }
  const progress = (p: number) => opts.onProgress?.(head + (1 - head) * p);
  const z = info.maxzoom, n = Math.min(BLOCK, 2 ** z);
  const blocks = blocksFor(info.bounds, z, n);
  const partial = `${output}.partial`;
  rmSync(partial, { force: true });
  const db = new Database(partial);
  const threads = Math.max(1, Math.min(6, availableParallelism() - 1, blocks.length));
  const pool = new Pool(threads, { path: input, opts: { epsg: opts.epsg, positiveDepths: opts.positiveDepths, unit: opts.unit, blocks: head ? copy : undefined }, z, n });
  try {
    db.pragma("journal_mode = OFF");
    db.pragma("synchronous = OFF");
    db.exec(`CREATE TABLE metadata (name TEXT, value TEXT);
      CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB, PRIMARY KEY (zoom_level, tile_column, tile_row)) WITHOUT ROWID`);
    const insert = db.prepare("INSERT INTO tiles VALUES (?, ?, ?, ?)");
    // MBTiles counts rows from the south.
    const save = (level: number) => (tiles: TileOut[]) => { for (const t of tiles) insert.run(level, t.x, 2 ** level - 1 - t.y, t.data); };
    let done = 0, found = 0;
    await pool.run(blocks.map((block) => ({ block })), (tiles) => {
      save(z)(tiles);
      found += tiles.length;
      progress((++done / blocks.length) * 0.85);
    });
    if (!found) throw new RasterError(info.kind === "depth" ? "No usable depths were found in this file." : "This image is empty.");
    for (let level = z - 1; level >= 0; level--) {
      const parents = db.prepare("SELECT DISTINCT tile_column / 2 AS x, tile_row / 2 AS r FROM tiles WHERE zoom_level = ?").all(level + 1) as { x: number; r: number }[];
      const below = db.prepare(`SELECT tile_column AS c, tile_row AS r, tile_data AS data FROM tiles
        WHERE zoom_level = ? AND tile_column BETWEEN ? AND ? AND tile_row BETWEEN ? AND ?`);
      const jobs = function* (): Generator<NewJob> {
        for (const p of parents) {
          const rows = below.all(level + 1, 2 * p.x, 2 * p.x + 1, 2 * p.r, 2 * p.r + 1) as { c: number; r: number; data: Buffer }[];
          yield {
            kind: info.kind,
            parent: { x: p.x, y: 2 ** level - 1 - p.r, children: rows.map((t) => ({ dx: t.c - 2 * p.x, dy: 1 - (t.r - 2 * p.r), data: t.data })) },
          };
        }
      };
      await pool.run(jobs(), save(level));
      progress(0.85 + (0.15 * (z - level)) / z);
    }
    const meta = {
      name: opts.name, attribution: opts.attribution, datum: "", format: "webp", minzoom: 0, maxzoom: z, bounds: info.bounds.map((v) => v.toFixed(6)).join(","),
      kind: info.kind, added: new Date().toISOString(),
    };
    const put = db.prepare("INSERT INTO metadata VALUES (?, ?)");
    for (const [k, v] of Object.entries(meta)) put.run(k, String(v));
    db.close();
    renameSync(partial, output);
    return info;
  } catch (e) {
    if (db.open) db.close();
    rmSync(partial, { force: true });
    throw e;
  } finally {
    await pool.close();
    rmSync(copy, { force: true });
  }
}
