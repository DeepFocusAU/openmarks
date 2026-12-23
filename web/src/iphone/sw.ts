import { get } from "./db.ts";
import { file } from "./site.ts";

/** Lets the iPhone app open without a connection, and gives its pages the photos that are on the phone. */
declare const SHELL: string[];
declare const VERSION: string;
interface Waits extends Event { waitUntil(p: Promise<unknown>): void }
interface Fetches extends Waits { request: Request; respondWith(r: Promise<Response>): void }
const sw = self as unknown as {
  addEventListener(type: "install" | "activate", fn: (e: Waits) => void): void;
  addEventListener(type: "fetch", fn: (e: Fetches) => void): void;
  addEventListener(type: "message", fn: (e: MessageEvent<string>) => void): void;
  skipWaiting(): Promise<void>;
  clients: { claim(): Promise<void> };
};
const PREFIX = "openmarks-app-", CACHE = PREFIX + VERSION, HOME = SHELL[0]!;

sw.addEventListener("install", (e) => e.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  // Files named after their contents can come from the browser's own store. The rest are always asked for.
  await cache.addAll(SHELL.map((url) => new Request(url, { cache: url.includes("/assets/") ? "default" : "reload" })));
})()));
sw.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
  await sw.clients.claim();
})()));
sw.addEventListener("message", (e) => {
  if (e.data === "version") e.ports[0]?.postMessage(VERSION);
  if (e.data === "take over") void sw.skipWaiting();
});

const TYPES: [number, string][] = [[0x89, "image/png"], [0x52, "image/webp"]];
async function kept(name: string, id: number): Promise<Response> {
  const remote = id > 0 ? id : ((await get<Record<string, number>>("kv", "remotes"))?.[name.replace(/\.\w+$/, "")] ?? null);
  const data = await file(name, remote);
  if (!data) return new Response(null, { status: 404 });
  const type = name.startsWith("photos/") ? TYPES.find(([first]) => first === new Uint8Array(data, 0, 1)[0])?.[1] ?? "image/jpeg" : "application/octet-stream";
  return new Response(data, { headers: { "content-type": type, "x-content-type-options": "nosniff", "cache-control": "no-store" } });
}
sw.addEventListener("fetch", (e) => {
  const { request } = e, url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin) return;
  const item = /^\/api\/(photos|documents)\/(-?\d+)$/.exec(url.pathname);
  if (item) return e.respondWith(kept(`${item[1]}/${item[2]}${item[1] === "documents" ? "" : url.searchParams.get("size") === "thumb" ? ".thumb" : ".jpg"}`, Number(item[2])));
  const path = request.mode === "navigate" ? HOME : url.pathname;
  if (SHELL.includes(path)) e.respondWith(caches.open(CACHE).then((c) => c.match(path)).then((r) => r ?? fetch(request)));
});
