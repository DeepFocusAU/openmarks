/** Checks from outside that a server does what docs/sync.md says. Usage: node test/sync-check.ts <address> <username> <password>. Use an account with no marks. */
import assert from "node:assert/strict";
import sharp from "sharp";
import type { Mark, SyncState } from "../shared/types.ts";
import { Library, type Host } from "../web/src/phone/library.ts";

const [address, username, password] = process.argv.slice(2);
if (!address || !username || !password) throw new Error("Usage: node test/sync-check.ts <address> <username> <password>");
const base = address.replace(/\/+$/, "");
let token = "";
const call = async (method: string, path: string, body?: object | Buffer, headers: Record<string, string> = {}) => {
  const raw = Buffer.isBuffer(body);
  const r = await fetch(base + path, {
    method, redirect: "manual", body: raw ? new Uint8Array(body) : body && JSON.stringify(body),
    headers: { "x-openmarks": "1", ...(token && { "x-openmarks-device": token }), ...(body && { "content-type": raw ? "application/octet-stream" : "application/json" }), ...headers },
  });
  const bytes = Buffer.from(await r.arrayBuffer());
  return { status: r.status, bytes, headers: r.headers, json: <T>() => JSON.parse(bytes.toString()) as T };
};
const state = async () => (await call("GET", "/api/sync")).json<SyncState>();
const step = async (name: string, fn: () => Promise<unknown>) => {
  try {
    await fn();
    console.log(`ok    ${name}`);
  } catch (e) {
    process.exitCode = 1;
    console.log(`WRONG ${name}\n      ${(e as Error).message.split("\n").slice(0, 12).join("\n      ")}`);
  }
};
const mark = { name: "Sync check", type: "reef", lat: -33.8, lng: 151.3, description: "", origin: "", confirmed: false, collectionIds: [] as number[] };
const key = () => crypto.randomUUID();
const jpg = await sharp({ create: { width: 900, height: 700, channels: 3, background: "teal" } }).jpeg().toBuffer();

assert.deepEqual((await call("GET", "/api/health")).json(), { ok: true });
assert.equal((await call("GET", "/api/sync")).status, 401, "needs a sign-in");
const login = await call("POST", "/api/device-login", { username, password, device: "Sync check" });
assert.equal(login.status, 200, login.bytes.toString());
token = login.json<{ token: string }>().token;
assert.equal((await state()).marks.length, 0, "Use an account with no marks.");

await step("a phone can't change who gets in", async () => {
  for (const [m, p] of [["POST", "/api/password"], ["GET", "/api/google"], ["GET", "/api/devices"], ["GET", "/api/people"]] as const) assert.equal((await call(m, p, m === "POST" ? {} : undefined)).status, 403, p);
});
await step("changes need the x-openmarks header", async () => assert.equal((await call("POST", "/api/sync/collections", { key: key(), name: "x" }, { "x-openmarks": "" })).status, 403));
await step("an unchanged library answers 304", async () => {
  const tag = (await call("GET", "/api/sync")).headers.get("etag");
  assert.ok(tag, "no ETag");
  const again = await call("GET", "/api/sync", undefined, { "if-none-match": tag });
  assert.equal(again.status, 304);
  assert.equal(again.bytes.length, 0);
});
await step("the same key makes one mark, and its time is kept", async () => {
  const body = { ...mark, key: key(), createdAt: "2026-01-02T03:04:05.678Z" };
  const [a, b] = [(await call("POST", "/api/sync/marks", body)).json<Mark>(), (await call("POST", "/api/sync/marks", body)).json<Mark>()];
  assert.equal(a.id, b.id);
  assert.equal(a.createdAt, body.createdAt);
  assert.equal((await state()).marks.length, 1);
  const { status } = await call("DELETE", `/api/sync/marks/${a.id}?unchangedSince=${encodeURIComponent(a.updatedAt)}`);
  assert.equal(status, 200);
  assert.equal((await call("POST", "/api/sync/marks", body)).status, 404, "a deleted one isn't made again");
  const next = (await call("POST", "/api/sync/marks", { ...mark, key: key() })).json<Mark>();
  assert.ok(next.id > a.id, `number ${a.id} was used again`);
  await call("DELETE", `/api/sync/marks/${next.id}?unchangedSince=${encodeURIComponent(next.updatedAt)}`);
});
await step("a time in the future becomes now", async () => {
  const m = (await call("POST", "/api/sync/marks", { ...mark, key: key(), createdAt: "2099-01-01T00:00:00.000Z" })).json<Mark>();
  assert.ok(Date.parse(m.createdAt) < Date.now() + 600_000);
  await call("DELETE", `/api/sync/marks/${m.id}?unchangedSince=${encodeURIComponent(m.updatedAt)}`);
});
await step("a mark changed since is refused with 409", async () => {
  const m = (await call("POST", "/api/sync/marks", { ...mark, key: key() })).json<Mark>();
  const n = (await call("PUT", `/api/sync/marks/${m.id}`, { ...mark, name: "Second", unchangedSince: m.updatedAt })).json<Mark>();
  assert.equal(n.name, "Second");
  assert.notEqual(n.updatedAt, m.updatedAt);
  assert.equal((await call("PUT", `/api/sync/marks/${m.id}`, { ...mark, unchangedSince: m.updatedAt })).status, 409);
  assert.equal((await call("DELETE", `/api/sync/marks/${m.id}?unchangedSince=${encodeURIComponent(m.updatedAt)}`)).status, 409);
  await call("DELETE", `/api/sync/marks/${m.id}?unchangedSince=${encodeURIComponent(n.updatedAt)}`);
});
await step("errors are JSON with a sentence", async () => {
  const r = await call("POST", "/api/sync/marks", { ...mark, lat: 200, key: key() });
  assert.equal(r.status, 400);
  assert.ok(r.json<{ error: string }>().error);
});

