import { useEffect, useState } from "react";
import type { LngLat } from "../../../shared/geo.ts";
import type { Figures } from "./data/stored.ts";
import type { Dataset } from "./library.ts";
import { figuresFor } from "./loader.ts";
import { area } from "./looks.tsx";
import { shadowOf } from "./map/chart.ts";
import type { Shadow } from "./map/worker.ts";

const cubic = (v: number) => `${v < 1e6 ? Math.round(v).toLocaleString("en-AU") : `${(v / 1e6).toFixed(2)} million`} m³`;
/** What can be told from a measured line beside its length: how tall something is from its sonar shadow, and what's inside a closed shape. */
export function MeasureMore({ path, data, closed, onClosed, onPlan }: { onPlan: () => void; path: LngLat[]; /** The depths being shown, the finest first. */ data: Dataset[]; closed: boolean; onClosed: (c: boolean) => void }) {
  const [shadow, setShadow] = useState<Shadow | null>(null);
  const [inside, setInside] = useState<(Figures & { id: number }) | null | "none">(null);
  const [level, setLevel] = useState(""), to = level.trim() ? -Math.abs(Number(level)) : null;
  useEffect(() => {
    setShadow(null);
    if (path.length !== 2) return;
    let dead = false;
    shadowOf(path[0]!, path[1]!).then((s) => { if (!dead) setShadow(s); }, () => {});
    return () => { dead = true; };
  }, [path]);
  useEffect(() => {
    setInside(null);
    if (!closed || path.length < 3 || Number.isNaN(to)) return;
    let dead = false;
    const wait = setTimeout(() => figuresFor(data, path, to).then((f) => { if (!dead) setInside(f ?? "none"); }, () => { if (!dead) setInside("none"); }), 200);
    return () => { dead = true; clearTimeout(wait); };
  }, [path, closed, to, data]);
  return (
    <>
      {shadow && <p className="hint">If this is a sonar shadow, from the thing to the shadow's end, it stands <strong>{shadow.height.toFixed(1)} m</strong> high. The sonar was {shadow.high.toFixed(0)} m above the sea floor.</p>}
      {path.length > 2 && !closed && <p><button type="button" className="link" onClick={() => onClosed(true)}>Measure the area inside</button> <button type="button" className="link" onClick={onPlan}>Plan a search of it</button></p>}
      {path.length > 2 && closed && <div className="figures">
        {inside === null ? <p className="hint">Working it out…</p> : inside === "none" ? <p className="hint">No survey depths inside, or too much to add up.</p> : <dl>
          <dt>Area</dt><dd>{area(inside.area)}{inside.measured < inside.area * 0.98 && `, ${Math.round((inside.measured / inside.area) * 100)}% surveyed`}</dd>
          <dt>Depths</dt><dd>{(-inside.max).toFixed(1)} to {(-inside.min).toFixed(1)} m, average {(-inside.mean).toFixed(1)} m</dd>
          <dt>Above {(-inside.level).toFixed(1)} m</dt><dd>{cubic(inside.above)}</dd>
          <dt>Below {(-inside.level).toFixed(1)} m</dt><dd>{cubic(inside.below)}</dd>
        </dl>}
        <label className="field"><span>Volumes above and below (m)</span><input value={level} onChange={(e) => setLevel(e.target.value)} inputMode="decimal" placeholder="The average" /></label>
        <button type="button" className="link" onClick={() => onClosed(false)}>Go back to the line</button>
      </div>}
    </>
  );
}
