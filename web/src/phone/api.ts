import { toGpx, toKml, toKmz, withoutLinks } from "../../../shared/exchange.ts";
import { documentKind } from "../../../shared/documents.ts";
import { findPlaces, readPlaces, type PlaceList } from "../../../shared/places.ts";
import type { DepthSample, ImportResult, LayerStatus, Mark } from "../../../shared/types.ts";
import { brand } from "../brand.ts";
import { ApiError, fileName, importQuery, type Api } from "../api.ts";
import { Library, type Reply, type SyncStatus } from "./library.ts";
import { maps, onAreaDone } from "./maps.ts";
import { handOver, native, onNative } from "./native.ts";
import { shrink } from "./pictures.ts";

export interface Account { server: string; username: string }
let account: Account | null = null;
export const currentAccount = () => account;
/** Finds out who this phone is signed in as. */
export const findAccount = async () => (account = await native<Account | null>("account"));

export const library = new Library({
  load: () => native<string | null>("library.load"),
  save: (json) => native("library.save", { json }),
  http: (method, path, send) => native<Reply>("http", { method, path, ...send }),
});

/** The copy kept on this phone, as the sign-in and the phone's window see it. OpenSurvey puts its own database here. */
export const syncing = {
  open: () => library.open(),
  sync: () => library.sync(),
  status: (): SyncStatus => library.status,
  dismiss: (id: number) => library.dismiss(id),
  watch: (fn: () => void) => watchSync(fn),
};
const dataWatchers = new Set<() => void>(), syncWatchers = new Set<() => void>();
const watch = (set: Set<() => void>) => (fn: () => void) => {
  set.add(fn);
  return () => void set.delete(fn);
};
export const watchSync = watch(syncWatchers);

/** Changes when the chart has to be drawn again: new layers, a finished download, or the website back in reach. */
let version = Date.now(), layersKey = "", wasAway = false;
const redraw = () => {
  version++;
  for (const w of dataWatchers) w();
};
onAreaDone(redraw);
library.onChange = (data) => {
  const key = JSON.stringify(library.layers), { phase } = library.status;
  if (key !== layersKey) {
    layersKey = key;
    version++;
    data = true;
    void native("layers", { layers: library.layers }).then(redraw);
  }
  if (phase === "idle") {
    if (wasAway) version++, data = true;
    void native("files", { photos: library.photos, documents: library.documents });
  }
  if (phase === "idle" || phase === "offline") wasAway = phase === "offline";
  for (const w of syncWatchers) w();
  if (data) for (const w of dataWatchers) w();
};

let soon: ReturnType<typeof setTimeout> | undefined;
const syncSoon = (wait = 800) => {
  clearTimeout(soon);
  soon = setTimeout(() => void syncing.sync(), wait);
};
let started = false;
function keepInStep() {
  if (started) return;
  started = true;
  const now = () => { if (account && document.visibilityState === "visible") syncSoon(0); };
  document.addEventListener("visibilitychange", now);
  addEventListener("online", now);
  setInterval(now, 60_000);
}
const changed = async <T>(work: Promise<T>) => {
  const value = await work;
  syncSoon();
  return value;
};

/** For the few things only the website can do. */
async function online(method: string, path: string, send?: object): Promise<Reply> {
  const r = await native<Reply>("http", { method, path, ...send });
  if (r.status === 0) throw new ApiError(0, "This needs a connection to your OpenMarks website.");
  if (r.status >= 400) {
    let message: string | undefined;
    try { message = (JSON.parse(r.body) as { error?: string }).error; } catch { /* not from OpenMarks */ }
    throw new ApiError(r.status, message ?? "Something went wrong. Try again.");
  }
  return r;
}

