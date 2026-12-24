import { RANKINGS, type Category, type Target } from "../../shared/types.ts";
import type { Categories } from "./looks.tsx";

export type Place = Pick<Target, "categoryId" | "groupId" | "kindId">;
export const mains = (c: Categories): Category[] => [...c.values()].filter((x) => x.level === 1).sort((a, b) => a.position - b.position || a.id - b.id);
/** Where something seen in a survey goes until it's been looked at. */
export const seenIn = (c: Categories): Partial<Place> => { const at = mains(c).find((x) => /survey|potential/i.test(x.name)); return at ? { categoryId: at.id } : {}; };
/** Where things that were checked and found not to be wrecks are kept. */
export const isCleared = (c: Category) => /not wreck|clear/i.test(c.name);
export const under = (c: Categories, id: number | null, level: 2 | 3): Category[] => [...c.values()].filter((x) => x.parentId === id && x.level === level).sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));

/** Chooses a category, and a group and kind in it. Something left out of `place` differs between the targets, and stays as it is on each unless one is chosen. */
export function CategoryPick<P extends Partial<Place>>({ place, categories, onChange }: { place: P; categories: Categories; onChange: (p: P) => void }) {
  const main = categories.get(place.categoryId ?? 0), groups = under(categories, place.categoryId ?? null, 2), kinds = under(categories, place.categoryId ?? null, 3), id = (v: string) => (v ? Number(v) : null);
  const own = (k: "groupId" | "kindId", list: Category[]) => (
    <select value={place[k] === undefined ? "keep" : place[k] ?? ""} onChange={(e) => onChange({ ...place, [k]: id(e.target.value) })}>
      {place[k] === undefined && <option value="keep" disabled>Each keeps its own</option>}<option value="">None</option>{list.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
    </select>
  );
  return (
    <>
      <label className="field"><span>Category</span>
        <select value={place.categoryId ?? ""} onChange={(e) => onChange({ ...place, categoryId: id(e.target.value) || null, groupId: null, kindId: null })}>
          {place.categoryId === undefined && <option value="" disabled>Choose…</option>}<option value={place.categoryId === undefined ? "0" : ""}>No category</option>{mains(categories).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        {main && (main.second === "source" || main.third === "ranking") && <small>Grouped by {[main.second === "source" && "where each target came from", main.third === "ranking" && "its ranking"].filter(Boolean).join(", then by ")}.</small>}
      </label>
      {groups.length > 0 && main?.second === "own" && <label className="field"><span>Group</span>{own("groupId", groups)}</label>}
      {kinds.length > 0 && main?.third === "own" && <label className="field"><span>Kind</span>{own("kindId", kinds)}</label>}
    </>
  );
}
export const RankingSelect = ({ value, onChange }: { value: number; onChange: (v: number) => void }) => (
  <select value={value} onChange={(e) => onChange(Number(e.target.value))}>{[0, 4, 3, 2, 1].map((r) => <option key={r} value={r}>{RANKINGS[r]}</option>)}</select>
);
