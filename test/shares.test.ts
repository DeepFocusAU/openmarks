import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "../server/app.ts";
import { hashPassword } from "../server/auth.ts";
import { openStore } from "../server/db.ts";
import { Layers } from "../server/layers.ts";
import { Loader } from "../server/loader.ts";
import type { Collection, Mark, SharedItems, Sharing } from "../shared/types.ts";

const PASSWORD = "correct horse battery";
const hash = await hashPassword(PASSWORD);
let app: ReturnType<typeof buildApp>;
type Call = Awaited<ReturnType<typeof client>>;
let owner: Call, friend: Call, stranger: Call;
const input = { name: "The Wall", type: "dive site", lat: -33.8, lng: 151.3, description: "Secret", origin: "GPS", confirmed: true, collectionIds: [] as number[] };

async function client(username: string) {
  const r = await app.inject({ method: "POST", url: "/api/login", headers: { "x-openmarks": "1" }, payload: { username, password: PASSWORD } });
  const cookies = { openmarks_session: r.cookies[0]!.value };
  return async (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object | Buffer) =>
    app.inject({ method, url, cookies, headers: { "x-openmarks": "1", ...(Buffer.isBuffer(payload) && { "content-type": "application/octet-stream" }) }, payload });
}
beforeEach(async () => {
  const store = openStore(":memory:");
  for (const name of ["damo", "friend", "stranger"]) store.createUser(name, hash);
  const tmp = (name: string) => mkdtempSync(join(tmpdir(), `${name}-`)), layers = new Layers(tmp("layers"));
  app = buildApp({ store, layers, loader: new Loader(layers, tmp("work")), webDir: "/nonexistent", secureCookies: true });
  [owner, friend, stranger] = [await client("damo"), await client("friend"), await client("stranger")];
});

const newMark = async (over: Partial<typeof input> = {}) => (await owner("POST", "/api/marks", { ...input, ...over })).json<Mark>();
const newCollection = async (name: string) => (await owner("POST", "/api/collections", { name, description: "" })).json<{ id: number }>().id;
const sharing = async (who: Call) => (await who("GET", "/api/shares")).json<Sharing>();
const personId = async (name: string) => (await sharing(owner)).people.find((p) => p.username === name)!.id;
const seen = async (who: Call) => (await who("GET", "/api/shared")).json<SharedItems>();
const share = async (kind: string, id: number, who: { everyone?: boolean; users?: string[] }, by = owner) =>
  (await by("PUT", `/api/shares/${kind}/${id}`, { everyone: who.everyone ?? false, users: await Promise.all((who.users ?? []).map(personId)) })).statusCode;
const photo = () => sharp({ create: { width: 40, height: 30, channels: 3, background: "#123" } }).jpeg().toBuffer();

async function withFiles(over: Partial<typeof input> = {}) {
  const mark = await newMark(over);
  const picture = (await owner("POST", `/api/marks/${mark.id}/photos`, await photo())).json<{ id: number }>().id;
  const document = (await owner("POST", `/api/marks/${mark.id}/documents?name=notes.txt`, Buffer.from("line one"))).json<{ id: number }>().id;
  return { mark, picture, document };
}

