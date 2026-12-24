import { Keep } from "./phone/Keep.tsx";
import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Icon, Problem, Slider } from "../../../web/src/ui.tsx";
import { fileSize } from "../../../web/src/MarkDetail.tsx";
import { PALETTES, type DepthScale } from "../../../web/src/chart.ts";
import type { Detail } from "../../../shared/types.ts";
import { TECHNOLOGIES, type Survey, type SurveyFields, type Technology } from "../../shared/types.ts";
import { SYSTEMS, usualEvery } from "./data/project.ts";
import type { Dataset, Library } from "./library.ts";
import { recordingOf } from "./WaterfallView.tsx";
import { make, stop, toEarth, toGeotiff, useLoads } from "./loader.ts";
import { area, count, day, drawnIn, measured, TECHNOLOGY, VALUE_PALETTES } from "./looks.tsx";
import { save } from "./save.ts";
import { Files } from "./TargetDetail.tsx";

export const colourOfSurvey = (s: Survey) => s.color ?? TECHNOLOGY[s.technology]?.color ?? TECHNOLOGY.other.color;
export const dataOf = (library: Library, survey: number) => [...library.datasets.values()].filter((d) => d.surveyId === survey && d.state === "ready").sort((a, b) => a.id - b.id);
/** The survey's own boundary if one was drawn, and otherwise the edges of its data. */
export const ringsOf = (library: Library, s: Survey) => s.boundary ?? dataOf(library, s.id).flatMap((d) => d.boundary ?? []);
const when = (s: Survey) => [s.surveyedFrom, s.surveyedTo].filter((d, i, a) => d && a.indexOf(d) === i).join(" to ");
export type Shown = Record<string, number>;
interface Common { library: Library; canEdit: boolean; /** How strongly each data set is drawn, from 0 to 100. Those not listed are at 100. */ shown: Shown; onShown: (s: Shown) => void }

export function SurveyList({ library, canEdit, shown, onShown, onOpen, onAdd }: Common & { onOpen: (s: Survey) => void; onAdd: () => void }) {
  const [text, setText] = useState("");
  const targets = useMemo(() => {
    const n = new Map<number, number>();
    for (const t of library.targets) if (t.surveyId) n.set(t.surveyId, (n.get(t.surveyId) ?? 0) + 1);
    return n;
  }, [library.version]);
  const words = text.toLowerCase().split(/\s+/).filter(Boolean), all = [...library.surveys.values()].sort((a, b) => a.name.localeCompare(b.name));
  const list = all.filter((s) => { const hay = `${s.name} ${s.area} ${s.person} ${s.organisation} ${s.vessel} ${TECHNOLOGY[s.technology].name} ${when(s)}`.toLowerCase(); return words.every((w) => hay.includes(w)); });
  return (
    <section className="view" aria-label="Surveys">
      <div className="filters">
        <label className="search"><Icon name="search" /><input type="search" placeholder="Search surveys" aria-label="Search surveys" value={text} onChange={(e) => setText(e.target.value)} /></label>
        <p className="count"><span>{list.length === all.length ? count(all.length, "survey") : `${list.length} of ${count(all.length, "survey")}`}</span></p>
      </div>
      <ul className="scroll list">
        {list.map((s) => {
          const data = dataOf(library, s.id), on = data.some((d) => (shown[d.id] ?? 100) > 0);
          return (
            <li key={s.id} className={data.length && !on ? "mark hid" : "mark"}>
              <button type="button" className="item" onClick={() => onOpen(s)}><i className="swatch" style={{ background: colourOfSurvey(s) }} />
                <span className="name">{s.name}<small>{[TECHNOLOGY[s.technology].name, s.organisation || s.person, when(s), targets.has(s.id) && count(targets.get(s.id)!, "target"), !data.length && "no data loaded"].filter(Boolean).join(", ")}</small></span></button>
              {data.length > 0 && <button type="button" className={on ? "icon-btn eye" : "icon-btn eye off"} aria-label={on ? `Hide ${s.name} on the map` : `Show ${s.name} on the map`} onClick={() => onShown({ ...shown, ...Object.fromEntries(data.map((d) => [d.id, on ? 0 : 100])) })}><Icon name={on ? "eye" : "eyeOff"} /></button>}
            </li>
          );
        })}
        {!list.length && <li className="empty">{all.length ? "No surveys match." : canEdit ? "No surveys yet. A survey holds who measured an area and how, with its depths, sonar pictures or other readings." : "No surveys yet."}</li>}
      </ul>
      {canEdit && <footer className="view-foot row"><button type="button" className="btn primary" onClick={onAdd}><Icon name="plus" />Add survey</button></footer>}
    </section>
  );
}

