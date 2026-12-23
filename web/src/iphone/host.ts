import { addProtocol } from "maplibre-gl";
import type mlcontour from "maplibre-contour";
import { offerFile } from "./offer.ts";

/**
 * The page's side of the iPhone app. It answers what Bridge.kt answers on Android, mostly by passing it to the worker,
 * and gives the map its tiles from the phone.
 */
let count = 0;
const waiting = new Map<number, { ok: (v: never) => void; fail: (e: Error) => void }>();
let worker: Worker | undefined;
const emit = (name: string, value: unknown) => window.openmarksEvent?.(name, value);
function start() {
  const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  w.onmessage = ({ data }: MessageEvent<{ id: number; value?: unknown; error?: string; status?: number } | { event: string; value: unknown }>) => {
    if ("event" in data) {
      if (data.event === "maps") stayAwake((data.value as { state: string }[]).some((a) => a.state === "downloading" || a.state === "waiting"));
      return emit(data.event, data.value);
    }
    const p = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error === undefined) p?.ok(data.value as never);
    else p?.fail(Object.assign(new Error(data.error), { status: data.status }));
  };
  return w;
}
function send<T>(method: string, args: object = {}, move: Transferable[] = []): Promise<T> {
  worker ??= start();
  return new Promise<T>((ok, fail) => {
    const id = ++count;
    waiting.set(id, { ok, fail });
    worker!.postMessage({ id, method, args }, move);
  });
}

/** iOS stops a download when the screen locks, so it's kept on for as long as one runs. */
let lock: Promise<WakeLockSentinel | undefined> | null = null, downloading = false;
function stayAwake(on: boolean) {
  downloading = on;
  if (on && !lock && !document.hidden) lock = navigator.wakeLock?.request("screen").catch(() => undefined) ?? null;
  if (!on && lock) {
    void lock.then((l) => l?.release());
    lock = null;
  }
}

/** Set while the person is away at Google. The website's own page sends them back here: see back.ts. */
interface Trip { secret: string; back?: boolean }
const TRIP = "openmarks.iphone", ENTERED = "openmarks.iphone-entered";
const trip = (): Trip | null => JSON.parse(localStorage.getItem(TRIP) ?? "null") as Trip | null;
/** iOS may show Google in a window over the app, and finish the sign-in there. This tells the app underneath. */
let entered = localStorage.getItem(ENTERED);
const base64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const device = () => (/iPhone/.test(navigator.userAgent) ? "iPhone" : navigator.maxTouchPoints > 1 ? "iPad" : "Home Screen app");
/** The website, as the browser rather than as this phone. */
const website = async <T>(path: string, body: object): Promise<T> => {
  const r = await fetch(path, { method: "POST", headers: { "x-openmarks": "1", "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => { throw new Error("Can't reach your OpenMarks website. Check your connection and try again."); });
  const reply = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(reply.error ?? "Something went wrong. Try again.");
  return reply;
};
async function enter(proof: object) {
  const r = await send<{ status: number; error: string | null; account: object | null }>("enter", { proof: { ...proof, device: device() } });
  if (r.account) {
    localStorage.removeItem(TRIP);
    localStorage.setItem(ENTERED, (entered = String(Date.now())));
    // Asks iOS not to clear the marks and maps when space runs short.
    void navigator.storage?.persist?.().catch(() => false);
  }
  return r;
}

let updating = false;
/** Null if the app hasn't been saved for offline use, which on the first visit takes a moment. */
const registration = () => Promise.race([navigator.serviceWorker?.ready ?? null, new Promise<null>((ok) => setTimeout(ok, 20_000, null))]);
/** The version of the copy in use, or of one that is ready to take over. */
const versionOf = (w: ServiceWorker) => new Promise<string>((ok) => {
  const c = new MessageChannel();
  c.port1.onmessage = (e: MessageEvent<string>) => ok(e.data);
  w.postMessage("version", [c.port2]);
  setTimeout(() => ok(""), 3000);
});
export function keepOffline() {
  if (!navigator.serviceWorker) return;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (updating) location.reload(); });
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { updateViaCache: "none" }).catch((e: Error) => console.warn("The app can't open without a connection", e));
}

