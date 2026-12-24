import { useMemo, useState } from "react";
import type { CoordFormat } from "../../../shared/coords.ts";
import { formatPosition, parsePosition } from "../../../shared/coords.ts";
import type { DistanceUnit, LngLat } from "../../../shared/geo.ts";
import { Dialog, Icon } from "../../../web/src/ui.tsx";
import { OUTCOME_NAMES, OUTCOMES, RANKINGS } from "../../shared/types.ts";
import { NO_FILTER, type Filter } from "./filter.ts";
import type { Library } from "./library.ts";
import { count } from "./looks.tsx";

const KM = { nm: 1.852, km: 1 };
export function FilterDialog({ library, filter, left, coords, unit, centre, onFilter, onDraw, onClose }: { library: Library; filter: Filter; left: number; coords: CoordFormat; unit: DistanceUnit; centre: LngLat | null; onFilter: (f: Filter) => void; onDraw: (shape: "box" | "area") => void; onClose: () => void }) {
  const patch = (p: Partial<Filter>) => onFilter({ ...filter, ...p });
  const sources = useMemo(() => [...new Set(library.targets.map((t) => t.source))].sort((a, b) => a.localeCompare(b)), [library.version]);
  const [spot, setSpot] = useState(filter.near ? formatPosition(filter.near.at[1], filter.near.at[0], coords) : "");
  const [far, setFar] = useState(filter.near ? String(+(filter.near.km / KM[unit]).toFixed(2)) : "5");
  const near = (text: string, radius: string) => {
    const at = parsePosition(text), r = Number(radius);
    patch({ near: at && r > 0 ? { at: [at.lng, at.lat], km: r * KM[unit] } : null });
  };
  return (
    <Dialog title="Filter targets" onClose={onClose}>
      <div className="form">
        <label className="field"><span>Result</span><select value={filter.result === "" ? "unchecked" : filter.result ?? "any"} onChange={(e) => { const v = e.target.value; patch({ result: v === "any" ? null : v === "unchecked" ? "" : (v as Filter["result"]) }); }}>
          <option value="any">Any</option>{OUTCOMES.map((o) => <option key={o} value={o || "unchecked"}>{OUTCOME_NAMES[o]}</option>)}<option value="cleared">Confirmed not a wreck</option></select></label>
        <label className="field"><span>Ranking</span><select value={filter.ranking ?? ""} onChange={(e) => patch({ ranking: e.target.value === "" ? null : Number(e.target.value) })}><option value="">Any</option>{[4, 3, 2, 1, 0].map((r) => <option key={r} value={r}>{RANKINGS[r]}</option>)}</select></label>
        <label className="field"><span>Survey</span><select value={filter.survey ?? ""} onChange={(e) => patch({ survey: e.target.value === "none" ? "none" : Number(e.target.value) || null })}><option value="">Any</option><option value="none">Not from a survey</option>{[...library.surveys.values()].sort((a, b) => a.name.localeCompare(b.name)).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label className="field"><span>Source</span><select value={filter.source === null ? "any" : `s${filter.source}`} onChange={(e) => patch({ source: e.target.value === "any" ? null : e.target.value.slice(1) })}><option value="any">Any</option>{sources.map((s) => <option key={s} value={`s${s}`}>{s || "No source"}</option>)}</select></label>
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
