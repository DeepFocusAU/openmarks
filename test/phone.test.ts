import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { buildApp } from "../server/app.ts";
import { hashPassword } from "../server/auth.ts";
import { openStore, type Store } from "../server/db.ts";
import { Layers } from "../server/layers.ts";
import { Loader } from "../server/loader.ts";
import { shareStore } from "../server/shares.ts";
import { Library, type Host, type Reply } from "../web/src/phone/library.ts";
import type { Mark, MarkInput } from "../shared/types.ts";

const PASSWORD = "correct horse battery";
const hash = await hashPassword(PASSWORD);
const jpg = await sharp({ create: { width: 9, height: 9, channels: 3, background: "red" } }).jpeg().toBuffer();
const tmp = (name: string) => mkdtempSync(join(tmpdir(), `${name}-`));
let store: Store, app: ReturnType<typeof buildApp>;

beforeEach(() => {
  store = openStore(":memory:");
  store.createUser("damo", hash);
  const layers = new Layers(tmp("layers"));
  app = buildApp({ store, layers, loader: new Loader(layers, tmp("work")), webDir: "/nonexistent", secureCookies: true });
});

type Method = "GET" | "POST" | "PUT" | "DELETE";
const headers = { "x-openmarks": "1" };
const deviceLogin = async () =>
  (await app.inject({ method: "POST", url: "/api/device-login", headers, payload: { username: "damo", password: PASSWORD, device: "Pixel" } })).json() as { token: string; username: string };

/** A phone, whose connection can be switched off or made to lose replies. */
async function phone(token?: string) {
  const t = token ?? (await deviceLogin()).token;
  const net = { online: true, lose: () => false, saved: null as string | null };
  const host: Host = {
    load: async () => net.saved,
    save: async (json) => { net.saved = json; },
    http: async (method, path, send = {}): Promise<Reply> => {
      if (!net.online) return { status: 0, body: "" };
      const r = await app.inject({
        method: method as Method, url: path,
        headers: { ...headers, "x-openmarks-device": t, ...(send.etag && { "if-none-match": send.etag }), ...(send.file && { "content-type": "application/octet-stream" }) },
        payload: send.file ? jpg : (send.json as object | undefined),
      });
      return net.lose() ? { status: 0, body: "" } : { status: r.statusCode, body: r.body, etag: r.headers.etag as string | undefined };
    },
  };
  const make = async () => {
    const l = new Library(host);
    await l.open();
    return l;
  };
  return { net, lib: await make(), restart: make, token: t };
}
/** The website, used directly. */
const site = {
  marks: () => store.listMarks(1),
  collections: () => store.listCollections(1),
  add: (m: Partial<MarkInput> = {}) => store.getMark(1, store.createMark(1, { ...input, ...m })),
  edit: async (id: number, m: Partial<MarkInput>) => {
    await new Promise((r) => setTimeout(r, 2));
    store.updateMark(1, id, { ...store.getMark(1, id), ...m });
  },
};
const input: MarkInput = { name: "The Wall", type: "dive site", lat: -33.8, lng: 151.3, description: "", origin: "GPS", confirmed: true, collectionIds: [] };
const bare = ({ name, type, lat, lng, description, origin, confirmed, createdAt }: Mark) => ({ name, type, lat, lng, description, origin, confirmed, createdAt });