const here: Record<string, (a: never) => unknown> = {
  signIn: ({ username, password }: { username: string; password: string }) => enter({ username, password }),
  async browserSignIn() {
    const secret = base64(crypto.getRandomValues(new Uint8Array(32)));
    const { url } = await website<{ url: string }>("/api/google/start", {});
    localStorage.setItem(TRIP, JSON.stringify({ secret } satisfies Trip));
    location.assign(url);
  },
  "browserSignIn.back": () => !!trip()?.back || localStorage.getItem(ENTERED) !== entered,
  async "browserSignIn.finish"() {
    const t = trip();
    if (!t?.back) {
      entered = localStorage.getItem(ENTERED);
      return { status: 200, error: null, account: await send("account") };
    }
    localStorage.removeItem(TRIP);
    const challenge = base64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t.secret))));
    const { code } = await website<{ code: string }>("/api/device-code", { challenge });
    const r = await enter({ code, secret: t.secret });
    // The phone has its own sign-in now, so the browser's is ended.
    await website("/api/logout", {}).catch(() => {});
    return r;
  },
  async share({ file, mime }: { file: string; mime: string }) {
    await offerFile(new File([await send<ArrayBuffer>("read", { name: file })], file.slice(file.indexOf("/") + 1), { type: mime }));
  },
  async open({ id, name, mime }: { id: number; name: string; mime: string }) {
    const data = await send<ArrayBuffer | null>("read", { name: `documents/${id}` });
    if (!data) throw new Error(`${name} isn't on this phone yet. It will be copied the next time it syncs.`);
    await offerFile(new File([data], name, { type: mime }));
  },
  async "update.check"() {
    const r = await registration();
    if (!r) return { current: "", next: null, problem: "The app hasn't finished saving itself for offline use. Try again in a moment." };
    const problem = await r.update().then(() => null, () => "Can't reach your OpenMarks website. Check your connection and try again.");
    // A new version saves itself before it's offered.
    const coming = r.installing;
    if (coming) await new Promise<void>((ok) => { coming.addEventListener("statechange", () => ok(), { once: true }); setTimeout(ok, 60_000); });
    const next = r.waiting && r.active ? { version: await versionOf(r.waiting), size: 0 } : null;
    return { current: r.active ? await versionOf(r.active) : "", next, problem: next ? null : problem };
  },
  async "update.install"() {
    const next = (await registration())?.waiting;
    if (!next) return location.reload();
    updating = true;
    next.postMessage("take over");
    return true;
  },
};
export const call = (method: string, args: object): Promise<unknown> => {
  const own = here[method];
  return own ? Promise.resolve().then(() => own(args as never)) : send(method, args);
};
export const keepFile = async (name: string, file: Blob) => {
  const data = await file.arrayBuffer();
  await send("put", { name, data }, [data]);
};

document.addEventListener("visibilitychange", () => {
  // iOS lets go of the screen by itself when the app is left.
  lock = null;
  if (document.hidden) return;
  if (downloading) stayAwake(true);
  emit("signInReturned", true);
});
addEventListener("storage", (e) => { if (e.key === ENTERED) emit("signInReturned", true); });

/** Sends the map's own requests through the worker, which has the tiles that were saved. */
const SCHEME = "openmarks";
export function serveTiles() {
  addProtocol(SCHEME, async ({ url, type }) => {
    const data = await send<ArrayBuffer | ImageBitmap>("tile", { url: url.slice(SCHEME.length + 3) });
    return { data: type === "json" ? (JSON.parse(new TextDecoder().decode(data as ArrayBuffer)) as object) : data };
  });
}
export const throughPhone = (url: string) => ({ url: url.startsWith(`${location.origin}/tiles/`) || url.startsWith("https://tiles.openfreemap.org/") ? `${SCHEME}://${url}` : url });
export const landStyle = async (url: string) => JSON.parse(new TextDecoder().decode(await send<ArrayBuffer>("tile", { url }))) as unknown;

type Manager = InstanceType<typeof mlcontour.DemSource>["manager"];
/** Has contour lines worked out by the worker, from the same heights as the colours. */
export const contourManager: Manager = {
  loaded: Promise.resolve(),
  fetchTile: () => Promise.reject(new Error("Not used.")),
  fetchAndParseTile: () => Promise.reject(new Error("Not used.")),
  fetchContourTile: (z, x, y, options) => send("contours", { z, x, y, options }),
};
