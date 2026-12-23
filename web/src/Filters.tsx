import { useState } from "react";
import { formatPosition, parsePosition, type CoordFormat } from "../../shared/coords.ts";
import type { DistanceUnit, LngLat } from "../../shared/geo.ts";
import { MARK_TYPES, type Collection, type Mark, type MarkType } from "../../shared/types.ts";
import { NO_FILTER, type Filter } from "./filter.ts";
import { typeLabel } from "./symbols.ts";
import { Dialog, Icon, Problem, Segmented } from "./ui.tsx";

const KM = { km: 1, nm: 1.852 };
export const radiusText = (km: number, unit: DistanceUnit) => `${+(km / KM[unit]).toFixed(2)} ${unit}`;

interface Props {
  filter: Filter;
  marks: Mark[];
  /** How many marks the filters leave. */
  left: number;
  collections: Collection[];
  coords: CoordFormat;
  unit: DistanceUnit;
  onUnit: (u: DistanceUnit) => void;
  /** The middle of the chart. */
  centre: LngLat | null;
  onFilter: (f: Filter) => void;
  onDraw: (shape: "box" | "area") => void;
  onClose: () => void;
}
export function FilterDialog({ filter, marks, left, collections, coords, unit, onUnit, centre, onFilter, onDraw, onClose }: Props) {
  const on = new Set(filter.collections ?? collections.map((c) => c.id));
  const toggle = (id: number) => {
    if (!on.delete(id)) on.add(id);
    onFilter({ ...filter, from: null, collections: on.size === collections.length ? null : [...on] });
  };
  return (
    <Dialog title="Filter marks" onClose={onClose}>
      <div className="form">
        <div className="row pair">
          <label className="field"><span>Type</span><select value={filter.type ?? ""} onChange={(e) => onFilter({ ...filter, type: (e.target.value || null) as MarkType | null })}>
            <option value="">All types</option>{MARK_TYPES.map((t) => <option key={t} value={t}>{typeLabel(t)}</option>)}
          </select></label>
          <label className="field"><span>Status</span><select value={filter.confirmed === null ? "" : String(filter.confirmed)} onChange={(e) => onFilter({ ...filter, confirmed: e.target.value ? e.target.value === "true" : null })}>
            <option value="">Any status</option><option value="true">Confirmed</option><option value="false">Not confirmed</option>
          </select></label>
        </div>
        <fieldset className="field"><legend>Collections</legend>
          <div className="row">
            <button type="button" className="btn" onClick={() => onFilter({ ...filter, from: null, collections: null })}>Tick all</button>
            <button type="button" className="btn" onClick={() => onFilter({ ...filter, from: null, collections: [] })}>Untick all</button>
          </div>
          <div className="checks">
            {collections.map((c) => (
              <label key={c.id}><input type="checkbox" checked={on.has(c.id)} onChange={() => toggle(c.id)} />
                {c.color && <i className="swatch" style={{ background: c.color }} />}
                <span>{c.name}<small>{marks.filter((m) => m.collectionIds.includes(c.id)).length} marks{c.owner && `, from ${c.owner}`}</small></span></label>
            ))}
          </div>
        </fieldset>
        <Near key={filter.near ? "on" : "off"} {...{ filter, coords, unit, onUnit, centre, onFilter }} />
        <fieldset className="field"><legend>Inside an area</legend>
          {filter.area ? <button type="button" className="btn" onClick={() => onFilter({ ...filter, area: null })}>Clear the area</button> : (
            <div className="row">
              <button type="button" className="btn" onClick={() => onDraw("box")}><Icon name="box" />Drag a box</button>
              <button type="button" className="btn" onClick={() => onDraw("area")}><Icon name="shape" />Draw a shape</button>
            </div>
          )}
        </fieldset>
        <div className="row filter-end">
          <button type="button" className="btn" onClick={() => onFilter({ ...NO_FILTER, text: filter.text })}>Reset</button>
          <button type="button" className="btn primary" onClick={onClose}>Show {left} {left === 1 ? "mark" : "marks"}</button>
        </div>
      </div>
    </Dialog>
  );
}

function Near({ filter, coords, unit, onUnit, centre, onFilter }: Pick<Props, "filter" | "coords" | "unit" | "onUnit" | "centre" | "onFilter">) {
  const { near } = filter;
  const [text, setText] = useState(near ? formatPosition(near.at[1], near.at[0], coords) : "");
  const [radius, setRadius] = useState(near ? String(+(near.km / KM[unit]).toFixed(2)) : "5");
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form className="field" onSubmit={(e) => {
      e.preventDefault();
      const at = parsePosition(text), r = Number(radius);
      if (!at) return setProblem("That position can't be read. Try 33° 51.234' S, 151° 17.400' E or 56H 334873 6252266.");
      if (!(r > 0 && r < 20000)) return setProblem("Enter a distance above 0.");
      setProblem(null);
      onFilter({ ...filter, near: { at: [at.lng, at.lat], km: r * KM[unit] } });
    }}>
      <span>Within a distance</span>
      <div className="row"><input className="mono" aria-label="Centre position" placeholder="Position, or UTM" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />
        {centre && <button type="button" className="btn" onClick={() => setText(formatPosition(centre[1], centre[0], coords))}>Map centre</button>}</div>
      <div className="row"><input aria-label="Distance" inputMode="decimal" value={radius} onChange={(e) => setRadius(e.target.value)} />
        <Segmented label="Distance units" value={unit} onChange={(u) => { setRadius(String(+((Number(radius) * KM[unit]) / KM[u]).toFixed(2))); onUnit(u); }} options={[["nm", "nm"], ["km", "km"]]} />
        <button className="btn">{near ? "Update" : "Apply"}</button></div>
      {near && <button type="button" className="btn" onClick={() => onFilter({ ...filter, near: null })}>Clear the distance</button>}
      <Problem text={problem} />
    </form>
  );
}
