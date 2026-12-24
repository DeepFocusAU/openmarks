import { useEffect, useMemo, useState, type FormEvent } from "react";
import { formatPosition, parsePosition, type CoordFormat } from "../../../shared/coords.ts";
import type { LngLat } from "../../../shared/geo.ts";
import type { Detail } from "../../../shared/types.ts";
import { Dialog, Icon, Problem, Segmented, Toggle } from "../../../web/src/ui.tsx";
import { BLANK, OUTCOME_NAMES, OUTCOMES, type Outcome, type Target, type TargetFields } from "../../shared/types.ts";
import { CategoryPick, RankingSelect } from "./CategoryPick.tsx";
import { bring, duplicates, folderNames, read, suggest, write, type Format, type Found, type Plan, type Role } from "./exchange.ts";
import type { Library } from "./library.ts";
import { count } from "./looks.tsx";
import { askJson } from "./net.ts";
import { MOST_PRINTED } from "./Report.tsx";
import { save } from "./save.ts";

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/** Adds a target or changes one. A tap on the map moves it. */
export function TargetForm({ target: t, library, start, coords, position, onPosition, onSaved, onCancel }: { target: Target | null; library: Library; start: Partial<TargetFields>; coords: CoordFormat; position: LngLat; onPosition: (p: LngLat) => void; onSaved: (id: number, batches: number[]) => void; onCancel: () => void }) {
  const [m, setM] = useState<Omit<TargetFields, "lat" | "lng">>(() => (t ? { ...t } : { ...BLANK, name: "", ...start }));
  const [text, setText] = useState(() => formatPosition(position[1], position[0], coords));
  const [depth, setDepth] = useState(m.depth === null ? "" : String(m.depth));
  const [links, setLinks] = useState(m.links.join("\n"));
  const [extra, setExtra] = useState<Detail[]>(m.extra);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const typed = parsePosition(text), sources = useMemo(() => [...new Set(library.targets.map((x) => x.source).filter(Boolean))].sort(), []);
  useEffect(() => {
    if (!typed || Math.abs(typed.lat - position[1]) > 1e-9 || Math.abs(typed.lng - position[0]) > 1e-9) setText(formatPosition(position[1], position[0], coords));
  }, [position, coords]);
  const patch = (p: Partial<typeof m>) => setM((old) => ({ ...old, ...p }));
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!typed) return setProblem("That position can't be read. Try 33° 51.234' S, 151° 17.400' E or -33.8539, 151.29, or UTM such as 56H 334873 6252266.");
    const metres = depth.trim() ? Number(depth.trim().replace(/\s*m$/i, "").replace(",", ".")) : null;
    if (metres !== null && !Number.isFinite(metres)) return setProblem("Enter the depth as a number of metres, such as 24.5.");
    const web = links.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => (/^[a-z][a-z0-9+.-]*:/i.test(l) ? l : `https://${l}`)), wrong = web.find((l) => !/^https?:\/\/[^\s/]+\.?[^\s]*$/i.test(l));
    if (wrong) return setProblem(`"${wrong}" isn't a web address. Put one address on each line.`);
    const details = extra.map((d) => ({ name: d.name.trim(), value: d.value.trim() })).filter((d) => d.name || d.value);
    if (details.some((d) => !d.name)) return setProblem("Give each extra detail a name.");
    setBusy(true);
    setProblem(null);
    const { name, categoryId, groupId, kindId, surveyId, source, ranking, outcome, notWreck, description, notes } = m;
    const set: TargetFields = { name: name.trim(), categoryId, groupId, kindId, surveyId, source: source.trim(), ranking, outcome, notWreck, description, notes, depth: metres, links: web, extra: details, lat: position[1], lng: position[0] };
    try {
      if (t) onSaved(t.id, await library.change([{ id: t.id, set }]));
      else onSaved((await library.add([set]))[0]!, []);
    } catch (err) {
      setProblem((err as Error).message);
      setBusy(false);
    }
  }
  return (
    <form className="view" onSubmit={save}>
      <header className="view-head"><button type="button" className="icon-btn" aria-label="Cancel" onClick={onCancel}><Icon name="back" /></button><h2>{t ? "Edit target" : "New target"}</h2></header>
      <div className="scroll form">
        <label className="field"><span>Name</span><input value={m.name} onChange={(e) => patch({ name: e.target.value })} required maxLength={200} autoFocus={matchMedia("(pointer: fine)").matches} /></label>
        <label className="field"><span>Position</span><input className="mono" value={text} onChange={(e) => { setText(e.target.value); const p = parsePosition(e.target.value); if (p) onPosition([p.lng, p.lat]); }} aria-invalid={!typed} autoComplete="off" /><small>Tap the map to move it, or type or paste a position. UTM works too.</small></label>
        <CategoryPick place={m} categories={library.categories} onChange={patch} />
        <label className="field"><span>Source</span><input value={m.source} onChange={(e) => patch({ source: e.target.value })} list="sources" maxLength={500} placeholder="A place, person or survey" /><datalist id="sources">{sources.slice(0, 500).map((s) => <option key={s} value={s} />)}</datalist></label>
        <label className="field"><span>Ranking</span><RankingSelect value={m.ranking} onChange={(ranking) => patch({ ranking })} /></label>
        <label className="field"><span>Survey</span><select value={m.surveyId ?? ""} onChange={(e) => patch({ surveyId: Number(e.target.value) || null })}><option value="">None</option>{[...library.surveys.values()].sort(byName).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label className="field"><span>Result</span><select value={m.outcome} onChange={(e) => patch({ outcome: e.target.value as Outcome, ...(e.target.value === "wreck" && { notWreck: false }) })}>{OUTCOMES.map((o) => <option key={o} value={o}>{OUTCOME_NAMES[o]}</option>)}</select></label>
        {m.outcome !== "wreck" && <Toggle label="Confirmed not a wreck" checked={m.notWreck} onChange={(notWreck) => patch({ notWreck })} />}
        <label className="field"><span>Depth in metres</span><input value={depth} onChange={(e) => setDepth(e.target.value)} inputMode="decimal" autoComplete="off" placeholder="As recorded, such as 24.5" /></label>
        <label className="field"><span>Description</span><textarea rows={4} value={m.description} onChange={(e) => patch({ description: e.target.value })} maxLength={10000} /></label>
        <details className="more" open={!!(m.notes || links || extra.length) || undefined}><summary>Notes, web links and more</summary><div className="form">
          <label className="field"><span>Notes</span><textarea rows={3} value={m.notes} onChange={(e) => patch({ notes: e.target.value })} maxLength={10000} /></label>
          <label className="field"><span>Web links</span><textarea rows={2} value={links} onChange={(e) => setLinks(e.target.value)} inputMode="url" autoCapitalize="none" spellCheck={false} placeholder="One address on each line" /></label>
          <fieldset className="field"><legend>Extra details</legend>
            {extra.map((d, i) => {
              const edit = (p: Partial<Detail>) => setExtra(extra.map((o, k) => (k === i ? { ...o, ...p } : o)));
              return <div className="extra-row" key={i}><input aria-label={`Name of detail ${i + 1}`} placeholder="Height" value={d.name} onChange={(e) => edit({ name: e.target.value })} maxLength={100} /><input aria-label={`Value of detail ${i + 1}`} placeholder="3 m" value={d.value} onChange={(e) => edit({ value: e.target.value })} maxLength={2000} /><button type="button" className="icon-btn" aria-label={`Remove detail ${i + 1}`} onClick={() => setExtra(extra.filter((_, k) => k !== i))}><Icon name="close" /></button></div>;
            })}
            <div><button type="button" className="btn" onClick={() => setExtra([...extra, { name: "", value: "" }])}><Icon name="plus" />Add a detail</button></div>
          </fieldset>
        </div></details>
      </div>
      <footer className="view-foot"><Problem text={problem} /><button className="btn primary" disabled={busy}>{busy ? "Saving…" : "Save target"}</button></footer>
    </form>
  );
}

