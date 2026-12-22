import type { ChartLayer } from "../../../shared/types.ts";
import { native, onNative } from "./native.ts";

export interface Area {
  id: number;
  name: string;
  bounds: ChartLayer["bounds"];
  state: "waiting" | "downloading" | "done" | "stopped";
  /** From 0 to 1. */
  progress: number;
  bytes: number;
  /** The closest zoom the land map was saved at. */
  landZoom: number;
  error: string | null;
  /** A depth survey was added to the website after this was downloaded. */
  stale: boolean;
}
export interface AreaSize { depthBytes: number; landBytes: number; landZoom: number }

let areas: Area[] = [];
const watchers = new Set<() => void>();
let finished = () => {};
/** Called when an area has finished, so that the chart can draw what it couldn't before. */
export const onAreaDone = (fn: () => void) => void (finished = fn);
const take = (next: Area[]) => {
  const done = next.some((a) => a.state === "done" && areas.find((b) => b.id === a.id)?.state === "downloading");
  areas = next;
  for (const w of watchers) w();
  if (done) finished();
};
onNative("maps", take);
export const maps = {
  get areas() { return areas; },
  watch(fn: () => void) {
    watchers.add(fn);
    return () => void watchers.delete(fn);
  },
  load: async () => take(await native<Area[]>("maps.list")),
  size: (bounds: ChartLayer["bounds"]) => native<AreaSize>("maps.size", { bounds }),
  add: async (name: string, bounds: ChartLayer["bounds"]) => take(await native<Area[]>("maps.add", { name, bounds })),
  resume: async (id: number) => take(await native<Area[]>("maps.resume", { id })),
  stop: async (id: number) => take(await native<Area[]>("maps.stop", { id })),
  remove: async (id: number) => take(await native<Area[]>("maps.remove", { id })),
};
export const megabytes = (bytes: number) => (bytes < 1e6 ? "under 1 MB" : bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`);
