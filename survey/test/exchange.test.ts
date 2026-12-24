import { describe, expect, test } from "vitest";
import type { Category, Target } from "../shared/types.ts";
import { depthIn, duplicates, read, readCsv, suggest, toCsv } from "../web/src/exchange.ts";

const cats = new Map(([[1, null, 1, "Wrecks"], [2, null, 1, "Dive sites"], [3, 2, 2, "Named sites"], [4, 2, 2, "Potential sites"], [5, 2, 3, "Walls"], [6, 2, 3, "Reefs"], [7, null, 1, "Surveys or potential sites"]] as const).map(([id, parentId, level, name]) => [id, { id, parentId, level, name, color: null, position: id, second: id === 7 ? "source" : "own", third: id === 7 ? "ranking" : "own" } as Category]));
const kml = (body: string) => new TextEncoder().encode(`<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>file</name>${body}</Document></kml>`);
const folder = (name: string, body: string) => `<Folder><name>${name}</name>${body}</Folder>`, point = (name: string, at = "151.2,-34,0") => `<Placemark><name>${name}</name><Point><coordinates>${at}</coordinates></Point></Placemark>`;

describe("files", () => {
  test("folders become a category, a source and kinds", async () => {
    const { found } = await read("a.kml", kml(folder("New dive sites, potential", folder("North", folder("Walls", point("5m wall 19m to 25m")) + folder("Isolated rocks", point("Rock"))) + folder("South", folder("Walls", point("8m Wall 22m to 32m"))))));
    expect(found[0]!.folders).toEqual(["New dive sites, potential", "North", "Walls"]);
    expect(suggest(found, cats)).toMatchObject({ place: { categoryId: 2, groupId: 4 }, levels: ["none", "source", "kind"], depths: true });
  });
  test("depths in names, but not heights", () => {
    expect(depthIn("5m wall 19m to 25m")).toEqual({ depth: 25, text: "19 m to 25 m" });
    expect(depthIn("Cutting 5-16m")?.depth).toBe(16);
    expect(depthIn("Big drop 30m deep")?.depth).toBe(30);
    expect(depthIn("4m wall")).toBeNull();
  });
  test("a spreadsheet survives going out and back", async () => {
    const t = { id: 1, name: 'The "Big, one"', lat: -33.5, lng: 151.25, depth: 40, categoryId: 2, groupId: 4, kindId: 5, surveyId: null, source: "=Newcastle", ranking: 3, outcome: "rock", notWreck: true, description: "two\nlines", notes: "", links: ["https://a.example/x"], extra: [{ name: "Height", value: "4 m" }], first: { name: "Blip", lat: -33.4, lng: 151.2 }, createdAt: "2020-01-02T03:04:05.000Z", updatedAt: "", createdBy: "", updatedBy: "", photoIds: [], documents: [], publishedAt: null } satisfies Target;
    const text = toCsv([t], { categories: cats, surveys: new Map() });
    expect(readCsv(text)).toHaveLength(2);
    const [back] = (await read("x.csv", new TextEncoder().encode(text))).found;
    expect(back).toMatchObject({ name: t.name, source: "=Newcastle", lat: -33.5, lng: 151.25, depth: 40, category: "Dive sites", group: "Potential sites", kind: "Walls", ranking: 3, outcome: "rock", notWreck: true, description: "two\nlines", links: t.links, first: { name: "Blip", lat: -33.4 }, createdAt: t.createdAt });
    expect(back!.extra).toContainEqual({ name: "Height", value: "4 m" });
  });
  test("finds what's already there, also after it was moved", () => {
    const t = { name: "A", lat: -33, lng: 151, first: { name: "A", lat: -34, lng: 152 } } as Target;
    expect([...duplicates([{ name: "a", lat: -33.000001, lng: 151 }, { name: "A", lat: -34, lng: 152 }, { name: "A", lat: -33.1, lng: 151 }, { name: "B", lat: -33, lng: 151 }], [t])]).toEqual([0, 1]);
  });
});