const ROLES: [Role, string][] = [["none", "Note only"], ["category", "Category"], ["group", "Group"], ["kind", "Kind"], ["source", "Source"]];
export function ImportDialog({ library, onDone, onClose }: { library: Library; onDone: (added: Found[]) => void; onClose: () => void }) {
  const [file, setFile] = useState<{ name: string; found: Found[]; ignored: number; same: Set<number> } | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const patch = (p: Partial<Plan>) => setPlan((old) => ({ ...old!, ...p }));
  const choose = async (f: File | undefined) => {
    if (!f) return;
    setProblem(null);
    setDone(null);
    setFile(null);
    setBusy("Reading it…");
    try {
      const r = await read(f.name, new Uint8Array(await f.arrayBuffer()));
      if (!r.found.length) throw new Error("There are no positions in that file.");
      setFile({ name: f.name, ...r, same: duplicates(r.found, library.targets) });
      setPlan(suggest(r.found, library.categories));
    } catch (e) {
      setProblem((e as Error).message);
    }
    setBusy(null);
  };
  const go = async (e: FormEvent) => {
    e.preventDefault();
    if (!file || !plan) return;
    setProblem(null);
    const list = plan.skip ? file.found.filter((_, i) => !file.same.has(i)) : file.found;
    try {
      setBusy("Adding…");
      const n = await bring(list, plan, file.name, library, setBusy);
      setDone(`Added ${count(n, "target")}.${plan.skip && file.same.size ? ` Left out ${file.same.size.toLocaleString("en-AU")} that were already here.` : ""}`);
      setFile(null);
      onDone(list);
    } catch (err) {
      setProblem((err as Error).message);
    }
    setBusy(null);
  };
  const main = library.categories.get(plan?.place.categoryId ?? 0), fresh = file ? file.found.length - (plan?.skip ? file.same.size : 0) : 0, told = (r: Role) => plan?.levels.includes(r);
  return (
    <Dialog title="Import targets" onClose={onClose}>
      <form className="form" onSubmit={go}>
        <label className="drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void choose(e.dataTransfer.files[0]); }}>
          <input type="file" accept={PHONE ? undefined : ".gpx,.kml,.kmz,.csv,.tsv,.txt,.xlsx,.xls,.zip,.wpt,.shp"} disabled={!!busy} onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }} />
          {file?.name ?? "Choose a file, or drop it here"}
        </label>
        {!file && !done && <p className="hint">GPX, KML and KMZ; Excel and CSV with a column each for latitude and longitude; shapefiles as a ZIP; and OziExplorer waypoints.</p>}
        {done && <p role="status"><strong>{done}</strong></p>}
        {file && plan && (
          <>
            <p><strong>{count(file.found.length, "target")} found</strong>{file.ignored > 0 && <small className="block">{count(file.ignored, "other item")} without a position, such as tracks and shapes, will be left out.</small>}</p>
            {file.same.size > 0 && <Toggle label={`Leave out ${file.same.size.toLocaleString("en-AU")} already here`} hint="They have the same name at the same place." checked={plan.skip} onChange={(skip) => patch({ skip })} />}
            <CategoryPick place={plan.place} categories={library.categories} onChange={(place) => patch({ place })} />
            {plan.levels.some((_, l) => folderNames(file.found, l).length > 0) && (
              <fieldset className="field"><legend>Use the file's folders as</legend>
                {plan.levels.map((r, l) => {
                  const names = folderNames(file.found, l);
                  return <label className="folder" key={l}><select value={r} onChange={(e) => patch({ levels: plan.levels.map((x, k) => (k === l ? (e.target.value as Role) : x === e.target.value ? "none" : x)) })}>{ROLES.map(([v, text]) => <option key={v} value={v} disabled={(v === "group" && main?.second === "source" && !told("category")) || (v === "kind" && main?.third === "ranking" && !told("category"))}>{text}</option>)}</select><small>{names.slice(0, 6).join(", ")}{names.length > 6 && ` and ${names.length - 6} more`}</small></label>;
                })}
                <small>Every target also keeps the names of its folders as it was first recorded.</small>
              </fieldset>
            )}
            {!told("source") && <label className="field"><span>Source</span><input value={plan.source} onChange={(e) => patch({ source: e.target.value })} maxLength={500} placeholder="Where they came from" /></label>}
            <label className="field"><span>Survey</span><select value={plan.survey ?? ""} onChange={(e) => patch({ survey: Number(e.target.value) || null })}><option value="">None</option>{[...library.surveys.values()].sort(byName).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
            {main?.third === "ranking" && <label className="field"><span>Ranking</span><RankingSelect value={plan.ranking} onChange={(ranking) => patch({ ranking })} /></label>}
            <Toggle label="Read depths from the names" hint="From “19m to 25m” it takes 25 m, and keeps both." checked={plan.depths} onChange={(depths) => patch({ depths })} />
          </>
        )}
        {busy && <p role="status" className="hint">{busy}</p>}
        <Problem text={problem} />
        {done ? <button type="button" className="btn primary" onClick={onClose}>Done</button> : <button className="btn primary" disabled={!file || !!busy || !fresh}>{file ? `Add ${count(fresh, "target")}` : "Import"}</button>}
      </form>
    </Dialog>
  );
}

