import { useMemo, useState } from "react";
import type { CoordFormat } from "../../../shared/coords.ts";
import { formatPosition, parsePosition } from "../../../shared/coords.ts";
import type { DistanceUnit, LngLat } from "../../../shared/geo.ts";
import { load, store } from "../../../web/src/settings.ts";
import { Dialog, Icon } from "../../../web/src/ui.tsx";
import { OUTCOME_NAMES, OUTCOMES, RANKINGS } from "../../shared/types.ts";
import { mains } from "./CategoryPick.tsx";
import { NO_FILTER, type Filter } from "./filter.ts";
import { downFirst, SORTS, type Key, type Sort } from "./order.ts";
import type { Library } from "./library.ts";
import { count, GREY } from "./looks.tsx";

const SAVED = "opensurvey.filters";
interface Saved { name: string; filter: Filter }
/** Filters kept under a name, on this device. */
function SavedFilters({ filter, onFilter }: { filter: Filter; onFilter: (f: Filter) => void }) {
  const [list, setList] = useState(() => load<{ list: Saved[] }>(SAVED, { list: [] }).list), [name, setName] = useState("");
  const keep = (next: Saved[]) => { setList(next); store(SAVED, { list: next }); }, now = JSON.stringify({ ...NO_FILTER, ...filter }), nothing = now === JSON.stringify(NO_FILTER);
  if (nothing && !list.length) return null;
  const known = list.find((s) => JSON.stringify({ ...NO_FILTER, ...s.filter }) === now);
  const add = () => { const n = name.trim(); if (n) keep([...list.filter((s) => s.name !== n), { name: n, filter }].sort((a, b) => a.name.localeCompare(b.name))), setName(""); };
  return (
    <fieldset className="field"><legend>Saved filters</legend>
      {list.length > 0 && <div className="chips saved">{list.map((s) => <span key={s.name}><button type="button" aria-pressed={s === known} onClick={() => onFilter({ ...NO_FILTER, ...s.filter })}>{s.name}</button><button type="button" aria-label={`Forget ${s.name}`} title="Forget this filter" onClick={() => keep(list.filter((x) => x !== s))}><Icon name="close" /></button></span>)}</div>}
      {!nothing && !known && <div className="row"><input aria-label="Name for this filter" placeholder="Save this filter as…" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} /><button type="button" className="btn" disabled={!name.trim()} onClick={add}>Save</button></div>}
    </fieldset>
  );
}

