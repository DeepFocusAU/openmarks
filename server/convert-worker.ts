import { parentPort, workerData } from "node:worker_threads";
import { Raster, type RasterOptions } from "./raster.ts";
import { cut, shrink } from "./tiler.ts";
import { TILE } from "./terrarium.ts";

export interface WorkerInput { path: string; opts: RasterOptions; z: number; n: number }
export type Job =
  | { id: number; block: [number, number] }
  | { id: number; kind: "depth" | "image"; parent: { x: number; y: number; children: { dx: number; dy: number; data: Uint8Array }[] } };

const { path, opts, z, n } = workerData as WorkerInput;
const raster = await Raster.open(path, opts);

parentPort!.on("message", async (job: Job) => {
  try {
    if ("block" in job) {
      const [bx, by] = job.block;
      const area = await raster.read(z, bx * n * TILE, by * n * TILE, n * TILE);
      parentPort!.postMessage({ id: job.id, tiles: area ? await cut(area, bx, by, n) : [] });
    } else {
      const { x, y, children } = job.parent;
      parentPort!.postMessage({ id: job.id, tiles: [{ x, y, data: await shrink(job.kind, children) }] });
    }
  } catch (e) {
    parentPort!.postMessage({ id: job.id, error: (e as Error).message });
  }
});
