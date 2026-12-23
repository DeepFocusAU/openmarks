import { get, keys, put, remove } from "./db.ts";
import { ask, file } from "./site.ts";

/** Mark photos and documents, named by the number they have on this phone. */
export interface Wanted { id: number; remote: number | null }

/** Written since the app opened. A file is stored just before its mark mentions it, so these are never taken for leftovers. */
const fresh = new Set<string>();
export async function write(name: string, data: ArrayBuffer) {
  fresh.add(name);
  await put("files", name, data);
}
export async function read(name: string): Promise<ArrayBuffer | null> {
  const id = /^(?:photos|documents)\/(-?\d+)/.exec(name)?.[1];
  return file(name, id && Number(id) > 0 ? Number(id) : ((await get<Record<string, number>>("kv", "remotes"))?.[name.replace(/\.\w+$/, "")] ?? null));
}

let latest = "", complete = false;
/** Fetches every file that isn't here yet, small photos first and documents last, and removes those no longer in use. */
export async function keep(photos: Wanted[], documents: Wanted[]) {
  const key = JSON.stringify([photos, documents]);
  if (key === latest && complete) return;
  latest = key;
  complete = false;
  // The website's numbers, for files that came from here.
  await put("kv", "remotes", Object.fromEntries([["photos", photos] as const, ["documents", documents] as const].flatMap(([folder, l]) => l.flatMap((w) => (w.id < 0 && w.remote !== null ? [[`${folder}/${w.id}`, w.remote]] : [])))));
  const wanted = [...photos.map((p) => [`photos/${p.id}.thumb`, p.remote] as const), ...photos.map((p) => [`photos/${p.id}.jpg`, p.remote] as const), ...documents.map((d) => [`documents/${d.id}`, d.remote] as const)];
  const names = new Set<string>(wanted.map((w) => w[0])), here = (await keys("files")).map(String);
  await remove("files", here.filter((n) => !names.has(n) && !fresh.has(n)));
  const have = new Set(here);
  for (const [name, remote] of wanted) {
    if (key !== latest) return;
    if (remote === null || have.has(name)) continue;
    if (!(await file(name, remote, true)) && (await ask("GET", "/api/health")).status !== 200) return;
  }
  if (key === latest) complete = true;
}
export const forgetFiles = () => {
  latest = "";
  complete = false;
  fresh.clear();
};
