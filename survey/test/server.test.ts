import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { login, person, serve, survey } from "./serve.ts";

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
const key = () => Math.random().toString(36).slice(2);
type Row = [number, string, ...unknown[]];
const at = { rev: 0 };
/** What changed since the last time this was asked. */
async function news() {
  const r = await ask(`GET /api/changes?since=${at.rev}`);
  at.rev = r.rev;
  return r;
}
const row = async (id: number) => ((await ask("GET /api/changes?since=0")).targets as Row[]).find((t) => t[0] === id)!;
const target = (name: string, more = {}) => ({ name, lat: -34, lng: 151.2, ...more });
const add = async (...targets: object[]) => (await ask("POST /api/targets", { key: key(), targets })).ids as number[];

describe("categories", () => {
  test("start with the usual categories, with colours", async () => {
    const { categories } = await news();
    const main = categories.filter((c: { level: number }) => c.level === 1).map((c: { name: string }) => c.name);
    expect(main).toEqual(["Wrecks", "Dive sites", "Surveys or potential sites", "Fishing and spearing", "Not wrecks or cleared"]);
    expect(categories.find((c: { name: string }) => c.name === "Checked wrecks").color).toBe("#1d9a4c");
  });
  test("moving a target keeps its source, ranking and first details", async () => {
    const { categories } = await ask("GET /api/changes?since=0"), id = (n: string, level: number, parent?: string) =>
      categories.find((c: { name: string; level: number; parentId: number }) => c.name === n && c.level === level && (!parent || c.parentId === id(parent, 1))).id;
    const [t] = await add(target("Blip 7", { categoryId: id("Surveys or potential sites", 1), source: "Newcastle", ranking: 3 }));
    await ask("PUT /api/targets", { key: key(), changes: [{ id: t, set: { categoryId: id("Not wrecks or cleared", 1), notWreck: true, name: "Rock 7" } }] });
    const r = await row(t!);
    expect([r[1], r[5], r[9], r[10], r[12]]).toEqual(["Rock 7", id("Not wrecks or cleared", 1), "Newcastle", 3, 1]);
    expect(r[17]).toMatchObject({ name: "Blip 7", category: "Surveys or potential sites", source: "Newcastle", ranking: 3 });
    const [h] = await ask(`GET /api/targets/${t}/history`);
    expect(h.was).toMatchObject({ name: "Blip 7", names: { categoryId: "Surveys or potential sites" } });
  });
  test("a group follows to a category with one of the same name, and otherwise is cleared", async () => {
    const a = (await ask("POST /api/categories", { name: "A" })).id, b = (await ask("POST /api/categories", { name: "B" })).id;
    const ag = (await ask("POST /api/categories", { name: "North", level: 2, parentId: a })).id, bg = (await ask("POST /api/categories", { name: "north", level: 2, parentId: b })).id;
    const ak = (await ask("POST /api/categories", { name: "Steel", level: 3, parentId: a })).id;
    const [t] = await add(target("x", { categoryId: a, groupId: ag, kindId: ak }));
    await ask("PUT /api/targets", { key: key(), changes: [{ id: t, set: { categoryId: b } }] });
    expect((await row(t!)).slice(5, 8)).toEqual([b, bg, null]);
    await ask("PUT /api/targets", { key: key(), changes: [{ id: t, set: { groupId: ag } }] }, 400);
    await ask(`DELETE /api/categories/${b}`, undefined, 409);
    await ask(`DELETE /api/categories/${bg}`);
    expect((await row(t!)).slice(5, 8)).toEqual([b, null, null]);
    await ask("POST /api/categories", { name: "a" }, 409);
  });
});

