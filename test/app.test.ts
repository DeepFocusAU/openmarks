import Database from "better-sqlite3";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "../server/app.ts";
import { hashPassword, LoginThrottle } from "../server/auth.ts";
import { openStore, type Store } from "../server/db.ts";
import { Layers, project } from "../server/layers.ts";
import { Loader } from "../server/loader.ts";
import { decodeTerrarium, encodeTerrarium, TILE } from "../server/terrarium.ts";
import type { Collection, Mark } from "../shared/types.ts";

const PASSWORD = "correct horse battery";
const hash = await hashPassword(PASSWORD);
let store: Store, app: ReturnType<typeof buildApp>;
const tmp = (name: string) => mkdtempSync(join(tmpdir(), `${name}-`));
let layers: Layers, loader: Loader;

beforeEach(() => {
  store = openStore(":memory:");
  store.createUser("damo", hash);
  store.createUser("other", hash);
  layers = new Layers(tmp("layers"));
  loader = new Loader(layers, tmp("work"));
  app = buildApp({ store, layers, loader, webDir: "/nonexistent", secureCookies: true });
});

async function client(username: string) {
  const r = await app.inject({ method: "POST", url: "/api/login", headers: { "x-openmarks": "1" }, payload: { username, password: PASSWORD } });
  const cookies = { openmarks_session: r.cookies[0]!.value };
  return async (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object | Buffer, headers = {}) =>
    app.inject({ method, url, cookies, headers: { "x-openmarks": "1", ...(Buffer.isBuffer(payload) && { "content-type": "application/octet-stream" }), ...headers }, payload });
}
const input = { name: "The Wall", type: "dive site", lat: -33.8, lng: 151.3, description: "", origin: "GPS", confirmed: true, collectionIds: [] as number[] };

describe("sign-in", () => {
  test("is needed for everything", async () => {
    for (const url of ["/api/marks", "/%61pi/marks", "/tiles/depth/1/1/1.webp", "/%74iles/depth/1/1/1.webp", "/api/photos/1", "/api/layers"])
      expect((await app.inject({ url })).statusCode).toBe(401);
  });
  test("sets a locked-down cookie and can be ended", async () => {
    const r = await app.inject({ method: "POST", url: "/api/login", headers: { "x-openmarks": "1" }, payload: { username: "DAMO", password: PASSWORD } });
    expect(r.cookies[0]).toMatchObject({ httpOnly: true, secure: true, sameSite: "Strict" });
    const call = await client("damo");
    expect((await call("GET", "/api/me")).json()).toMatchObject({ username: "damo" });
    await call("POST", "/api/logout");
    expect((await call("GET", "/api/me")).statusCode).toBe(401);
  });
  test("refuses requests without the app's header", async () => {
    expect((await app.inject({ method: "POST", url: "/api/login", payload: { username: "damo", password: PASSWORD } })).statusCode).toBe(403);
  });
  test("slows down after repeated failures", async () => {
    const t = new LoginThrottle(3);
    for (let i = 0; i < 3; i++) t.fail(["a"], 0);
    expect(t.waitSeconds(["a"], 0)).toBe(2);
    for (let i = 0; i < 20; i++) t.fail(["a"], 0);
    expect(t.waitSeconds(["a"], 0)).toBe(900);
    expect(t.waitSeconds(["b"], 0)).toBe(0);
  });
  test("changing the password signs out other devices", async () => {
    const [here, there] = [await client("damo"), await client("damo")];
    expect((await here("POST", "/api/password", { current: "wrong", next: "a new long password" })).statusCode).toBe(400);
    expect((await here("POST", "/api/password", { current: PASSWORD, next: "short" })).statusCode).toBe(400);
    expect((await here("POST", "/api/password", { current: PASSWORD, next: "a new long password" })).statusCode).toBe(200);
    expect((await here("GET", "/api/me")).statusCode).toBe(200);
    expect((await there("GET", "/api/me")).statusCode).toBe(401);
  });
});

