import { distance, inside, type LngLat } from "../../../shared/geo.ts";
import { RANKINGS, type Category, type Outcome, type Target } from "../../shared/types.ts";
import type { Categories } from "./looks.tsx";

export interface Filter {
  text: string;
  /** "none" is targets without one. */
  category: number | "none" | null;
  /** Several categories at once, in place of `category`. */
  several: (number | "none")[] | null;
  /** What a target's second and third levels are called in `second` and `third`. */
  second: string | null;
  third: string | null;
  ranking: number | null;
  result: Outcome | "cleared" | null;
  survey: number | "none" | null;
  source: string | null;
  /** The file they were imported from, or "" for those that weren't. */
  file: string | null;
  near: { at: LngLat; km: number } | null;
  area: LngLat[] | null;
}
export const NO_FILTER: Filter = { text: "", category: null, several: null, second: null, third: null, ranking: null, result: null, survey: null, source: null, file: null, near: null, area: null };

/** The second level a target is in: one of the category's own groups, or its source. */
export const second = (t: Target, main: Category | undefined) => (main?.second === "source" ? `s${t.source}` : `g${t.groupId ?? ""}`);
export const third = (t: Target, main: Category | undefined) => (main?.third === "ranking" ? `r${t.ranking || ""}` : `k${t.kindId ?? ""}`);
export const levelName = (key: string, c: Categories) => {
  const rest = key.slice(1);
  return rest === "" ? { s: "No source", r: "No ranking", g: "No group", k: "No kind" }[key[0]!]! : key[0] === "s" ? rest : key[0] === "r" ? RANKINGS[Number(rest)]! : c.get(Number(rest))?.name ?? "Deleted";
};

export interface Branch { key: string; name: string; count: number; color: string | null; category: Category | null; position: number; hidden: number; inside: Branch[] }
/** Every category with how many targets are in it, down three levels. Empty ones are there too, so that targets can be put in them. */
export function tree(targets: Target[], c: Categories, hidden: ReadonlySet<number> = new Set()): Branch[] {
  const all = [...c.values()], mains = all.filter((x) => x.level === 1).sort((a, b) => a.position - b.position || a.id - b.id);
  const counts = new Map<string, number>(), away = new Map<string, number>(), more = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  const seen = new Map<string, Set<string>>(), note = (at: string, k: string) => (seen.get(at) ?? seen.set(at, new Set()).get(at)!).add(k);
  for (const t of targets) {
    const main = c.get(t.categoryId ?? 0), m = `${main?.id ?? "none"}`, bump = (k: string) => { more(counts, k); if (hidden.has(t.id)) more(away, k); };
    bump(m);
    if (!main) continue;
    const a = second(t, main), b = third(t, main);
    bump(`${m}/${a}`);
    bump(`${m}/${a}/${b}`);
    note(m, a);
    note(`${m}/${a}`, b);
  }
  const level = (main: Category, at: string, own: Category[], prefix: string, deeper: (at: string) => Branch[]): Branch[] => {
    const keys = new Set([...own.map((o) => `${prefix}${o.id}`), ...(seen.get(at) ?? [])]);
    return [...keys].map((key): Branch => {
      const o = own.find((x) => `${prefix}${x.id}` === key), path = `${at}/${key}`;
      return { key, name: levelName(key, c), count: counts.get(path) ?? 0, hidden: away.get(path) ?? 0, color: o?.color ?? null, category: o ?? null, position: key.length === 1 ? Infinity : o?.position ?? (key[0] === "r" ? 9 - Number(key.slice(1)) : 0), inside: deeper(path) };
    }).sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  };
  const out = mains.map((main): Branch => {
    const own = (l: number) => all.filter((x) => x.parentId === main.id && x.level === l), kinds = main.third === "own" ? own(3) : [];
    // A kind is listed under a group only once something is in it. The whole list is in the category's settings.
    const inside = level(main, `${main.id}`, main.second === "own" ? own(2) : [], "g", (at) => level(main, at, kinds.filter((k) => counts.has(`${at}/k${k.id}`)), "k", () => []));
    // A single branch that only says "no group" adds nothing.
    return { key: `${main.id}`, name: main.name, count: counts.get(`${main.id}`) ?? 0, hidden: away.get(`${main.id}`) ?? 0, color: main.color, category: main, position: main.position, inside: inside.length === 1 && inside[0]!.key.length === 1 ? inside[0]!.inside.filter((b) => b.key.length > 1) : inside };
  });
  if (counts.has("none")) out.push({ key: "none", name: "No category", count: counts.get("none")!, hidden: away.get("none") ?? 0, color: null, category: null, position: Infinity, inside: [] });
  return out;
}

/** Everything a search looks in, kept because it is wanted again at each letter. */
const texts = new WeakMap<Target, string>();
function textOf(t: Target): string {
  let text = texts.get(t);
  if (text === undefined) texts.set(t, (text = `${t.name}\n${t.source}\n${t.description}\n${t.notes}\n${t.first.name ?? ""}`.toLowerCase()));
  return text;
}
export function applyFilter(targets: Target[], f: Filter, c: Categories): Target[] {
  const words = f.text.toLowerCase().split(/\s+/).filter(Boolean), several = f.several && new Set(f.several), main = typeof f.category === "number" ? c.get(f.category) : undefined;
  if (!words.length && Object.entries(f).every(([k, v]) => k === "text" || v === null)) return targets;
  return targets.filter((t) => {
    if (f.category !== null && (f.category === "none" ? c.has(t.categoryId ?? 0) : t.categoryId !== f.category)) return false;
    if (several && !several.has(c.has(t.categoryId ?? 0) ? t.categoryId! : "none")) return false;
    if (f.second !== null && second(t, main) !== f.second) return false;
    if (f.third !== null && third(t, main) !== f.third) return false;
    if (f.ranking !== null && t.ranking !== f.ranking) return false;
    if (f.result !== null && (f.result === "cleared" ? !t.notWreck : t.outcome !== f.result)) return false;
    if (f.survey !== null && (f.survey === "none" ? t.surveyId !== null : t.surveyId !== f.survey)) return false;
    if (f.source !== null && t.source !== f.source) return false;
    if (f.file !== null && (t.first.file ?? "") !== f.file) return false;
    if (f.near && distance([t.lng, t.lat], f.near.at) > f.near.km * 1000) return false;
    if (f.area && !inside([t.lng, t.lat], f.area)) return false;
    if (!words.length) return true;
    const text = textOf(t);
    return words.every((w) => text.includes(w));
  });
}