export function ExportDialog({ targets, title, library, onPrint, onClose }: { targets: Target[]; title: string; library: Library; onPrint: (o: { title: string; map: boolean; photos: boolean }) => void; onClose: () => void }) {
  const [format, setFormat] = useState<Format | "paper">("gpx");
  const [map, setMap] = useState(true);
  const [name, setName] = useState(title);
  const [bare, setBare] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const about: Record<Format | "paper", string> = {
    paper: targets.length > MOST_PRINTED ? `Choose ${MOST_PRINTED} targets or fewer to print.` : `A report${targets.length > 1 ? " with a list, then each target's details" : ""}. Choose "Save as PDF" as the printer to keep it as a file.`,
    gpx: "For chart plotters and most GPS apps.", kml: "For Google Earth, in folders by category, in their colours.", kmz: "For Google Earth, with the photos inside.", csv: "A spreadsheet with every detail, including what was first recorded. It can be imported again." };
  return (
    <Dialog title={`Export ${count(targets.length, "target")}`} onClose={onClose}>
      <form className="form" onSubmit={async (e) => {
        e.preventDefault();
        if (format === "paper") return onPrint({ title: name, map, photos: !bare });
        setBusy(true);
        setProblem(null);
        try {
          await save(await write(format, name, targets, library, bare), name, format);
          onClose();
        } catch (err) {
          setProblem((err as Error).message);
          setBusy(false);
        }
      }}>
        <label className="field"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} /></label>
        <Segmented label="Format" value={format} onChange={setFormat} options={[["gpx", "GPX"], ["kml", "KML"], ["kmz", "KMZ"], ["csv", "CSV"], ...(PHONE ? [] : [["paper", "Print"] as ["paper", string]])]} />
        <p className="hint">{about[format]}</p>
        {format === "paper" && <Toggle label="The map, as it is on the screen" checked={map} onChange={setMap} />}
        {format !== "csv" && <Toggle label={format === "paper" ? "Leave out photos" : "Leave out photos and web links"} checked={bare} onChange={setBare} />}
        <Problem text={problem} />
        <button className="btn primary" disabled={busy || (format === "paper" && targets.length > MOST_PRINTED)}>{busy ? "Working…" : format === "paper" ? "Print" : "Export"}</button>
      </form>
    </Dialog>
  );
}