describe("sharing", () => {
  test("nothing is shared until its owner says so", async () => {
    const { mark, picture, document } = await withFiles();
    expect(await seen(friend)).toEqual({ marks: [], collections: [] });
    expect((await friend("GET", "/api/marks")).json()).toEqual([]);
    for (const url of [`/api/photos/${picture}`, `/api/photos/${picture}?size=thumb`, `/api/documents/${document}`]) expect((await friend("GET", url)).statusCode).toBe(404);
    expect((await friend("POST", "/api/export", { format: "gpx", title: "x", markIds: [mark.id] })).statusCode).toBe(400);
  });

  test("a mark can be shown to one person, then withdrawn", async () => {
    const { mark, picture, document } = await withFiles();
    expect(await share("mark", mark.id, { users: ["friend"] })).toBe(200);
    expect((await seen(friend)).marks).toEqual([{ ...mark, photoIds: [picture], documents: [{ id: document, name: "notes.txt", mime: expect.any(String), size: 8 }], updatedAt: expect.any(String), collectionIds: [], owner: "damo" }]);
    expect((await friend("GET", `/api/photos/${picture}`)).statusCode).toBe(200);
    expect((await friend("GET", `/api/documents/${document}`)).body).toBe("line one");
    expect((await friend("POST", "/api/export", { format: "gpx", title: "x", markIds: [mark.id] })).body).toContain("The Wall");
    expect(await seen(stranger)).toEqual({ marks: [], collections: [] });
    for (const url of [`/api/photos/${picture}`, `/api/documents/${document}`]) expect((await stranger("GET", url)).statusCode).toBe(404);

    expect(await share("mark", mark.id, {})).toBe(200);
    expect((await seen(friend)).marks).toEqual([]);
    expect((await friend("GET", `/api/photos/${picture}`)).statusCode).toBe(404);
    expect((await friend("GET", `/api/documents/${document}`)).statusCode).toBe(404);
  });

  test("a phone isn't sent what it already has", async () => {
    const mark = await newMark();
    await share("mark", mark.id, { everyone: true });
    const r = await app.inject({ method: "POST", url: "/api/login", headers: { "x-openmarks": "1" }, payload: { username: "friend", password: PASSWORD } });
    const get = async (tag = "") => app.inject({ url: "/api/shared", cookies: { openmarks_session: r.cookies[0]!.value }, headers: { "if-none-match": tag } });
    const tag = (await get()).headers.etag as string;
    expect((await get(tag)).statusCode).toBe(304);
    await owner("PUT", `/api/marks/${mark.id}`, { ...input, name: "Renamed" });
    expect((await get(tag)).json<SharedItems>().marks[0]!.name).toBe("Renamed");
  });

  test("the owner's own lists don't change, and don't mix in what others share", async () => {
    const mark = await newMark();
    await share("mark", mark.id, { everyone: true });
    expect((await owner("GET", "/api/marks")).json()).toEqual([mark]);
    expect(await seen(owner)).toEqual({ marks: [], collections: [] });
    expect((await friend("GET", "/api/marks")).json()).toEqual([]);
    expect((await friend("GET", "/api/collections")).json<Collection[]>()).toHaveLength(1);
    expect((await friend("GET", "/api/sync")).json<{ marks: Mark[] }>().marks).toEqual([]);
  });

  test("a collection shows every mark in it, including later ones, and no private collection", async () => {
    const [open, secret] = [await newCollection("Wrecks"), await newCollection("Lobster spots")];
    const { mark, document } = await withFiles({ collectionIds: [open, secret] });
    await newMark({ name: "Hidden", collectionIds: [secret] });
    expect(await share("collection", open, { everyone: true })).toBe(200);
    const later = await newMark({ name: "Later", collectionIds: [open] });
    for (const who of [friend, stranger]) {
      const s = await seen(who);
      expect(s.collections).toEqual([{ id: open, name: "Wrecks", description: "", color: null, labelColor: null, isDefault: false, owner: "damo" }]);
      expect(s.marks.map((m) => [m.id, m.collectionIds]).sort()).toEqual([[mark.id, [open]], [later.id, [open]]].sort());
      expect(JSON.stringify(s)).not.toContain("Lobster");
      expect((await who("GET", `/api/documents/${document}`)).statusCode).toBe(200);
      expect((await who("POST", "/api/export", { format: "kml", title: "x", markIds: [mark.id] })).body).not.toContain("Lobster");
    }
    await owner("PUT", `/api/marks/${later.id}`, { ...input, collectionIds: [secret] });
    expect((await seen(friend)).marks.map((m) => m.id)).toEqual([mark.id]);
    await owner("DELETE", `/api/collections/${open}`);
    expect(await seen(friend)).toEqual({ marks: [], collections: [] });
    expect((await friend("GET", `/api/documents/${document}`)).statusCode).toBe(404);
  });

  test("a shared mark can't be changed, added to, passed on or deleted", async () => {
    const wrecks = await newCollection("Wrecks");
    const { mark, picture, document } = await withFiles({ collectionIds: [wrecks] });
    await share("mark", mark.id, { everyone: true });
    await share("collection", wrecks, { everyone: true });
    const before = (await owner("GET", "/api/marks")).json();
    const tries: [("POST" | "PUT" | "DELETE"), string, (object | Buffer)?][] = [
      ["PUT", `/api/marks/${mark.id}`, { ...input, name: "Mine now" }],
      ["DELETE", `/api/marks/${mark.id}`],
      ["POST", `/api/marks/${mark.id}/photos`, await photo()],
      ["POST", `/api/marks/${mark.id}/documents?name=a.txt`, Buffer.from("x")],
      ["DELETE", `/api/photos/${picture}`],
      ["DELETE", `/api/documents/${document}`],
      ["POST", "/api/marks/bulk", { ids: [mark.id], delete: true }],
      ["POST", "/api/marks/bulk", { ids: [mark.id], type: "reef" }],
      ["PUT", `/api/collections/${wrecks}`, { name: "Mine now", description: "" }],
      ["DELETE", `/api/collections/${wrecks}`],
      ["POST", "/api/marks", { ...input, collectionIds: [wrecks] }],
      ["PUT", `/api/shares/mark/${mark.id}`, { everyone: false, users: [] }],
      ["PUT", `/api/shares/collection/${wrecks}`, { everyone: false, users: [] }],
    ];
    for (const [method, url, body] of tries) await friend(method, url, body).then((r) => expect([url, r.statusCode >= 400 && r.statusCode < 500]).toEqual([url, true]));
    expect((await owner("GET", "/api/marks")).json()).toEqual(before);
    expect((await owner("GET", "/api/collections")).json<Collection[]>().map((c) => c.name)).toEqual(["Wrecks", "Unsorted"]);
    expect((await sharing(owner)).shares).toHaveLength(2);
    expect((await friend("GET", "/api/marks")).json()).toEqual([]);
  });

  test("the owner sees who can see what, and nobody else does", async () => {
    const mark = await newMark(), wrecks = await newCollection("Wrecks"), id = await personId("friend");
    await share("mark", mark.id, { users: ["friend"] });
    await share("collection", wrecks, { everyone: true, users: ["friend"] });
    const s = await sharing(owner);
    expect(s.people.map((p) => p.username)).toEqual(["friend", "stranger"]);
    expect(Object.keys(s.people[0]!).sort()).toEqual(["id", "username"]);
    expect(s.shares).toEqual([{ kind: "mark", id: mark.id, everyone: false, users: [id] }, { kind: "collection", id: wrecks, everyone: true, users: [] }]);
    expect((await sharing(friend)).shares).toEqual([]);
  });

  test("refuses Unsorted, unknown people and unknown items", async () => {
    const mark = await newMark(), unsorted = (await owner("GET", "/api/collections")).json<Collection[]>().find((c) => c.isDefault)!.id;
    expect(await share("collection", unsorted, { everyone: true })).toBe(400);
    expect(await share("collection", 9999, { everyone: true })).toBe(404);
    expect(await share("mark", 9999, { everyone: true })).toBe(404);
    expect(await share("photo", mark.id, { everyone: true })).toBe(404);
    expect((await owner("PUT", `/api/shares/mark/${mark.id}`, { everyone: false, users: [9999] })).statusCode).toBe(400);
    expect((await owner("PUT", `/api/shares/mark/${mark.id}`, { users: "all" })).statusCode).toBe(400);
    expect((await sharing(owner)).shares).toEqual([]);
  });

  test("turning off someone's access hides what they shared, and takes them off the list", async () => {
    const mark = (await friend("POST", "/api/marks", input)).json<Mark>(), id = await personId("friend");
    await share("mark", mark.id, { everyone: true }, friend);
    expect((await seen(stranger)).marks).toHaveLength(1);
    const access = (active: boolean) => owner("PUT", `/api/people/${id}`, { active });
    await access(false);
    expect((await seen(stranger)).marks).toEqual([]);
    expect((await sharing(owner)).people.map((p) => p.username)).toEqual(["stranger"]);
    await access(true);
    expect((await seen(stranger)).marks).toHaveLength(1);
  });
});

