import { DOMParser, type Element } from "@xmldom/xmldom";
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";
import { formatPosition } from "./coords.ts";
import { utmText } from "./utm.ts";
import { MARK_TYPES, type Collection, type Detail, type Mark, type MarkInput, type MarkType } from "./types.ts";
import { HttpError } from "./errors.ts";

const NS = "https://openmarks.app/ns/1";
// XML 1.0 forbids most control characters even when escaped.
const esc = (s: string) =>
  s.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")
    .replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

/** Most of these have no standard field, so they are also spelled out in the description. */
export function fullDescription(m: Mark): string {
  const facts = [`Type: ${m.type}`, m.depth !== null && `Depth: ${m.depth} m`, m.origin && `Origin: ${m.origin}`, `Confirmed: ${m.confirmed ? "yes" : "no"}`,
    ...m.extra.map((d) => `${d.name}: ${d.value}`), ...m.links];
  return [m.description, m.notes, facts.filter(Boolean).join("\n")].filter(Boolean).join("\n\n");
}

// Garmin symbol names, which most chart plotters recognise.
const GPX_SYMBOL: Record<MarkType, string> = {
  "dive site": "Diver Down Flag 1", reef: "Fishing Area", wreck: "Shipwreck", spear: "Fishing Hot Spot Facility", other: "Waypoint",
};
/** KML colours are written alpha, blue, green, red. */
const KML_COLOR: Record<MarkType, string> = {
  "dive site": "ff3b2fd6", reef: "ff4f8a1f", wreck: "ff4a3a2b", spear: "ff0a7be0", other: "ff8a7a6b",
};