type By = "group" | "category" | "survey" | "name";
interface Outcome1 { done: number[]; changed: number[]; failed: { id: number; name: string; error: string }[] }
/** Sends targets to OpenMarks as marks, a few at a time so that it can be followed and stopped. */
export function PublishDialog({ targets, library, admin, onConnect, onClose }: { targets: Target[]; library: Library; admin: boolean; onConnect: () => void; onClose: () => void }) {
  const [link, setLink] = useState<{ url: string | null; username: string | null } | null>(null);
  const [by, setBy] = useState<By>("group");
  const [name, setName] = useState("Survey targets");
  const [problem, setProblem] = useState<string | null>(null);
  const [sent, setSent] = useState<number | null>(null);
  const [result, setResult] = useState<Outcome1 | null>(null);
  useEffect(() => { askJson<{ url: string | null; username: string | null }>("GET", "/api/openmarks").then(setLink, (e: Error) => setProblem(e.message)); }, []);
  const send = async (ids: number[], over: boolean) => {
    const all: Outcome1 = { done: result?.done ?? [], changed: [], failed: [] };
    setProblem(null);
    setSent(0);
    try {
      for (let i = 0; i < ids.length; i += 20) {
        const r = await askJson<Outcome1>("POST", "/api/publish", { ids: ids.slice(i, i + 20), by, name: name.trim(), over });
        for (const k of ["done", "changed", "failed"] as const) (all[k] as unknown[]).push(...r[k]);
        setSent(Math.min(1, (i + 20) / ids.length));
      }
      setResult({ ...all });
    } catch (e) {
      setProblem(`${(e as Error).message}${all.done.length ? ` ${count(all.done.length, "target")} had already been sent. Publishing again carries on without making doubles.` : ""}`);
    }
    setSent(null);
    void library.sync();
  };
  const already = targets.filter((t) => t.publishedAt).length;
  return (
    <Dialog title="Publish to OpenMarks" onClose={onClose}>
      <div className="form">
        {!link && !problem && <p className="hint">Checking the connection…</p>}
        {link && !link.url && <><p>OpenSurvey isn't connected to an OpenMarks website yet.{!admin && " Ask whoever runs OpenSurvey to connect it."}</p>{admin && <button type="button" className="btn primary" onClick={onConnect}>Connect OpenMarks</button>}</>}
        {link?.url && !result && (
          <>
            <p>{count(targets.length, "target")} will be sent to <b>{link.username}</b> at {link.url.replace(/^https?:\/\//, "")} as marks.{already > 0 && ` ${already === targets.length ? "They're" : `${already.toLocaleString("en-AU")} are`} there already and will be brought up to date.`}</p>
            <fieldset className="field"><legend>Put them in collections by</legend><Segmented label="Collections by" value={by} onChange={setBy} options={[["group", "Group"], ["category", "Category"], ["survey", "Survey"], ["name", "One name"]]} /></fieldset>
            {by === "name" && <label className="field"><span>Collection</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} /></label>}
            <small>OpenMarks makes any collection that isn't there. Photos go too. Nothing you delete here is deleted there.</small>
            {sent !== null && <progress value={sent} max={1} aria-label="Publishing" />}
            <Problem text={problem} />
            <button type="button" className="btn primary" disabled={sent !== null || (by === "name" && !name.trim())} onClick={() => send(targets.map((t) => t.id), false)}>{sent === null ? "Publish" : `Publishing… ${Math.floor(sent * 100)}%`}</button>
          </>
        )}
        {result && (
          <>
            <p role="status"><strong>{count(result.done.length, "target")} published.</strong></p>
            {result.changed.length > 0 && <div className="boxed form"><p>{count(result.changed.length, "mark")} had been changed in OpenMarks since, so {result.changed.length === 1 ? "it was" : "they were"} left alone.</p><button type="button" className="btn" disabled={sent !== null} onClick={() => send(result.changed, true)}>Replace with what's here</button></div>}
            {result.failed.length > 0 && <Problem text={`${count(result.failed.length, "target")} couldn't be sent. ${result.failed[0]!.name}: ${result.failed[0]!.error}`} />}
            <Problem text={problem} />
            <button type="button" className="btn primary" onClick={onClose}>Done</button>
          </>
        )}
        {!link && <Problem text={problem} />}
      </div>
    </Dialog>
  );
}