describe("marks and collections", () => {
  test("every mark belongs somewhere", async () => {
    const call = await client("damo");
    const col = (await call("POST", "/api/collections", { name: "Sydney" })).json().id as number;
    const cols = (await call("GET", "/api/collections")).json() as Collection[];
    const unsorted = cols.find((c) => c.isDefault)!.id;
    const loose = (await call("POST", "/api/marks", input)).json() as Mark;
    expect(loose.collectionIds).toEqual([unsorted]);
    const both = (await call("POST", "/api/marks", { ...input, collectionIds: [col, unsorted] })).json() as Mark;
    expect(both.collectionIds.sort()).toEqual([unsorted, col].sort());
    const filed = (await call("POST", "/api/marks", { ...input, collectionIds: [col] })).json() as Mark;
    expect((await call("DELETE", `/api/collections/${col}`)).statusCode).toBe(200);
    const after = (await call("GET", "/api/marks")).json() as Mark[];
    expect(after).toHaveLength(3);
    expect(after.find((m) => m.id === filed.id)!.collectionIds).toEqual([unsorted]);
    expect((await call("DELETE", `/api/collections/${unsorted}`)).statusCode).toBe(404);
    expect((await call("POST", "/api/collections", { name: "unsorted" })).statusCode).toBe(409);
  });
  test("marks a browser already has aren't sent again", async () => {
    const call = await client("damo");
    await call("POST", "/api/marks", input);
    const first = await call("GET", "/api/marks"), tag = first.headers.etag as string;
    const ask = () => call("GET", "/api/marks", undefined, { "if-none-match": tag });
    expect((await ask()).statusCode).toBe(304);
    await call("POST", "/api/marks", input);
    const next = await ask();
    expect(next.statusCode).toBe(200);
    expect(next.json()).toHaveLength(2);
  });
  test("bad marks are refused", async () => {
    const call = await client("damo");
    for (const bad of [{ name: " " }, { lat: 91 }, { lng: "x" }, { type: "boat" }, { collectionIds: [999] }])
      expect((await call("POST", "/api/marks", { ...input, ...bad })).statusCode).toBe(400);
    expect((await call("GET", "/api/marks")).json()).toEqual([]);
  });
  test("users can't reach each other's things", async () => {
    const [a, b] = [await client("damo"), await client("other")];
    const mark = (await a("POST", "/api/marks", input)).json() as Mark;
    const jpg = await sharp({ create: { width: 9, height: 9, channels: 3, background: "red" } }).jpeg().toBuffer();
    const photo = (await a("POST", `/api/marks/${mark.id}/photos`, jpg)).json().id;
    expect((await a("GET", `/api/photos/${photo}`)).rawPayload).toEqual(jpg);
    expect((await a("GET", `/api/photos/${photo}?size=thumb`)).headers["content-type"]).toBe("image/jpeg");
    expect((await b("GET", "/api/marks")).json()).toEqual([]);
    for (const r of [
      b("PUT", `/api/marks/${mark.id}`, input), b("DELETE", `/api/marks/${mark.id}`), b("GET", `/api/photos/${photo}`), b("DELETE", `/api/photos/${photo}`),
      b("POST", `/api/marks/${mark.id}/photos`, jpg), b("POST", "/api/marks/bulk", { ids: [mark.id], delete: true }),
    ]) expect((await r).statusCode).toBe(404);
    expect((await b("POST", "/api/export", { format: "gpx", markIds: [mark.id] })).statusCode).toBe(400);
    expect((await b("POST", "/api/marks", { ...input, collectionIds: mark.collectionIds })).statusCode).toBe(400);
  });
  test("bulk changes", async () => {
    const call = await client("damo");
    const col = (await call("POST", "/api/collections", { name: "Sydney" })).json().id as number;
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push(((await call("POST", "/api/marks", input)).json() as Mark).id);
    await call("POST", "/api/marks/bulk", { ids: ids.slice(0, 2), addCollection: col, type: "reef", confirmed: false });
    const marks = (await call("GET", "/api/marks")).json() as Mark[];
    expect(marks.filter((m) => m.type === "reef" && !m.confirmed && m.collectionIds.join() === String(col))).toHaveLength(2);
    await call("POST", "/api/marks/bulk", { ids, delete: true });
    expect((await call("GET", "/api/marks")).json()).toEqual([]);
  });
  test("photos that aren't images are refused", async () => {
    const call = await client("damo");
    const mark = (await call("POST", "/api/marks", input)).json() as Mark;
    for (const bad of ["not a photo", "<svg xmlns='http://www.w3.org/2000/svg' width='9' height='9'><script/></svg>"])
      expect((await call("POST", `/api/marks/${mark.id}/photos`, Buffer.from(bad))).statusCode).toBe(400);
  });
});

test("importing twice adds nothing the second time", async () => {
  const call = await client("damo");
  const gpx = Buffer.from(`<gpx><wpt lat="-33" lon="151"><name>A</name></wpt><wpt lat="-33" lon="151"><name>A</name></wpt><wpt lat="-33.1" lon="151"><name>A</name></wpt></gpx>`);
  const url = "/api/import?newCollection=Old%20marks&type=wreck&confirmed=1&origin=Mate";
  expect((await call("POST", url, gpx)).json()).toMatchObject({ added: 2, skipped: 1 });
  expect((await call("POST", url, gpx)).json()).toMatchObject({ added: 0, skipped: 3 });
  await call("POST", url.replace("Old", "New"), gpx);
  expect(((await call("GET", "/api/collections")).json() as { name: string }[]).map((c) => c.name)).toContain("New marks");
  expect(((await call("GET", "/api/marks")).json() as Mark[]).map((m) => m.collectionIds.length)).toEqual([2, 2]);
  expect(((await call("GET", "/api/marks")).json() as Mark[])[0]).toMatchObject({ type: "wreck", confirmed: true, origin: "Mate" });
});

