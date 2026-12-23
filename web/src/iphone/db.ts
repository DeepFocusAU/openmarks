/** Everything the iPhone app keeps, in the browser's own database. The page's worker and the service worker both use it. */
export type Store = "kv" | "files" | "tiles" | "seen" | "pages" | "areas";

const done = <T>(r: IDBRequest<T>) => new Promise<T>((ok, fail) => {
  r.onsuccess = () => ok(r.result);
  r.onerror = () => fail(r.error!);
});

let opening: Promise<IDBDatabase> | undefined;
const open = () => (opening ??= new Promise<IDBDatabase>((ok, fail) => {
  const r = indexedDB.open("openmarks", 1);
  r.onupgradeneeded = () => {
    for (const name of ["kv", "files", "tiles", "pages"]) r.result.createObjectStore(name);
    r.result.createObjectStore("seen").createIndex("at", "at");
    r.result.createObjectStore("areas", { keyPath: "id", autoIncrement: true });
  };
  r.onsuccess = () => {
    // iOS can drop the connection while the app is in the background. The next request then opens a new one.
    r.result.onclose = () => { opening = undefined; };
    ok(r.result);
  };
  r.onerror = () => {
    opening = undefined;
    fail(r.error!);
  };
}));

/** Runs `work` in one transaction, and finishes once what it wrote is safely stored. */
export async function transact<T>(stores: Store[], mode: IDBTransactionMode, work: (store: (name: Store) => IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  for (let again = true; ; again = false) {
    const db = await open();
    let t: IDBTransaction;
    try {
      t = db.transaction(stores, mode, mode === "readwrite" ? { durability: "strict" } : undefined);
    } catch (e) {
      if (!again || (e as Error).name !== "InvalidStateError") throw e;
      opening = undefined;
      continue;
    }
    return new Promise<T>((ok, fail) => {
      const r = work((name) => t.objectStore(name));
      t.oncomplete = () => ok(r?.result as T);
      t.onabort = () => fail(t.error ?? new DOMException("The change wasn't stored.", "AbortError"));
    });
  }
}
export async function get<T>(store: Store, key: IDBValidKey): Promise<T | undefined> {
  return transact<T>([store], "readonly", (s) => s(store).get(key) as IDBRequest<T>);
}
export const put = (store: Store, key: IDBValidKey, value: unknown) => transact([store], "readwrite", (s) => void s(store).put(value, key));
export const remove = (store: Store, keys: IDBValidKey[]) => transact([store], "readwrite", (s) => { for (const k of keys) s(store).delete(k); });
export const keys = (store: Store) => transact<IDBValidKey[]>([store], "readonly", (s) => s(store).getAllKeys());
export const all = <T>(store: Store) => transact<T[]>([store], "readonly", (s) => s(store).getAll() as IDBRequest<T[]>);
/** The oldest of the tiles saved while looking around. */
export async function oldest(count: number): Promise<IDBValidKey[]> {
  const found: IDBValidKey[] = [], db = await open();
  const r = db.transaction("seen", "readonly").objectStore("seen").index("at").openKeyCursor();
  while (found.length < count) {
    const at = await done(r);
    if (!at) break;
    found.push(at.primaryKey);
    at.continue();
  }
  return found;
}
export const clear = () => {
  const stores: Store[] = ["kv", "files", "tiles", "seen", "pages", "areas"];
  return transact(stores, "readwrite", (s) => { for (const n of stores) s(n).clear(); });
};