interface SignInReply { status: number; error: string | null; account: Account | null }
export const signIn = async (server: string, username: string, password: string) => accept(await native<SignInReply>("signIn", { server, username, password }), server);
async function accept(r: SignInReply, server: string): Promise<Account> {
  if (!r.account) {
    if (r.status === 0) throw new ApiError(0, `Can't reach ${brand.name} at ${server}. ${IPHONE ? "Check your connection and try again." : "Check the address, that ${brand.name} is running, and that this phone is on the same Wi-Fi."}`);
    throw new ApiError(r.status, r.error ?? (r.status === 401 ? "That username and password don't match." : `That address isn't an ${brand.name} website, or it needs an update first.`));
  }
  account = r.account;
  await syncing.sync();
  return account;
}
/** Google refuses to work inside an app, so its sign-in happens on the website, in the phone's browser. */
export const browserSignIn = (server: string) => native("browserSignIn", { server });
const finishBrowser = async () => accept(await native<SignInReply>("browserSignIn.finish"), "the website");
/** Calls back when the person returns from the browser, also if Android closed the app in the meantime. Returns a way to stop. */
export function watchBrowserSignIn(on: { start: () => void; done: () => void; fail: (text: string) => void }): () => void {
  let live = true;
  const check = async () => {
    if (!live || !(await native<boolean>("browserSignIn.back"))) return;
    on.start();
    try {
      if (!account) await syncing.open();
      await finishBrowser();
      if (!syncing.status().syncedAt) throw new ApiError(0, syncing.status().message ?? `Signed in, but your ${brand.thing}s couldn't be copied yet. Try again.`);
      on.done();
    } catch (e) {
      on.fail((e as Error).message);
    }
  };
  onNative("signInReturned", () => void check());
  void check();
  return () => { live = false; };
}
/** Points the app at a new address for the same website. The sign-in moves with it. */
export async function changeServer(server: string) {
  account = await native<Account>("server", { server });
  await syncing.sync();
}

let places: Promise<PlaceList> | undefined;
const loadPlaces = () =>
  (places ??= fetch(`${import.meta.env.BASE_URL}places.bin`).then((r) => new Response(r.body!.pipeThrough(new DecompressionStream("gzip"))).text()).then(readPlaces));

const status = (): LayerStatus => ({
  layers: library.layers, jobs: [], version,
  maxzoom: Math.max(15, ...library.layers.filter((l) => l.kind === "depth").map((l) => l.maxzoom)),
});
const websiteOnly = async (): Promise<never> => { throw new ApiError(0, "Do this on the OpenMarks website."); };