describe("staying signed in", () => {
  test("a device token lasts, but can't change who gets in", async () => {
    const { token } = await deviceLogin();
    const call = (method: Method, url: string, payload?: object) => app.inject({ method, url, payload, headers: { ...headers, "x-openmarks-device": token } });
    store.db.prepare("UPDATE devices SET created_at = '2001-01-01T00:00:00.000Z', seen_at = '2001-01-01T00:00:00.000Z'").run();
    expect((await call("GET", "/api/me")).json()).toMatchObject({ username: "damo" });
    expect(JSON.stringify(store.db.prepare("SELECT * FROM devices").all())).not.toContain(token);
    for (const [method, url] of [["POST", "/api/password"], ["GET", "/api/google"], ["POST", "/api/google/connect"], ["DELETE", "/api/google"], ["GET", "/api/devices"], ["DELETE", "/api/devices/1"], ["POST", "/%61pi/password"]] as const)
      expect((await call(method, url, {})).statusCode).toBe(403);
    expect((await app.inject({ url: "/api/sync" })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/sync", headers: { "x-openmarks-device": "nonsense" } })).statusCode).toBe(401);
    store.setPassword(1, hash);
    expect((await call("GET", "/api/me")).statusCode).toBe(401);
  });
  test("signing out removes only this device", async () => {
    const [a, b] = [(await deviceLogin()).token, (await deviceLogin()).token];
    await app.inject({ method: "DELETE", url: "/api/sync/device", headers: { ...headers, "x-openmarks-device": a } });
    const status = async (t: string) => (await app.inject({ url: "/api/me", headers: { "x-openmarks-device": t } })).statusCode;
    expect([await status(a), await status(b)]).toEqual([401, 200]);
  });
  test("being signed out keeps the marks and the changes waiting", async () => {
    site.add();
    const { lib, net } = await phone();
    await lib.sync();
    store.setPassword(1, hash);
    await lib.saveMark({ ...input, name: "New" });
    await lib.sync();
    expect(lib.status).toMatchObject({ phase: "signedOut", pending: 1 });
    expect(lib.marks).toHaveLength(2);
    const again = await phone((await deviceLogin()).token);
    again.net.saved = net.saved;
    const back = await again.restart();
    await back.sync();
    expect(back.status).toMatchObject({ phase: "idle", pending: 0 });
    expect(site.marks()).toHaveLength(2);
  });
});

describe("working offline", () => {
  test("everything made offline reaches the website, in one piece", async () => {
    const { lib, net, restart } = await phone();
    const old = site.add({ name: "Old" });
    await lib.sync();
    net.online = false;
    await lib.sync();
    expect(lib.status.phase).toBe("offline");
    const col = await lib.saveCollection({ name: "Sydney", description: "" });
    const made = await lib.saveMark({ ...input, collectionIds: [col] });
    await lib.saveMark({ ...input, collectionIds: [col], description: "Deep" }, made.id);
    const pic = await lib.addPhoto(made.id, async (id) => `photo${id}`);
    const doc = await lib.addDocument(made.id, { name: "Plan.pdf", mime: "application/pdf", size: 9 }, async (id) => `doc${id}`);
    await lib.saveMark({ ...old, name: "Old renamed" }, old.id);
    expect(lib.collections.map((c) => c.name)).toEqual(["Sydney", "Unsorted"]);
    expect(lib.marks.map((m) => m.name)).toEqual(["Old renamed", "The Wall"]);
    // The app is closed and opened again with no connection.
    const later = await restart();
    expect(later.marks).toEqual(lib.marks);
    expect(site.marks()).toHaveLength(1);
    net.online = true;
    await later.sync();
    expect(later.status).toMatchObject({ phase: "idle", pending: 0, notices: [] });
    const [a, b] = site.marks();
    expect(a!.name).toBe("Old renamed");
    expect(b).toMatchObject({ name: "The Wall", description: "Deep", createdAt: made.createdAt, collectionIds: [site.collections().find((c) => c.name === "Sydney")!.id] });
    expect(b!.photoIds).toHaveLength(1);
    // On the phone they keep the numbers they were made with, so an open mark stays open.
    const here = later.marks.find((m) => m.id === made.id)!;
    expect(here).toMatchObject({ collectionIds: [col], photoIds: [pic] });
    expect(later.photos).toEqual([{ id: pic, remote: b!.photoIds[0] }]);
    expect(b!.documents).toMatchObject([{ name: "Plan.pdf", mime: "application/pdf" }]);
    expect(here.documents).toMatchObject([{ id: doc.id, name: "Plan.pdf" }]);
    expect(later.documents).toEqual([{ id: doc.id, remote: b!.documents[0]!.id }]);
    await later.deletePhoto(pic);
    await later.deleteDocument(doc.id);
    await later.sync();
    expect(site.marks().flatMap((m) => [...m.photoIds, ...m.documents])).toEqual([]);
    await later.deleteMark(made.id);
    await later.sync();
    expect(site.marks()).toHaveLength(1);
  });
  test("lost replies never make anything twice", async () => {
    const { lib, net } = await phone();
    await lib.sync();
    const col = await lib.saveCollection({ name: "Sydney", description: "" });
    const m = await lib.saveMark({ ...input, collectionIds: [col] });
    await lib.addPhoto(m.id, async () => "x");
    await lib.addDocument(m.id, { name: "a.txt", mime: "text/plain", size: 1 }, async () => "x");
    await lib.saveMark({ ...m, name: "Renamed" }, m.id);
    // Every other reply goes missing after the website has acted on it.
    let n = 0;
    net.lose = () => n++ % 2 === 1;
    for (let i = 0; i < 12; i++) await lib.sync();
    net.lose = () => false;
    await lib.sync();
    expect(lib.status).toMatchObject({ pending: 0, notices: [] });
    expect(site.marks()).toHaveLength(1);
    expect(site.marks()[0]).toMatchObject({ name: "Renamed" });
    expect(site.marks()[0]!.photoIds).toHaveLength(1);
    expect(site.marks()[0]!.documents).toHaveLength(1);
    expect(site.collections()).toHaveLength(2);
  });
  test("nothing on the website changes the phone into something else", async () => {
    const { lib, net } = await phone();
    await lib.sync();
    const other = openStore(":memory:");
    other.createUser("damo", hash);
    store = other;
    const layers = new Layers(tmp("layers"));
    app = buildApp({ store, layers, loader: new Loader(layers, tmp("work")), webDir: "/nonexistent", secureCookies: true });
    const { token } = await deviceLogin();
    const moved = await phone(token);
    moved.net.saved = net.saved;
    const l = await moved.restart();
    await l.saveMark(input);
    await l.sync();
    expect(l.status).toMatchObject({ phase: "different", pending: 1 });
    expect(site.marks()).toHaveLength(0);
  });
});

describe("changes in both places", () => {
  test("different parts of a mark are combined, and the website wins the same part", async () => {
    const m = site.add({ description: "a" });
    const { lib } = await phone();
    await lib.sync();
    await lib.saveMark({ ...lib.marks[0]!, name: "Phone name", description: "phone", lat: -34 }, m.id);
    await site.edit(m.id, { description: "website", confirmed: false });
    await lib.sync();
    expect(site.marks()[0]).toMatchObject({ name: "Phone name", description: "website", lat: -34, confirmed: false });
    expect(lib.marks[0]).toMatchObject({ name: "Phone name", description: "website" });
    expect(lib.status.notices.map((n) => n.text)).toEqual(["“The Wall” was changed both here and on the website, and the website's version was kept. Yours was: description “phone”."]);
    await lib.dismiss(lib.status.notices[0]!.id);
    expect(lib.status.notices).toEqual([]);
  });
  test("a position is never half from each", async () => {
    const m = site.add();
    const { lib } = await phone();
    await lib.sync();
    await lib.saveMark({ ...lib.marks[0]!, lat: -34, lng: 150 }, m.id);
    await site.edit(m.id, { lat: -35 });
    await lib.sync();
    expect(site.marks()[0]).toMatchObject({ lat: -35, lng: 151.3 });
  });
  test("deleting loses to a change on the website, and to nothing else", async () => {
    const [a, b, c] = [site.add({ name: "a" }), site.add({ name: "b" }), site.add({ name: "c" })];
    const { lib } = await phone();
    await lib.sync();
    await lib.deleteMark(a.id);
    await lib.deleteMark(b.id);
    await lib.saveMark({ ...lib.marks.find((m) => m.id === c.id)!, description: "x" }, c.id);
    await site.edit(a.id, { description: "still good" });
    store.deleteMark(1, c.id);
    await lib.sync();
    expect(site.marks().map((m) => m.name)).toEqual(["a"]);
    expect(lib.marks.map((m) => m.name)).toEqual(["a"]);
    expect(lib.status.notices).toHaveLength(2);
    expect(lib.status.notices[1]!.text).toContain("description “x”");
  });
  test("the same collection made in both places becomes one", async () => {
    const { lib } = await phone();
    await lib.sync();
    const col = await lib.saveCollection({ name: "Sydney", description: "" });
    await lib.saveMark({ ...input, collectionIds: [col] });
    const theirs = store.createCollection(1, { name: "SYDNEY", description: "" });
    site.add({ name: "theirs", collectionIds: [theirs] });
    await lib.sync();
    expect(site.collections()).toHaveLength(2);
    expect(site.marks().every((m) => m.collectionIds.join() === String(theirs))).toBe(true);
    expect(lib.marks.every((m) => m.collectionIds.join() === String(col))).toBe(true);
  });
  test("a number is never used again after its mark is deleted", () => {
    const a = site.add();
    store.deleteMark(1, a.id);
    expect(site.add().id).toBeGreaterThan(a.id);
  });
  test("any mix of changes, faults and restarts ends with both sides the same", async () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const p = await phone();
    let lib = p.lib;
    const pick = <T>(xs: T[]) => xs[rnd(xs.length)];
    for (let round = 0; round < 60; round++) {
      p.net.online = rnd(3) > 0;
      p.net.lose = () => rnd(5) === 0;
      for (let k = 0; k < 4; k++) {
        const name = `n${rnd(1000)}`, m = pick(lib.marks), c = pick(lib.collections)!, s = pick(site.marks());
        switch (rnd(13)) {
          case 0: case 1: await lib.saveMark({ ...input, name, collectionIds: c && rnd(2) ? [c.id] : [] }); break;
          case 2: if (m) await lib.saveMark({ ...m, name, collectionIds: c ? [c.id] : [] }, m.id); break;
          case 3: if (m) await lib.deleteMark(m.id); break;
          case 4: if (m) await lib.addPhoto(m.id, async () => "x"); break;
          case 5: if (!lib.collections.some((x) => x.name === name)) await lib.saveCollection({ name: name, description: "" }); break;
          case 6: if (c && !c.isDefault) await lib.deleteCollection(c.id); break;
          case 7: site.add({ name }); break;
          case 8: if (s) await site.edit(s.id, { description: name }); break;
          case 9: if (s) store.deleteMark(1, s.id); break;
          case 11: if (m) await lib.addDocument(m.id, { name: "a.txt", mime: "text/plain", size: 1 }, async () => "x"); break;
          case 12: if (m?.documents.length) await lib.deleteDocument(m.documents[0]!.id); break;
          case 10: if (m?.photoIds.length) await lib.deletePhoto(m.photoIds[0]!); break;
        }
      }
      if (rnd(6) === 0) lib = await p.restart();
      await lib.sync();
    }
    p.net.online = true;
    p.net.lose = () => false;
    await lib.sync();
    expect(lib.status).toMatchObject({ phase: "idle", pending: 0 });
    expect(site.marks().length).toBeGreaterThan(5);
    const sort = (ms: Mark[]) => ms.map((m) => JSON.stringify({ ...bare(m), photos: m.photoIds.length, documents: m.documents.length })).sort();
    expect(sort(lib.marks)).toEqual(sort(site.marks()));
    const names = (ms: Mark[], cs: { id: number; name: string }[]) => ms.map((m) => `${m.name}:${m.collectionIds.map((i) => cs.find((c) => c.id === i)?.name).sort()}`).sort();
    expect(names(lib.marks, lib.collections)).toEqual(names(site.marks(), site.collections()));
  });
});

describe("sharing", () => {
  const other = () => (store.createUser("kim", hash), 2);
  const share = (kind: "mark" | "collection", id: number, users: number[]) => shareStore(store).set(2, kind, id, false, users);
  test("shared marks work offline, keep out of my own, and go when sharing stops", async () => {
    const { lib, net, restart } = await phone();
    const kim = other(), col = store.createCollection(kim, { name: "Reefs", description: "" });
    const theirs = store.createMark(kim, { ...input, name: "Kim's reef", collectionIds: [col] });
    await lib.sync();
    expect(lib.shared.marks).toEqual([]);
    share("collection", col, [1]);
    await lib.sync();
    net.online = false;
    const again = await restart();
    expect(again.shared.marks).toMatchObject([{ id: theirs, name: "Kim's reef", owner: "kim", collectionIds: [col] }]);
    expect(again.shared.collections).toMatchObject([{ id: col, owner: "kim" }]);
    expect(again.marks).toEqual([]);
    await expect(again.saveMark({ ...input, name: "x" }, theirs)).rejects.toThrow();
    net.online = true;
    share("collection", col, []);
    await again.sync();
    expect(again.shared).toEqual({ marks: [], collections: [] });
  });
  test("a mark made on the phone can be shared, and shows as shared under its own number here", async () => {
    const { lib, token } = await phone();
    other();
    await lib.sync();
    const m = await lib.saveMark(input);
    await lib.share("mark", m.id, async (id) => {
      const r = await app.inject({ method: "PUT", url: `/api/shares/mark/${id}`, headers: { ...headers, "x-openmarks-device": token }, payload: { everyone: false, users: [2] } });
      expect(r.statusCode).toBe(200);
    });
    expect(m.id).toBeLessThan(0);
    expect(lib.sharing.shares).toEqual([{ kind: "mark", id: m.id, everyone: false, users: [2] }]);
    expect(lib.sharing.people).toEqual([{ id: 2, username: "kim" }]);
  });
  test("sharing needs the website", async () => {
    const { lib, net } = await phone();
    await lib.sync();
    net.online = false;
    const m = await lib.saveMark(input);
    await expect(lib.share("mark", m.id, async () => {})).rejects.toThrow("before it can be shared");
  });
});

describe("signing the app in from the browser", () => {
  const secret = "s".repeat(43), challenge = createHash("sha256").update(secret).digest("base64url");
  const post = (url: string, payload: object, more: object = {}) => app.inject({ method: "POST", url, payload, headers: { ...headers, ...more } });
  const website = async () => ({ cookie: `openmarks_session=${(await post("/api/login", { username: "damo", password: PASSWORD })).cookies[0]!.value}` });
  const code = async () => (await post("/api/device-code", { challenge }, await website())).json().code as string;

  test("a code and the app's secret give a working token, once", async () => {
    const c = await code();
    const r = await post("/api/device-login", { code: c, secret, device: "Pixel" });
    expect(r.json()).toEqual({ username: "damo", token: expect.any(String) });
    expect((await app.inject({ url: "/api/sync", headers: { "x-openmarks-device": r.json().token } })).statusCode).toBe(200);
    expect((await post("/api/device-login", { code: c, secret })).statusCode).toBe(401);
  });
  test("a code is no use without the secret, and a wrong guess uses it up", async () => {
    const c = await code();
    expect((await post("/api/device-login", { code: c, secret: "x".repeat(43) })).statusCode).toBe(401);
    expect((await post("/api/device-login", { code: c, secret })).statusCode).toBe(401);
    for (const bad of [{ code: null }, { code: {}, secret: [] }, { code: "", secret }]) expect((await post("/api/device-login", bad)).statusCode).toBe(401);
  });
  test("a code runs out, and stops when the person's access does", async () => {
    const late = await code();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6 * 60_000 });
    try { expect((await post("/api/device-login", { code: late, secret })).statusCode).toBe(401); } finally { vi.useRealTimers(); }
    const c = await code();
    store.db.prepare("UPDATE users SET active = 0").run();
    expect((await post("/api/device-login", { code: c, secret })).statusCode).toBe(403);
  });
  test("only the website can ask for a code", async () => {
    expect((await post("/api/device-code", { challenge })).statusCode).toBe(401);
    expect((await post("/api/device-code", { challenge }, { "x-openmarks-device": (await deviceLogin()).token })).statusCode).toBe(403);
    expect((await post("/api/device-code", { challenge: "short" }, await website())).statusCode).toBe(400);
  });
});

