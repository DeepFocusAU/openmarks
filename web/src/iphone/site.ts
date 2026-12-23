import { get, put } from "./db.ts";

/** Requests to the website, signed in as this phone. Used by the worker and by the service worker. */
export interface SignedIn { username: string; token: string }
export interface Reply { status: number; body: ArrayBuffer; etag: string | null }

/** Read each time, because the worker and the service worker would otherwise miss each other's changes. */
export const signedIn = () => get<SignedIn>("kv", "account");
export const setSignedIn = (a: SignedIn) => put("kv", "account", a);

let awayUntil = 0;
export const away = () => Date.now() < awayUntil || !navigator.onLine;

const NOTHING = new ArrayBuffer(0);
export async function ask(method: string, path: string, send: { body?: BodyInit; json?: boolean; etag?: string; token?: string; wait?: number } = {}): Promise<Reply> {
  const token = send.token ?? (await signedIn())?.token;
  try {
    const r = await fetch(path, {
      // The phone's own sign-in is used, never a cookie left from the website.
      method, body: send.body, credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(send.wait ?? 60_000),
      headers: {
        "x-openmarks": "1", ...(token && { "x-openmarks-device": token }), ...(send.etag && { "if-none-match": send.etag }),
        ...(send.body !== undefined && { "content-type": send.json ? "application/json" : "application/octet-stream" }),
      },
    });
    const body = await r.arrayBuffer();
    awayUntil = 0;
    return { status: r.status, body, etag: r.headers.get("etag") };
  } catch {
    return { status: 0, body: NOTHING, etag: null };
  }
}
export const textOf = (r: Reply) => new TextDecoder().decode(r.body);
export const jsonOf = <T>(r: Reply): T | null => {
  try { return JSON.parse(textOf(r)) as T; } catch { return null; }
};

/** Shared web hosts allow a person only a few requests at once. The newest goes first, because that's what is on screen. */
let free = 2;
const queue: (() => void)[] = [];
/** For the many small requests of a chart. Once one fails, the rest give up straight away for a while instead of each waiting. */
export async function askTile(path: string): Promise<Reply> {
  if (free > 0) free--;
  else await new Promise<void>((go) => queue.push(go));
  try {
    if (away()) return { status: 0, body: NOTHING, etag: null };
    const r = await ask("GET", path, { wait: 30_000 });
    if (r.status === 0) awayUntil = Date.now() + 15_000;
    return r;
  } finally {
    const next = queue.pop();
    if (next) next();
    else free++;
  }
}

/** A photo or document: from the phone if it's here, otherwise fetched and kept. `patient` waits its turn instead of giving up. */
export async function file(name: string, remote: number | null, patient = false): Promise<ArrayBuffer | null> {
  const here = await get<ArrayBuffer>("files", name);
  if (here) return here;
  if (remote === null) return null;
  const path = name.startsWith("documents/") ? `/api/documents/${remote}` : `/api/photos/${remote}${name.endsWith(".thumb") ? "?size=thumb" : ""}`;
  const r = patient ? await ask("GET", path) : await askTile(path);
  if (r.status !== 200) return null;
  await put("files", name, r.body);
  return r.body;
}