describe("depth", () => {
  test("terrarium encoding survives, including gaps", () => {
    const v = Float32Array.from([-12.5, 0, NaN, -4999.5, 300]);
    expect([...decodeTerrarium(encodeTerrarium(v), 3)]).toEqual([...v]);
  });
  test("prefers the finer survey, fills gaps from the coarser one, and stays level across tiles", async () => {
    const dir = tmp("depth");
    const make = async (id: string, maxzoom: number, value: (px: number, py: number) => number, tiles: [number, number][]) => {
      const db = new Database(join(dir, `${id}.mbtiles`));
      db.exec("CREATE TABLE metadata (name, value); CREATE TABLE tiles (zoom_level, tile_column, tile_row, tile_data)");
      for (const [k, v] of Object.entries({ name: id, minzoom: maxzoom, maxzoom })) db.prepare("INSERT INTO metadata VALUES (?, ?)").run(k, String(v));
      for (const [x, y] of tiles) {
        const g = new Float32Array(TILE * TILE).map((_, i) => value(x * TILE + (i % TILE), y * TILE + Math.floor(i / TILE)));
        const png = await sharp(encodeTerrarium(g), { raw: { width: TILE, height: TILE, channels: 3 } }).png().toBuffer();
        db.prepare("INSERT INTO tiles VALUES (?, ?, ?, ?)").run(maxzoom, x, 2 ** maxzoom - 1 - y, png);
      }
      db.close();
    };
    await make("coarse", 1, (px) => -px, [[0, 0], [1, 0], [0, 1], [1, 1]]);
    await make("fine", 2, (px) => (px < 100 ? NaN : -5000), [[0, 0]]);
    const depth = new Layers(dir);
    const toLngLat = (px: number, py: number): [number, number] => {
      const n = Math.PI * (1 - (2 * py) / 2048);
      return [(px / 2048) * 360 - 180, (Math.atan(Math.sinh(n)) * 180) / Math.PI];
    };
    const [p, q, r] = await depth.sample([toLngLat(50, 300), toLngLat(300, 300), toLngLat(1024, 300)]);
    expect(p).toMatchObject({ source: "coarse" });
    expect(p!.elevation).toBeCloseTo(-24.5, 1);
    expect(q).toEqual({ elevation: -5000, source: "fine" });
    // Halfway between the last column of one tile (-511) and the first of the next (-512).
    expect(r!.elevation).toBeCloseTo(-511.5, 1);
    const { data, info } = await sharp(await depth.depthTile(2, 0, 0)).raw().toBuffer({ resolveWithObject: true });
    const g = decodeTerrarium(data, info.channels);
    expect([g[50], g[300]]).toEqual([-24.75, -5000]);
    expect(project(0, 0, 0)).toEqual([256, 256]);
  });
});

