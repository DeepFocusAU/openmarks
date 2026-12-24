import { distance } from "../../../shared/geo.ts";
import { parseCoord } from "../../../shared/coords.ts";
import { parseImport, toGpx, toKml, toKmz, withoutLinks } from "../../../shared/exchange.ts";
import type { Collection, Detail, Mark } from "../../../shared/types.ts";
import { OUTCOME_NAMES, OUTCOMES, RANKINGS, type Category, type Outcome, type Target } from "../../shared/types.ts";
import { mains, under, type Place } from "./CategoryPick.tsx";
import type { Library, NewTarget } from "./library.ts";
import { colourOf, pathOf } from "./paths.ts";

/** Targets in files: GPX, KML, KMZ and spreadsheets. */
export interface Found { name: string; lat: number; lng: number; depth: number | null; description: string; notes: string; source: string; links: string[]; extra: Detail[]; folders: string[]; photos: Uint8Array[]; createdAt?: string; category?: string; group?: string; kind?: string; ranking?: number; outcome?: Outcome; notWreck?: boolean; survey?: string; first?: Partial<Target["first"]> }

export function readCsv(text: string): string[][] {
  const start = text.slice(0, 5000).split("\n")[0]!, by = [",", ";", "\t"].sort((a, b) => start.split(b).length - start.split(a).length)[0]!, rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === by || c === "\n") {
      row.push(cell.replace(/\r$/, "").trim());
      cell = "";
      if (c === "\n") rows.push(row), (row = []);
    } else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell.trim()]);
  return rows.filter((r) => r.some(Boolean));
}
const HEADS: [keyof Found | "firstLat" | "firstLng" | "firstName", RegExp][] = [
  ["firstName", /^first name$/i], ["firstLat", /^first latitude$/i], ["firstLng", /^first longitude$/i], ["name", /^(name|title|target|waypoint|mark|label|id)$/i], ["lat", /^(lat|latitude|y)$/i], ["lng", /^(lon|lng|long|longitude|x)$/i], ["depth", /^(depth|z|depth ?\(?m\)?)$/i],
  ["category", /^(category|collection|folder)$/i], ["group", /^(group|sub-?category)$/i], ["kind", /^(kind|type)$/i], ["source", /^(source|origin|from)$/i], ["ranking", /^(rank|ranking|priority)$/i], ["outcome", /^(result|outcome)$/i], ["notWreck", /^not a wreck$/i],
  ["survey", /^survey$/i], ["description", /^(description|desc|comment|comments)$/i], ["notes", /^notes?$/i], ["links", /^(link|links|web links|url)$/i], ["createdAt", /^(created|date|time|added)$/i],
];
const rankOf = (s: string) => Math.max(0, RANKINGS.findIndex((r) => r.toLowerCase() === s.trim().toLowerCase()), /^[0-4]$/.test(s.trim()) ? Number(s) : 0);
function fromRows([head, ...rows]: string[][]): { found: Found[]; ignored: number } {
  const at = new Map<string, number>();
  for (const [key, test] of HEADS) {
    const i = head?.findIndex((h, i) => test.test(h) && ![...at.values()].includes(i)) ?? -1;
    if (i >= 0) at.set(key, i);
  }
  if (!at.has("lat") || !at.has("lng")) throw new Error("That spreadsheet needs a first row of column names, with one called Latitude and one called Longitude.");
  const spare = head!.flatMap((h, i) => (h && ![...at.values()].includes(i) ? [[h.slice(0, 100), i] as const] : [])), found: Found[] = [];
  for (const r of rows) {
    const cell = (k: string) => (r[at.get(k) ?? -1] ?? "").replace(/^'(?=[=+@-])/, ""), lat = parseCoord(cell("lat"), "lat"), lng = parseCoord(cell("lng"), "lng"), depth = parseFloat(cell("depth")), result = cell("outcome").toLowerCase(), created = Date.parse(cell("createdAt")), was = [parseCoord(cell("firstLat"), "lat"), parseCoord(cell("firstLng"), "lng")];
    if (lat === null || lng === null) continue;
    found.push({
      name: (cell("name") || "Unnamed target").slice(0, 200), lat, lng, depth: Number.isFinite(depth) ? depth : null, description: cell("description"), notes: cell("notes"), source: cell("source"), links: cell("links").split(/\s+/).filter((l) => /^https?:\/\//i.test(l)), folders: [], photos: [],
      extra: spare.flatMap(([name, i]) => (r[i] ? [{ name, value: r[i]!.slice(0, 2000) }] : [])).slice(0, 100), category: cell("category"), group: cell("group"), kind: cell("kind"), ranking: rankOf(cell("ranking")), survey: cell("survey"), notWreck: /^(yes|true|1)$/i.test(cell("notWreck")),
      outcome: OUTCOMES.find((o) => o && (o === result || OUTCOME_NAMES[o].toLowerCase() === result)) ?? "", ...(Number.isFinite(created) && { createdAt: new Date(created).toISOString() }),
      ...((cell("firstName") || was[0] !== null) && { first: { ...(cell("firstName") && { name: cell("firstName") }), ...(was[0] !== null && was[1] !== null && { lat: was[0], lng: was[1] }) } }),
    });
  }
  return { found, ignored: rows.length - found.length };
}
/** Whether a ZIP has a file like this in it. The names in one are written plainly near its end. */
const holds = (zip: Uint8Array, test: RegExp) => test.test(new TextDecoder("latin1").decode(zip.subarray(-65_536)));
export async function read(name: string, bytes: Uint8Array): Promise<{ found: Found[]; ignored: number }> {
  const text = () => new TextDecoder().decode(bytes).replace(/^\uFEFF/, ""), zipped = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (/\.xls$/i.test(name) && !zipped) throw new Error("That's an old Excel file. Open it in Excel, save it as an Excel Workbook (.xlsx) or CSV, and import that.");
  if (/\.(shp|dbf|shx)$/i.test(name)) throw new Error("A shapefile is several files. Put them in one ZIP file (.shp, .dbf and .prj) and import that.");
  if (/\.wpt$/i.test(name) || /^OziExplorer Waypoint/i.test(text().slice(0, 30)) || (zipped && holds(bytes, /xl\/work|\.shp/i))) {
    const t = await import("./tables.ts");
    if (zipped && holds(bytes, /xl\/work/i)) return fromRows(t.readXlsx(bytes));
    if (!zipped && !/^OziExplorer/i.test(text())) throw new Error("OpenSurvey can't read that kind of .wpt file. Export the waypoints as GPX instead.");
    const { rows, ignored } = zipped ? t.readShapes(bytes) : t.readOzi(new TextDecoder("windows-1252").decode(bytes));
    return { ignored, found: rows.map((r) => ({ ...r, notes: "", source: "", links: [], folders: [], photos: [] })) };
  }
  if (/\.(csv|tsv|txt)$/i.test(name)) return fromRows(readCsv(text()));
  const { marks, ignored } = parseImport(bytes);
  return { ignored, found: marks.map((m) => ({ name: m.name === "Unnamed mark" ? "Unnamed target" : m.name, lat: m.lat, lng: m.lng, depth: m.depth ?? null, description: m.description, notes: m.notes ?? "", source: m.origin, links: m.links ?? [], extra: m.extra ?? [], folders: m.folders ?? m.collections, photos: m.photos, ...(m.createdAt && { createdAt: m.createdAt }), ...(m.type === "wreck" && m.confirmed && { outcome: "wreck" as const }) })) };
}

export type Role = "none" | "category" | "group" | "kind" | "source";
export interface Plan {
  /** Where targets go that no folder says otherwise for. */
  place: Place;
  /** What each level of folders becomes, from the outermost in. */
  levels: Role[];
  source: string;
  ranking: number;
  survey: number | null;
  /** Reads depths such as "19m to 25m" out of the names. */
  depths: boolean;
  /** Leaves out those that are already in the database. */
  skip: boolean;
}
const plain = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9 ]/g, " ").replace(/s\b/g, "").replace(/\s+/g, " ").trim();
const named = <T extends Category>(list: T[], name: string) => list.find((c) => plain(c.name) === plain(name));
export const folderNames = (found: Found[], level: number) => [...new Set(found.map((f) => f.folders[level]).filter((f): f is string => !!f))];
/** Two depths, or a single one, as people put them in names. A lone height such as "5m wall" isn't a depth. */
export function depthIn(name: string): { depth: number; text: string } | null {
  const two = /(\d+(?:\.\d+)?)\s*m?\s*(?:to|-|–)\s*(\d+(?:\.\d+)?)\s*m\b/i.exec(name), one = /(?:\b(?:at|in|depth)\s+(\d+(?:\.\d+)?)\s*m\b)|(?:^|[\s,(])(\d+(?:\.\d+)?)\s*m (?:deep|depth)/i.exec(name);
  if (two) return { depth: Math.max(Number(two[1]), Number(two[2])), text: `${two[1]} m to ${two[2]} m` };
  return one ? { depth: Number(one[1] ?? one[2]), text: `${one[1] ?? one[2]} m` } : null;
}
/** The likeliest use for a file's folders, which a person can then change. */
export function suggest(found: Found[], c: Map<number, Category>): Plan {
  const all = mains(c), words = new Set(plain([...folderNames(found, 0), ...folderNames(found, 1)].join(" ")).split(" ")), depth = Math.max(0, ...found.map((f) => f.folders.length));
  // The category whose name and group are best covered by the outer folders.
  let best: { place: Place; score: number } = { place: { categoryId: null, groupId: null, kindId: null }, score: 0 };
  for (const m of all) for (const g of [null, ...(m.second === "own" ? under(c, m.id, 2) : [])]) {
    const need = plain(m.name).split(" ").filter((w) => w !== "or" && w !== "and"), more = g ? plain(g.name).split(" ").filter((w) => !need.includes(w)) : [], hit = need.filter((w) => words.has(w)).length, extra = more.filter((w) => words.has(w)).length;
    const score = hit === need.length ? hit * 2 + (more.length && extra === more.length ? extra : more.length ? -0.5 : 0) : 0;
    if (score > best.score) best = { place: { categoryId: m.id, groupId: g?.id ?? null, kindId: null }, score };
  }
  const used = new Set<Role>(), levels = Array.from({ length: depth }, (_, l): Role => {
    const names = folderNames(found, l), give = (r: Role) => (used.has(r) ? "none" : (used.add(r), r));
    if (names.length === 1 && l === 0) return "none";
    if (names.some((n) => named(all, n))) return give("category");
    if (best.place.categoryId && names.some((n) => named(under(c, best.place.categoryId, 3), n))) return give("kind");
    if (best.place.categoryId && !best.place.groupId && names.some((n) => named(under(c, best.place.categoryId, 2), n))) return give("group");
    return give(used.has("source") && !used.has("kind") && best.place.categoryId ? "kind" : "source");
  });
  return { place: best.place, levels, source: "", ranking: 0, survey: null, depths: found.filter((f) => depthIn(f.name)).length * 3 > found.length, skip: true };
}

/** Finds targets with the same name at the same place, also among a hundred thousand. */
export function duplicates(found: Pick<Found, "name" | "lat" | "lng">[], targets: Target[]): Set<number> {
  const key = (name: string, lat: number, lng: number) => `${name.trim().toLowerCase()}/${lat}/${lng}`, by = new Map<string, Target[]>(), cell = (v: number) => Math.round(v * 1e4), out = new Set<number>();
  for (const t of targets) for (const [name, lat, lng] of [[t.name, t.lat, t.lng], [t.first.name ?? t.name, t.first.lat ?? t.lat, t.first.lng ?? t.lng]] as const) {
    const k = key(name, cell(lat), cell(lng));
    by.has(k) ? by.get(k)!.push(t) : by.set(k, [t]);
  }
  found.forEach((f, i) => {
    for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) for (const t of by.get(key(f.name, cell(f.lat) + a, cell(f.lng) + b)) ?? [])
      if (Math.min(distance([f.lng, f.lat], [t.lng, t.lat]), distance([f.lng, f.lat], [t.first.lng ?? t.lng, t.first.lat ?? t.lat])) < 1) out.add(i);
  });
  return out;
}

