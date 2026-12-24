import { useSyncExternalStore } from "react";
import type { Choices, Derive, Look, Named } from "./data/load.ts";
import type { Out } from "./data/export.ts";
import type { Figures, Find, Kept, Making, Search } from "./data/stored.ts";
import type { Dataset } from "./library.ts";
import { library } from "./store.ts";
import { askJson } from "./net.ts";
import { caller } from "./rpc.ts";

/** Survey files being worked on in the background, one after the other. */
export interface Load { id: number; survey: number; name: string; state: "waiting" | "working" | "failed"; step: string; fraction: number; error?: string; files: Named[]; choices: Choices; derived?: Derive; stop?: AbortController }
let loads: Load[] = [], count = 0, busy = false;
const watchers = new Set<() => void>(), worker = caller(() => new Worker(new URL("./data/worker.ts", import.meta.url), { type: "module" }));
/** Files are looked at apart from the one being loaded, so choosing the next doesn't have to wait. */
const looker = caller(() => new Worker(new URL("./data/worker.ts", import.meta.url), { type: "module" }));
const set = (next: Load[]) => {
  loads = next;
  for (const w of watchers) w();
};
const patch = (id: number, p: Partial<Load>) => set(loads.map((l) => (l.id === id ? { ...l, ...p } : l)));
export const useLoads = () => useSyncExternalStore((w) => (watchers.add(w), () => void watchers.delete(w)), () => loads);

export const look = (files: Named[], near: [number, number], abort: AbortSignal) => looker.ask<Look>("inspect", { files, near }, { abort });
export function start(survey: number, name: string, files: Named[], choices: Choices) {
  set([...loads, { id: ++count, survey, name, state: "waiting", step: "Waiting", fraction: 0, files, choices }]);
  void next();
}
const keptAs = (d: Dataset): Kept => ({ id: d.id, minzoom: d.facts.minzoom, maxzoom: d.facts.maxzoom, bounds: d.facts.bounds });
/** Works out a new layer from one or two that are loaded. `made` says how, and is kept with it. */
export function make(name: string, of: Dataset, making: Exclude<Making, { make: "difference" }> | { make: "difference"; other: Dataset }, made: string) {
  const derived: Derive = { from: { ...keptAs(of), unit: of.facts.unit }, making: making.make === "difference" ? { make: "difference", other: keptAs(making.other) } : making, made };
  set([...loads, { id: ++count, survey: of.surveyId, name, state: "waiting", step: "Waiting", fraction: 0, files: [], choices: { epsg: 4326, kind: "value", down: false, metres: 1, unit: "", gap: null }, derived }]);
  void next();
}
export const search = (of: Dataset, how: Search, abort: AbortSignal, tell: (f: number) => void) => looker.ask<{ list: Find[]; total: number }>("find", { of: keptAs(of), search: how, readings: of.kind === "value" }, { abort, tell });
export const toEarth = (of: Dataset, out: Out, abort: AbortSignal, tell: (f: number) => void) => looker.ask<ArrayBuffer>("earth", { of: keptAs(of), out }, { abort, tell });
export const toGeotiff = (of: Dataset, abort: AbortSignal, tell: (f: number) => void) => looker.ask<ArrayBuffer>("geotiff", { of: keptAs(of) }, { abort, tell });
export const figuresFor = (of: Dataset[], ring: [number, number][], level: number | null) => looker.ask<(Figures & { id: number }) | null>("figures", { of: of.map(keptAs), ring, level });
async function next() {
  const l = loads.find((l) => l.state === "waiting");
  if (busy || !l) return;
  busy = true;
  const stop = new AbortController();
  patch(l.id, { state: "working", step: "Starting", stop });
  let made: number | undefined;
  try {
    made = (await askJson<{ id: number }>("POST", `/api/surveys/${l.survey}/datasets`, { name: l.name, kind: l.choices.kind })).id;
    await worker.ask("load", { id: made, files: l.files, choices: l.choices, derived: l.derived }, { abort: stop.signal, tell: (p: { step: string; fraction: number }) => patch(l.id, p) });
    set(loads.filter((x) => x.id !== l.id));
    await library.refresh();
  } catch (e) {
    if (stop.signal.aborted) {
      worker.end();
      set(loads.filter((x) => x.id !== l.id));
    } else patch(l.id, { state: "failed", error: (e as Error).message });
    if (made) await library.deleteDataset(made).catch(() => {});
  }
  busy = false;
  void next();
}
export const stop = (id: number) => {
  const l = loads.find((l) => l.id === id);
  if (l?.state === "working") l.stop?.abort();
  else set(loads.filter((x) => x.id !== id));
};
addEventListener("beforeunload", (e) => { if (loads.some((l) => l.state !== "failed")) e.preventDefault(); });