export function toGpx(title: string, marks: Mark[]): string {
  const wpts = marks.map((m) => `  <wpt lat="${m.lat.toFixed(7)}" lon="${m.lng.toFixed(7)}">
${m.depth === null ? "" : `    <ele>${-m.depth}</ele>\n`}    <time>${esc(m.createdAt)}</time>
    <name>${esc(m.name)}</name>
    <desc>${esc(fullDescription(m))}</desc>
${m.links.map((l) => `    <link href="${esc(l)}"/>\n`).join("")}    <sym>${GPX_SYMBOL[m.type]}</sym>
    <type>${esc(m.type)}</type>
    <extensions>
      <om:mark>
        <om:description>${esc(m.description)}</om:description>
        <om:origin>${esc(m.origin)}</om:origin>
        <om:confirmed>${m.confirmed}</om:confirmed>
        <om:notes>${esc(m.notes)}</om:notes>
        <om:extra>${esc(JSON.stringify(m.extra))}</om:extra>
        <om:modified>${esc(m.updatedAt)}</om:modified>
      </om:mark>
    </extensions>
  </wpt>`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="OpenMarks" xmlns="http://www.topografix.com/GPX/1/1" xmlns:om="${NS}">
  <metadata><name>${esc(title)}</name></metadata>
${wpts.join("\n")}
</gpx>
`;
}

export interface ExportExtras {
  /** The collections a mark is in, so that importing the file again can restore them. The first is the folder it goes in. */
  collections: (m: Mark) => Pick<Collection, "name" | "color" | "labelColor">[];
  photo: (id: number) => { mime: string; image: Uint8Array };
}
const EXTENSION: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const photoPath = (id: number, mime: string) => `files/photo-${id}.${EXTENSION[mime] ?? "jpg"}`;

/** A copy to pass on without photos or web addresses, including any inside its text. */
export function withoutLinks(m: Mark): Mark {
  const plain = (s: string) => s.replace(/\b(?:https?:\/\/|www\.)[^\s<>"']+/gi, "").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
  return { ...m, description: plain(m.description), notes: plain(m.notes), origin: plain(m.origin), links: [], photoIds: [], extra: m.extra.map((d) => ({ name: d.name, value: plain(d.value) })) };
}

/** KML writes colours as alpha, blue, green, red. */
const kmlColor = (hex: string) => `ff${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}`;

/** The card Google Earth opens for a mark. Styles are inline, because it ignores style sheets. */
function card(m: Mark, photos: string[]): string {
  const utm = utmText(m.lat, m.lng), lines = (s: string) => esc(s).replace(/\n/g, "<br/>");
  const row = (name: string, value: string) => `<tr><td style="color:#9fb6c6;padding:2px 12px 2px 0;vertical-align:top">${esc(name)}</td><td style="padding:2px 0">${value}</td></tr>`;
  return `<div style="width:360px;background:#0e2a3f;color:#fff;font-family:Arial,sans-serif;font-size:14px;line-height:1.45;padding:14px">${
    photos.map((src) => `<img src="${src}" width="360" style="margin-bottom:10px"/>`).join("")}${
    m.description && `<p style="margin:0 0 10px">${lines(m.description)}</p>`}${
    m.notes && `<p style="margin:0 0 10px;padding:8px 10px;background:#1d4562"><b>Notes</b><br/>${lines(m.notes)}</p>`}<table style="color:#fff;font-size:14px">${[
    row("Position", esc(formatPosition(m.lat, m.lng, "ddm"))), utm ? row("UTM", utm) : "",
    m.depth === null ? "" : row("Depth", `${m.depth} m`), row("Type", esc(m.type)), row("Confirmed", m.confirmed ? "Yes" : "No"),
    m.origin && row("Origin", esc(m.origin)), ...m.extra.map((d) => row(d.name, lines(d.value))),
    ...m.links.map((l) => row("Link", `<a style="color:#8fd0ff" href="${esc(l)}">${esc(l)}</a>`)),
  ].join("")}</table></div>`;
}

export function toKml(title: string, marks: Mark[], extras: ExportExtras, withPhotos = false): string {
  const data = (name: string, value: string) => `<Data name="${name}"><value>${esc(value)}</value></Data>`;
  const styles = new Map<string, string>(), folders = new Map<string, string[]>();
  for (const m of marks) {
    const inside = extras.collections(m), pin = inside.find((c) => c.color)?.color, label = inside.find((c) => c.labelColor)?.labelColor;
    const color = pin ? kmlColor(pin) : KML_COLOR[m.type], style = `pin-${color}${label ? `-${kmlColor(label)}` : ""}`;
    styles.set(style, `    <Style id="${style}">
      <IconStyle><color>${color}</color><scale>1.1</scale><Icon><href>https://maps.google.com/mapfiles/kml/paddle/wht-blank.png</href></Icon><hotSpot x="0.5" y="0" xunits="fraction" yunits="fraction"/></IconStyle>${label ? `
      <LabelStyle><color>${kmlColor(label)}</color></LabelStyle>` : ""}
      <BalloonStyle><bgColor>ff3f2a0e</bgColor><textColor>ffffffff</textColor><text><![CDATA[<h2 style="color:#fff;font-family:Arial,sans-serif;margin:14px 14px 0">$[name]</h2>$[description]]]></text></BalloonStyle>
    </Style>`);
    const place = `      <Placemark>
        <name>${esc(m.name)}</name>
        <description>${esc(card(m, withPhotos ? m.photoIds.map((id) => photoPath(id, extras.photo(id).mime)) : []))}</description>
        <TimeStamp><when>${esc(m.createdAt)}</when></TimeStamp>
        <styleUrl>#${style}</styleUrl>
        <ExtendedData>
          ${data("om:type", m.type)}
          ${data("om:description", m.description)}
          ${data("om:origin", m.origin)}
          ${data("om:confirmed", String(m.confirmed))}
          ${data("om:depth", m.depth === null ? "" : String(m.depth))}
          ${data("om:notes", m.notes)}
          ${data("om:links", JSON.stringify(m.links))}
          ${data("om:extra", JSON.stringify(m.extra))}
          ${data("om:modified", m.updatedAt)}
          ${data("om:collections", JSON.stringify(inside.map((c) => c.name)))}
        </ExtendedData>
        <Point><coordinates>${m.lng.toFixed(7)},${m.lat.toFixed(7)}</coordinates></Point>
      </Placemark>`;
    const folder = inside[0]?.name ?? "Unsorted";
    folders.set(folder, [...(folders.get(folder) ?? []), place]);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${esc(title)}</name>
${[...styles.values()].join("\n")}
${[...folders].map(([name, places]) => `    <Folder>
      <name>${esc(name)}</name>
${places.join("\n")}
    </Folder>`).join("\n")}
  </Document>
</kml>
`;
}

/** Like KML, with each mark's photos packed inside the file. */
export function toKmz(title: string, marks: Mark[], extras: ExportExtras): Uint8Array {
  const files: Zippable = { "doc.kml": strToU8(toKml(title, marks, extras, true)) };
  for (const id of marks.flatMap((m) => m.photoIds)) {
    const { mime, image } = extras.photo(id);
    files[photoPath(id, mime)] = [image, { level: 0 }];
  }
  return zipSync(files);
}

export type ImportedMark = Omit<MarkInput, "collectionIds" | "type" | "confirmed"> & {
  /** Null where the file doesn't say, so the person importing it can decide. */
  type: MarkType | null;
  confirmed: boolean | null;
  createdAt?: string;
  updatedAt?: string;
  collections: string[];
  /** The folders it was in, from the outermost in. Only in KML files that have some. */
  folders?: string[];
  photos: Uint8Array[];
};
const MAX_XML = 50 * 2 ** 20;
const MAX_UNZIPPED = 500 * 2 ** 20;

function readKmz(bytes: Uint8Array): { text: string; files: Map<string, Uint8Array> } {
  let best: Record<string, Uint8Array>;
  let total = 0;
  try {
    best = unzipSync(bytes, {
      filter: (f) => {
        const kml = /\.kml$/i.test(f.name);
        if (!kml && !/\.(jpe?g|png|webp|gif)$/i.test(f.name)) return false;
        total += f.originalSize;
        if (total > MAX_UNZIPPED || (kml && f.originalSize > MAX_XML)) throw new HttpError(413, "That file is too large to import.");
        return true;
      },
    });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, "That KMZ file couldn't be opened.");
  }
  const name = Object.keys(best).filter((n) => /\.kml$/i.test(n)).sort((a, b) => a.split("/").length - b.split("/").length)[0];
  if (!name) throw new HttpError(400, "That KMZ file has no placemarks file inside it.");
  return { text: strFromU8(best[name]!), files: new Map(Object.entries(best)) };
}

const kids = (el: Element, name: string) =>
  Array.from(el.childNodes).filter((n): n is Element => n.nodeType === 1 && (n as Element).localName === name);
const childText = (el: Element, name: string) => kids(el, name)[0]?.textContent?.trim() ?? "";
const deep = (el: Element, name: string) => Array.from(el.getElementsByTagNameNS("*", name)) as Element[];

function foldersOf(p: Element): { folders?: string[] } {
  const out: string[] = [];
  for (let up = p.parentNode as Element | null; up; up = up.parentNode as Element | null) if (up.localName === "Folder" && childText(up, "name")) out.unshift(childText(up, "name").slice(0, 200));
  return out.length ? { folders: out } : {};
}
const base = (path: string) => path.split(/[\\/]/).pop()!.toLowerCase();

function guessType(...hints: string[]): MarkType | null {
  const exact = hints.map((h) => h.trim().toLowerCase()).find((h) => (MARK_TYPES as readonly string[]).includes(h));
  if (exact) return exact as MarkType;
  const s = hints.join(" ").toLowerCase();
  if (/wreck/.test(s)) return "wreck";
  if (/spear/.test(s)) return "spear";
  if (/\bdiv(e|er|ing)\b|scuba/.test(s)) return "dive site";
  if (/reef|bommie|bombora/.test(s)) return "reef";
  return null;
}
function names(json: string | undefined): string[] {
  try {
    const v: unknown = JSON.parse(json ?? "[]");
    return Array.isArray(v) ? v.filter((n): n is string => typeof n === "string" && !!n.trim()).map((n) => n.trim().slice(0, 100)) : [];
  } catch {
    return [];
  }
}
/** Depth as OpenMarks writes it: metres, or blank for none. */
const metres = (s: string | undefined) => (s && s.trim() && Math.abs(Number(s)) <= 9000 ? Number(s) : null);
const webLinks = (all: unknown): string[] => (Array.isArray(all) ? all.filter((l): l is string => typeof l === "string" && l.length <= 2000 && /^https?:\/\/[^\s/]+\S*$/i.test(l) && URL.canParse(l)).slice(0, 50) : []);
function details(json: string | undefined): Detail[] {
  try {
    const v: unknown = JSON.parse(json || "[]");
    return Array.isArray(v) ? v.flatMap((d: Partial<Detail> | null) => (typeof d?.name === "string" && d.name.trim() && typeof d.value === "string" ? [{ name: d.name.trim().slice(0, 100), value: d.value.trim().slice(0, 2000) }] : [])).slice(0, 100) : [];
  } catch {
    return [];
  }
}
const list = (json: string | undefined): unknown => {
  try { return JSON.parse(json || "[]"); } catch { return []; }
};
const isoDate = (s: string) => (s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : undefined);
const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const htmlToText = (s: string) =>
  s.replace(/<br\s*\/?>\s*|<\/(p|div|tr|li)>\s*/gi, "\n").replace(/<[a-z/!][^>]*>/gi, "")
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, e: string) => ENTITY[e]!)
    .replace(/&#(\d{1,6});/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

/** Reads waypoints and point placemarks. Tracks, routes and shapes are counted as ignored. */
export function parseImport(bytes: Uint8Array): { marks: ImportedMark[]; ignored: number } {
  const zipped = bytes[0] === 0x50 && bytes[1] === 0x4b;
  const kmz = zipped ? readKmz(bytes) : null;
  const text = kmz ? kmz.text : new TextDecoder(bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : "utf-8").decode(bytes);
  const bad = () => new HttpError(400, "That file isn't a GPX, KML or KMZ file I can read.");
  // Neither format needs a DTD, and refusing one rules out entity-expansion attacks.
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw bad();
  let root: Element | null;
  try {
    root = new DOMParser({ onError: (level, msg) => { if (level !== "warning") throw new Error(msg); } })
      .parseFromString(text, "text/xml").documentElement;
  } catch {
    throw bad();
  }
  if (!root || !["gpx", "kml"].includes(root.localName ?? "")) throw bad();
  const marks: ImportedMark[] = [];
  let ignored = 0;
  const add = (m: ImportedMark) => {
    if (Number.isFinite(m.lat) && Number.isFinite(m.lng) && Math.abs(m.lat) <= 90 && Math.abs(m.lng) <= 180)
      marks.push({ ...m, name: (m.name || "Unnamed mark").slice(0, 200), description: m.description.slice(0, 10000), origin: m.origin.slice(0, 500) });
    else ignored++;
  };

  if (root.localName === "gpx") {
    ignored += kids(root, "trk").length + kids(root, "rte").length;
    for (const w of kids(root, "wpt")) {
      const ext = kids(w, "extensions").flatMap((e) => kids(e, "mark")).find((e) => e.namespaceURI === NS);
      const name = childText(w, "name");
      const desc = childText(w, "desc") || childText(w, "cmt");
      add({
        name, lat: parseFloat(w.getAttribute("lat") ?? ""), lng: parseFloat(w.getAttribute("lon") ?? ""),
        type: guessType(childText(w, "type"), childText(w, "sym"), name),
        description: ext ? childText(ext, "description") : htmlToText(desc),
        origin: ext ? childText(ext, "origin") : childText(w, "src"),
        confirmed: ext ? childText(ext, "confirmed") === "true" : null, collections: [], photos: [],
        // Only depths below the surface: other apps write the height of the land, or of the receiver.
        depth: Number(childText(w, "ele")) < 0 ? metres(String(-Number(childText(w, "ele")))) : ext && childText(w, "ele") ? metres(String(-Number(childText(w, "ele")) || 0)) : null,
        notes: ext ? childText(ext, "notes").slice(0, 10000) : "", links: webLinks(kids(w, "link").map((l) => l.getAttribute("href"))), extra: ext ? details(childText(ext, "extra")) : [],
        createdAt: isoDate(childText(w, "time")), updatedAt: ext && isoDate(childText(ext, "modified")),
      });
    }
  } else {
    const placemarks = deep(root, "Placemark");
    const byBase = new Map([...(kmz?.files ?? [])].map(([path, file]) => [base(path), file]));
    // A picture repeated on many marks is a letterhead, not a photo of the site.
    const uses = new Map<string, number>();
    for (const [, src] of text.matchAll(/<img[^>]+src\s*=\s*["']([^"']+)["']/gi)) uses.set(base(src!), (uses.get(base(src!)) ?? 0) + 1);
    const banners = new Set([...uses].filter(([, n]) => n > 20).map(([name]) => name));
    for (const p of placemarks) {
      const point = kids(p, "Point")[0] ?? kids(p, "MultiGeometry").flatMap((g) => kids(g, "Point"))[0];
      if (!point) {
        ignored++;
        continue;
      }
      const data = new Map(deep(p, "Data").map((d) => [d.getAttribute("name") ?? "", childText(d, "value")]));
      const ours = data.has("om:type");
      const [lng, lat] = childText(point, "coordinates").split(",").map(parseFloat);
      const name = childText(p, "name");
      const html = childText(p, "description");
      const photos = Array.from(html.matchAll(/<img[^>]+src\s*=\s*["']([^"']+)["']/gi)).flatMap(([, src]) => {
        let path = src!.replace(/^\.\//, "");
        try { path = decodeURIComponent(path); } catch { /* a literal % in the file name */ }
        // Files edited by hand often drop the folder, so fall back to the bare file name.
        const file = kmz?.files.get(path) ?? kmz?.files.get(src!) ?? byBase.get(base(path));
        return file && !banners.has(base(path)) ? [file] : [];
      });
      add({
        photos, ...foldersOf(p), collections: names(data.get("om:collections")),
        name, lat: lat ?? NaN, lng: lng ?? NaN,
        type: ours ? guessType(data.get("om:type")!) : guessType(name),
        description: ours ? data.get("om:description") ?? "" : htmlToText(html),
        origin: data.get("om:origin") ?? "",
        confirmed: ours ? data.get("om:confirmed") === "true" : null,
        depth: metres(data.get("om:depth")), notes: (data.get("om:notes") ?? "").slice(0, 10000), links: webLinks(list(data.get("om:links"))), extra: details(data.get("om:extra")),
        createdAt: isoDate(kids(p, "TimeStamp").map((t) => childText(t, "when"))[0] ?? ""),
        updatedAt: isoDate(data.get("om:modified") ?? ""),
      });
    }
  }
  return { marks, ignored };
}
