import { distance, type LngLat } from "../../../shared/geo.ts";
import { OUTCOMES, type Target } from "../../shared/types.ts";
import type { Library } from "./library.ts";
import { pathOf } from "./paths.ts";

export type Key = "name" | "category" | "depth" | "source" | "ranking" | "result" | "survey" | "changed" | "added" | "near";
/** `at` is where "near" is measured from, which stays put while the map moves. */
export interface Sort { by: Key; down: boolean; at?: LngLat }
export const BY_NAME: Sort = { by: "name", down: false };
export const SORTS: Record<Key, string> = { name: "Name", category: "Category", depth: "Depth", source: "Source", ranking: "Ranking", result: "Result", survey: "Survey", changed: "Last changed", added: "Date added", near: "Nearest to the middle of the map" };
/** The highest ranking and the newest come first, unless asked otherwise. */
export const downFirst = (k: Key) => k === "ranking" || k === "changed" || k === "added";

/** Targets come in by name, so those that are equal stay that way. Those with nothing to go by are last in either direction. */
export function order(targets: Target[], sort: Sort, library: Pick<Library, "categories" | "surveys">): Target[] {
  if (sort.by === "name") return sort.down ? [...targets].reverse() : targets;
  const paths = new Map<string, string>(), path = (t: Target) => {
    const k = `${t.categoryId}/${t.groupId}/${t.kindId}`;
    return paths.get(k) ?? paths.set(k, pathOf(t, library.categories).toLowerCase()).get(k)!;
  };
  const value = (t: Target): string | number | null => {
    switch (sort.by) {
      case "category": return t.categoryId === null ? null : path(t);
      case "depth": return t.depth;
      case "source": return t.source.toLowerCase() || null;
      case "ranking": return t.ranking || null;
      case "result": return t.notWreck ? OUTCOMES.length : OUTCOMES.indexOf(t.outcome) || null;
      case "survey": return library.surveys.get(t.surveyId ?? 0)?.name.toLowerCase() ?? null;
      case "changed": return t.updatedAt;
      case "added": return t.createdAt;
      default: return sort.at ? distance(sort.at, [t.lng, t.lat]) : null;
    }
  };
  const way = sort.down ? -1 : 1;
  return targets.map((t) => [value(t), t] as const).sort(([a], [b]) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -way : way)).map((x) => x[1]);
}
