import { distance } from "../../../shared/geo.ts";
import type { Target } from "../../shared/types.ts";
import type { Change } from "./library.ts";

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export const nameless = (t: Target) => /^(unnamed target)?$/i.test(t.name.trim());
/** Whether two names could be for the same thing: "SS Dunbar wreck" and "Dunbar", but not "Reef 1" and "Reef 2". */
export function alike(a: string, b: string): boolean {
  const [x, y] = [plain(a), plain(b)];
  if (x === y) return true;
  const [few, many] = [x.split(" "), y.split(" ")].sort((p, q) => p.length - q.length) as [string[], string[]];
  return few.some((w) => w.length > 2 && !/^\d+$/.test(w)) && few.every((w) => many.includes(w)) && many.every((w) => few.includes(w) || !/\d/.test(w));
}
/** Targets that lie this close to each other, in groups. The one that knows the most comes first in each. */
export function twins(targets: Target[], metres: number, named: boolean): Target[][] {
  // Squares a little larger than the distance, so that only the nine around each have to be looked in.
  const high = (metres * 1.01) / 111_000, row = (t: Target) => Math.floor(t.lat / high), wide = (r: number) => high / Math.max(0.01, Math.cos(((Math.abs(r) + 1) * high * Math.PI) / 180)), cells = new Map<string, Target[]>(), done = new Set<number>(), out: Target[][] = [];
  for (const t of targets) {
    const r = row(t), k = `${r}/${Math.floor(t.lng / wide(r))}`, c = cells.get(k);
    if (c) c.push(t);
    else cells.set(k, [t]);
  }
  for (const t of targets) {
    if (done.has(t.id)) continue;
    const near: Target[] = [], r = row(t);
    for (let dy = -1; dy < 2; dy++) {
      const x = Math.floor(t.lng / wide(r + dy));
      for (let dx = -1; dx < 2; dx++) for (const o of cells.get(`${r + dy}/${x + dx}`) ?? []) if (o !== t && !done.has(o.id) && distance([t.lng, t.lat], [o.lng, o.lat]) <= metres && (!named || alike(t.name, o.name))) near.push(o);
    }
    if (!near.length) continue;
    const group = [t, ...near];
    for (const o of group) done.add(o.id);
    out.push(group.sort((a, b) => worth(b) - worth(a) || a.createdAt.localeCompare(b.createdAt)));
  }
  return out;
}
const worth = (t: Target) => (t.outcome ? 40 : 0) + (t.notWreck ? 20 : 0) + (t.publishedAt ? 30 : 0) + (nameless(t) ? 0 : 15) + (t.photoIds.length + t.documents.length ? 10 : 0) + (t.categoryId ? 5 : 0) + t.ranking + (t.depth !== null ? 2 : 0) + (t.description ? 2 : 0) + (t.notes ? 2 : 0) + (t.source ? 1 : 0) + Math.min(3, t.extra.length) + t.links.length;

/** Puts what the others know into one, and deletes them. Where they say something else, it's written down beside it. */
export function merged(keep: Target, others: Target[]): Change[] {
  const set: Change["set"] = {}, first = <T>(get: (t: Target) => T | null) => others.map(get).find((v) => v !== null && v !== "") ?? null;
  if (nameless(keep)) { const name = first((t) => (nameless(t) ? null : t.name)); if (name) set.name = name; }
  if (keep.depth === null) { const depth = first((t) => t.depth); if (depth !== null) set.depth = depth; }
  if (keep.surveyId === null) { const s = first((t) => t.surveyId); if (s !== null) set.surveyId = s; }
  if (!keep.source) { const s = first((t) => t.source); if (s) set.source = s; }
  if (keep.categoryId === null) { const t = others.find((o) => o.categoryId !== null); if (t) Object.assign(set, { categoryId: t.categoryId, groupId: t.groupId, kindId: t.kindId }); }
  const ranking = Math.max(keep.ranking, ...others.map((t) => t.ranking));
  if (ranking > keep.ranking) set.ranking = ranking;
  if (!keep.outcome && !keep.notWreck) { const t = others.find((o) => o.outcome || o.notWreck); if (t) Object.assign(set, { outcome: t.outcome, notWreck: t.notWreck }); }
  for (const k of ["description", "notes"] as const) {
    const all = [...new Set([keep[k], ...others.map((t) => t[k])].map((s) => s.trim()).filter(Boolean))], text = all.join("\n\n");
    // Rather too much than something lost, but no more than fits.
    if (text !== keep[k].trim() && text.length <= 20_000) set[k] = text;
  }
  const links = [...new Set([...keep.links, ...others.flatMap((t) => t.links)])].slice(0, 50);
  if (links.length > keep.links.length) set.links = links;
  const extra = [...keep.extra];
  for (const t of others) {
    for (const d of t.extra) if (!extra.some((e) => e.name === d.name && e.value === d.value)) extra.push(d);
    extra.push({ name: "Also recorded as", value: [t.name, t.source && `from ${t.source}`, `at ${t.lat}, ${t.lng}`, t.depth !== null && `${t.depth} m`].filter(Boolean).join(", ").slice(0, 2000) });
  }
  // The line about each comes last, so if there's too much, other details give way.
  set.extra = extra.length > 100 ? [...extra.filter((d) => d.name !== "Also recorded as"), ...extra.filter((d) => d.name === "Also recorded as")].slice(-100) : extra;
  return [{ id: keep.id, set }, ...others.map((t) => ({ id: t.id, set: { deleted: true } }))];
}
