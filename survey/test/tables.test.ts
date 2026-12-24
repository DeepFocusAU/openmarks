import { DOMParser } from "@xmldom/xmldom";
import { strToU8, zipSync } from "fflate";
import { beforeAll, describe, expect, test } from "vitest";
import { read } from "../web/src/exchange.ts";

beforeAll(() => void Object.assign(globalThis, { DOMParser }));
const row = (n: number, cells: string) => `<row r="${n}">${cells}</row>`, word = (r: string, i: number) => `<c r="${r}" t="s"><v>${i}</v></c>`, num = (r: string, v: number, s = 0) => `<c r="${r}" s="${s}"><v>${v}</v></c>`;

describe("other files", () => {
  test("Excel workbooks, with their dates and gaps", async () => {
    const words = ["Name", "Latitude", "Longitude", "Depth", "Date", "Boat", "Old <b>", "Reef"];
    const book = zipSync({
      "xl/workbook.xml": strToU8("<workbook><workbookPr/></workbook>"),
      "xl/sharedStrings.xml": strToU8(`<sst>${words.map((w) => (w === "Reef" ? "<si><r><t>Re</t></r><r><t>ef</t></r></si>" : `<si><t>${w.replace(/</g, "&lt;")}</t></si>`)).join("")}</sst>`),
      "xl/styles.xml": strToU8('<styleSheet><numFmts><numFmt numFmtId="170" formatCode="d mmm yyyy"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="170"/></cellXfs></styleSheet>'),
      "xl/worksheets/sheet1.xml": strToU8("<worksheet><sheetData/></worksheet>"),
      "xl/worksheets/sheet2.xml": strToU8(`<worksheet><sheetData>${row(1, ["A1", "B1", "C1", "D1", "E1", "F1"].map(word).join(""))}${row(2, word("A2", 6) + num("B2", -33.5) + num("C2", 151.5) + num("E2", 44197, 1) + word("F2", 7))}</sheetData></worksheet>`),
    });
    const { found, ignored } = await read("a.xlsx", book);
    expect(ignored).toBe(0);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ name: "Old <b>", lat: -33.5, lng: 151.5, depth: null, createdAt: "2021-01-01T00:00:00.000Z", extra: [{ name: "Boat", value: "Reef" }] });
  });
  test("a zipped shapefile in MGA, with its columns", async () => {
    const shp = new DataView(new ArrayBuffer(128)), dbf = new Uint8Array(32 + 64 + 1 + 1 + 20 + 6);
    shp.setInt32(104, 10), shp.setInt32(108, 1, true), shp.setFloat64(112, 334873, true), shp.setFloat64(120, 6252266, true);
    const d = new DataView(dbf.buffer);
    d.setUint32(4, 1, true), d.setUint16(8, 97, true), d.setUint16(10, 27, true);
    dbf.set(strToU8("TARGET"), 32), (dbf[43] = 67), (dbf[48] = 20), dbf.set(strToU8("DEPTH"), 64), (dbf[75] = 78), (dbf[80] = 6), (dbf[96] = 13);
    dbf.set(strToU8(" Big blip            -24.5".padEnd(27)), 97);
    const zip = zipSync({ "x/Targets.shp": new Uint8Array(shp.buffer), "x/Targets.dbf": dbf, "x/Targets.prj": strToU8('PROJCS["GDA2020_MGA_Zone_56",GEOGCS["GDA2020",DATUM["GDA2020",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",10000000.0],PARAMETER["Central_Meridian",153.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]') });
    const { found } = await read("t.zip", zip);
    expect(found[0]).toMatchObject({ name: "Big blip", depth: 24.5 });
    expect(found[0]!.lat).toBeCloseTo(-33.857, 2);
    expect(found[0]!.lng).toBeCloseTo(151.215, 2);
  });
  test("OziExplorer waypoints, moved from an older datum", async () => {
    const file = (datum: string) => strToU8(`OziExplorer Waypoint File Version 1.1\r\n${datum}\r\nReserved 2\r\ngarmin\r\n1,Reef\r\n1,WALL1, -33.500000, 151.500000,44197.5, 0, 1, 3, 0, 65535,Good wall, 0, 0, 0, -777, 6\r\n`);
    const now = await read("a.wpt", file("WGS 84")), old = await read("a.wpt", file("Australian Geodetic 1966"));
    expect(now).toMatchObject({ ignored: 1, found: [{ name: "WALL1", lat: -33.5, lng: 151.5, description: "Good wall", createdAt: "2021-01-01T12:00:00.000Z", extra: [] }] });
    // About 200 m to the north-east.
    expect((old.found[0]!.lat + 33.5) * 111_000).toBeGreaterThan(120);
    expect((old.found[0]!.lng - 151.5) * 92_000).toBeGreaterThan(60);
    expect(old.found[0]!.extra[0]!.value).toMatch(/1966/);
  });
  test("says what to do with files that can't be read", async () => {
    await expect(read("a.xls", new Uint8Array([0xd0, 0xcf]))).rejects.toThrow(/\.xlsx/);
    await expect(read("a.shp", new Uint8Array(100))).rejects.toThrow(/ZIP/);
  });
});
