import type { ChartLayer } from "../../../shared/types.ts";
import { contourTile, depths, forget, forgetSeen, heights, imageTile, land, setLayers } from "./charts.ts";
import { picture } from "../heights.ts";
import * as db from "./db.ts";
import * as downloads from "./downloads.ts";
import { forgetFiles, keep, read, type Wanted, write } from "./files.ts";
import { ask, jsonOf, setSignedIn, signedIn, textOf } from "./site.ts";

/** Does the iPhone app's work away from the page, so that the chart stays smooth. The Android app does the same in Kotlin: see Bridge.kt. */
const post = (message: object, move: Transferable[] = []) => (self as unknown as Worker).postMessage(message, move);
downloads.onAreas((list) => post({ event: "maps", value: list }));

const account = async () => {
  const a = await signedIn();
  return a ? { server: location.origin, username: a.username } : null;
};
async function enter(proof: object) {
  const failed = (status: number, error: string | null) => ({ status, error, account: null });
  const r = await ask("POST", "/api/device-login", { body: JSON.stringify(proof), json: true, token: "" }), found = jsonOf<{ username?: string; token?: string; error?: string }>(r);
  if (r.status !== 200 || !found?.token || !found.username) return failed(r.status, found?.error ?? null);
  // The marks here, and changes not sent yet, belong to one person. They can't be handed to another by signing in again.
  const mine = (await signedIn())?.username, name = found.username;
  if (mine !== undefined && mine.toLowerCase() !== name.toLowerCase()) {
    await ask("DELETE", "/api/sync/device", { token: found.token });
    return failed(403, `That signed in as ${name}, but this phone holds ${mine}'s marks. Sign in as ${mine}, or sign out below first.`);
  }
  await setSignedIn({ username: name, token: found.token });
  return { status: 200, error: null, account: await account() };
}

const calls: Record<string, (a: never) => unknown> = {
  account,
  enter: ({ proof }: { proof: object }) => enter(proof),
  async signOut() {
    await ask("DELETE", "/api/sync/device", { wait: 8000 });
    await downloads.clearAreas();
    await db.clear();
    forgetFiles();
    forgetSeen();
    await setLayers([]);
  },
  "library.load": async () => (await db.get<string>("kv", "library")) ?? null,
  "library.save": ({ json }: { json: string }) => db.put("kv", "library", json).catch((e: Error) => {
    console.error(e);
    throw new Error("This couldn't be saved. Check that the phone has free space.");
  }),
  async http({ method, path, json, file, etag }: { method: string; path: string; json?: unknown; file?: string; etag?: string }) {
    let body: BodyInit | undefined = json === undefined ? undefined : JSON.stringify(json);
    if (file !== undefined) {
      const data = await read(file);
      // Told as an error of this one change, because trying again wouldn't bring the file back.
      if (!data) return { status: 410, body: JSON.stringify({ error: "The file is no longer on this phone." }) };
      body = data;
    }
    const r = await ask(method, path, { body, json: file === undefined, etag, wait: file === undefined ? 60_000 : 300_000 });
    if (file?.startsWith("send/")) await db.remove("files", [file]);
    return { status: r.status, body: textOf(r), etag: r.etag ?? undefined };
  },
  put: ({ name, data }: { name: string; data: ArrayBuffer }) => write(name, data),
  read: ({ name }: { name: string }) => read(name),
  async layers({ layers }: { layers: ChartLayer[] }) {
    await setLayers(layers);
    downloads.setLayerIds(layers.map((l) => l.id));
  },
  depth: ({ points }: { points: [number, number][] }) => depths(points),
  files({ photos, documents }: { photos: Wanted[]; documents: Wanted[] }) {
    void keep(photos, documents).catch((e: Error) => console.warn("Photos and documents weren't all copied", e));
    return downloads.nudge();
  },
  "maps.list": () => downloads.list(),
  "maps.size": ({ bounds }: { bounds: ChartLayer["bounds"] }) => downloads.size(bounds),
  "maps.add": async ({ name, bounds }: { name: string; bounds: ChartLayer["bounds"] }) => { await downloads.add(name, bounds); return downloads.list(); },
  "maps.resume": async ({ id }: { id: number }) => { await downloads.resume(id); return downloads.list(); },
  "maps.stop": async ({ id }: { id: number }) => { await downloads.stop(id); return downloads.list(); },
  "maps.remove": async ({ id }: { id: number }) => { await downloads.removeArea(id); return downloads.list(); },
  contours: ({ z, x, y, options }: { z: number; x: number; y: number; options: Parameters<typeof contourTile>[3] }) => contourTile(z, x, y, options),
  async tile({ url }: { url: string }) {
    if (!url.startsWith(location.origin)) return land(url);
    const parts = new URL(url).pathname.replace(/\.webp$/, "").split("/").slice(2), [z, x, y] = parts.slice(-3).map(Number) as [number, number, number];
    if (parts[0] !== "depth") return imageTile(decodeURIComponent(parts[1]!), z, x, y);
    return createImageBitmap(picture(await heights(z, x, y)), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  },
};

const ready = downloads.load();
self.onmessage = async ({ data }: MessageEvent<{ id: number; method: string; args: object }>) => {
  const { id, method, args } = data;
  try {
    await ready;
    const call = calls[method];
    if (!call) throw new Error(`Unknown request ${method}`);
    const value = await call(args as never);
    post({ id, value }, value instanceof ImageBitmap ? [value] : []);
  } catch (e) {
    const { message, status } = e as Error & { status?: number };
    if (status !== 404) console.warn(`${method} failed`, e);
    post({ id, error: message || "Something went wrong on this phone. Try again.", status });
  }
};
forget();