describe("targets", () => {
  test("sent twice are made once", async () => {
    const k = key(), body = { key: k, targets: [target("one"), target("two")] };
    expect((await ask("POST /api/targets", body)).ids).toEqual((await ask("POST /api/targets", body)).ids);
  });
  test("a change someone else made first isn't lost", async () => {
    const [t] = await add(target("Shared", { depth: 30, source: "0010" }));
    await ask("PUT /api/targets", { key: key(), changes: [{ id: t, set: { name: "Theirs", source: "10" } }] });
    const r = await ask("PUT /api/targets", { key: key(), changes: [{ id: t, set: { name: "Mine", depth: 31, source: "11" }, was: { name: "Shared", depth: 30, source: "0010" } }] });
    expect(r.conflicts).toEqual([{ id: t, name: "Theirs", fields: ["name", "source"] }]);
    expect((await row(t!)).slice(0, 5)).toEqual([t, "Theirs", -34, 151.2, 31]);
  });
  test("a batch can be undone, except what has changed since", async () => {
    const ids = await add(target("u1"), target("u2"));
    const { batch } = await ask("PUT /api/targets", { key: key(), changes: ids.map((id) => ({ id, set: { ranking: 4, lat: -33 } })) });
    await ask("PUT /api/targets", { key: key(), changes: [{ id: ids[1], set: { lat: -32 } }] });
    expect((await ask("POST /api/undo", { batch })).conflicts).toMatchObject([{ id: ids[1], fields: ["lat"] }]);
    expect((await row(ids[0]!)).slice(2, 3)).toEqual([-34]);
    expect([(await row(ids[1]!))[2], (await row(ids[1]!))[10]]).toEqual([-32, 0]);
  });
  test("what was done lately is listed, a batch at a time", async () => {
    const ids = await add(target("One"), target("Two"));
    const { batch } = await ask("PUT /api/targets", { key: key(), changes: ids.map((id) => ({ id, set: { ranking: 2 }, was: { ranking: 0 } })) });
    const list = await ask("GET /api/batches");
    expect(list[0]).toMatchObject({ batch, by: "admin", count: 2, name: "Two", now: { ranking: 2 } });
    expect((await ask(`GET /api/batches?before=${batch}`)).every((b: { batch: number }) => b.batch < batch)).toBe(true);
  });
  test("the admin can download a copy of the database", async () => {
    const bytes = await ask("GET /api/backup");
    const file = join(data, "copy.db");
    writeFileSync(file, bytes);
    const db = new DatabaseSync(file);
    expect((db.prepare("SELECT count(*) AS n FROM targets").get() as { n: number }).n).toBeGreaterThan(1);
    db.close();
  });
  test("deleting can be undone, and other copies hear of it", async () => {
    const [t] = await add(target("gone"));
    await news();
    const { batch } = await ask("PUT /api/targets", { key: key(), changes: [{ id: t, set: { deleted: true } }] });
    expect((await news()).targets).toEqual([[t, null]]);
    expect(await row(t!)).toBeUndefined();
    await ask("POST /api/undo", { batch });
    expect((await news()).targets[0][1]).toBe("gone");
  });
  test("can't be a wreck and not a wreck", async () => {
    await ask("POST /api/targets", { key: key(), targets: [target("both", { outcome: "wreck", notWreck: true })] }, 400);
    const [t] = await add(target("w", { outcome: "wreck" }));
    await ask("PUT /api/targets", { key: key(), changes: [{ id: t, set: { notWreck: true } }] });
    expect((await row(t!)).slice(11, 13)).toEqual(["", 1]);
  });
  test.each([[{ lat: 91 }], [{ name: "" }], [{ ranking: 5 }], [{ outcome: "ship" }], [{ links: ["javascript:alert(1)"] }], [{ surveyId: 999 }], [{ categoryId: 999 }], [{ depth: "3" }]])("refuses %j", (bad) =>
    ask("POST /api/targets", { key: key(), targets: [target("bad", bad)] }, 400));
});