export function SurveyDetail({ survey: s, library, canEdit, shown, onShown, chart, onBack, onEdit, onLoad, onFit, onTargets, onAddTarget, onLink, onFind, onRecording, onDeleted }: Common & {
  onRecording: (d: Dataset, recording: Dataset) => void;
  onFind: (d: Dataset) => void;
  survey: Survey; chart: DepthScale | null; onBack: () => void; onEdit: () => void; onLoad: () => void; onFit: (bounds?: [number, number, number, number]) => void; onTargets: () => void; onAddTarget: () => void; onLink: () => void; onDeleted: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const data = dataOf(library, s.id), loads = useLoads().filter((l) => l.survey === s.id), found = library.targets.filter((t) => t.surveyId === s.id);
  const facts: [string, string][] = ([["Technology", TECHNOLOGY[s.technology].name], ["Person", s.person], ["Organisation", s.organisation], ["Vessel", s.vessel], ["Area", s.area], ["Surveyed", when(s)]] as [string, string][]).filter(([, v]) => v);
  const results = ([["wreck", "wreck"], ["reef", "reef"], ["rock", "rock"], ["nothing", "nothing"]] as const).map(([o, name]) => [found.filter((t) => t.outcome === o).length, name] as const).filter(([n]) => n), open = found.filter((t) => t.outcome === "" && !t.notWreck).length;
  return (
    <section className="view" aria-label={s.name}>
      <header className="view-head">
        <button type="button" className="icon-btn" aria-label="Back to the list" onClick={onBack}><Icon name="back" /></button>
        <h2>{s.name}</h2>
        {ringsOf(library, s).length > 0 && <button type="button" className="icon-btn" aria-label="Show the whole survey" title="Show the whole survey" onClick={() => onFit()}><Icon name="fit" /></button>}
        <button type="button" className="icon-btn" aria-label="Link to this survey" title="Link" onClick={onLink}><Icon name="share" /></button>
        {canEdit && <button type="button" className="icon-btn" aria-label="Edit survey" onClick={onEdit}><Icon name="edit" /></button>}
      </header>
      <div className="scroll detail">
        <dl>{facts.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}{s.details.map((d, i) => <Fragment key={`d${i}`}><dt>{d.name}</dt><dd>{d.value}</dd></Fragment>)}</dl>
        {s.description && <p className="description">{s.description}</p>}
        <div className="row spread boxed"><span><strong>{count(found.length, "target")}</strong>{found.length > 0 && <small className="block">{[...results.map(([n, name]) => count(n, name, name === "reef" ? "reefs" : name === "nothing" ? "nothing there" : undefined)), open && `${open.toLocaleString("en-AU")} to check`].filter(Boolean).join(", ")}</small>}</span>
          {found.length > 0 && <button type="button" className="link" onClick={onTargets}>Show them</button>}{canEdit && <button type="button" className="link" onClick={onAddTarget}>Add one</button>}</div>
        {loads.map((l) => (
          <div className="boxed load" key={l.id}>
            <div className="row spread"><strong>{l.name}</strong><button type="button" className="link" onClick={() => stop(l.id)}>{l.state === "failed" ? "Dismiss" : "Stop"}</button></div>
            {l.state === "failed" ? <Problem text={l.error ?? null} /> : <><progress value={l.fraction} max={1} aria-label={`Loading ${l.name}`} /><small>{l.state === "waiting" ? "Waiting for the one before it" : `${l.step}, ${Math.floor(l.fraction * 100)}%`}. You can keep using the map, but keep this page open.</small></>}
          </div>
        ))}
        {data.map((d) => <DataSet key={d.id} data={d} library={library} canEdit={canEdit} chart={chart} strength={shown[d.id] ?? 100} onStrength={(v) => onShown({ ...shown, [d.id]: v })} onFit={() => onFit(d.facts.bounds)} onFind={() => onFind(d)} onRecording={PHONE ? null : ((r) => r && (() => onRecording(d, r)))(recordingOf(d, library))} />)}
        {PHONE && <Keep data={data} />}
        {!data.length && !loads.length && <p className="hint">No survey data has been loaded.{canEdit && !PHONE && " Load soundings, depth grids, sonar mosaics or magnetometer readings to see them on the map."}</p>}
        {s.notes && <section aria-label="Notes"><h3>Notes</h3><p className="description">{s.notes}</p></section>}
        {s.links.length > 0 && <section className="links" aria-label="Web links"><h3>Web links</h3>{s.links.map((l) => <a key={l} href={l} target="_blank" rel="noopener noreferrer">{l}</a>)}</section>}
        <Files on={s} library={library} canEdit={canEdit && !PHONE} addPhoto={(f) => library.addSurveyFile("photos", s.id, f)} addDocument={(f) => library.addSurveyFile("documents", s.id, f)} />
        <small>Added {day(s.createdAt)}{s.createdBy && ` by ${s.createdBy}`}, changed {day(s.updatedAt)}{s.updatedBy && ` by ${s.updatedBy}`}</small>
        <Problem text={problem} />
      </div>
      {canEdit && <footer className="view-foot row">
        {asking ? <><p className="ask">Delete this survey{data.length > 0 && " and its data"}? {found.length > 0 && `Its ${count(found.length, "target")} stay. `}This can't be undone.</p>
          <button type="button" className="btn" onClick={() => setAsking(false)}>Keep it</button><button type="button" className="btn danger" disabled={busy} onClick={() => { setBusy(true); library.deleteSurvey(s.id).then(onDeleted, (e: Error) => { setProblem(e.message); setBusy(false); setAsking(false); }); }}>Delete survey</button></>
          : <>{!PHONE && <button type="button" className={data.length ? "btn" : "btn primary"} onClick={onLoad}><Icon name="upload" />Load survey data</button>}<button type="button" className="icon-btn" aria-label="Delete survey" onClick={() => setAsking(true)}><Icon name="trash" /></button></>}
      </footer>}
    </section>
  );
}

/** Things to make from a data set, or to look for in it. */
function Tools({ data: d, library, onFind }: { data: Dataset; library: Library; onFind: () => void }) {
  const [radius, setRadius] = useState("30"), [other, setOther] = useState("");
  const [w, s, e, n] = d.facts.bounds, others = [...library.datasets.values()].filter((o) => o.id !== d.id && o.kind === "depth" && o.state === "ready" && o.facts.maxzoom > 0 && o.facts.bounds[0] < e && o.facts.bounds[2] > w && o.facts.bounds[1] < n && o.facts.bounds[3] > s);
  const chosen = others.find((o) => o.id === Number(other)), full = (o: Dataset) => `${library.surveys.get(o.surveyId)?.name}: ${o.name}`, r = Number(radius), name = d.name.slice(0, 150);
  return (
    <details className="more"><summary>Work with it</summary><div className="form tools-list">
      <button type="button" className="btn" onClick={onFind}><Icon name="search" />Find possible targets</button>
      <div className="row pair"><label className="field"><span>{d.kind === "depth" ? "Features under (m)" : "Swings under (m)"}</span><input value={radius} onChange={(ev) => setRadius(ev.target.value)} inputMode="decimal" /></label><button type="button" className="btn" disabled={!(r > 0)} onClick={() => make(`${name}, relief`, d, { make: "relief", radius: r }, `How far ${d.name} is from the average within ${r} m`)}>Show relief</button></div>
      <small>{d.kind === "depth" ? "Takes slopes away, so that small things stand out." : "Takes the slow change of the background away."}</small>
      {d.kind === "depth" && <><button type="button" className="btn" onClick={() => make(`${name}, slope`, d, { make: "slope" }, `How steep ${d.name} is, in degrees`)}>Show how steep it is</button>
        {others.length > 0 && <div className="row pair"><label className="field"><span>Compare with</span><select value={other} onChange={(ev) => setOther(ev.target.value)}><option value="">Choose…</option>{others.map((o) => <option key={o.id} value={o.id}>{full(o)}</option>)}</select></label>
          <button type="button" className="btn" disabled={!chosen} onClick={() => make(`${name}, change`, d, { make: "difference", other: chosen! }, `${d.name} less ${full(chosen!)}. Above zero, it's shallower here than there`)}>Show the difference</button></div>}</>}
      <small>Each becomes a layer of its own in this survey.</small>
    </div></details>
  );
}

/** Copies of a layer for Google Earth and other mapping software. */
function SaveAs({ data: d, library, chart }: { data: Dataset; library: Library; chart: DepthScale | null }) {
  const n = d.facts.numbers, look = drawnIn(d, chart), survey = library.surveys.get(d.surveyId)!, unit = d.kind === "depth" ? "m" : d.facts.unit;
  const [every, setEvery] = useState(() => (n ? String(usualEvery(n.high - n.low)) : "0")), [far, setFar] = useState<number | null>(null), [problem, setProblem] = useState<string | null>(null), stop = useRef<AbortController>(null);
  useEffect(() => () => stop.current?.abort(), []);
  const gap = Number(every), wrong = !!n && (!(gap >= 0) || (gap > 0 && (n.max - n.min) / gap > 500)), title = `${survey.name}, ${d.name}`;
  const run = async (end: string, type: string, work: (abort: AbortSignal, tell: (f: number) => void) => Promise<ArrayBuffer>) => {
    setProblem(null);
    setFar(0);
    const c = (stop.current = new AbortController());
    try {
      await save(new Blob([await work(c.signal, setFar)], { type }), title, end);
    } catch (e) {
      if (!c.signal.aborted) setProblem((e as Error).message);
    }
    setFar(null);
  };
  return (
    <details className="more"><summary>Use it in other software</summary><div className="form tools-list">
      {n && <label className="field"><span>Lines every ({unit || "unit"})</span><input value={every} onChange={(e) => setEvery(e.target.value)} inputMode="decimal" aria-invalid={wrong} /><small>{wrong ? "That's too close together for this survey." : "0 leaves the lines out."}</small></label>}
      <button type="button" className="btn" disabled={far !== null || wrong} onClick={() => void run("kmz", "application/vnd.google-earth.kmz", (a, t) => toEarth(d, { name: title, about: [d.facts.made && `${d.facts.made}.`, survey.organisation || survey.person].filter(Boolean).join(" "), kind: d.kind, unit: d.facts.unit, every: n ? gap : 0, outline: ringsOf(library, survey), ...look }, a, t))}><Icon name="download" />{n ? "Picture and lines for Google Earth" : "Picture for Google Earth"}</button>
      {n && <button type="button" className="btn" disabled={far !== null} onClick={() => void run("tif", "image/tiff", (a, t) => toGeotiff(d, a, t))}><Icon name="download" />Grid as a GeoTIFF</button>}
      {far !== null && <div className="load"><span role="status">Making the file, {Math.floor(far * 100)}%</span><progress value={far} max={1} aria-label="Making the file" /><button type="button" className="link" onClick={() => stop.current?.abort()}>Stop</button></div>}
      <Problem text={problem} />
    </div></details>
  );
}

const KIND = { depth: "Depths", value: "Readings", image: "Picture" };
function DataSet({ data: d, library, canEdit, chart, strength, onStrength, onFit, onFind, onRecording }: { onFind: () => void; onRecording: (() => void) | null; data: Dataset; library: Library; canEdit: boolean; chart: DepthScale | null; strength: number; onStrength: (v: number) => void; onFit: () => void }) {
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const n = d.facts.numbers, look = drawnIn(d, chart), on = strength > 0, f = d.facts;
  const attempt = (work: Promise<unknown>) => { setProblem(null); work.catch((e: Error) => setProblem(e.message)); };
  const gradient = `linear-gradient(90deg, ${look.colours.join(", ")})`, palettes = d.kind === "depth" ? Object.fromEntries(Object.entries(PALETTES).map(([k, colours]) => [k, { name: { chart: "Chart", relief: "Rainbow", contrast: "Contrast", viridis: "Viridis", turbo: "Turbo", jet: "Jet" }[k as keyof typeof PALETTES], colours }])) : VALUE_PALETTES;
  const own = f.look?.range, ends: [number, number] = own ?? (d.kind === "depth" ? [-look.from, -look.to] : [look.from, look.to]);
  const edge = (i: 0 | 1, name: string) => (
    <input key={`${i}${ends[i]}`} aria-label={`${name} of the colours`} inputMode="decimal" defaultValue={+ends[i].toFixed(1)} onBlur={(e) => {
      const v = Number(e.target.value), next: [number, number] = i ? [ends[0], v] : [v, ends[1]];
      if (Number.isFinite(v) && v !== +ends[i].toFixed(1) && next[0] < next[1]) attempt(library.editDataset(d.id, { look: { ...f.look, range: next } }));
      else e.target.value = String(+ends[i].toFixed(1));
    }} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
  );
  return (
    <section className="data-set" aria-label={d.name}>
      <div className="row"><button type="button" className="link name" title="Show on the map" onClick={onFit}>{d.name}</button>
        <button type="button" className={on ? "icon-btn eye" : "icon-btn eye off"} aria-label={on ? `Hide ${d.name}` : `Show ${d.name}`} onClick={() => onStrength(on ? 0 : 100)}><Icon name={on ? "eye" : "eyeOff"} /></button>
        {canEdit && <button type="button" className="icon-btn" aria-label={`Delete ${d.name}`} onClick={() => setAsking(!asking)}><Icon name="trash" /></button>}</div>
      {asking && <div className="row"><button type="button" className="btn" onClick={() => setAsking(false)}>Keep it</button><button type="button" className="btn danger" onClick={() => attempt(library.deleteDataset(d.id))}>Delete for good</button></div>}
      <Problem text={problem} />
      {n && n.bars.length > 0 && <Histogram bars={n.bars} min={n.min} max={n.max} from={look.from} to={look.to} colours={look.colours} data={d} />}
      <dl>
        {n && <><dt>{d.kind === "depth" ? "Depths" : "Values"}</dt><dd>{d.kind === "depth" ? `${measured(n.max, d)} to ${measured(n.min, d)}, average ${measured(n.mean, d)}` : `${measured(n.min, d)} to ${measured(n.max, d)}, average ${measured(n.mean, d)}`}</dd></>}
        {f.points !== null && n && <><dt>Points</dt><dd>{n.count.toLocaleString("en-AU")}{f.spacing > 0 && `, about ${f.spacing < 10 ? f.spacing.toFixed(1) : Math.round(f.spacing)} m apart`}</dd></>}
        {f.area > 0 && <><dt>Covers</dt><dd>{area(f.area)}</dd></>}
      </dl>
      {on && f.maxzoom > 0 && <Slider label="Strength" value={strength} min={10} max={100} step={5} text={`${strength}%`} onChange={onStrength} />}
      {on && n && f.maxzoom > 0 && canEdit && <details className="more"><summary>Colours</summary><div className="form">
        <div className="palettes" role="group" aria-label="Colours">{Object.entries(palettes).map(([k, p]) => <button type="button" key={k} aria-pressed={f.look?.palette === k} onClick={() => attempt(library.editDataset(d.id, { look: { ...f.look, palette: k } }))}><i style={{ background: `linear-gradient(90deg, ${p.colours.join(", ")})` }} />{p.name}</button>)}</div>
        <div className="range">{edge(0, "Start")}<span>to</span>{edge(1, "End")}<span>{f.unit}</span></div>
        {f.look && Object.keys(f.look).length > 0 && <button type="button" className="link" onClick={() => attempt(library.editDataset(d.id, { look: {} }))}>Go back to the usual colours</button>}
        <small>Everyone sees these colours.</small>
      </div></details>}
      {!(on && n && canEdit) && n && f.maxzoom > 0 && <i className="ramp" style={{ background: gradient }} />}
      {onRecording && <button type="button" className="btn" onClick={onRecording}><Icon name="search" />Look through the recording</button>}
      {canEdit && !PHONE && n && f.maxzoom > 0 && <Tools data={d} library={library} onFind={onFind} />}
      {!PHONE && f.maxzoom > 0 && <SaveAs data={d} library={library} chart={chart} />}
      <details className="more"><summary>Files and details</summary><dl>
        {f.made && <><dt>Shows</dt><dd>{f.made}.</dd></>}
        <dt>Kind</dt><dd>{KIND[d.kind]}</dd>
        <dt>Coordinates</dt><dd>{SYSTEMS.find((x) => x.epsg === f.epsg)?.name ?? `EPSG:${f.epsg}`}</dd>
        {f.maxzoom > 0 && f.points === null && <><dt>Cell size</dt><dd>{f.spacing < 1 ? `${Math.round(f.spacing * 100)} cm` : `${f.spacing.toFixed(1)} m`}</dd></>}
        {f.gap !== null && <><dt>Joined within</dt><dd>{f.gap < 10 ? f.gap.toFixed(1) : Math.round(f.gap)} m</dd></>}
        {f.columns.length > 0 && <><dt>Each point has</dt><dd>{f.columns.map((c) => c.name).join(", ")}</dd></>}
        {f.corrected?.offset && <><dt>Sounder's depth</dt><dd>{f.corrected.offset} m added</dd></>}
        {f.corrected?.tide && <><dt>Tide</dt><dd>Taken off: {f.corrected.tide}</dd></>}
        {f.corrected?.spikes !== undefined && <><dt>Spikes</dt><dd>{f.corrected.spikes ? `${count(f.corrected.spikes, "point")} left out` : "None found"}</dd></>}
        {f.ignored > 0 && <><dt>Left out</dt><dd>{count(f.ignored, "line")} without a position</dd></>}
        <dt>Loaded</dt><dd>{day(d.createdAt)}{d.createdBy && ` by ${d.createdBy}`}, {fileSize(d.bytes)} kept</dd>
        <dt>Originals</dt><dd>{!f.files.length && (f.made ? "None, as it was worked out here." : "Kept with the other data loaded from the same files.")}{f.files.map((file, i) => <Fragment key={i}>{PHONE ? file.name : <a href={`/api/datasets/${d.id}/original/${i}`} download={file.name}>{file.name}</a>} <small>{fileSize(file.size)}</small><br /></Fragment>)}</dd>
      </dl></details>
    </section>
  );
}

/** How many measurements there are of each size, in the colours they have on the map. */
function Histogram({ bars, min, max, from, to, colours, data }: { bars: number[]; min: number; max: number; from: number; to: number; colours: readonly string[]; data: Dataset }) {
  const [at, setAt] = useState<number | null>(null);
  const deep = data.kind === "depth", list = deep ? [...bars].reverse() : bars, most = Math.max(...bars), all = bars.reduce((a, b) => a + b, 0), step = (max - min) / bars.length;
  const value = (i: number) => (deep ? max - (i + 0.5) * step : min + (i + 0.5) * step);
  const colour = (v: number) => colours[Math.max(0, Math.min(colours.length - 1, Math.round(((v - from) / (to - from || 1)) * (colours.length - 1))))]!;
  return (
    <figure className="histogram">
      <svg viewBox={`0 0 ${list.length * 6} 60`} preserveAspectRatio="none" role="img" aria-label={`${deep ? "Depths" : "Values"} from ${measured(value(0), data)} to ${measured(value(list.length - 1), data)}`} onPointerLeave={() => setAt(null)}
        onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt(Math.max(0, Math.min(list.length - 1, Math.floor(((e.clientX - r.left) / r.width) * list.length)))); }}>
        {list.map((n, i) => <rect key={i} x={i * 6} width={5} y={60 - Math.max(n ? 1.5 : 0, (n / most) * 58)} height={Math.max(n ? 1.5 : 0, (n / most) * 58)} fill={colour(value(i))} opacity={at === null || at === i ? 1 : 0.55} />)}
      </svg>
      <figcaption>{at === null ? <><span>{measured(deep ? max : min, data)}</span><span>{measured(deep ? min : max, data)}</span></> : <span className="middle">Around {measured(value(at), data)}: {((list[at]! / all) * 100).toFixed(1)}%</span>}</figcaption>
    </figure>
  );
}