describe("people", () => {
  const post = (url: string, payload: object) => app.inject({ method: "POST", url, headers: { "x-openmarks": "1" }, payload });
  const next = "another long password";
  test("nobody can join without a good invite", async () => {
    for (const token of [undefined, "", "guess", 5, null]) {
      expect((await post("/api/invite", { token })).statusCode).toBe(404);
      expect((await post("/api/join", { token, username: "sam", password: next })).statusCode).toBe(404);
    }
    const n = store.listUsers().length, call = await client("damo");
    const { token } = (await call("POST", "/api/invites", { note: "Old" })).json();
    store.db.prepare("UPDATE invites SET expires_at = 1").run();
    expect((await post("/api/join", { token, username: "sam", password: next })).statusCode).toBe(404);
    const second = (await call("POST", "/api/invites", { note: "Oops" })).json();
    const [invite] = (await call("GET", "/api/people")).json().invites;
    expect(invite).toMatchObject({ note: "Oops", token: second.token });
    // The one that expired is gone, not just hidden.
    expect(store.db.prepare("SELECT count(*) FROM invites").pluck().get()).toBe(1);
    await call("DELETE", `/api/invites/${invite.id}`);
    expect((await post("/api/join", { token: second.token, username: "sam", password: next })).statusCode).toBe(404);
    expect(store.listUsers()).toHaveLength(n);
  });
  test("an invite makes one login, with its own marks, and access can be turned off", async () => {
    const call = await client("damo");
    await call("POST", "/api/marks", input);
    const { token } = (await call("POST", "/api/invites", { note: "Sam" })).json();
    expect((await post("/api/invite", { token })).statusCode).toBe(200);
    expect((await post("/api/join", { token, username: "DAMO", password: next })).statusCode).toBe(409);
    expect((await post("/api/join", { token, username: "sam", password: "short" })).statusCode).toBe(400);
    const both = await Promise.all(["sam", "eve"].map((username) => post("/api/join", { token, username, password: next })));
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 404]);
    const joined = both.find((r) => r.statusCode === 200)!, name = joined.json().username as string;
    const cookies = { openmarks_session: joined.cookies[0]!.value };
    const as = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) => app.inject({ method, url, cookies, headers: { "x-openmarks": "1" }, payload });
    expect((await as("GET", "/api/me")).json()).toEqual({ username: name, admin: false });
    expect((await as("GET", "/api/marks")).json()).toEqual([]);
    for (const [m, u] of [["GET", "/api/people"], ["POST", "/api/invites"], ["DELETE", "/api/invites/1"], ["PUT", "/api/people/1"], ["DELETE", "/api/layers/x"]] as const)
      expect((await as(m, u, m === "GET" ? undefined : {})).statusCode, u).toBe(403);
    const { people } = (await call("GET", "/api/people")).json();
    const [me, them] = [people.find((p: { admin: boolean }) => p.admin), people.find((p: { username: string }) => p.username === name)];
    expect((await call("PUT", `/api/people/${me.id}`, { active: false })).statusCode).toBe(400);
    expect((await call("PUT", `/api/people/${them.id}`, { active: false })).statusCode).toBe(200);
    expect((await as("GET", "/api/me")).statusCode).toBe(401);
    expect((await post("/api/login", { username: name, password: next })).statusCode).toBe(403);
    await call("PUT", `/api/people/${them.id}`, { active: true });
    expect((await post("/api/login", { username: name, password: next })).statusCode).toBe(200);
  });
});

describe("documents", () => {
  test("are kept with their mark, and only its owner can reach them", async () => {
    const call = await client("damo"), mark = (await call("POST", "/api/marks", input)).json() as Mark, bytes = Buffer.from("%PDF-1.7 test");
    const add = (name: string, body: Buffer = bytes) => call("POST", `/api/marks/${mark.id}/documents?name=${encodeURIComponent(name)}`, body);
    const doc = (await add("C:\\survey\\Dive \u201cplan\u201d (1)\u202e.PDF")).json();
    expect(doc).toEqual({ id: 1, name: "Dive \u201cplan\u201d (1).pdf", mime: "application/pdf", size: bytes.length });
    expect(((await call("GET", "/api/marks")).json() as Mark[]).find((m) => m.id === mark.id)!.documents).toEqual([doc]);
    const got = await call("GET", `/api/documents/${doc.id}`);
    expect(got.rawPayload.equals(bytes)).toBe(true);
    expect(got.headers).toMatchObject({ "content-type": "application/pdf", "x-content-type-options": "nosniff" });
    expect(got.headers["content-disposition"]).toBe("inline; filename*=UTF-8''Dive%20%E2%80%9Cplan%E2%80%9D%20%281%29.pdf");
    for (const bad of ["page.html", "x.svg", "run.exe", "noending", ".pdf", "", "a.constructor", "a.pdf.html"]) expect((await add(bad)).statusCode, bad).toBe(400);
    expect((await add("empty.pdf", Buffer.alloc(0))).statusCode).toBe(400);
    expect((await add("big.pdf", Buffer.alloc((25 << 20) + 1))).statusCode).toBe(413);
    const word = (await add("log.docx")).json();
    expect((await call("GET", `/api/documents/${word.id}`)).headers["content-disposition"]).toMatch(/^attachment/);
    const other = await client("other");
    expect((await other("GET", `/api/documents/${doc.id}`)).statusCode).toBe(404);
    expect((await other("DELETE", `/api/documents/${doc.id}`)).statusCode).toBe(404);
    expect((await other("POST", `/api/marks/${mark.id}/documents?name=a.pdf`, bytes)).statusCode).toBe(404);
    expect((await call("DELETE", `/api/documents/${word.id}`)).statusCode).toBe(200);
    // A deleted document's number isn't given to the next one.
    expect((await add("next.txt")).json().id).toBe(word.id + 1);
    await call("DELETE", `/api/marks/${mark.id}`);
    expect((await call("GET", `/api/documents/${doc.id}`)).statusCode).toBe(404);
  });
});
