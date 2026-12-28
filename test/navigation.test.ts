import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { factsOf, GROUPS, KINDS, lightCode, lightWords, readNavigation, symbolOf, titleOf, type NavigationFile } from "../web/src/nav/aids.ts";
import { navSvg } from "../web/src/nav/symbols.ts";
import { DOMParser } from "@xmldom/xmldom";

const file = JSON.parse(readFileSync("web/src/nav/navigation.json", "utf8")) as NavigationFile;
const nav = readNavigation(file);
const near = (lng: number, lat: number, metres = 150) => nav.aids.filter((a) => Math.hypot((a.at[0] - lng) * 92_500, (a.at[1] - lat) * 111_000) < metres);

describe("lights", () => {
  test("are written the way a chart writes them", () => {
    expect(lightCode({ character: "Fl", group: "3", colour: "white", period: "10", height: "38", range: "18" })).toBe("Fl(3)W 10s 38m 18M");
    expect(lightCode({ character: "Iso", colour: "white;red;green", period: "4" })).toBe("IsoWRG 4s");
  });
  test("are explained in words", () => {
    expect(lightWords({ character: "Fl", group: "3", colour: "white", period: "10" })).toBe("White, flashing 3 times every 10 s");
    expect(lightWords({ character: "F", colour: "red" })).toBe("Red, steady");
    expect(lightWords({ character: "Mo", group: "A", colour: "white", period: "6" })).toBe("White, Morse code (A) every 6 s");
  });
  test("say which sector and how far", () => {
    expect(factsOf({ more: { lights: [{ character: "Oc", colour: "red", period: "3", range: "5", height: "8", from: 10, to: 45 }] } })).toEqual([["Light", "Red, steady with short breaks every 3 s, on bearings of 10° to 45° towards it. 5 nm range, 8 m high"]]);
    expect(factsOf({ more: { lit: "g" } })).toEqual([["Light", "Green light"]]);
  });
});

describe("the navigation file", () => {
  test("has only kinds the chart knows, at places in and around Australia", () => {
    expect(nav.aids.length).toBeGreaterThan(6000);
    for (const a of nav.aids) {
      expect(KINDS[a.kind], a.kind).toBeDefined();
      expect(a.at[0] > 112 && a.at[0] < 160 && a.at[1] > -45 && a.at[1] < -10).toBe(true);
    }
    for (const f of nav.shapes.features) expect(GROUPS[f.properties!.group as keyof typeof GROUPS]).toBeDefined();
  });
  test("keeps areas closed, and in the right place after rounding", () => {
    const areas = nav.shapes.features.filter((f) => f.geometry.type === "Polygon");
    expect(areas.length).toBeGreaterThan(200);
    for (const f of areas) {
      const [ring] = (f.geometry as GeoJSON.Polygon).coordinates as [number, number][][];
      expect(ring!.length).toBeGreaterThan(3);
      expect(ring![0]![0]).toBeCloseTo(ring!.at(-1)![0], 4);
      expect(ring![0]![1]).toBeCloseTo(ring!.at(-1)![1], 4);
    }
  });
  test("has red to port and green to starboard at the entrance to the western channel in Sydney Harbour", () => {
    const seen = near(151.273, -33.834, 1500).map((a) => a.kind);
    expect(seen).toContain("port");
    expect(seen).toContain("stbd");
  });
  test("knows Macquarie light and what it shows", () => {
    expect(near(151.2851, -33.8539).some((a) => a.form === "major" && a.more.lights?.length)).toBe(true);
  });
  test("draws every symbol it uses as an image a browser can read", () => {
    const icons = new Set(nav.aids.map((a) => symbolOf(a.form, a.kind, a.more)));
    expect(icons.size).toBeGreaterThan(80);
    for (const icon of icons) {
      const svg = navSvg(icon);
      expect(svg, icon).not.toMatch(/undefined|NaN/);
      new DOMParser({ onError: (_, m) => { throw new Error(`${icon}: ${m}`); } }).parseFromString(svg, "image/svg+xml");
    }
  });
  test("names things plainly", () => {
    expect(titleOf({ form: "can", kind: "port", more: {} })).toBe("Port buoy");
    expect(titleOf({ form: "pile", kind: "stbd", more: {} })).toBe("Starboard beacon");
    expect(titleOf({ form: "spar", kind: "north", more: {} })).toBe("North cardinal buoy");
    expect(titleOf({ form: "pillar", kind: "special", more: {} })).toBe("Special buoy");
    expect(titleOf({ form: "pile", kind: "danger", more: {} })).toBe("Isolated danger beacon");
    expect(titleOf({ form: "lead", kind: "lead", more: { lit: "b" } })).toBe("Lead light");
    expect(titleOf({ form: "facility", kind: "ramp", more: {} })).toBe("Boat ramp");
  });
});
