import { randomUUID } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, openSync, readSync, closeSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { open as openZip, type Entry, type ZipFile } from "yauzl";
import type { LayerJob } from "../shared/types.ts";
import { convert } from "./convert.ts";
import { HttpError } from "./db.ts";
import type { Layers } from "./layers.ts";
import { RasterError, type RasterOptions } from "./raster.ts";

export interface LoadOptions extends RasterOptions {
  name: string;
  attribution: string;
}

const magic = (path: string) => {
  const b = Buffer.alloc(4), fd = openSync(path, "r");
  readSync(fd, b, 0, 4, 0);
  closeSync(fd);
  return b.toString("latin1");
};

/** Unpacks the GeoTIFFs from a ZIP into a folder, under names of our own so that nothing can escape it. */
async function unpack(zip: string, dir: string): Promise<{ path: string; name: string }[]> {
  const file = await new Promise<ZipFile>((ok, fail) => openZip(zip, { lazyEntries: true }, (e, z) => (e ? fail(new RasterError("That ZIP file couldn't be opened.")) : ok(z!))));
  const out: { path: string; name: string }[] = [];
  return new Promise((ok, fail) => {
    file.on("error", () => fail(new RasterError("That ZIP file is damaged or unsafe to open.")));
    file.on("end", () => ok(out));
    file.on("entry", (e: Entry) => {
      if (!/\.tiff?$/i.test(e.fileName) || basename(e.fileName).startsWith("._")) return file.readEntry();
      file.openReadStream(e, (err, stream) => {
        if (err) return fail(err);
        const path = join(dir, `${out.length}.tif`);
        pipeline(stream!, createWriteStream(path)).then(() => {
          out.push({ path, name: basename(e.fileName).replace(/\.tiff?$/i, "") });
          file.readEntry();
        }, fail);
      });
    });
    file.readEntry();
  });
}

/** Receives GeoTIFF files, converts them one at a time in the background, and adds them to the chart. */
export class Loader {
  jobs: LayerJob[] = [];
  private layers: Layers;
  private work: string;
  private queue: Promise<void> = Promise.resolve();

  constructor(layers: Layers, work: string) {
    this.layers = layers;
    this.work = work;
    // Anything here was left by a conversion that was interrupted.
    if (existsSync(work)) for (const f of readdirSync(work)) rmSync(join(work, f), { recursive: true, force: true });
    for (const f of readdirSync(layers.dir)) if (/\.mbtiles\.(partial|blocks)$/.test(f)) rmSync(join(layers.dir, f), { force: true });
  }

  async receive(body: Readable, opts: LoadOptions): Promise<LayerJob> {
    const job: LayerJob = { id: randomUUID(), name: opts.name, progress: 0, error: null };
    const dir = join(this.work, job.id);
    mkdirSync(dir, { recursive: true });
    const upload = join(dir, "upload");
    try {
      await pipeline(body, createWriteStream(upload));
      const kind = magic(upload);
      if (!kind.startsWith("PK") && !kind.startsWith("II") && !kind.startsWith("MM")) throw new HttpError(400, "That isn't a GeoTIFF, or a ZIP with GeoTIFFs inside.");
    } catch (e) {
      rmSync(dir, { recursive: true, force: true });
      throw e;
    }
    this.start(job, dir, upload, opts);
    return job;
  }

  private start(job: LayerJob, dir: string, upload: string, opts: LoadOptions) {
    this.jobs.push(job);
    this.queue = this.queue.then(async () => {
      try {
        const files = magic(upload).startsWith("PK") ? await unpack(upload, dir) : [{ path: upload, name: opts.name }];
        if (!files.length) throw new RasterError("That ZIP has no GeoTIFF files in it.");
        const problems: string[] = [];
        for (const [i, f] of files.entries()) {
          const name = files.length > 1 ? `${opts.name}: ${f.name}`.slice(0, 200) : opts.name;
          try {
            await convert(f.path, join(this.layers.dir, `${randomUUID()}.mbtiles`), { ...opts, name, onProgress: (p) => (job.progress = (i + p) / files.length) });
          } catch (e) {
            if (!(e instanceof RasterError)) throw e;
            problems.push(files.length > 1 ? `${f.name}: ${e.message}` : e.message);
          }
        }
        this.layers.reload();
        if (problems.length) throw new RasterError(problems.join(" "));
        this.jobs = this.jobs.filter((j) => j !== job);
      } catch (e) {
        if (!(e instanceof RasterError)) console.error("Layer conversion failed", e);
        job.error = e instanceof RasterError ? e.message : "Something went wrong while converting this file.";
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  dismiss(id: string) {
    this.jobs = this.jobs.filter((j) => j.id !== id || !j.error);
  }
  /** Resolves once everything received so far has been dealt with. */
  idle = () => this.queue;
}