// The app's own library, against the real server, losing every third reply.
await step("the app's own sync works, even when replies go missing", async () => {
  let n = 0, saved: string | null = null;
  const files: Record<string, Buffer> = { photo: jpg, doc: Buffer.from("hello") };
  const host: Host = {
    load: async () => saved, save: async (j) => { saved = j; },
    // Every fourth: a sync with nothing to do makes three requests, so losing every third would fail them all.
    http: async (method, path, send = {}) => {
      const r = await call(method, path, send.file ? files[send.file] : (send.json as object | undefined), send.etag ? { "if-none-match": send.etag } : {});
      return n++ % 4 === 2 ? { status: 0, body: "" } : { status: r.status, body: r.bytes.toString(), etag: r.headers.get("etag") ?? undefined };
    },
  };
  const lib = new Library(host);
  await lib.open();
  await lib.sync();
  const col = await lib.saveCollection({ name: "Sync check", description: "x" });
  const m = await lib.saveMark({ ...mark, type: "reef", collectionIds: [col] });
  await lib.addPhoto(m.id, async () => "photo");
  await lib.addDocument(m.id, { name: "a.txt", mime: "text/plain", size: 5 }, async () => "doc");
  await lib.saveMark({ ...lib.marks[0]!, description: "Edited" }, m.id);
  for (let i = 0; i < 20 && (lib.status.pending || lib.status.phase !== "idle"); i++) await lib.sync();
  assert.deepEqual({ phase: lib.status.phase, pending: lib.status.pending, notices: lib.status.notices }, { phase: "idle", pending: 0, notices: [] });
  const s = await state();
  assert.equal(s.marks.length, 1);
  assert.equal(s.marks[0]!.description, "Edited");
  assert.deepEqual([s.marks[0]!.photoIds.length, s.marks[0]!.documents.length, s.collections.length], [1, 1, 2]);
  assert.equal((await call("GET", `/api/documents/${s.marks[0]!.documents[0]!.id}`)).bytes.toString(), "hello");
  assert.equal((await sharp((await call("GET", `/api/photos/${s.marks[0]!.photoIds[0]}?size=thumb`)).bytes).metadata()).width, 480);
  await lib.deleteMark(m.id);
  await lib.deleteCollection(col);
  for (let i = 0; i < 20 && (lib.status.pending || lib.status.phase !== "idle"); i++) await lib.sync();
  assert.deepEqual([(await state()).marks.length, (await state()).collections.length], [0, 1]);
});

const area = "bounds=151.2,-33.9,151.4,-33.7";
for (const l of (await state()).layers)
  await step(`packs of ${l.name} match its size and its tiles`, async () => {
    const want = (await call("GET", `/api/sync/size?${area}`)).json<{ layers: { id: string; tiles: number; bytes: number }[] }>().layers.find((x) => x.id === l.id)!;
    let after = "", tiles = 0, bytes = 0;
    for (let more = true; more;) {
      const { bytes: pack, status } = await call("GET", `/api/sync/pack/${l.id}?${area}${after && `&after=${after}`}`);
      assert.equal(status, 200);
      const length = pack.readUInt32BE(0), head = JSON.parse(pack.subarray(4, 4 + length).toString()) as { more: boolean; tiles: [number, number, number, number][] };
      let at = 4 + length;
      for (const [z, x, y, size] of head.tiles) {
        if (tiles++ % 25 === 0) assert.ok((await call("GET", `/api/sync/tile/${l.id}/${z}/${x}/${y}`)).bytes.equals(pack.subarray(at, at + size)), `tile ${z}/${x}/${y} differs`);
        at += size;
        bytes += size;
        after = `${z}/${x}/${y}`;
      }
      assert.equal(at, pack.length);
      more = head.more;
    }
    assert.deepEqual({ tiles, bytes }, { tiles: want.tiles, bytes: want.bytes });
    assert.equal((await call("GET", `/api/sync/tile/${l.id}/${l.maxzoom}/0/0`)).status, 204);
  });
await step("signing out ends the token", async () => {
  assert.equal((await call("DELETE", "/api/sync/device")).status, 200);
  assert.equal((await call("GET", "/api/sync")).status, 401);
});
