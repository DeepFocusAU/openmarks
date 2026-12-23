import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { beforeEach, expect, test } from "vitest";
import { buildApp } from "../server/app.ts";
import { hashPassword } from "../server/auth.ts";
import { openStore } from "../server/db.ts";
import { Layers } from "../server/layers.ts";
import { Loader } from "../server/loader.ts";
import type { Collection, Mark } from "../shared/types.ts";

const PASSWORD = "correct horse battery";
const hash = await hashPassword(PASSWORD);
let app: ReturnType<typeof buildApp>, call: Awaited<ReturnType<typeof client>>, other: typeof call;
const input = { name: "The Wall", type: "dive site", lat: -33.8, lng: 151.3, description: "", origin: "GPS", confirmed: true, collectionIds: [] as number[] };
const full = { depth: 31.5, notes: "Bring a torch", links: ["https://example.com/wreck"], extra: [{ name: "Bottom", value: "Sand" }] };

async function client(username: string) {
  const r = await app.inject({ method: "POST", url: "/api/login", headers: { "x-openmarks": "1" }, payload: { username, password: PASSWORD } });
  const cookies = { openmarks_session: r.cookies[0]!.value };
  return async (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object | Buffer) =>
    app.inject({ method, url, cookies, headers: { "x-openmarks": "1", ...(Buffer.isBuffer(payload) && { "content-type": "application/octet-stream" }) }, payload });
}
beforeEach(async () => {
  const store = openStore(":memory:");
  for (const name of ["damo", "other"]) store.createUser(name, hash);
  const tmp = (name: string) => mkdtempSync(join(tmpdir(), `${name}-`)), layers = new Layers(tmp("layers"));
  app = buildApp({ store, layers, loader: new Loader(layers, tmp("work")), webDir: "/nonexistent", secureCookies: true });
  [call, other] = [await client("damo"), await client("other")];
});
const add = async (over: object = {}) => (await call("POST", "/api/marks", { ...input, ...over })).json<Mark>();
const collection = async (name: string, more = {}) => (await call("POST", "/api/collections", { name, description: "", ...more })).json<{ id: number }>().id;
const marks = async () => (await call("GET", "/api/marks")).json<Mark[]>();

test("a mark keeps the details that a change leaves out", async () => {
  expect(await add()).toMatchObject({ depth: null, notes: "", links: [], extra: [] });
  const mark = await add(full), url = `/api/marks/${mark.id}`;
  expect(mark).toMatchObject(full);
  // As an older phone app would send it.
  expect((await call("PUT", url, { ...input, name: "Renamed" })).json()).toMatchObject({ ...full, name: "Renamed" });
  await call("POST", "/api/marks/bulk", { ids: [mark.id], type: "reef" });
  expect((await marks()).find((m) => m.id === mark.id)).toMatchObject({ ...full, type: "reef" });
  expect((await call("PUT", url, { ...input, depth: null, notes: "", links: [], extra: [] })).json()).toMatchObject({ depth: null, notes: "", links: [], extra: [] });
});

test("refuses details that aren't usable", async () => {
  for (const bad of [{ depth: "deep" }, { depth: 1e9 }, { links: ["javascript:alert(1)"] }, { links: ["example"] }, { links: "https://example.com" }, { extra: [{ name: "", value: "x" }] }, { extra: { a: 1 } }, { notes: 5 }])
    expect([bad, (await call("POST", "/api/marks", { ...input, ...bad })).statusCode]).toEqual([bad, 400]);
  expect(await marks()).toEqual([]);
});

test("moves marks out of every other collection", async () => {
  const [a, b, c] = [await collection("A"), await collection("B"), await collection("C")];
  const one = await add({ collectionIds: [a, b] }), two = await add({ name: "Two" });
  expect((await call("POST", "/api/marks/bulk", { ids: [one.id, two.id], moveTo: c })).statusCode).toBe(200);
  expect((await marks()).map((m) => m.collectionIds)).toEqual([[c], [c]]);
  expect((await call("POST", "/api/marks/bulk", { ids: [one.id], moveTo: 9999 })).statusCode).toBe(400);
});

test("copies marks with their own photos and documents", async () => {
  const [a, b] = [await collection("A"), await collection("B")];
  const mark = await add({ ...full, collectionIds: [a] });
  const photo = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#123" } }).jpeg().toBuffer();
  await call("POST", `/api/marks/${mark.id}/photos`, photo);
  await call("POST", `/api/marks/${mark.id}/documents?name=notes.txt`, Buffer.from("line one"));
  const [same] = (await call("POST", "/api/marks/copy", { ids: [mark.id] })).json<{ ids: number[] }>().ids;
  const [moved] = (await call("POST", "/api/marks/copy", { ids: [mark.id], collection: b })).json<{ ids: number[] }>().ids;
  await call("DELETE", `/api/marks/${mark.id}`);
  const left = await marks();
  expect(left.map((m) => [m.id, m.name, m.collectionIds])).toEqual([[same, "The Wall-copy", [a]], [moved, "The Wall-copy", [b]]]);
  for (const m of left) {
    expect(m).toMatchObject({ ...full, lat: input.lat, lng: input.lng, documents: [{ name: "notes.txt", size: 8 }] });
    expect((await call("GET", `/api/photos/${m.photoIds[0]}`)).statusCode).toBe(200);
    expect((await call("GET", `/api/documents/${m.documents[0]!.id}`)).body).toBe("line one");
  }
  // Nobody can copy someone else's mark, and one bad number copies nothing.
  expect((await other("POST", "/api/marks/copy", { ids: [same] })).statusCode).toBe(404);
  expect((await call("POST", "/api/marks/copy", { ids: [same, 9999] })).statusCode).toBe(404);
  expect((await call("POST", "/api/marks/copy", { ids: [same], collection: 9999 })).statusCode).toBe(400);
  expect(await marks()).toHaveLength(2);
});

test("collections have colours, kept by a change that leaves them out", async () => {
  const id = await collection("Reefs", { color: "#FF8800", labelColor: "#ffffff" }), url = `/api/collections/${id}`;
  const now = async () => (await call("GET", "/api/collections")).json<Collection[]>().find((c) => c.id === id);
  expect(await now()).toMatchObject({ color: "#ff8800", labelColor: "#ffffff" });
  await call("PUT", url, { name: "Best reefs", description: "x" });
  expect(await now()).toMatchObject({ name: "Best reefs", color: "#ff8800", labelColor: "#ffffff" });
  await call("PUT", url, { name: "Best reefs", description: "x", color: null });
  expect(await now()).toMatchObject({ color: null, labelColor: "#ffffff" });
  expect((await call("PUT", url, { name: "Best reefs", description: "", color: "red;}" })).statusCode).toBe(400);
});