describe("details, colours and copies", () => {
  const full = { depth: 12, notes: "Mine", links: ["https://example.com/"], extra: [{ name: "Bottom", value: "Sand" }] };
  test("are made offline and reach the website", async () => {
    const { net, lib } = await phone();
    await lib.sync();
    net.online = false;
    const col = await lib.saveCollection({ name: "Reefs", description: "", color: "#ff8800" });
    const m = await lib.saveMark({ ...input, ...full, collectionIds: [col] });
    await lib.addPhoto(m.id, async () => "one");
    await lib.addDocument(m.id, { name: "a.txt", mime: "text/plain", size: 3 }, async () => "two");
    const from: string[] = [];
    const [copy] = await lib.copy([m.id], undefined, async (kind, id, to) => { from.push(kind); expect(id).not.toBe(to); return `${kind}/${to}`; });
    expect(from).toEqual(["photos", "documents"]);
    const other = await lib.saveCollection({ name: "Other", description: "" });
    await lib.bulk({ ids: [copy!], moveTo: other });
    net.online = true;
    await lib.sync();
    expect(lib.status.phase).toBe("idle");
    const [a, b] = site.marks();
    expect([a, b]).toMatchObject([{ ...full, name: "The Wall" }, { ...full, name: "The Wall-copy" }]);
    expect([a!.photoIds.length, a!.documents.length, b!.photoIds.length, b!.documents.length]).toEqual([1, 1, 1, 1]);
    expect(site.collections().filter((c) => !c.isDefault).map((c) => [c.name, c.color, site.marks().filter((x) => x.collectionIds.includes(c.id)).map((x) => x.name)])).toEqual([["Other", null, ["The Wall-copy"]], ["Reefs", "#ff8800", ["The Wall"]]]);
    expect(lib.status.notices).toEqual([]);
  });
  test("a file that isn't on the phone copies nothing", async () => {
    const { lib } = await phone();
    const m = await lib.saveMark(input);
    await lib.addPhoto(m.id, async () => "one");
    await expect(lib.copy([m.id], undefined, async () => { throw new Error("away"); })).rejects.toThrow("away");
    expect(lib.marks).toHaveLength(1);
  });
  test("changes to different details on both sides are both kept", async () => {
    const mark = site.add(full), col = store.createCollection(1, { name: "Reefs", description: "", color: "#111111" }), { net, lib } = await phone();
    await lib.sync();
    net.online = false;
    await lib.saveMark({ ...lib.marks[0]!, depth: 14, links: ["https://example.org/"] }, lib.marks[0]!.id);
    await lib.saveCollection({ name: "Reefs", description: "", color: "#222222" }, lib.collections.find((c) => c.name === "Reefs")!.id);
    await site.edit(mark.id, { notes: "Theirs", links: ["https://example.net/"] });
    store.updateCollection(1, col, { name: "Best reefs", description: "" });
    net.online = true;
    await lib.sync();
    expect(site.marks()[0]).toMatchObject({ depth: 14, notes: "Theirs", links: ["https://example.net/"], extra: full.extra });
    expect(site.collections()[0]).toMatchObject({ name: "Best reefs", color: "#222222" });
    expect(lib.status.notices.map((n) => n.text)).toEqual([expect.stringContaining("Yours was: web links https://example.org/")]);
  });
  test("changes waiting in an older version of the app still go", async () => {
    const mark = site.add(full), { net, lib, restart } = await phone();
    await lib.sync();
    net.online = false;
    await lib.deleteMark(mark.id);
    const saved = JSON.parse(net.saved!) as { marks: Partial<Mark>[]; ops: { was: Partial<Mark> }[] };
    for (const m of [...saved.marks, saved.ops[0]!.was]) for (const k of ["depth", "notes", "links", "extra"] as const) delete m[k];
    net.saved = JSON.stringify(saved);
    const next = await restart();
    net.online = true;
    await next.sync();
    expect([site.marks(), next.status.notices]).toEqual([[], []]);
  });
});
