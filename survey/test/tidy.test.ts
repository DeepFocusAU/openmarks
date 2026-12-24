import { expect, it } from "vitest";
import { BLANK, type Category, type Survey, type Target } from "../shared/types.ts";
import { order } from "../web/src/order.ts";
import { alike, merged, twins } from "../web/src/tidy.ts";

const t = (id: number, more: Partial<Target> = {}): Target => ({ ...BLANK, id, name: `T${id}`, lat: -33, lng: 151, first: {}, createdAt: `2020-01-0${id % 9 + 1}`, updatedAt: "", createdBy: "", updatedBy: "", photoIds: [], documents: [], publishedAt: null, ...more });
const library = { categories: new Map<number, Category>(), surveys: new Map<number, Survey>() }, ids = (l: Target[]) => l.map((x) => x.id);

it("sorts, with blanks last either way", () => {
  const all = [t(1, { depth: 30 }), t(2), t(3, { depth: 5 }), t(4, { depth: 30 })];
  expect(ids(order(all, { by: "depth", down: false }, library))).toEqual([3, 1, 4, 2]);
  expect(ids(order(all, { by: "depth", down: true }, library))).toEqual([1, 4, 3, 2]);
  expect(ids(order([t(1, { lat: -34 }), t(2)], { by: "near", down: false, at: [151, -33.1] }, library))).toEqual([2, 1]);
});
it("knows names for the same thing from numbered ones", () => {
  expect(alike("SS Dunbar wreck", "dunbar")).toBe(true);
  expect(alike("Reef 1", "Reef 2")).toBe(false);
  expect(alike("Reef", "Reef 2")).toBe(false);
  expect(alike("Blip 12", "BLIP-12")).toBe(true);
});
it("finds close targets, also across the edges of its squares, and as simple checking does", () => {
  let seed = 5;
  const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647, all = Array.from({ length: 1500 }, (_, i) => t(i + 1, { lat: -33 - r() * 0.02, lng: 151 + r() * 0.02 }));
  const groups = twins(all, 25, false), inOne = new Set(groups.flat().map((x) => x.id));
  const near = (a: Target, b: Target) => Math.hypot((a.lat - b.lat) * 111_195, (a.lng - b.lng) * 111_195 * Math.cos((a.lat * Math.PI) / 180)) < 24.9;
  // Whoever is left out has no neighbour that was left out too.
  const left = all.filter((x) => !inOne.has(x.id));
  expect(groups.length).toBeGreaterThan(200);
  for (const a of left) expect(left.some((b) => b !== a && near(a, b))).toBe(false);
  expect(new Set(groups.flat()).size).toBe(groups.flat().length);
});
it("merges without losing what the others knew", () => {
  const a = t(1, { name: "Dunbar", depth: 20, description: "Broken up", ranking: 1 }), b = t(2, { name: "Blip 7", depth: 22, source: "Newcastle", ranking: 3, notes: "Seen twice", outcome: "wreck", extra: [{ name: "Height", value: "3 m" }] });
  const [keep, gone] = merged(a, [b]);
  expect(keep).toMatchObject({ id: 1, set: { source: "Newcastle", ranking: 3, notes: "Seen twice", outcome: "wreck" } });
  expect(keep!.set).not.toHaveProperty("depth");
  expect(keep!.set.extra).toEqual([{ name: "Height", value: "3 m" }, { name: "Also recorded as", value: "Blip 7, from Newcastle, at -33, 151, 22 m" }]);
  expect(gone).toEqual({ id: 2, set: { deleted: true } });
});
