import { expect, it } from "vitest";
import { BLANK, type Category, type Target } from "../shared/types.ts";
import { applyFilter, NO_FILTER, tree } from "../web/src/filter.ts";
import { linkOf } from "../web/src/links.ts";

const cat = (id: number, name: string, more: Partial<Category> = {}): [number, Category] => [id, { id, name, parentId: null, level: 1, color: null, position: id, second: "own", third: "own", ...more }];
const c = new Map([cat(1, "Wrecks"), cat(2, "Dive sites", { second: "source" }), cat(3, "Checked", { parentId: 1, level: 2 })]);
const t = (id: number, more: Partial<Target>): Target => ({ ...BLANK, id, name: `T${id}`, lat: -33, lng: 151, first: {}, createdAt: "", updatedAt: "", createdBy: "", updatedBy: "", photoIds: [], documents: [], publishedAt: null, ...more });
const all = [t(1, { categoryId: 1, groupId: 3 }), t(2, { categoryId: 1 }), t(3, { categoryId: 2, source: "Newcastle" }), t(4, {}), t(5, { categoryId: 99 })];
const ids = (f: Partial<typeof NO_FILTER>) => applyFilter(all, { ...NO_FILTER, ...f }, c).map((x) => x.id);

it("shows several categories at once, and those without one", () => {
  expect(ids({ several: [2, "none"] })).toEqual([3, 4, 5]);
  expect(ids({ several: [1], text: "t2" })).toEqual([2]);
  expect(ids({ several: [] })).toEqual([]);
});
it("counts the hidden targets in each branch", () => {
  const [wrecks, sites] = tree(all, c, new Set([1, 3])) as [ReturnType<typeof tree>[0], ReturnType<typeof tree>[0]];
  expect([wrecks.count, wrecks.hidden, sites.count, sites.hidden]).toEqual([2, 1, 1, 1]);
  expect(wrecks.inside.find((b) => b.name === "Checked")).toMatchObject({ count: 1, hidden: 1 });
});
it("reads links, whatever a chat app adds after them", () => {
  expect(linkOf("#target=12")).toEqual({ kind: "target", id: 12 });
  expect(linkOf("#survey=3.")).toEqual({ kind: "survey", id: 3 });
  expect(linkOf("#mark=3")).toBeNull();
});
