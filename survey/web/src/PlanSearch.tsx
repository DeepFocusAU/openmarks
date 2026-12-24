import { useEffect, useMemo, useState } from "react";
import { formatDistance, type DistanceUnit, type LngLat } from "../../../shared/geo.ts";
import { load, store } from "../../../web/src/settings.ts";
import { Icon, Problem, Segmented, Toggle } from "../../../web/src/ui.tsx";
import { box, lineFile, sweep, winding, type LineFormat, type Plan } from "./plan.ts";
import { save } from "./save.ts";

const KEPT = "opensurvey.plan";
const time = (h: number) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} minutes` : `${Math.floor(h)} h ${Math.round((h % 1) * 60)} min`);
/** Plans the lines to steer when searching an area, or around a place. */
export function PlanSearch({ title, ring, at, unit, onPlan, onBack }: { title: string; /** An area, or a place to search around. */ ring: LngLat[] | null; at: LngLat | null; unit: DistanceUnit; onPlan: (p: { lines: LngLat[][]; edge: LngLat[] | null }) => void; onBack: () => void }) {
  const [o, setO] = useState(() => load(KEPT, { apart: "50", past: "0", speed: "4", reach: "300", shape: "lines", cross: false })), [way, setWay] = useState(""), [name, setName] = useState(title), [format, setFormat] = useState<LineFormat>("route");
  const [problem, setProblem] = useState<string | null>(null);
  const patch = (p: Partial<typeof o>) => { const next = { ...o, ...p }; setO(next); store(KEPT, next); };
  const plan = useMemo((): { edge: LngLat[] | null } & (Plan | { why: string }) => {
    const ask = { apart: Number(o.apart), past: Number(o.past) || 0, cross: o.cross, way: way.trim() ? ((Number(way) % 360) + 360) % 360 : null }, reach = Number(o.reach);
    if (!(ask.apart >= 1)) return { why: "Enter how far apart the lines are, in metres.", edge: null };
    if (Number.isNaN(ask.way) || !(ask.past >= 0)) return { why: "Enter the direction in degrees, and distances in metres.", edge: null };
    if (at && !(reach >= ask.apart && reach <= 50_000)) return { why: "Enter how far out to search, in metres. It has to be more than the space between lines.", edge: null };
    const edge = ring ?? box(at!, reach, ask.way ?? 0);
    try {
      return { ...(at && o.shape === "out" ? winding(at, reach, ask) : sweep(edge, at ? { ...ask, way: ask.way ?? 0 } : ask)), edge };
    } catch (e) {
      return { why: (e as Error).message, edge };
    }
  }, [o, way, ring, at]);
  const good = "lines" in plan ? plan : null;
  useEffect(() => onPlan({ lines: good?.lines ?? [], edge: plan.edge }), [plan]);
  useEffect(() => () => onPlan({ lines: [], edge: null }), []);
  const field = (label: string, value: string, set: (v: string) => void, more?: { hint?: string}) => <label className="field"><span>{label}</span><input value={value} onChange={(e) => set(e.target.value)} inputMode="decimal" placeholder={more?.hint} /></label>;
  const total = good ? good.along + good.between : 0, hours = total / 1852 / Number(o.speed);
  return (
    <section className="view" aria-label="Plan a search">
      <header className="view-head"><button type="button" className="icon-btn" aria-label="Stop planning" onClick={onBack}><Icon name="back" /></button><h2>Plan a search</h2></header>
      <div className="scroll form">
        {at && <><Segmented label="How to search" value={o.shape} onChange={(shape) => patch({ shape })} options={[["lines", "Side by side"], ["out", "Winding out"]]} />{field("Metres out from the middle", o.reach, (reach) => patch({ reach }))}</>}
        <div className="row thirds">{field("Lines apart (m)", o.apart, (apart) => patch({ apart }))}{field("Direction (°)", way, setWay, { hint: good ? `${Math.round(good.way)}` : "" })}</div>
        <small>For side scan, keep lines closer than twice the range on each side.{!at && " Without a direction, it takes the one with the fewest lines."}</small>
        <div className="row thirds">{!(at && o.shape === "out") && field("Past the edge (m)", o.past, (past) => patch({ past }))}{field("Speed (knots)", o.speed, (speed) => patch({ speed }))}</div>
        {!(at && o.shape === "out") && <Toggle label="Also at right angles" checked={o.cross} onChange={(cross) => patch({ cross })} />}
        {good ? <dl className="boxed" role="status"><dt>Lines</dt><dd>{good.lines.length > 1 ? good.lines.length : `1, with ${good.lines[0]!.length - 2} turns`}</dd><dt>Distance</dt><dd>{formatDistance(total, unit)}</dd>{hours > 0 && Number.isFinite(hours) && <><dt>Takes</dt><dd>About {time(hours)}, without wide turns</dd></>}</dl> : <p className="hint" role="status">{(plan as { why: string }).why}</p>}
        <label className="field"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} /></label>
        <Segmented label="File" value={format} onChange={setFormat} options={[["route", "Route"], ["track", "Track"], ["kml", "Google Earth"]]} />
        <small>{{ route: "A GPX route to steer by. Many plotters take 50 to 200 points in one, so use a track if yours is refused.", track: "GPX track lines, which show on a plotter as lines to keep to.", kml: "A KML file with each line." }[format]}</small>
        <Problem text={problem} />
      </div>
      <footer className="view-foot"><button type="button" className="btn primary" disabled={!good} onClick={() => { setProblem(null); save(lineFile(name.trim() || "Search", good!.lines, format), name, format === "kml" ? "kml" : "gpx").catch((e: Error) => setProblem(e.message)); }}><Icon name="download" />Export the lines</button></footer>
    </section>
  );
}
