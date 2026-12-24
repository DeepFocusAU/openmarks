import { RANKINGS, type Category, type Target } from "../../shared/types.ts";
import type { Categories } from "./looks.tsx";

export type Place = Pick<Target, "categoryId" | "groupId" | "kindId">;
export const mains = (c: Categories): Category[] => [...c.values()].filter((x) => x.level === 1).sort((a, b) => a.position - b.position || a.id - b.id);
export const under = (c: Categories, id: number | null, level: 2 | 3): Category[] => [...c.values()].filter((x) => x.parentId === id && x.level === level).sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));

/** Chooses a category, and a group and kind in it. */
export function CategoryPick({ place, categories, onChange, none = "No category" }: { place: Place; categories: Categories; onChange: (p: Place) => void; none?: string }) {
  const main = categories.get(place.categoryId ?? 0), groups = under(categories, place.categoryId, 2), kinds = under(categories, place.categoryId, 3), id = (v: string) => (v ? Number(v) : null);
  return (
    <>
      <label className="field"><span>Category</span>
        <select value={place.categoryId ?? ""} onChange={(e) => onChange({ categoryId: id(e.target.value), groupId: null, kindId: null })}>
          <option value="">{none}</option>{mains(categories).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        {main && (main.second === "source" || main.third === "ranking") && <small>Grouped by {[main.second === "source" && "where each target came from", main.third === "ranking" && "its ranking"].filter(Boolean).join(", then by ")}.</small>}
      </label>
      {groups.length > 0 && main?.second === "own" && <label className="field"><span>Group</span><select value={place.groupId ?? ""} onChange={(e) => onChange({ ...place, groupId: id(e.target.value) })}><option value="">None</option>{groups.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
      {kinds.length > 0 && main?.third === "own" && <label className="field"><span>Kind</span><select value={place.kindId ?? ""} onChange={(e) => onChange({ ...place, kindId: id(e.target.value) })}><option value="">None</option>{kinds.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
    </>
  );
}
export const RankingSelect = ({ value, onChange }: { value: number; onChange: (v: number) => void }) => (
  <select value={value} onChange={(e) => onChange(Number(e.target.value))}>{[0, 4, 3, 2, 1].map((r) => <option key={r} value={r}>{RANKINGS[r]}</option>)}</select>
);
