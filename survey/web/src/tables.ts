import { strFromU8, unzipSync } from "fflate";
import { converter, fromWorld, readPrj } from "./data/project.ts";

/** Points in the kinds of file that need more taking apart: Excel workbooks, shapefiles and OziExplorer waypoints. */
export interface Row { name: string; lat: number; lng: number; depth: number | null; description: string; extra: { name: string; value: string }[]; createdAt?: string }

/** The first sheet of a workbook with anything on it, as rows of text. */
export function readXlsx(bytes: Uint8Array): string[][] {
  // Sheets are XML in a ZIP. A small file can hold a huge one, so sizes are looked at first.
  let size = 0;
  const parts = unzipSync(bytes, { filter: (f) => { const want = /^xl\/(sharedStrings|styles|workbook|worksheets\/sheet\d+)\.xml$/.test(f.name); if (want && (size += f.originalSize) > 300 << 20) throw new Error("That workbook is too big to open here. Save the sheet as CSV and import that."); return want; } });
  const xml = (name: string) => (parts[name] ? new DOMParser().parseFromString(strFromU8(parts[name]), "application/xml") : null);
  const text = (e: Element) => [...e.getElementsByTagName("t")].filter((t) => t.parentElement?.tagName !== "rPh").map((t) => t.textContent).join("");
  const words = [...(xml("xl/sharedStrings.xml")?.getElementsByTagName("si") ?? [])].map(text);
  // Dates are kept as days, and only a cell's style says so.
  const styles = xml("xl/styles.xml"), own = new Map([...(styles?.getElementsByTagName("numFmt") ?? [])].map((f) => [f.getAttribute("numFmtId"), f.getAttribute("formatCode") ?? ""])), dated = [...(styles?.getElementsByTagName("cellXfs")[0]?.getElementsByTagName("xf") ?? [])].map((x) => { const id = Number(x.getAttribute("numFmtId")); return (id >= 14 && id <= 22) || /[ymdh]/i.test((own.get(String(id)) ?? "").replace(/"[^"]*"|\[[^\]]*\]/g, "")); });
  const since = xml("xl/workbook.xml")?.getElementsByTagName("workbookPr")[0]?.getAttribute("date1904") === "1" ? 24107 : 25569;
  for (const name of Object.keys(parts).filter((n) => n.includes("sheet")).sort((a, b) => a.localeCompare(b, "en", { numeric: true }))) {
    if (!name.startsWith("xl/worksheets")) continue;
    const rows = [...xml(name)!.getElementsByTagName("row")].map((r) => {
      const out: string[] = [];
      for (const c of r.getElementsByTagName("c")) {
        const letters = /^[A-Z]+/.exec(c.getAttribute("r") ?? "")?.[0], at = letters ? [...letters].reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0) - 1 : out.length, v = c.getElementsByTagName("v")[0]?.textContent ?? "", kind = c.getAttribute("t");
        if (at > 500) continue;
        while (out.length < at) out.push("");
        out[at] = (kind === "s" ? words[Number(v)] ?? "" : kind === "inlineStr" ? text(c) : kind === "b" ? (v === "1" ? "Yes" : "No") : kind === "e" ? "" : v && !kind && dated[Number(c.getAttribute("s") ?? -1)] ? new Date(Math.round((Number(v) - since) * 86_400_000)).toISOString().replace("T00:00:00.000Z", "") : v).trim();
      }
      return out;
    }).filter((r) => r.some(Boolean));
    if (rows.length > 1) return rows;
  }
  throw new Error("There are no rows in that workbook.");
}

const DEEP = /^(depth|dep|z|water_?dep(th)?|sounding)$/i, NAME = /^(name|title|label|target|target_?id|wreck|site|id)$/i, NOTE = /^(desc|descript|description|comment|comments|remarks|notes?)$/i;
/** The points in a zipped shapefile, with the columns beside them. */
export function readShapes(bytes: Uint8Array): { rows: Row[]; ignored: number } {
  const parts = unzipSync(bytes, { filter: (f) => /\.(shp|dbf|prj|cpg)$/i.test(f.name) && f.originalSize < 300 << 20 }), get = (base: string, end: string) => Object.entries(parts).find(([n]) => n.toLowerCase() === `${base}.${end}`)?.[1];
  const rows: Row[] = [];
  let ignored = 0;
  for (const [file, shp] of Object.entries(parts)) {
    if (!/\.shp$/i.test(file)) continue;
    const base = file.toLowerCase().slice(0, -4), prj = get(base, "prj"), epsg = prj ? readPrj(strFromU8(prj)) : 4326, d = new DataView(shp.buffer, shp.byteOffset, shp.byteLength), dbf = get(base, "dbf"), table = dbf ? readDbf(dbf, strFromU8(get(base, "cpg") ?? new Uint8Array())) : null;
    if (epsg === null) throw new Error(`OpenSurvey doesn't know the coordinate system of ${file}. Export it as latitude and longitude, in WGS84.`);
    const { to } = converter(epsg);
    for (let at = 100, n = 0; at + 12 <= shp.length; n++) {
      const size = d.getInt32(at + 4) * 2, kind = d.getInt32(at + 8, true), many = kind % 10 === 8, start = at + 12;
      at += 8 + size;
      if (size < 4 || !(kind % 10 === 1 || many)) {
        ignored++;
        continue;
      }
      const count = many ? d.getInt32(start + 32, true) : 1;
      for (let i = 0; i < count; i++) {
        const o = many ? start + 36 + i * 16 : start, [lng, lat] = fromWorld(to(d.getFloat64(o, true), d.getFloat64(o + 8, true))), cells = table?.[n] ?? [];
        if (!(Math.abs(lat) < 90 && Math.abs(lng) <= 180)) {
          ignored++;
          continue;
        }
        const named = cells.find((c) => NAME.test(c.name) && c.value), deep = cells.find((c) => DEEP.test(c.name) && c.value && Number.isFinite(Number(c.value))), note = cells.find((c) => NOTE.test(c.name) && c.value);
        rows.push({ name: (named?.value ?? `${file.replace(/^.*\/|\.shp$/gi, "")} ${rows.length + 1}`).slice(0, 200), lat, lng, depth: deep ? Math.abs(Number(deep.value)) : null, description: note?.value ?? "", extra: cells.filter((c) => c !== named && c !== deep && c !== note && c.value).slice(0, 100) });
      }
    }
  }
  return { rows, ignored };
}
function readDbf(b: Uint8Array, page: string): { name: string; value: string }[][] {
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength), count = d.getUint32(4, true), head = d.getUint16(8, true), size = d.getUint16(10, true), fields: { name: string; at: number; long: number; kind: string }[] = [], say = new TextDecoder(/utf-?8|65001/i.test(page) ? "utf-8" : "windows-1252");
  for (let o = 32, at = 1; o + 32 <= head && b[o] !== 13; o += 32) {
    const long = b[o + 16]!;
    fields.push({ name: say.decode(b.subarray(o, o + 11)).split("\0")[0]!.trim(), at, long, kind: String.fromCharCode(b[o + 11]!) });
    at += long;
  }
  return Array.from({ length: Math.min(count, Math.floor((b.length - head) / (size || 1))) }, (_, i) => fields.map((f) => {
    const v = say.decode(b.subarray(head + i * size + f.at, head + i * size + f.at + f.long)).replace(/\0/g, "").trim();
    return { name: f.name, value: f.kind === "D" && /^\d{8}$/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6)}` : f.kind === "N" && /^\*+$/.test(v) ? "" : v };
  }));
}

/** OziExplorer's waypoint file: four lines at the top, then one waypoint on each. */
export function readOzi(text: string): { rows: Row[]; ignored: number } {
  const lines = text.split(/\r?\n/), datum = lines[1] ?? "", old = /1966/.test(datum) ? 4202 : /1994/.test(datum) ? 4283 : null, unsure = !old && !/WGS ?84|2020/i.test(datum) ? datum.split(",")[0]!.trim() : "", move = old ? converter(old).to : null, rows: Row[] = [];
  let ignored = 0;
  for (const line of lines.slice(4)) {
    if (!line.trim()) continue;
    // Commas inside a name are written as another character.
    const c = line.split(",").map((v) => v.trim().replaceAll("\u00d1", ",")), lat = Number(c[2]), lng = Number(c[3]), days = Number(c[4]), feet = Number(c[14]);
    if (!c[2] || !c[3] || !(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) {
      ignored++;
      continue;
    }
    const [x, y] = move ? fromWorld(move(lng, lat)) : [lng, lat], note = c[10] ?? "", more = [...(c[14] && Number.isFinite(feet) && feet !== -777 && feet !== 0 ? [{ name: "Altitude (m)", value: (feet * 0.3048).toFixed(1) }] : []), ...(old || unsure ? [{ name: "Position first given in", value: old ? datum.split(",")[0]!.trim() : `${unsure}, not converted` }] : [])];
    rows.push({ name: (c[1] || "Unnamed target").slice(0, 200), lat: y, lng: x, depth: null, description: note === c[1] ? "" : note, extra: more, ...(days > 20000 && days < 80000 && { createdAt: new Date((days - 25569) * 86_400_000).toISOString() }) });
  }
  return { rows, ignored };
}
