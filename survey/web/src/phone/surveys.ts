import { native, onNative } from "../../../../web/src/phone/native.ts";

/** Survey data kept on this phone: see Surveys.kt. */
export interface Kept { id: number; state: "waiting" | "copying" | "stopped" | "done"; progress: number; error: string | null }
let list: Kept[] = [];
const watchers = new Set<() => void>();
const take = (next: Kept[]) => {
  list = next;
  for (const w of watchers) w();
};
onNative("surveys", take);
export const surveys = {
  get list() { return list; },
  watch(fn: () => void) {
    watchers.add(fn);
    return () => void watchers.delete(fn);
  },
  load: async () => take(await native<Kept[]>("surveys.now")),
  only: async (ids: number[]) => take(await native<Kept[]>("surveys.list", { ids })),
  keep: async (id: number, bytes: number) => take(await native<Kept[]>("surveys.keep", { id, bytes })),
  drop: async (id: number) => take(await native<Kept[]>("surveys.drop", { id })),
};
