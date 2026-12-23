import { distance, inside, type LngLat } from "../../shared/geo.ts";
import type { Mark, MarkType } from "../../shared/types.ts";

export interface Filter {
  text: string;
  /** Only my own marks, or only the ones other people shared with me. */
  from: "mine" | "shared" | null;
  /** Marks in any of these. Null means every collection, and none at all hides every mark. */
  collections: number[] | null;
  type: MarkType | null;
  confirmed: boolean | null;
  near: { at: LngLat; km: number } | null;
  /** The corners of a shape drawn on the map. */
  area: LngLat[] | null;
}
export const NO_FILTER: Filter = { text: "", from: null, collections: null, type: null, confirmed: null, near: null, area: null };

/** The collection being looked at, when it's just one. */
export const oneCollection = (f: Filter): number | null => (f.collections?.length === 1 ? f.collections[0]! : null);

export function applyFilter(marks: Mark[], f: Filter): Mark[] {
  const words = f.text.toLowerCase().split(/\s+/).filter(Boolean), wanted = f.collections && new Set(f.collections);
  return marks.filter((m) => {
    if (f.from !== null && (f.from === "shared") !== !!m.owner) return false;
    if (wanted && !m.collectionIds.some((c) => wanted.has(c))) return false;
    if (f.type !== null && m.type !== f.type) return false;
    if (f.confirmed !== null && m.confirmed !== f.confirmed) return false;
    if (f.near && distance(f.near.at, [m.lng, m.lat]) > f.near.km * 1000) return false;
    if (f.area && !inside([m.lng, m.lat], f.area)) return false;
    const text = [m.name, m.description, m.origin, m.notes, ...m.links, ...m.extra.flatMap((d) => [d.name, d.value])].join(" ").toLowerCase();
    return words.every((w) => text.includes(w));
  });
}