describe("surveys", () => {
  test("keep their data, tiles and original files", async () => {
    const { id } = await ask("POST /api/surveys", { key: key(), name: "Bate Bay", technology: "multibeam", person: "Someone", surveyedFrom: "2019-06", surveyedTo: "2019-07-02", boundary: [[[151, -34], [151.1, -34], [151.1, -34.1]]] });
    const [t] = await add(target("on it", { surveyId: id }));
    const d = (await ask(`POST /api/surveys/${id}/datasets`, { name: "points.xyz", kind: "depth" })).id;
    const pack = (list: [string, number, number, number, Buffer][]) => {
      const head = Buffer.from(JSON.stringify(list.map((t) => [...t.slice(0, 4), t[4].length]))), size = Buffer.alloc(4);
      size.writeUInt32BE(head.length);
      return new Uint8Array(Buffer.concat([size, head, ...list.map((t) => t[4])]));
    };
    await ask(`POST /api/datasets/${d}/tiles`, pack([["grid", 1, 1, 1, Buffer.from("deep")], ["points", 2, 3, 2, Buffer.from("dots")]]));
    await ask(`POST /api/datasets/${d}/tiles`, pack([["picture", 1, 1, 1, Buffer.from("<script>")]]), 400);
    await ask(`POST /api/datasets/${d}/tiles`, pack([["grid", 1, 2, 1, Buffer.from("x")]]), 400);
    await ask(`POST /api/datasets/${d}/original/0?at=0`, new Uint8Array(Buffer.from("151 -34 ")));
    await ask(`POST /api/datasets/${d}/original/0?at=99`, new Uint8Array(Buffer.from("x")), 409);
    for (let i = 0; i < 2; i++) await ask(`POST /api/datasets/${d}/original/0?at=8`, new Uint8Array(Buffer.from("30.5")));
    await ask(`POST /api/datasets/${d}/ready`, { facts: { count: 1, files: [{ name: "points.xyz" }] }, boundary: null });
    await ask(`POST /api/datasets/${d}/tiles`, pack([["grid", 1, 0, 1, Buffer.from("x")]]), 409);
    expect(String(await ask(`GET /tiles/survey/${d}/grid/1/1/1`))).toBe("deep");
    await ask(`GET /tiles/survey/${d}/grid/1/0/0`, undefined, 204);
    expect(String(await ask(`GET /api/datasets/${d}/original/0`))).toBe("151 -34 30.5");
    const all = await ask(`GET /api/datasets/${d}/pack`);
    expect(JSON.parse(all.subarray(4, 4 + all.readUInt32BE(0)))).toEqual({ more: false, tiles: [["grid", 1, 1, 1, 4], ["points", 2, 3, 2, 4]] });
    const n = await news();
    expect(n.datasets[0]).toMatchObject({ id: d, surveyId: id, state: "ready", bytes: 8, facts: { count: 1 } });
    await ask(`DELETE /api/surveys/${id}`);
    expect((await news()).gone).toEqual(expect.arrayContaining([["survey", id], ["dataset", d]]));
    expect((await row(t!))[8]).toBeNull();
    await ask(`GET /tiles/survey/${d}/grid/1/1/1`, undefined, 404);
  });
  test("refuse dates that aren't", () => ask("POST /api/surveys", { key: key(), name: "x", surveyedFrom: "2019-13" }, 400));
});

test("a viewer can look but not touch", async () => {
  login(data, "looker", "another password");
  const { people } = JSON.parse(await (await fetch(`${site.url}/api/people`)).text());
  expect(people).toBeUndefined();
  const db = new DatabaseSync(join(data, "opensurvey.db"));
  db.exec("UPDATE users SET role = 'viewer' WHERE username = 'looker'");
  db.close();
  const look = await person(site.url, "looker", "another password");
  expect(await look("GET /api/me")).toMatchObject({ canEdit: false });
  await look("GET /api/changes?since=0");
  await look("POST /api/targets", { key: key(), targets: [target("no")] }, 403);
  await look("POST /api/openmarks", {}, 403);
});

