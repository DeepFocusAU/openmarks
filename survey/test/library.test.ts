import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Library, type Net, type Rest, type Shelf } from "../web/src/library.ts";
import type { Target } from "../shared/types.ts";
import { login, person, survey } from "./serve.ts";

const data = mkdtempSync(join(tmpdir(), "survey-"));
let site: Awaited<ReturnType<typeof survey>>, ask: Awaited<ReturnType<typeof person>>;
beforeAll(async () => {
  login(data, "admin", "a long password");
  site = await survey(data);
  ask = await person(site.url, "admin", "a long password");
});
afterAll(() => {
  site.stop();
  rmSync(data, { recursive: true });
});
class Memory implements Shelf {
  kept = new Map<number, Target>();
  rest: Rest | undefined;
  async load() { return { targets: [...this.kept.values()], rest: this.rest && structuredClone(this.rest) }; }
  async save(rest: Rest, targets: Map<number, Target | null>, whole: boolean) {
    if (whole) this.kept.clear();
    for (const [id, t] of targets) t ? this.kept.set(id, t) : this.kept.delete(id);
    this.rest = structuredClone(rest);
  }
}
class Away extends Error {}
/** `cut` loses the reply to a request that did reach the server. */
function make(patient: boolean, shelf = new Memory()) {
  const line = { up: true, cut: false, asked: 0 };
  const net: Net = {
    async json(method, path, body) {
      line.asked++;
      if (!line.up) throw new Away("away");
      const r = await ask(`${method} ${path}`, body instanceof Blob ? new Uint8Array(await body.arrayBuffer()) : body);
      if (line.cut && method !== "GET") {
        line.cut = false;
        throw new Away("cut");
      }
      return r;
    },
    passing: (e) => e instanceof Away,
  };
  return { lib: new Library(shelf, net, patient), line, shelf };
}
const at = (name: string) => ({ name, lat: -34, lng: 151 });
const cat = (l: Library, name: string) => [...l.categories.values()].find((c) => c.name === name)!.id;

describe("a browser", () => {
  test("gets everything, then only what's new, and opens from its own copy", async () => {
    const a = make(false), b = make(false);
    await a.lib.sync();
    await b.lib.sync();
    const [id] = await a.lib.add([at("One"), at("Two")]);
    expect(id).toBeGreaterThan(0);
    expect(b.lib.targets).toHaveLength(0);
    await b.lib.sync();
    expect(b.lib.targets.map((t) => t.name)).toEqual(["One", "Two"]);
    const again = make(false, b.shelf);
    await again.lib.open();
    expect(again.lib.get(id!)).toMatchObject({ name: "One", first: { name: "One" } });
    expect(again.lib.categories.size).toBeGreaterThan(10);
  });
  test("moves, and undoes it", async () => {
    const { lib } = make(false);
    await lib.sync();
    const wrecks = cat(lib, "Wrecks"), [id] = await lib.add([{ ...at("Barge"), categoryId: wrecks, source: "Newcastle", ranking: 2 }]);
    const done = await lib.change([{ id: id!, set: { categoryId: cat(lib, "Not wrecks or cleared"), notWreck: true } }]);
    expect(lib.get(id!)).toMatchObject({ categoryId: cat(lib, "Not wrecks or cleared"), source: "Newcastle", ranking: 2, notWreck: true });
    await lib.undo(done);
    expect(lib.get(id!)).toMatchObject({ categoryId: wrecks, notWreck: false });
    await lib.change([{ id: id!, set: { deleted: true } }]);
    expect(lib.get(id!)).toBeUndefined();
  });
  test("puts a change back when the server can't be reached", async () => {
    const { lib, line } = make(false);
    await lib.sync();
    const [id] = await lib.add([at("Stays")]);
    line.up = false;
    await expect(lib.change([{ id: id!, set: { name: "Lost" } }])).rejects.toThrow("away");
    expect(lib.get(id!)!.name).toBe("Stays");
    await expect(lib.add([at("Never")])).rejects.toThrow("away");
    expect(lib.targets.some((t) => t.name === "Never")).toBe(false);
  });
});

