import type { Rest, Shelf } from "./library.ts";
import type { Target } from "../../shared/types.ts";

/** Keeps the copy in the browser's own database. */
const NAME = "opensurvey";
let opened: Promise<IDBDatabase> | undefined;
const open = () =>
  (opened ??= new Promise((ok, fail) => {
    const r = indexedDB.open(NAME, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("targets", { keyPath: "id" });
      r.result.createObjectStore("rest");
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error!);
  }));
const done = (t: IDBTransaction) => new Promise<void>((ok, fail) => {
  t.oncomplete = () => ok();
  t.onerror = t.onabort = () => fail(t.error ?? new Error("The change couldn't be stored."));
});
const answer = <T>(r: IDBRequest<T>) => new Promise<T>((ok, fail) => {
  r.onsuccess = () => ok(r.result);
  r.onerror = () => fail(r.error!);
});

export const shelf: Shelf = {
  async load() {
    const t = (await open()).transaction(["targets", "rest"]);
    const [targets, rest] = await Promise.all([answer(t.objectStore("targets").getAll() as IDBRequest<Target[]>), answer(t.objectStore("rest").get("rest") as IDBRequest<Rest | undefined>)]);
    return { targets, rest };
  },
  async save(rest, targets, whole) {
    // Both in one step, so that the copy always matches the revision it says it is.
    const t = (await open()).transaction(["targets", "rest"], "readwrite"), store = t.objectStore("targets");
    if (whole) store.clear();
    for (const [id, target] of targets) target ? store.put(target) : store.delete(id);
    t.objectStore("rest").put(rest, "rest");
    await done(t);
  },
};