describe("publishing", () => {
  const marks = mkdtempSync(join(tmpdir(), "marks-"));
  let om: Awaited<ReturnType<typeof serve>>, there: Awaited<ReturnType<typeof person>>;
  beforeAll(async () => {
    const router = join(marks, "router.php"), php = join(import.meta.dirname, "../../php");
    writeFileSync(router, `<?php namespace OpenMarks; require '${php}/start.php'; $s = new Store('${marks}/openmarks.db'); if (!$s->findAdmin()) $s->createUser('boss', hashPassword('marks password')); (new App([...config('${marks}'), 'secureCookies' => false]))->run();`);
    om = await serve(router, {});
    there = await person(om.url, "boss", "marks password");
  });
  afterAll(() => {
    om.stop();
    rmSync(marks, { recursive: true });
  });
  test("makes marks and collections, updates them, and respects changes made there", async () => {
    await ask("POST /api/publish", { ids: [1], by: "category" }, 409);
    await ask("POST /api/openmarks", { url: om.url, username: "boss", password: "wrong password" }, 400);
    expect(await ask("POST /api/openmarks", { url: om.url, username: "boss", password: "marks password" })).toEqual({ url: om.url, username: "boss" });
    const { categories } = await ask("GET /api/changes?since=0"), wrecks = categories.find((c: { name: string }) => c.name === "Wrecks").id, checked = categories.find((c: { name: string }) => c.name === "Checked wrecks").id;
    const [a, b] = await add(target("Tug", { categoryId: wrecks, groupId: checked, ranking: 2, source: "Newcastle", depth: 40, outcome: "wreck" }), target("Blob"));
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    await ask(`POST /api/targets/${a}/photos`, new Uint8Array(png));
    expect(await ask("POST /api/publish", { ids: [a, b], by: "group" })).toEqual({ done: [a, b], changed: [], failed: [] });
    let list = await there("GET /api/marks");
    const cols = await there("GET /api/collections"), tug = list.find((m: { name: string }) => m.name === "Tug");
    expect(tug).toMatchObject({ type: "wreck", depth: 40, origin: "Newcastle", confirmed: true, collectionIds: [cols.find((c: { name: string }) => c.name === "Wrecks: Checked wrecks").id] });
    expect(tug.photoIds).toHaveLength(1);
    expect(tug.extra).toContainEqual({ name: "Target ranking", value: "Medium" });
    // Again, after a change here.
    await ask("PUT /api/targets", { key: key(), changes: [{ id: a, set: { name: "Tug Bee" } }] });
    expect((await ask("POST /api/publish", { ids: [a], by: "group" })).done).toEqual([a]);
    list = await there("GET /api/marks");
    expect(list).toHaveLength(2);
    expect(list.find((m: { name: string }) => m.name === "Tug Bee").photoIds).toHaveLength(1);
    // Changed there.
    await there(`PUT /api/marks/${tug.id}`, { ...tug, name: "Theirs" });
    expect((await ask("POST /api/publish", { ids: [a], by: "group" })).changed).toEqual([a]);
    expect((await ask("POST /api/publish", { ids: [a], by: "group", over: true })).done).toEqual([a]);
    // Deleted there.
    await there(`DELETE /api/marks/${tug.id}`);
    expect((await ask("POST /api/publish", { ids: [a], by: "name", name: "Mine" })).done).toEqual([a]);
    expect((await there("GET /api/marks")).find((m: { name: string }) => m.name === "Tug Bee").photoIds).toHaveLength(1);
  });
});

test("stays quick with 100,000 targets", async () => {
  const took: Record<string, number> = {}, time = async <T>(name: string, fn: () => Promise<T>) => {
    const t = performance.now(), r = await fn();
    took[name] = Math.round(performance.now() - t);
    return r;
  };
  const ids: number[] = [];
  await time("add 100,000", async () => {
    for (let i = 0; i < 100; i++) ids.push(...await add(...Array.from({ length: 1000 }, (_, n) => target(`Target ${i * 1000 + n}`, { lat: -34 + i / 200, lng: 151 + n / 2000, source: `Survey ${i % 9}`, ranking: n % 5, description: "Found on a side scan record." }))));
  });
  const pages = await time("fetch all", async () => {
    let n = 0, next = "", to = "";
    for (;;) {
      const r = await ask(`GET /api/changes?since=0${to}${next}`);
      n += r.targets.length;
      if (!r.next) return n;
      [to, next] = [`&to=${r.rev}`, `&after=${r.next.join(".")}`];
    }
  });
  expect(pages).toBeGreaterThanOrEqual(100_000);
  at.rev = (await ask("GET /api/changes?since=0&limit=1")).rev;
  await time("move 1,000", () => ask("PUT /api/targets", { key: key(), changes: ids.slice(5000, 6000).map((id) => ({ id, set: { categoryId: 1 }, was: { categoryId: null } })) }));
  expect((await time("fetch those", news)).targets).toHaveLength(1000);
  await time("nothing new", news);
  console.log(took);
  expect(took["nothing new"]).toBeLessThan(300);
  expect(took["move 1,000"]).toBeLessThan(3000);
}, 180_000);