describe("a phone", () => {
  test("works without a connection, and catches up later, also after a restart", async () => {
    const p = make(true);
    await p.lib.sync();
    p.line.up = false;
    const [id] = await p.lib.add([at("Afloat")]);
    expect(id).toBeLessThan(0);
    await p.lib.change([{ id: id!, set: { depth: 22 } }]);
    await p.lib.addPhoto(id!, new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")]));
    await p.lib.sync();
    expect(p.lib.phase).toBe("offline");
    expect(p.lib.pending).toBe(3);
    const q = make(true, p.shelf);
    await q.lib.open();
    expect(q.lib.get(id!)).toMatchObject({ name: "Afloat", depth: 22 });
    q.line.cut = true;
    await q.lib.sync();
    expect(q.lib.phase).toBe("offline");
    await q.lib.sync();
    expect([q.lib.phase, q.lib.pending]).toEqual(["idle", 0]);
    // The old number still finds it, and the lost reply made no second one.
    expect(q.lib.get(id!)).toMatchObject({ name: "Afloat", depth: 22, photoIds: [expect.any(Number)] });
    expect(q.lib.get(id!)!.id).toBeGreaterThan(0);
    expect(q.lib.targets.filter((t) => t.name === "Afloat")).toHaveLength(1);
  });
  test("keeps what someone else changed first, and says so", async () => {
    const p = make(true), web = make(false);
    await web.lib.sync();
    const [id] = await web.lib.add([{ ...at("Both"), depth: 10 }]);
    await p.lib.sync();
    p.line.up = false;
    await p.lib.change([{ id: id!, set: { name: "Phone's", depth: 12 } }]);
    await web.lib.change([{ id: id!, set: { name: "Web's" } }]);
    p.line.up = true;
    await p.lib.sync();
    expect(p.lib.get(id!)).toMatchObject({ name: "Web's", depth: 12 });
    expect(p.lib.notices).toEqual(["Someone else had already changed the name of Web's, so theirs was kept."]);
  });
});

test("100,000 targets are fetched, sorted and changed quickly", async () => {
  const a = make(false);
  await a.lib.sync();
  const t0 = performance.now();
  await a.lib.add(Array.from({ length: 100_000 }, (_, i) => ({ ...at(`T${(i * 7919) % 100_000}`), source: `S${i % 20}` })));
  const b = make(false), t1 = performance.now();
  await b.lib.sync();
  const n = b.lib.targets.length, t2 = performance.now();
  await b.lib.change(b.lib.targets.slice(0, 5000).map((t) => ({ id: t.id, set: { ranking: 3 } })));
  void b.lib.targets;
  const t3 = performance.now();
  console.log({ add: Math.round(t1 - t0), fetch: Math.round(t2 - t1), "change 5,000": Math.round(t3 - t2) });
  expect(n).toBeGreaterThanOrEqual(100_000);
}, 180_000);

test("puts back a move and a deletion, before and after they're sent", async () => {
  for (const sent of [false, true]) {
    const { lib, line } = make(true);
    await lib.sync();
    const [id] = await lib.add([{ ...at(`Back ${sent}`), categoryId: cat(lib, "Dive sites"), groupId: cat(lib, "Named sites"), ranking: 3 }]);
    await lib.sync();
    line.up = sent;
    const was = lib.get(id!)!, move = [{ id: id!, set: { categoryId: cat(lib, "Wrecks") } }], gone = [{ id: id!, set: { deleted: true } }];
    const back = lib.back(move);
    await lib.change(move);
    if (sent) await lib.sync();
    expect(lib.get(id!)!.groupId).toBeNull();
    await lib.change(back);
    expect(lib.get(id!)).toMatchObject({ categoryId: was.categoryId, groupId: was.groupId, ranking: 3 });
    const alive = lib.back(gone);
    await lib.change(gone);
    if (sent) await lib.sync();
    expect(lib.get(id!)).toBeUndefined();
    await lib.change(alive);
    if (!sent) expect(lib.get(id!)).toMatchObject({ categoryId: was.categoryId });
    line.up = true;
    await lib.sync();
    expect(lib.get(id!)).toMatchObject({ name: `Back ${sent}`, categoryId: was.categoryId, groupId: was.groupId });
    expect(lib.notices).toEqual([]);
  }
});