describe("public links", () => {
  const anyone = (url: string) => app.inject({ url });
  const link = async (id: number, on: boolean, by = owner) => by("PUT", `/api/marks/${id}/link`, { on });

  test("show one mark to anyone, without anything private", async () => {
    const wrecks = await newCollection("Lobster spots");
    const { mark, picture, document } = await withFiles({ origin: "Told by Bruce", collectionIds: [wrecks] });
    const other = await withFiles({ name: "Hidden" });
    const token = (await link(mark.id, true)).json<{ token: string }>().token;
    expect(token.length).toBeGreaterThanOrEqual(43);
    expect((await sharing(owner)).links).toEqual([{ mark: mark.id, token }]);
    expect((await sharing(friend)).links).toEqual([]);

    const r = await anyone(`/api/public/${token}`);
    expect(r.headers).toMatchObject({ "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" });
    expect(r.json()).toEqual({
      name: "The Wall", type: "dive site", lat: -33.8, lng: 151.3, description: "Secret", confirmed: true, photoIds: [picture],
      documents: [{ id: document, name: "notes.txt", mime: expect.any(String), size: 8 }], depth: { elevation: null, source: null },
    });
    const image = await anyone(`/api/public/${token}/photos/${picture}?size=thumb`);
    expect([image.statusCode, image.headers["content-type"], image.headers["cache-control"]]).toEqual([200, "image/jpeg", "no-store"]);
    const file = await anyone(`/api/public/${token}/documents/${document}`);
    expect([file.body, file.headers["cache-control"]]).toEqual(["line one", "no-store"]);

    // The link opens nothing else.
    expect((await anyone(`/api/public/${token}/photos/${other.picture}`)).statusCode).toBe(404);
    expect((await anyone(`/api/public/${token}/documents/${other.document}`)).statusCode).toBe(404);
    for (const url of ["/api/marks", "/api/shared", "/api/shares", `/api/photos/${picture}`, `/api/documents/${document}`]) expect((await anyone(url)).statusCode).toBe(401);
    expect(await seen(friend)).toEqual({ marks: [], collections: [] });
  });

  test("stop working when turned off, and never come back", async () => {
    const { mark, picture, document } = await withFiles();
    const first = (await link(mark.id, true)).json<{ token: string }>().token;
    expect((await link(mark.id, true)).json()).toEqual({ token: first });
    expect((await link(mark.id, false)).json()).toEqual({ token: null });
    const second = (await link(mark.id, true)).json<{ token: string }>().token;
    expect(second).not.toBe(first);
    for (const url of ["", `/photos/${picture}`, `/documents/${document}`]) expect((await anyone(`/api/public/${first}${url}`)).statusCode).toBe(404);
    await owner("DELETE", `/api/marks/${mark.id}`);
    expect((await anyone(`/api/public/${second}`)).statusCode).toBe(404);
    expect((await anyone("/api/public/guess")).statusCode).toBe(404);
  });

  test("can only be made by the mark's owner", async () => {
    const mark = await newMark();
    await share("mark", mark.id, { everyone: true });
    expect((await link(mark.id, true, friend)).statusCode).toBe(404);
    expect((await owner("PUT", `/api/marks/${mark.id}/link`, {})).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: `/api/marks/${mark.id}/link`, headers: { "x-openmarks": "1" }, payload: { on: true } })).statusCode).toBe(401);
    expect((await sharing(owner)).links).toEqual([]);
  });

  test("stop while their owner's access is off", async () => {
    const mark = (await friend("POST", "/api/marks", input)).json<Mark>(), id = await personId("friend");
    const token = (await link(mark.id, true, friend)).json<{ token: string }>().token;
    await owner("PUT", `/api/people/${id}`, { active: false });
    expect((await anyone(`/api/public/${token}`)).statusCode).toBe(404);
  });
});
