import { useEffect, useMemo, useRef, useState } from "react";
import { formatPosition, type CoordFormat } from "../../../shared/coords.ts";
import { distance, type LngLat } from "../../../shared/geo.ts";
import { Icon, Problem, Segmented } from "../../../web/src/ui.tsx";
import type { TargetFields } from "../../shared/types.ts";
import { CategoryPick, seenIn, RankingSelect, type Place } from "./CategoryPick.tsx";
import type { Find, Search } from "./data/stored.ts";
import type { Dataset, Library, NewTarget } from "./library.ts";
import { search } from "./loader.ts";
import { count } from "./looks.tsx";

const metres = (v: number) => (v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString("en-AU"));
const tonnes = (t: number) => (t < 0.1 ? `${Math.max(1, Math.round(t * 1000))} kg` : `${t < 10 ? t.toFixed(1) : Math.round(t).toLocaleString("en-AU")} t`);
/** Hall's rule for iron, for lumps that are as long as they're wide up to those five times as long. The two are well apart, and so is the truth at times. */
const iron = (nT: number, away: number): [number, number] => [(nT * away ** 3) / 5e4, (nT * away ** 3) / 1e4];

/** Looks through a survey's surface for things that stand out, and turns the ones that are chosen into targets. */
export function FindTargets({ data, library, coords, at, onAt, onFinds, onAdd, onBack }: {
  data: Dataset; library: Library; coords: CoordFormat;
  /** Which one stands out on the map. */
  at: number | null; onAt: (i: number | null, move: boolean) => void;
  onFinds: (list: { at: LngLat; on: boolean }[]) => void;
  onAdd: (targets: NewTarget[]) => Promise<void>; onBack: () => void;
}) {
  const readings = data.kind === "value", unit = readings ? data.facts.unit : "m", survey = library.surveys.get(data.surveyId)!, n = data.facts.numbers;
  const usual = readings ? Math.max(1, Math.round(((n?.high ?? 0) - (n?.low ?? 0)) / 5)) : 1;
  const [least, setLeast] = useState(String(usual)), [from, setFrom] = useState(readings ? "5" : "4"), [to, setTo] = useState(readings ? "150" : "100"), [what, setWhat] = useState<Search["what"]>("up");
  const [state, setState] = useState<{ list: Find[]; total: number } | null>(null);
  const [working, setWorking] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [off, setOff] = useState<Set<number>>(new Set());
  const [name, setName] = useState(survey.name.slice(0, 180)), [place, setPlace] = useState<Place>(() => ({ categoryId: null, groupId: null, kindId: null, ...seenIn(library.categories) })), [ranking, setRanking] = useState(0), [high, setHigh] = useState("");
  const [busy, setBusy] = useState(false);
  const stop = useRef<AbortController>(null), rows = useRef<HTMLUListElement>(null), said = useRef<HTMLParagraphElement>(null);
  useEffect(() => () => { stop.current?.abort(); onFinds([]); }, []);
  const list = state?.list ?? [], chosen = list.filter((_, i) => !off.has(i)), away = Number(high) > 0 ? Number(high) : null;
  /** Targets that are already in the database where something was found. */
  const known = useMemo(() => {
    const [w, s, e, north] = data.facts.bounds, close = library.targets.filter((t) => t.lng > w - 0.002 && t.lng < e + 0.002 && t.lat > s - 0.002 && t.lat < north + 0.002);
    return list.map((f) => close.find((t) => distance([t.lng, t.lat], f.at) < Math.max(15, f.length / 2)) ?? null);
  }, [state, library.version]);
  useEffect(() => { onFinds(list.map((f, i) => ({ at: f.at, on: !off.has(i) }))); }, [state, off]);
  useEffect(() => { if (state) said.current?.scrollIntoView({ block: "start" }); }, [state]);
  useEffect(() => { if (at !== null) rows.current?.children[at]?.scrollIntoView({ block: "nearest" }); }, [at]);

  const look = async () => {
    const how: Search = { least: Number(least), from: Number(from), to: Number(to), what: readings ? "both" : what };
    if (!(how.least > 0)) return setProblem(`Enter how many ${unit || "units"} it has to stand out by.`);
    if (!(how.from > 0 && how.to > how.from)) return setProblem("Enter the shortest and longest it can be, in metres.");
    const abort = (stop.current = new AbortController());
    setProblem(null);
    setState(null);
    setWorking(0);
    onAt(null, false);
    try {
      const found = await search(data, how, abort.signal, setWorking), near = library.targets;
      setOff(new Set(found.list.flatMap((f, i) => (near.some((t) => Math.abs(t.lat - f.at[1]) < 0.002 && distance([t.lng, t.lat], f.at) < Math.max(15, f.length / 2)) ? [i] : []))));
      setState(found);
    } catch (e) {
      if (!abort.signal.aborted) setProblem((e as Error).message);
    }
    setWorking(null);
  };
  const add = async () => {
    const taken = new Set(library.targets.map((t) => t.name)), extra = (f: Find): TargetFields["extra"] => [
      readings ? { name: `Swing${unit && ` (${unit})`}`, value: f.rise.toFixed(1) } : { name: f.rise > 0 ? "Height (m)" : "Depth of the hollow (m)", value: Math.abs(f.rise).toFixed(1) },
      { name: "Length (m)", value: f.length.toFixed(1) }, ...(readings ? [] : [{ name: "Width (m)", value: f.width.toFixed(1) }, { name: "Lies", value: `${Math.round(f.bearing)}° to ${Math.round(f.bearing + 180)}°` }]),
      ...(readings && away ? [{ name: "Iron, very roughly", value: iron(f.rise, away).map(tonnes).join(" to ") }] : []),
    ];
    let next = 0;
    const named = () => { do next++; while (taken.has(`${name} ${next}`)); return `${name} ${next}`; };
    setBusy(true);
    setProblem(null);
    try {
      await onAdd(chosen.map((f) => ({
        name: named(), lng: +f.at[0].toFixed(7), lat: +f.at[1].toFixed(7), depth: readings ? null : +Math.max(0, -f.top).toFixed(2), ...place, ranking, surveyId: survey.id, source: survey.organisation || survey.person || survey.name,
        description: `Found in ${data.name}.`, extra: extra(f),
      })));
    } catch (e) {
      setProblem((e as Error).message);
      setBusy(false);
    }
  };
  const number = (label: string, v: string, set: (v: string) => void, hint?: string) => <label className="field"><span>{label}</span><input value={v} onChange={(e) => set(e.target.value)} inputMode="decimal" placeholder={hint} /></label>;
  return (
    <section className="view" aria-label="Find possible targets">
      <header className="view-head"><button type="button" className="icon-btn" aria-label="Back to the survey" onClick={onBack}><Icon name="back" /></button><h2>Find possible targets</h2></header>
      <div className="scroll form">
        <p className="hint">{readings ? `Looks through ${data.name} for readings that swing away from those around them. A high beside a low counts as one.` : `Looks through ${data.name} for things that stand out from the sea floor around them. Slopes don't count.`}</p>
        {!readings && <Segmented label="What to look for" value={what} onChange={setWhat} options={[["up", "Standing up"], ["down", "Hollows"], ["both", "Both"]]} />}
        <div className="row thirds">{number(readings ? `Swing${unit && `, ${unit}`}` : "At least, m", least, setLeast)}{number("Shortest, m", from, setFrom)}{number("Longest, m", to, setTo)}</div>
        {working === null ? <button type="button" className={state ? "btn" : "btn primary"} onClick={() => void look()}><Icon name="search" />{state ? "Look again" : "Look"}</button>
          : <div className="boxed load"><div className="row spread"><span>Looking, {Math.floor(working * 100)}%</span><button type="button" className="link" onClick={() => { stop.current?.abort(); setWorking(null); }}>Stop</button></div><progress value={working} max={1} aria-label="Looking" /></div>}
        <Problem text={problem} />
        {state && <>
          <p className="count" role="status" ref={said}><span>{state.total > list.length ? `The ${list.length} that stand out most, of ${state.total.toLocaleString("en-AU")}. Ask for bigger ones to see fewer.` : list.length ? `${list.length} found, the most prominent first` : "Nothing stands out that much. Try a smaller number."}</span>
            {list.length > 0 && <button type="button" className="link" onClick={() => setOff(chosen.length ? new Set(list.keys()) : new Set())}>{chosen.length ? "Choose none" : "Choose all"}</button>}</p>
          <ul className="finds" ref={rows}>{list.map((f, i) => (
            <li key={i} aria-current={at === i || undefined}><input type="checkbox" aria-label={`Add number ${i + 1}`} checked={!off.has(i)} onChange={() => setOff((o) => { const s = new Set(o); if (!s.delete(i)) s.add(i); return s; })} />
              <button type="button" onClick={() => onAt(i, true)}><b>{i + 1}</b><span>{readings ? `${metres(f.rise)} ${unit} swing, ${metres(f.length)} m across` : `${metres(Math.abs(f.rise))} m ${f.rise > 0 ? "high" : "deep"}, ${metres(f.length)} by ${metres(f.width)} m`}
                <small>{known[i] ? `Already a target: ${known[i]!.name}` : readings ? (away ? `Iron, very roughly ${iron(f.rise, away).map(tonnes).join(" to ")}` : formatPosition(f.at[1], f.at[0], coords)) : `${f.rise > 0 ? "Top" : "Bottom"} at ${metres(Math.max(0, -f.top))} m, ${formatPosition(f.at[1], f.at[0], coords)}`}</small></span></button></li>
          ))}</ul>
          {readings && list.length > 0 && <>{number("Metres from the sensor to the target", high, setHigh, "To guess how much iron there is")}<small>Uses Hall's rule, which is often wrong by several times. The sensor's height above the sea floor is a good start.</small></>}
          {list.length > 0 && <details className="more" open><summary>How they're added</summary><div className="form">
            <label className="field"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={190} /><small>A number goes after it.</small></label>
            <CategoryPick place={place} categories={library.categories} onChange={setPlace} />
            <label className="field"><span>Ranking</span><RankingSelect value={ranking} onChange={setRanking} /></label>
          </div></details>}
        </>}
      </div>
      {list.length > 0 && <footer className="view-foot"><button type="button" className="btn primary" disabled={!chosen.length || busy || !name.trim()} onClick={() => void add()}>{busy ? "Adding…" : `Add ${count(chosen.length, "target")}`}</button></footer>}
    </section>
  );
}