export const phoneApi: Api = {
  watch: watch(dataWatchers),
  async me() {
    await findAccount();
    if (!account) throw new ApiError(401, "Sign in to continue.");
    await library.open();
    layersKey = JSON.stringify(library.layers);
    await native("layers", { layers: library.layers });
    await maps.load();
    // Back from signing in again, after Android closed the app in the meantime.
    if (await native<boolean>("browserSignIn.back")) await finishBrowser().catch((e: Error) => console.warn(e.message));
    keepInStep();
    syncSoon(0);
    return { username: account.username, admin: false };
  },
  async login(username, password, server = "") {
    await library.open();
    const a = await signIn(server, username, password);
    if (!syncing.status().syncedAt) throw new ApiError(0, syncing.status().message ?? `Signed in, but your ${brand.thing}s couldn't be copied yet. Try again.`);
    await maps.load();
    keepInStep();
    return { username: a.username };
  },
  async logout() {
    await native("signOut");
    await library.clear();
    account = null;
    localStorage.removeItem("openmarks.view");
  },
  loginOptions: async () => ({ google: true }),
  googleSignIn: async (_invite, server = "") => { await browserSignIn(server); },
  google: async () => ({ available: false, email: null, password: true }),
  deviceCode: websiteOnly, googleConnect: websiteOnly, googleDisconnect: websiteOnly, changePassword: websiteOnly, addLayer: websiteOnly,
  devices: async () => [], removeDevice: websiteOnly,
  checkInvite: websiteOnly, join: websiteOnly, people: websiteOnly, setActive: websiteOnly, invite: websiteOnly, cancelInvite: websiteOnly,

  marks: async () => library.marks,
  collections: async () => library.collections,
  shared: async () => library.shared,
  shares: async () => library.sharing,
  setShare: (kind, id, who) => library.share(kind, id, (n) => online("PUT", `/api/shares/${kind}/${n}`, { json: who })),
  async setPublic(mark, on) {
    let made: { token: string | null } = { token: null };
    await library.share("mark", mark, async (n) => { made = JSON.parse((await online("PUT", `/api/marks/${n}/link`, { json: { on } })).body) as typeof made; });
    return made;
  },
  link(hash) {
    // Something made here has the website's number in its link, once it has one.
    const [, kind, id] = /^#(mark|collection)=(-\d+)$/.exec(hash) ?? [];
    const there = id && library.websiteId(Number(id));
    return there === null ? null : `${account!.server}/${there ? `#${kind}=${there}` : hash}`;
  },
  saveMark: (m, id) => changed(library.saveMark(m, id)),
  deleteMark: (id) => changed(library.deleteMark(id)),
  bulk: (c) => changed(library.bulk(c)),
  async copyMarks(ids, collection) {
    return { ids: await changed(library.copy(ids, collection, async (kind, from, to) => {
      const read = async (path: string) => {
        const r = await fetch(path).catch(() => null);
        if (!r?.ok) throw new ApiError(0, "Some photos or documents aren't on this phone yet. Connect to your OpenMarks website and try again.");
        return r.blob();
      };
      if (kind === "documents") return handOver(await read(`/api/documents/${from}`), `documents/${to}`);
      await handOver(await read(`/api/photos/${from}?size=thumb`), `photos/${to}.thumb`);
      return handOver(await read(`/api/photos/${from}`), `photos/${to}.jpg`);
    })) };
  },
  saveCollection: async (c, id) => ({ id: await changed(library.saveCollection(c, id)) }),
  deleteCollection: (id) => changed(library.deleteCollection(id)),
  async addPhoto(mark, file) {
    const { image, thumb } = await shrink(file);
    const id = await changed(library.addPhoto(mark, async (id) => {
      await handOver(thumb, `photos/${id}.thumb`);
      return handOver(image, `photos/${id}.jpg`);
    }));
    return { id };
  },
  deletePhoto: (id) => changed(library.deletePhoto(id)),

  async addDocument(mark, file) {
    return changed(library.addDocument(mark, { ...documentKind(file.name), size: file.size }, (id) => handOver(file, `documents/${id}`)));
  },
  deleteDocument: (id) => changed(library.deleteDocument(id)),
  async openDocument(d) {
    await native("open", { id: d.id, name: d.name, mime: d.mime });
  },

  async places(q, near) {
    return findPlaces(await loadPlaces(), q, near && { lng: near[0], lat: near[1] });
  },
  layers: async () => status(),
  removeLayer: websiteOnly,
  async depth(points, signal) {
    const found = await native<DepthSample[]>("depth", { points });
    signal?.throwIfAborted();
    return found;
  },

  async import(file, o) {
    // Read on the website, so that marks it already has aren't added twice.
    await library.sync();
    if (library.status.phase !== "idle") throw new ApiError(0, "Importing needs a connection to your OpenMarks website.");
    const target = o.collection === undefined ? undefined : library.websiteId(o.collection) ?? undefined;
    const name = await handOver(file, "send/import");
    const r = await online("POST", `/api/import?${importQuery({ ...o, collection: target })}`, { file: name });
    await library.sync();
    return JSON.parse(r.body) as ImportResult;
  },
  async export(format, title, markIds, noLinks) {
    const wanted = new Set(markIds), { shared } = library, marks = [...library.marks, ...shared.marks].filter((m) => wanted.has(m.id)).map((m) => (noLinks ? withoutLinks(m) : m));
    const names = new Map([...library.collections, ...shared.collections].map((c) => [c.id, c]));
    const pictures = new Map<number, { mime: string; image: Uint8Array }>();
    if (format === "kmz")
      for (const id of marks.flatMap((m) => m.photoIds)) {
        const r = await fetch(`/api/photos/${id}`).catch(() => null);
        if (!r?.ok) throw new ApiError(0, "Some photos aren't on this phone yet. Connect to your OpenMarks website and try again.");
        const image = new Uint8Array(await r.arrayBuffer());
        // The app serves photos without saying what they are.
        pictures.set(id, { mime: image[0] === 0x89 ? "image/png" : image[0] === 0x52 ? "image/webp" : "image/jpeg", image });
      }
    const extras = {
      collections: (m: Mark) => m.collectionIds.flatMap((id) => { const c = names.get(id); return c && !c.isDefault ? [c] : []; }),
      photo: (id: number) => pictures.get(id)!,
    };
    const body = format === "gpx" ? toGpx(title, marks) : format === "kml" ? toKml(title, marks, extras) : toKmz(title, marks, extras);
    const file = await handOver(new Blob([body as BlobPart]), `share/${fileName(title, format)}`);
    await native("share", { file, mime: { gpx: "application/gpx+xml", kml: "application/vnd.google-earth.kml+xml", kmz: "application/vnd.google-earth.kmz" }[format] });
  },
};