const KM = { nm: 1.852, km: 1 };
export function FilterDialog({ library, filter, left, coords, unit, centre, sort, onSort, onFilter, onDraw, onClose }: { sort: Sort; onSort: (s: Sort) => void; library: Library; filter: Filter; left: number; coords: CoordFormat; unit: DistanceUnit; centre: LngLat | null; onFilter: (f: Filter) => void; onDraw: (shape: "box" | "area") => void; onClose: () => void }) {
  const patch = (p: Partial<Filter>) => onFilter({ ...filter, ...p });
  const sources = useMemo(() => [...new Set(library.targets.map((t) => t.source))].sort((a, b) => a.localeCompare(b)), [library.version]);
  const files = useMemo(() => [...new Set(library.targets.map((t) => t.first.file ?? ""))].sort((a, b) => a.localeCompare(b)), [library.version]);
  const [spot, setSpot] = useState(filter.near ? formatPosition(filter.near.at[1], filter.near.at[0], coords) : "");
  const [far, setFar] = useState(filter.near ? String(+(filter.near.km / KM[unit]).toFixed(2)) : "5");
  const near = (text: string, radius: string) => {
    const at = parsePosition(text), r = Number(radius);
    patch({ near: at && r > 0 ? { at: [at.lng, at.lat], km: r * KM[unit] } : null });
  };
  const all: (number | "none")[] = [...mains(library.categories).map((c) => c.id), "none"], ticked = new Set(filter.several ?? (filter.category !== null ? [filter.category] : all));
  const inside = useMemo(() => { const n = new Map<number | "none", number>(); for (const t of library.targets) { const k = library.categories.has(t.categoryId ?? 0) ? t.categoryId! : "none"; n.set(k, (n.get(k) ?? 0) + 1); } return n; }, [library.version]);
  const tick = (list: (number | "none")[]) => patch({ category: null, second: null, third: null, several: list.length === all.length ? null : list });
  return (
    <Dialog title="Filter and sort" onClose={onClose}>
      <div className="form">
        <SavedFilters filter={filter} onFilter={(f) => { onFilter(f); setSpot(f.near ? formatPosition(f.near.at[1], f.near.at[0], coords) : ""); if (f.near) setFar(String(+(f.near.km / KM[unit]).toFixed(2))); }} />
        <fieldset className="field"><legend>Sort by</legend><div className="row sort"><select aria-label="Sort by" value={sort.by} onChange={(e) => { const by = e.target.value as Key; onSort({ by, down: downFirst(by) }); }}>{(Object.keys(SORTS) as Key[]).filter((k) => k !== "near" || centre).map((k) => <option key={k} value={k}>{SORTS[k]}</option>)}</select>
          <button type="button" className="btn" aria-pressed={sort.down} onClick={() => onSort({ ...sort, down: !sort.down })}>Reverse</button></div></fieldset>
        <fieldset className="field"><legend>Categories</legend>
          <div className="row"><button type="button" className="btn" onClick={() => tick(all)}>Tick all</button><button type="button" className="btn" onClick={() => tick([])}>Untick all</button></div>
          <div className="checks">{all.map((id) => { const c = id === "none" ? null : library.categories.get(id)!; return (
            <label key={id}><input type="checkbox" checked={ticked.has(id)} onChange={() => tick(all.filter((x) => (x === id ? !ticked.has(x) : ticked.has(x))))} /><i className="swatch" style={{ background: c?.color ?? GREY }} /><span>{c?.name ?? "No category"}<small>{count(inside.get(id) ?? 0, "target")}</small></span></label>); })}</div>
        </fieldset>
        <label className="field"><span>Result</span><select value={filter.result === "" ? "unchecked" : filter.result ?? "any"} onChange={(e) => { const v = e.target.value; patch({ result: v === "any" ? null : v === "unchecked" ? "" : (v as Filter["result"]) }); }}>
          <option value="any">Any</option>{OUTCOMES.map((o) => <option key={o} value={o || "unchecked"}>{OUTCOME_NAMES[o]}</option>)}<option value="cleared">Confirmed not a wreck</option></select></label>
        <label className="field"><span>Ranking</span><select value={filter.ranking ?? ""} onChange={(e) => patch({ ranking: e.target.value === "" ? null : Number(e.target.value) })}><option value="">Any</option>{[4, 3, 2, 1, 0].map((r) => <option key={r} value={r}>{RANKINGS[r]}</option>)}</select></label>
        <label className="field"><span>Survey</span><select value={filter.survey ?? ""} onChange={(e) => patch({ survey: e.target.value === "none" ? "none" : Number(e.target.value) || null })}><option value="">Any</option><option value="none">Not from a survey</option>{[...library.surveys.values()].sort((a, b) => a.name.localeCompare(b.name)).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label className="field"><span>Source</span><select value={filter.source === null ? "any" : `s${filter.source}`} onChange={(e) => patch({ source: e.target.value === "any" ? null : e.target.value.slice(1) })}><option value="any">Any</option>{sources.map((s) => <option key={s} value={`s${s}`}>{s || "No source"}</option>)}</select></label>
        {files.some(Boolean) && <label className="field"><span>Imported from</span><select value={filter.file === null ? "any" : `f${filter.file}`} onChange={(e) => patch({ file: e.target.value === "any" ? null : e.target.value.slice(1) })}><option value="any">Any</option>{files.map((f) => <option key={f} value={`f${f}`}>{f || "Not from a file"}</option>)}</select></label>}
        <fieldset className="field"><legend>Near a position</legend>
          <input aria-label="Position" className="mono" value={spot} placeholder="33° 51.234' S, 151° 17.400' E" onChange={(e) => { setSpot(e.target.value); near(e.target.value, far); }} />
          <div className="row"><label className="range">Within <input aria-label="Distance" inputMode="decimal" value={far} onChange={(e) => { setFar(e.target.value); near(spot, e.target.value); }} /> {unit}</label>
            {centre && <button type="button" className="btn" onClick={() => { const text = formatPosition(centre[1], centre[0], coords); setSpot(text); near(text, far); }}>Use the middle of the map</button>}</div>
        </fieldset>
        <fieldset className="field"><legend>Inside an area</legend>
          <div className="row"><button type="button" className="btn" onClick={() => onDraw("box")}><Icon name="box" />Drag a box</button><button type="button" className="btn" onClick={() => onDraw("area")}><Icon name="shape" />Draw a shape</button></div>
        </fieldset>
        <div className="row filter-end"><button type="button" className="btn" onClick={() => { onFilter(NO_FILTER); setSpot(""); }}>Clear all</button><button type="button" className="btn primary" onClick={onClose}>Show {count(left, "target")}</button></div>
      </div>
    </Dialog>
  );
}
