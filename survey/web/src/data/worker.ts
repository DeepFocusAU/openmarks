import { answer, type Call } from "../rpc.ts";
import { derive, inspect, load, reopen, type Choices, type Derive, type Job, type Named } from "./load.ts";
import { Waterfall, type Piece } from "./waterfall.ts";
import { earth, geotiff, type Out } from "./export.ts";
import { figures, find, Stored, type Kept, type Search } from "./stored.ts";
import { bundle, type Tile } from "./tiles.ts";

/** Reads and works through survey files, however long it takes, while the page and the map carry on. */
const PACK = 2 << 20, PIECE = 6 << 20;
const post = async (path: string, body: Uint8Array | object) => {
  const raw = body instanceof Uint8Array;
  for (let go = 0; ; go++) {
    const r = await fetch(path, { method: "POST", headers: { "x-openmarks": "1", "content-type": raw ? "application/octet-stream" : "application/json" }, body: raw ? (body as BodyInit) : JSON.stringify(body) }).catch(() => null);
    if (r?.ok) return;
    // Hosts can be busy for a moment, and connections drop. An hour's work isn't thrown away for that.
    if ((!r || r.status === 429 || r.status >= 500) && go < 6) {
      await new Promise((ok) => setTimeout(ok, 1000 * 2 ** go));
      continue;
    }
    const said = await r?.json().then((j: { error?: string }) => j.error, () => null);
    throw new Error(said ?? (r ? "The server didn't accept the survey." : "The connection to the server was lost."));
  }
};
let webp: Promise<boolean> | undefined;
/** Safari can't write WebP, so there pictures are kept as PNG. */
const canWebp = () => (webp ??= new OffscreenCanvas(1, 1).convertToBlob({ type: "image/webp" }).then((b) => b.type === "image/webp", () => false));

const get = (id: number) => async (z: number, x: number, y: number) => {
  const r = await fetch(`/tiles/survey/${id}/grid/${z}/${x}/${y}`);
  if (r.status === 404 || r.status === 204) return null;
  if (!r.ok) throw new Error("The survey's data couldn't be read. Try again.");
  const b = new Uint8Array(await r.arrayBuffer());
  return b.length ? b : null;
};

let fall: Waterfall | undefined;
answer({
  /** Opens a side scan recording to look through. The rest are asked of the one that's open. */
  async fall({ of, files, laid }: { of: number; files: { name: string; size: number }[]; laid: { swap: boolean; layback: number } }, { abort, tell }: Call) {
    const all = files.reduce((n, f) => n + f.size, 0), got: Named[] = [];
    let done = 0;
    for (const [n, f] of files.entries()) {
      const r = await fetch(`/api/datasets/${of}/original/${n}`, { signal: abort });
      if (!r.ok) throw new Error("The recording couldn't be fetched. Try again.");
      const parts: BlobPart[] = [], tape = r.body!.getReader();
      for (let p = await tape.read(); !p.done; p = await tape.read()) {
        parts.push(p.value);
        tell(((done += p.value.length) / all) * 0.6);
      }
      got.push({ name: f.name, data: new Blob(parts) });
    }
    const { log, mosaic, track } = await reopen(got, laid, (f) => tell(0.6 + f * 0.4));
    return (fall = new Waterfall(log, mosaic, track)).about;
  },
  strip: (o: Piece) => fall!.strip(o),
  where: ({ x, y }: { x: number; y: number }) => fall!.where(x, y),
  seen: ({ points }: { points: [number, number][] }) => points.map((p) => fall!.seen(p)),
  find: ({ of, search, readings }: { of: Kept; search: Search; readings: boolean }, { abort, tell }: Call) => find(new Stored(of, get(of.id)), search, readings, tell, () => abort.aborted),
  /** Files of a layer for other software. */
  async earth({ of, out }: { of: Kept; out: Out }, { abort, tell }: Call) {
    const picture = async (z: number, x: number, y: number) => {
      const r = await fetch(`/tiles/survey/${of.id}/picture/${z}/${x}/${y}`);
      if (r.status === 404 || r.status === 204) return null;
      if (!r.ok) throw new Error("The survey's data couldn't be read. Try again.");
      return createImageBitmap(await r.blob());
    };
    return (await earth(new Stored(of, get(of.id)), out, picture, tell, () => abort.aborted)).buffer;
  },
  geotiff: async ({ of }: { of: Kept }, { abort, tell }: Call) => (await geotiff(new Stored(of, get(of.id)), tell, () => abort.aborted)).buffer,
  /** For the finest survey that has something there. */
  async figures({ of, ring, level }: { of: Kept[]; ring: [number, number][]; level: number | null }) {
    for (const k of of) {
      const f = await figures(new Stored(k, get(k.id)), ring, level);
      if (f) return { id: k.id, ...f };
    }
    return null;
  },
  inspect: ({ files, near }: { files: Named[]; near: [number, number] }) => inspect(files, near),
  async load({ id, files, choices, derived }: { id: number; files: Named[]; choices: Choices; derived?: Derive }, { abort, tell }: Call) {
    let waiting: Tile[] = [], size = 0, last = 0;
    const sending = new Set<Promise<void>>();
    let failed: Error | null = null;
    const push = async () => {
      if (!waiting.length) return;
      const body = bundle(waiting);
      [waiting, size] = [[], 0];
      const p = post(`/api/datasets/${id}/tiles`, body).catch((e: Error) => { failed = e; }).finally(() => sending.delete(p));
      sending.add(p);
      // Two on their way at once keeps a slow connection busy without filling the memory.
      if (sending.size >= 2) await Promise.race(sending);
    };
    const progress = (step: string, fraction: number) => {
      if (Date.now() - last < 150) return;
      last = Date.now();
      tell({ step, fraction });
    };
    const job: Job = {
      progress: (step, f) => progress(step, f * 0.85),
      stopped: () => abort.aborted || failed !== null,
      async encode(picture, side) {
        const c = new OffscreenCanvas(side, side);
        c.getContext("2d")!.putImageData(new ImageData(picture as Uint8ClampedArray<ArrayBuffer>, side), 0, 0);
        return new Uint8Array(await (await c.convertToBlob((await canWebp()) ? { type: "image/webp", quality: 0.86 } : { type: "image/png" })).arrayBuffer());
      },
      async keep(tile) {
        if (failed) throw failed;
        waiting.push(tile);
        size += tile[4].length;
        if (size > PACK || waiting.length > 200) await push();
      },
    };
    const result = await (derived ? derive(derived, get, job) : load(files, choices, job)).catch((e: Error) => { throw failed ?? e; });
    await push();
    await Promise.all(sending);
    if (failed) throw failed;
    // The files themselves are kept beside what was made from them, so nothing in them is ever lost.
    const real = result.facts.files.map((f) => files.find((g) => g.name === f.name)!), also = files.filter((f) => !real.includes(f)), all = choices.borrowed ? [] : [...real, ...also], bytes = all.reduce((n, f) => n + f.data.size, 0);
    let sent = 0;
    for (const [n, f] of all.entries()) for (let at = 0; at < f.data.size; at += PIECE) {
      if (abort.aborted) throw new Error("Stopped.");
      const piece = new Uint8Array(await f.data.slice(at, at + PIECE).arrayBuffer());
      await post(`/api/datasets/${id}/original/${n}?at=${at}`, piece);
      sent += piece.length;
      progress("Saving the original", 0.85 + (sent / bytes) * 0.15);
    }
    await post(`/api/datasets/${id}/ready`, { facts: { ...result.facts, files: all.map((f) => ({ name: f.name, size: f.data.size })) }, boundary: result.boundary });
  },
});
