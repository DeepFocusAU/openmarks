import { zipSync, strToU8 } from "fflate";
import sharp from "sharp";
import { describe, expect, test } from "vitest";
import { parseImport, toGpx, toKml, toKmz, withoutLinks } from "../shared/exchange.ts";
import type { Mark } from "../shared/types.ts";

const mark: Mark = {
  id: 1, name: `Tom & Jerry's <"reef">`, type: "wreck", lat: -33.8512345, lng: 151.2901234, description: "Line one\nLine <two>",
  origin: "Old chart", confirmed: true, collectionIds: [2], depth: 31.5, notes: "Bring a torch", links: ["https://example.com/wreck?a=1&b=2"], extra: [{ name: "Bottom", value: "Sand & <rock>" }], photoIds: [7], documents: [], createdAt: "2026-01-02T03:04:05.000Z", updatedAt: "2026-02-02T03:04:05.000Z",
};
const jpg = await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } }).jpeg().toBuffer();
const extras = { collections: () => [{ name: "Sydney", color: "#ff8800", labelColor: null }], photo: () => ({ mime: "image/jpeg", image: jpg }) };
const bytes = (s: string) => new TextEncoder().encode(s);
const kml = (body: string) => `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>${body}</Document></kml>`;

describe("round trips", () => {
  const core = { name: mark.name, type: "wreck", lat: mark.lat, lng: mark.lng, description: mark.description, origin: "Old chart", confirmed: true, depth: 31.5, notes: mark.notes, links: mark.links, extra: mark.extra, createdAt: mark.createdAt, updatedAt: mark.updatedAt };
  test("GPX", () => expect(parseImport(bytes(toGpx("T", [mark]))).marks[0]).toMatchObject(core));
  test("KML", () => expect(parseImport(bytes(toKml("T", [mark], extras))).marks[0]).toMatchObject({ ...core, collections: ["Sydney"] }));
  test("KMZ keeps photos", () => {
    const [m] = parseImport(toKmz("T", [mark], extras)).marks;
    expect(m).toMatchObject(core);
    expect(Buffer.from(m!.photos[0]!)).toEqual(jpg);
  });
});

test("GPX puts origin and confirmed where other devices can show them", () => {
  expect(toGpx("T", [mark])).toMatch(/<desc>[^]*Depth: 31.5 m\nOrigin: Old chart\nConfirmed: yes\nBottom: Sand[^]*<\/desc>/);
});

test("reads files from other apps", () => {
  const gpx = parseImport(bytes(`<?xml version="1.0"?><gpx><wpt lat="-33.5" lon="151.5"><name>Long Reef Bommie</name></wpt><trk/></gpx>`));
  expect(gpx.ignored).toBe(1);
  expect(gpx.marks[0]).toMatchObject({ type: "reef", confirmed: null, lat: -33.5 });
  const k = parseImport(bytes(kml(`<Placemark><name>X</name><description><![CDATA[Found &amp; dived<br />30 m]]></description><Point><coordinates>
    151.1,-33.2,0 </coordinates></Point></Placemark><Placemark><LineString/></Placemark>`)));
  expect(k).toMatchObject({ ignored: 1, marks: [{ lat: -33.2, lng: 151.1, type: null, description: "Found & dived\n30 m" }] });
});

test("finds photos by bare name and drops a repeated letterhead", () => {
  const places = Array.from({ length: 25 }, (_, i) =>
    `<Placemark><name>W${i}</name><description><![CDATA[<img src="Banner.jpg"/>${i ? "" : '<img src="Bow%20view.jpg"/>'}]]></description><Point><coordinates>151,-33</coordinates></Point></Placemark>`);
  const { marks } = parseImport(zipSync({ "x.kml": strToU8(kml(places.join(""))), "files/Banner.jpg": jpg, "files/Bow view.jpg": jpg }));
  expect(marks.map((m) => m.photos.length)).toEqual([1, ...Array(24).fill(0)]);
});

test("refuses files that aren't usable", () => {
  for (const bad of ["hello", "<html/>", "<gpx><wpt></gpx>", `<!DOCTYPE x [<!ENTITY a "b">]><gpx/>`]) expect(() => parseImport(bytes(bad))).toThrow();
  expect(() => parseImport(Uint8Array.from([0x50, 0x4b, 1, 2]))).toThrow();
});

test("takes a depth from other apps only when it's below the surface", () => {
  const read = (ele: string) => parseImport(bytes(`<gpx><wpt lat="-33.5" lon="151.5"><ele>${ele}</ele><link href="javascript:alert(1)"/><link href="https://example.com/"/></wpt></gpx>`)).marks[0]!;
  expect([read("-18.5").depth, read("12").depth, read("0").depth]).toEqual([18.5, null, null]);
  expect(read("0").links).toEqual(["https://example.com/"]);
});

test("KML has a folder for each collection, its colours, and a card with the details", () => {
  const file = toKml("T", [mark, { ...mark, id: 2, name: "Loose" }], { ...extras, collections: (m) => (m.id === 1 ? [{ name: "Sydney", color: "#ff8800", labelColor: "#112233" }] : []) });
  expect([...file.matchAll(/<Folder>\s*<name>(.*?)<\/name>/g)].map((m) => m[1])).toEqual(["Sydney", "Unsorted"]);
  expect(file).toContain("<color>ff0088ff</color>");
  expect(file).toContain("<LabelStyle><color>ff332211</color></LabelStyle>");
  expect(file).toMatch(/Bring a torch[^]*56H \d{6} E \d{7} N[^]*Bottom/);
  expect(parseImport(bytes(file)).marks.map((m) => m.collections)).toEqual([["Sydney"], []]);
});

test("leaves out photos and web addresses wherever they are", () => {
  const plain = withoutLinks({ ...mark, description: "See https://a.example/x?y=1 for\nmore", notes: "www.b.example", extra: [{ name: "Site", value: "http://c.example" }] });
  expect(plain).toMatchObject({ links: [], photoIds: [], notes: "", extra: [{ name: "Site", value: "" }], description: "See  for\nmore" });
  expect(toGpx("T", [plain]) + toKml("T", [plain], extras)).not.toMatch(/[abc]\.example/);
});