/** Puts a file's targets in the database, making the groups and kinds its folders name. */
export async function bring(found: Found[], plan: Plan, file: string, library: Library, progress: (text: string) => void): Promise<number> {
  const { categories: c } = library, made = new Map<string, number>();
  const make = async (name: string, level: 1 | 2 | 3, parent: number | null): Promise<number> => {
    const hit = named(level === 1 ? mains(c) : under(c, parent, level), name), key = `${level}/${parent}/${plain(name)}`;
    if (hit) return hit.id;
    if (!made.has(key)) made.set(key, await library.saveCategory({ name: name.slice(0, 100), level, parentId: parent }));
    return made.get(key)!;
  };
  const out: NewTarget[] = [];
  for (const f of found) {
    const told = (r: Role) => f.folders[plan.levels.indexOf(r)] || "", place = { ...plan.place }, category = told("category") || f.category;
    if (category) {
      const id = await make(category, 1, null);
      if (id !== place.categoryId) Object.assign(place, { categoryId: id, groupId: null, kindId: null });
    }
    const main = c.get(place.categoryId ?? 0), group = told("group") || f.group, kind = told("kind") || f.kind;
    if (main && group && main.second === "own") place.groupId = await make(group, 2, main.id);
    if (main && kind && main.third === "own") place.kindId = await make(kind, 3, main.id);
    const deep = plan.depths && f.depth === null ? depthIn(f.name) : null, survey = f.survey && [...library.surveys.values()].find((s) => plain(s.name) === plain(f.survey!))?.id;
    const left = [...(f.group && !place.groupId ? [{ name: "Group", value: f.group }] : []), ...(f.kind && !place.kindId ? [{ name: "Kind", value: f.kind }] : []), ...(f.survey && !survey ? [{ name: "Survey", value: f.survey }] : [])];
    out.push({
      name: f.name, lat: f.lat, lng: f.lng, ...place, depth: f.depth ?? deep?.depth ?? null, source: (told("source") || f.source || plan.source).slice(0, 500), ranking: f.ranking || plan.ranking, surveyId: survey || plan.survey, description: f.description, notes: f.notes, links: f.links,
      extra: [...f.extra, ...left, ...(deep ? [{ name: "Depth in name", value: deep.text }] : [])].slice(0, 100), outcome: f.outcome ?? "", notWreck: f.outcome !== "wreck" && !!f.notWreck, ...(f.createdAt && { createdAt: f.createdAt }),
      from: { ...f.first, file: file.slice(0, 200), ...(f.folders.length && { folder: f.folders.join(" › ").slice(0, 500) }) },
    });
  }
  const ids = await library.add(out, (n) => progress(`Added ${n.toLocaleString("en-AU")} of ${out.length.toLocaleString("en-AU")}`));
  let n = 0;
  const pictures = found.reduce((s, f) => s + f.photos.length, 0);
  for (const [i, f] of found.entries()) for (const p of f.photos) {
    await library.addPhoto(ids[i]!, new Blob([p as BlobPart]));
    progress(`Added ${++n} of ${pictures} photos`);
  }
  return out.length;
}