/** Details that matter for each way of surveying, offered as empty boxes. */
const USUAL: Partial<Record<Technology, string[]>> = {
  multibeam: ["Sonar", "Frequency (kHz)", "Tide correction", "Vertical datum"], "side scan": ["Sonar", "Frequency (kHz)", "Range each side (m)", "Towfish height (m)", "Layback (m)"], magnetometer: ["Sensor", "Line spacing (m)", "Sensor height (m)", "Base station", "Background field (nT)"],
  "single beam": ["Sounder", "Frequency (kHz)", "Line spacing (m)", "Tide correction"], lidar: ["Sensor", "Vertical datum"], satellite: ["Satellite", "Pixel size (m)"], "sub-bottom": ["Profiler", "Frequency (kHz)"], diver: ["Divers", "Visibility (m)"],
};
export function SurveyForm({ survey: s, library, drawn, onDraw, onSaved, onCancel }: { survey: Survey | null; library: Library; /** A boundary just drawn on the map. */ drawn: [number, number][] | null; onDraw: () => void; onSaved: (id: number) => void; onCancel: () => void }) {
  const [m, setM] = useState<Partial<SurveyFields>>(() => s ? { ...s } : { name: "", technology: "multibeam", area: "", person: "", organisation: "", vessel: "", surveyedFrom: null, surveyedTo: null, description: "", notes: "", color: null });
  const [details, setDetails] = useState<Detail[]>(s?.details ?? []);
  const [links, setLinks] = useState((s?.links ?? []).join("\n"));
  const [plain, setPlain] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const patch = (p: Partial<SurveyFields>) => setM((old) => ({ ...old, ...p })), boundary = plain ? null : drawn ? [drawn] : s?.boundary ?? null;
  const known = (k: "person" | "organisation" | "vessel" | "area") => [...new Set([...library.surveys.values()].map((x) => x[k]).filter(Boolean))].sort();
  const text = (k: "person" | "organisation" | "vessel" | "area", label: string, hint?: string) => <label className="field"><span>{label}</span><input value={m[k] ?? ""} onChange={(e) => patch({ [k]: e.target.value })} maxLength={200} list={`known-${k}`} placeholder={hint} /><datalist id={`known-${k}`}>{known(k).map((v) => <option key={v} value={v} />)}</datalist></label>;
  const missing = (USUAL[m.technology!] ?? []).filter((n) => !details.some((d) => d.name === n));
  async function save(e: FormEvent) {
    e.preventDefault();
    const web = links.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => (/^[a-z][a-z0-9+.-]*:/i.test(l) ? l : `https://${l}`)), kept = details.map((d) => ({ name: d.name.trim(), value: d.value.trim() })).filter((d) => d.value || (d.name && !USUAL[m.technology!]?.includes(d.name)));
    if (kept.some((d) => !d.name)) return setProblem("Give each detail a name.");
    setBusy(true);
    setProblem(null);
    const { name, technology, area, person, organisation, vessel, surveyedFrom, surveyedTo, description, notes, color } = m;
    try {
      onSaved(await library.saveSurvey({ name, technology, area, person, organisation, vessel, surveyedFrom, surveyedTo, description, notes, color, details: kept, links: web, boundary }, s?.id));
    } catch (err) {
      setProblem((err as Error).message);
      setBusy(false);
    }
  }
  return (
    <form className="view" onSubmit={save}>
      <header className="view-head"><button type="button" className="icon-btn" aria-label="Cancel" onClick={onCancel}><Icon name="back" /></button><h2>{s ? "Edit survey" : "New survey"}</h2></header>
      <div className="scroll form">
        <label className="field"><span>Name</span><input value={m.name} onChange={(e) => patch({ name: e.target.value })} required maxLength={200} autoFocus={matchMedia("(pointer: fine)").matches} /></label>
        <label className="field"><span>Technology</span><select value={m.technology} onChange={(e) => patch({ technology: e.target.value as Technology })}>{TECHNOLOGIES.map((t) => <option key={t} value={t}>{TECHNOLOGY[t].name}</option>)}</select></label>
        {text("area", "Area", "Such as Newcastle")}
        {text("person", "Person")}
        {text("organisation", "Organisation")}
        {text("vessel", "Vessel")}
        <div className="row pair"><label className="field"><span>From</span><input value={m.surveyedFrom ?? ""} onChange={(e) => patch({ surveyedFrom: e.target.value.trim() || null })} placeholder="2019-06-30" /></label><label className="field"><span>To</span><input value={m.surveyedTo ?? ""} onChange={(e) => patch({ surveyedTo: e.target.value.trim() || null })} placeholder="If over several days" /></label></div>
        <small>A year or a month alone is fine too.</small>
        <label className="field"><span>Description</span><textarea rows={3} value={m.description} onChange={(e) => patch({ description: e.target.value })} maxLength={10000} /></label>
        <fieldset className="field"><legend>How it was done</legend>
          {details.map((d, i) => {
            const edit = (p: Partial<Detail>) => setDetails(details.map((o, k) => (k === i ? { ...o, ...p } : o)));
            return <div className="extra-row" key={i}><input aria-label={`Name of detail ${i + 1}`} value={d.name} onChange={(e) => edit({ name: e.target.value })} maxLength={100} /><input aria-label={`Value of ${d.name || `detail ${i + 1}`}`} value={d.value} onChange={(e) => edit({ value: e.target.value })} maxLength={2000} /><button type="button" className="icon-btn" aria-label={`Remove ${d.name || `detail ${i + 1}`}`} onClick={() => setDetails(details.filter((_, k) => k !== i))}><Icon name="close" /></button></div>;
          })}
          <div className="chips">{missing.map((n) => <button type="button" key={n} onClick={() => setDetails([...details, { name: n, value: "" }])}>+ {n}</button>)}<button type="button" onClick={() => setDetails([...details, { name: "", value: "" }])}>+ Something else</button></div>
        </fieldset>
        <fieldset className="field"><legend>Boundary</legend>
          <p className="hint">{boundary ? "Drawn by hand." : "Follows the edge of the survey's data."}</p>
          <div className="row"><button type="button" className="btn" onClick={() => { setPlain(false); onDraw(); }}><Icon name="shape" />{boundary ? "Draw it again" : "Draw it by hand"}</button>{boundary && <button type="button" className="btn" onClick={() => setPlain(true)}>Follow the data</button>}</div>
        </fieldset>
        <details className="more" open={!!(m.notes || links || m.color) || undefined}><summary>Notes, web links and colour</summary><div className="form">
          <label className="field"><span>Notes</span><textarea rows={3} value={m.notes} onChange={(e) => patch({ notes: e.target.value })} maxLength={10000} /></label>
          <label className="field"><span>Web links</span><textarea rows={2} value={links} onChange={(e) => setLinks(e.target.value)} inputMode="url" autoCapitalize="none" spellCheck={false} placeholder="One address on each line" /></label>
          <div className="colours"><label><input type="color" value={m.color ?? TECHNOLOGY[m.technology!].color} onChange={(e) => patch({ color: e.target.value })} />Colour of its boundary</label>{m.color && <button type="button" className="link" onClick={() => patch({ color: null })}>Use the colour for {TECHNOLOGY[m.technology!].name.toLowerCase()}</button>}</div>
        </div></details>
      </div>
      <footer className="view-foot"><Problem text={problem} /><button className="btn primary" disabled={busy}>{busy ? "Saving…" : "Save survey"}</button></footer>
    </form>
  );
}
