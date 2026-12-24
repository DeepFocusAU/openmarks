import { DOMParser } from "@xmldom/xmldom";
import { strToU8, zipSync } from "fflate";
import { beforeAll, expect, it } from "vitest";
import { read } from "../web/src/exchange.ts";

beforeAll(() => void Object.assign(globalThis, { DOMParser: class { parseFromString(s: string, t: string) { return new DOMParser({ onError: () => {} }).parseFromString(s, t as "text/xml"); } } }));
/** Files cut short or with bytes changed are refused, or read as far as they go. They never hang or give positions that aren't on the map. */
it("survives broken files", async () => {
  const shp = new Uint8Array(100 + 28 * 30), d = new DataView(shp.buffer), dbf = new Uint8Array(65 + 30 * 11).fill(32), t = new DataView(dbf.buffer);
  for (let i = 0; i < 30; i++) d.setInt32(100 + i * 28 + 4, 10), d.setInt32(108 + i * 28, 1, true), d.setFloat64(112 + i * 28, 151 + i / 100, true), d.setFloat64(120 + i * 28, -33, true);
  t.setUint32(4, 30, true), t.setUint16(8, 65, true), t.setUint16(10, 11, true), dbf.set(strToU8("NAME"), 32), (dbf[43] = 67), (dbf[48] = 10), (dbf[64] = 13);
  const book = { "xl/workbook.xml": strToU8("<workbook/>"), "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData>${["Lat,Lng", "-33,151", "-34,152"].map((r, i) => `<row r="${i + 1}">${r.split(",").map((v, c) => `<c r="${"AB"[c]}${i + 1}" t="inlineStr"><is><t>${v}</t></is></c>`).join("")}</row>`).join("")}</sheetData></worksheet>`) };
  let seed = 7;
  const r = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
  expect((await read("a.xlsx", zipSync(book))).found).toHaveLength(2);
  expect((await read("a.zip", zipSync({ "a.shp": shp, "a.dbf": dbf }))).found).toHaveLength(30);
  for (let k = 0; k < 400; k++) {
    const harm = (b: Uint8Array) => { const c = b.slice(0, r(3) ? b.length : r(b.length)); for (let i = 0; i < 1 + r(6); i++) if (c.length) c[r(c.length)] = r(256); return c; };
    const [name, bytes] = k % 4 === 0 ? ["a.zip", zipSync({ "a.shp": harm(shp), "a.dbf": harm(dbf) })] : k % 4 === 1 ? ["a.zip", harm(zipSync({ "a.shp": shp, "a.dbf": dbf }))] : k % 4 === 2 ? ["a.xlsx", harm(zipSync(book))] : ["a.wpt", harm(strToU8("OziExplorer Waypoint File Version 1.1\r\nWGS 84\r\n\r\n\r\n1,A,-33,151,1,0,1\r\n2,B,-34,152,2,0,1\r\n"))];
    const out = await read(name as string, bytes as Uint8Array).catch((e: unknown) => { expect(e).toBeInstanceOf(Error); return null; });
    for (const f of out?.found ?? []) expect(Math.abs(f.lat) <= 90 && Math.abs(f.lng) <= 180, `${name} ${f.lat} ${f.lng}`).toBe(true);
  }
});