const cell = (v: string | number | null | undefined) => {
  const s = v === null || v === undefined ? "" : String(v);
  // A spreadsheet would run a cell that starts like a formula.
  const safe = typeof v === "string" && /^[=+@\t\r]|^-(?![\d.])/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) || safe !== safe.trim() ? `"${safe.replaceAll('"', '""')}"` : safe;
};
export function toCsv(targets: Target[], library: Pick<Library, "categories" | "surveys">): string {
  const c = library.categories, names = [...new Set(targets.flatMap((t) => t.extra.map((d) => d.name)))];
  const head = ["Name", "Latitude", "Longitude", "Depth", "Category", "Group", "Kind", "Source", "Ranking", "Result", "Not a wreck", "Survey", "Description", "Notes", "Web links", "First name", "First latitude", "First longitude", "First category", "First source", "First file", "Added", ...names];
  return `\uFEFF${[head, ...targets.map((t) => [t.name, t.lat.toFixed(7), t.lng.toFixed(7), t.depth, c.get(t.categoryId ?? 0)?.name, c.get(t.groupId ?? 0)?.name, c.get(t.kindId ?? 0)?.name, t.source, t.ranking ? RANKINGS[t.ranking] : "", t.outcome && OUTCOME_NAMES[t.outcome], t.notWreck ? "Yes" : "", library.surveys.get(t.surveyId ?? 0)?.name,
    t.description, t.notes, t.links.join(" "), t.first.name, t.first.lat?.toFixed(7), t.first.lng?.toFixed(7), t.first.category, t.first.source, t.first.file, t.createdAt, ...names.map((n) => t.extra.find((d) => d.name === n)?.value)])].map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;
}
export type Format = "csv" | "gpx" | "kml" | "kmz";
/** Files other programs read. What only OpenSurvey knows goes in as extra details. */
export async function write(format: Format, title: string, targets: Target[], library: Library, noLinks: boolean): Promise<Blob> {
  if (format === "csv") return new Blob([toCsv(targets, library)], { type: "text/csv" });
  const c = library.categories, by = new Map(targets.map((t) => [t.id, t]));
  const marks = targets.map((t): Mark => {
    const m: Mark = { id: t.id, name: t.name, lat: t.lat, lng: t.lng, type: t.outcome === "wreck" ? "wreck" : t.outcome === "reef" ? "reef" : "other", confirmed: t.outcome !== "", description: t.description, notes: t.notes, links: t.links, depth: t.depth, origin: t.source, collectionIds: [], photoIds: t.photoIds, documents: [], createdAt: t.createdAt, updatedAt: t.updatedAt,
      extra: [...t.extra, { name: "Category", value: pathOf(t, c) }, ...(t.ranking ? [{ name: "Ranking", value: RANKINGS[t.ranking]! }] : []), ...(t.outcome ? [{ name: "Result", value: OUTCOME_NAMES[t.outcome] }] : []), ...(t.notWreck ? [{ name: "Not a wreck", value: "Confirmed" }] : []), ...(t.surveyId ? [{ name: "Survey", value: library.surveys.get(t.surveyId)?.name ?? "" }] : [])] };
    return noLinks ? withoutLinks(m) : m;
  });
  if (format === "gpx") return new Blob([toGpx(title, marks)], { type: "application/gpx+xml" });
  const pictures = new Map<number, { mime: string; image: Uint8Array }>();
  if (format === "kmz") for (const id of marks.flatMap((m) => m.photoIds)) {
    const r = await fetch(`/api/photos/${id}`).catch(() => null);
    if (!r?.ok) throw new Error("Some photos couldn't be fetched. Export as KML to leave them out.");
    const image = new Uint8Array(await r.arrayBuffer());
    pictures.set(id, { mime: image[0] === 0x89 ? "image/png" : image[0] === 0x52 ? "image/webp" : "image/jpeg", image });
  }
  const extras = { collections: (m: Mark): Pick<Collection, "name" | "color" | "labelColor">[] => { const t = by.get(m.id)!; return [{ name: pathOf(t, c), color: colourOf(t, c), labelColor: null }]; }, photo: (id: number) => pictures.get(id)! };
  return format === "kml" ? new Blob([toKml(title, marks, extras)], { type: "application/vnd.google-earth.kml+xml" }) : new Blob([toKmz(title, marks, extras) as BlobPart], { type: "application/vnd.google-earth.kmz" });
}
