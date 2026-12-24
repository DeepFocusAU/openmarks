import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatPosition, type CoordFormat } from "../../../shared/coords.ts";
import { bearing, distance } from "../../../shared/geo.ts";
import type { DepthSample, MarkDocument } from "../../../shared/types.ts";
import { utmText } from "../../../shared/utm.ts";
import { api } from "../../../web/src/api.ts";
import { fileSize } from "../../../web/src/MarkDetail.tsx";
import { depthText } from "../../../web/src/settings.ts";
import { EyeButton } from "../../../web/src/Visibility.tsx";
import { FormatToggle, Icon, Problem } from "../../../web/src/ui.tsx";
import { OUTCOME_NAMES, OUTCOMES, RANKINGS, type Outcome, type Target } from "../../shared/types.ts";
import type { Change, Library } from "./library.ts";
import { isCleared, mains } from "./CategoryPick.tsx";
import { day, Mark1, pathOf } from "./looks.tsx";
import { askJson } from "./net.ts";
import { MoveDialog } from "./TargetList.tsx";

export const metres = (m: number) => (m < 1000 ? `${m < 10 ? m.toFixed(1) : Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`);
export function TargetDetail({ target: t, library, canEdit, coords, onCoords, depthName, onBack, onEdit, onExport, onPublish, onSurvey, onLink, onCopy, onChange, place, onStep, onTarget, onPlan }: {
  target: Target; library: Library; canEdit: boolean; coords: CoordFormat; onCoords: (f: CoordFormat) => void; depthName: (source: string | null) => string | undefined; onBack: () => void; onEdit: () => void; onExport: () => void; onPublish: () => void; onSurvey: (id: number) => void; onLink: () => void;
  onCopy: (targets: Target[], set: Change["set"], done: string) => Promise<void>;
  onChange: (changes: Change[], done: string) => Promise<void>;
  /** Where it is in the list, from 0, and how many there are. */
  place: { at: number; of: number } | null; onStep: (by: 1 | -1) => void; onTarget: (t: Target) => void; onPlan: () => void;
}) {
  const [depth, setDepth] = useState<DepthSample | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [moving, setMoving] = useState(false);
  const [copied, setCopied] = useState(false);
  const position = formatPosition(t.lat, t.lng, coords), utm = utmText(t.lat, t.lng), { first } = t, survey = library.surveys.get(t.surveyId ?? 0);
  useEffect(() => {
    const abort = new AbortController();
    setDepth(null);
    api.depth([[t.lng, t.lat]], abort.signal).then(([d]) => setDepth(d!), () => {});
    return () => abort.abort();
  }, [t.lat, t.lng]);
  const change = async (set: Change["set"], done: string, copies = false) => {
    setBusy(true);
    setProblem(null);
    try {
      await (copies ? onCopy([t], set, done) : onChange([{ id: t.id, set }], done));
      setMoving(false);
    } catch (e) {
      setProblem((e as Error).message);
    }
    setBusy(false);
  };
  const cleared = mains(library.categories).find(isCleared);
  const shift = first.lat !== undefined && first.lng !== undefined ? distance([first.lng, first.lat], [t.lng, t.lat]) : 0;
  const then: [string, ReactNode][] = [
    ...(first.name !== undefined && first.name !== t.name ? [["Name", first.name] as [string, ReactNode]] : []),
    ...(first.lat !== undefined && first.lng !== undefined ? [["Position", <>{formatPosition(first.lat, first.lng, coords)}{shift > 0.5 && <small className="block">Moved {metres(shift)} since</small>}</>] as [string, ReactNode]] : []),
    ...(first.depth !== undefined ? [["Depth", `${first.depth} m`] as [string, ReactNode]] : []),
    ...(first.category ? [["Category", first.category] as [string, ReactNode]] : []),
    ...(first.source ? [["Source", first.source] as [string, ReactNode]] : []),
    ...(first.ranking ? [["Ranking", RANKINGS[first.ranking]] as [string, ReactNode]] : []),
    ...(first.file ? [["File", first.file] as [string, ReactNode]] : []),
    ...(first.folder ? [["Folder", first.folder] as [string, ReactNode]] : []),
    ["Added", `${day(t.createdAt)}${t.createdBy && ` by ${t.createdBy}`}`],
  ];
  return (
    <section className="view" aria-label={t.name}>
      <header className="view-head">
        <button type="button" className="icon-btn" aria-label="Back to the list" onClick={onBack}><Icon name="back" /></button>
        <h2>{t.name}</h2>
        <button type="button" className="icon-btn" aria-label="Link to this target" title="Link" onClick={onLink}><Icon name="share" /></button>
        {canEdit && <button type="button" className="icon-btn" aria-label="Edit target" onClick={onEdit}><Icon name="edit" /></button>}
      </header>
      {place && place.of > 1 && <nav className="steps" aria-label="Targets in the list"><button type="button" className="icon-btn" aria-label="Previous target" disabled={place.at < 1} onClick={() => onStep(-1)}><Icon name="back" /></button><span>{(place.at + 1).toLocaleString("en-AU")} of {place.of.toLocaleString("en-AU")}</span><button type="button" className="icon-btn next" aria-label="Next target" disabled={place.at >= place.of - 1} onClick={() => onStep(1)}><Icon name="back" /></button></nav>}
      <div className="scroll detail">
        <p className="kind"><Mark1 target={t} categories={library.categories} />{pathOf(t, library.categories)}<EyeButton marks={[t]} name={t.name} /></p>
        {canEdit ? <fieldset className="field"><legend>What it turned out to be</legend>
          <div className="chips">{OUTCOMES.map((o: Outcome) => <button type="button" key={o} aria-pressed={t.outcome === o && !(o === "" && t.notWreck)} disabled={busy} onClick={() => change({ outcome: o, ...(o === "" && { notWreck: false }) }, `Changed ${t.name}.`)}>{OUTCOME_NAMES[o]}</button>)}
            {t.outcome !== "wreck" && <button type="button" aria-pressed={t.notWreck} disabled={busy} onClick={() => change({ notWreck: !t.notWreck }, `Changed ${t.name}.`)}>Confirmed not a wreck</button>}</div>
        </fieldset> : <p>{OUTCOME_NAMES[t.outcome]}{t.notWreck && ", confirmed not a wreck"}</p>}
        {canEdit && t.notWreck && cleared && t.categoryId !== cleared.id && <p className="hint">Keep it with the others that were checked? <button type="button" className="link" disabled={busy} onClick={() => change({ categoryId: cleared.id, groupId: null, kindId: null }, `Moved ${t.name} to ${cleared.name}.`)}>Move to {cleared.name}</button></p>}
        <div className="position-row">
          <button type="button" className="position mono" aria-label={`Copy position ${position}`} onClick={() => navigator.clipboard?.writeText(position).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>{position}<small>{copied ? "Copied" : "Copy"}</small></button>
          <FormatToggle coords={coords} onChange={onCoords} />
        </div>
        {utm && <p className="mono hint">UTM {utm}</p>}
        {t.depth !== null && <p className="depth-line"><strong>{t.depth} m</strong><small>Recorded depth</small></p>}
        <p className="depth-line"><strong>{depth ? depthText(depth.elevation) : "…"}</strong>{depth && depth.elevation !== null && <small>{depthName(depth.source)}</small>}</p>
        <dl>
          <dt>Source</dt><dd>{t.source || "Not recorded"}</dd>
          <dt>Ranking</dt><dd>{RANKINGS[t.ranking]}</dd>
          {survey && <><dt>Survey</dt><dd><button type="button" className="link plain" onClick={() => onSurvey(survey.id)}>{survey.name}</button></dd></>}
          {t.extra.map((d, i) => <Fragment key={i}><dt>{d.name}</dt><dd>{d.value}</dd></Fragment>)}
          {t.publishedAt && <><dt>In OpenMarks</dt><dd>Since {day(t.publishedAt)}</dd></>}
          <dt>Changed</dt><dd>{day(t.updatedAt)}{t.updatedBy && ` by ${t.updatedBy}`}</dd>
        </dl>
        {t.description && <p className="description">{t.description}</p>}
        {t.notes && <section aria-label="Notes"><h3>Notes</h3><p className="description">{t.notes}</p></section>}
        {t.links.length > 0 && <section className="links" aria-label="Web links"><h3>Web links</h3>{t.links.map((l) => <a key={l} href={l} target="_blank" rel="noopener noreferrer">{l}</a>)}</section>}
        <Files on={t} library={library} canEdit={canEdit} addPhoto={(f) => library.addPhoto(t.id, f)} addDocument={(f) => library.addDocument(t.id, f)} />
        <details className="more" open><summary>As first recorded</summary><dl>{then.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}</dl></details>
        <button type="button" className="btn" onClick={onPlan}><Icon name="ruler" />Plan a search around it</button>
        <Nearby target={t} library={library} onOpen={onTarget} />
        <History target={t} coords={coords} library={library} />
        <Problem text={problem} />
      </div>
      <footer className="view-foot row">
        {canEdit && <button type="button" className="btn primary" disabled={busy} onClick={() => setMoving(true)}>Move to…</button>}
        {canEdit && !PHONE && <button type="button" className="icon-btn" aria-label="Publish to OpenMarks" title="Publish to OpenMarks" disabled={busy} onClick={onPublish}><Icon name="upload" /></button>}
        {canEdit && <button type="button" className="icon-btn" aria-label="Make a copy of this target" title="Make a copy" disabled={busy} onClick={() => change({}, `Copied ${t.name}.`, true)}><Icon name="copy" /></button>}
        <button type="button" className="icon-btn" aria-label="Export" title="Export" onClick={onExport}><Icon name="download" /></button>
        {canEdit && <button type="button" className="icon-btn" aria-label="Delete target" disabled={busy} onClick={() => change({ deleted: true }, `Deleted ${t.name}.`)}><Icon name="trash" /></button>}
      </footer>
      {moving && <MoveDialog targets={[t]} library={library} busy={busy} problem={problem} onClose={() => setMoving(false)} onMove={(set, where, copies) => change(set, `${copies ? "Copied" : "Moved"} ${t.name} to ${where}.`, copies)} />}
    </section>
  );
}

const WAYS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
/** The closest others, for telling whether it's something already known. */
function Nearby({ target: t, library, onOpen }: { target: Target; library: Library; onOpen: (t: Target) => void }) {
  const [open, setOpen] = useState(false);
  const close = useMemo(() => {
    if (!open) return [];
    // About 2 km.
    const high = 0.018, wide = high / Math.max(0.05, Math.cos((t.lat * Math.PI) / 180));
    return library.targets.flatMap((o) => { const far = o.id !== t.id && Math.abs(o.lat - t.lat) < high && Math.abs(o.lng - t.lng) < wide ? distance([t.lng, t.lat], [o.lng, o.lat]) : Infinity; return far <= 2000 ? [[far, o] as const] : []; }).sort((a, b) => a[0] - b[0]).slice(0, 12);
  }, [open, library.version, t]);
  return (
    <details className="more" onToggle={(e) => setOpen(e.currentTarget.open)}><summary>Nearby targets</summary>
      {close.length ? <ul className="tidy">{close.map(([far, o]) => <li key={o.id}><Mark1 target={o} categories={library.categories} /><div><button type="button" className="link plain" onClick={() => onOpen(o)}>{o.name}</button><small>{metres(far)} {far >= 1 && WAYS[Math.round(bearing([t.lng, t.lat], [o.lng, o.lat]) / 45) % 8]}, {pathOf(o, library.categories)}</small></div></li>)}</ul> : <p className="hint">None within 2 km.</p>}
    </details>
  );
}

export const LABELS: Record<string, string> = { name: "Name", depth: "Depth", categoryId: "Category", groupId: "Group", kindId: "Kind", surveyId: "Survey", source: "Source", ranking: "Ranking", outcome: "Result", notWreck: "Not a wreck", description: "Description", notes: "Notes", links: "Web links", extra: "Extra details", deleted: "Deleted" };
export interface Step { at: string; by: string; was: Record<string, unknown> & { names?: Record<string, string> }; now: Record<string, unknown> & { names?: Record<string, string> } }
/** Everything that has been changed about it, newest first. */
function History({ target: t, coords, library }: { target: Target; coords: CoordFormat; library: Library }) {
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open || t.id < 0) return;
    askJson<Step[]>("GET", `/api/targets/${t.id}/history`).then(setSteps, (e: Error) => setProblem(e.message));
  }, [open, t.id, t.updatedAt]);
  const text = (s: Step["was"], k: string): string => {
    const v = s[k];
    if (k.endsWith("Id")) return v === null || v === undefined ? "none" : s.names?.[k] ?? library.categories.get(v as number)?.name ?? "deleted";
    if (k === "ranking") return RANKINGS[v as number] ?? "";
    if (k === "outcome") return OUTCOME_NAMES[v as Outcome] ?? "";
    if (typeof v === "boolean" || k === "notWreck" || k === "deleted") return v ? "yes" : "no";
    if (k === "depth") return v === null ? "none" : `${String(v)} m`;
    return v === "" || v === null || v === undefined ? "blank" : typeof v === "object" ? "edited" : String(v).length > 60 ? `${String(v).slice(0, 60)}…` : String(v);
  };
  return (
    <details className="more" onToggle={(e) => setOpen(e.currentTarget.open)}><summary>History</summary>
      <ol className="history">
        {steps?.map((s, i) => {
          const keys = Object.keys(s.now).filter((k) => LABELS[k]);
          return <li key={i}><small>{new Date(s.at).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" })}{s.by && `, ${s.by}`}</small>
            {("lat" in s.now || "lng" in s.now) && <p>Position was {formatPosition(Number(s.was.lat ?? t.lat), Number(s.was.lng ?? t.lng), coords)}</p>}
            {keys.map((k) => <p key={k}>{LABELS[k]}: {text(s.was, k)} to {text(s.now, k)}</p>)}</li>;
        })}
        {steps && !steps.length && <li>Nothing has been changed since it was added.</li>}
      </ol>
      <Problem text={problem} />
    </details>
  );
}

/** Photos and documents of a target or a survey. */
export function Files({ on, canEdit, library, addPhoto, addDocument }: { on: { name: string; photoIds: number[]; documents: MarkDocument[] }; canEdit: boolean; library: Library; addPhoto: (f: File) => Promise<unknown>; addDocument: (f: File) => Promise<unknown> }) {
  const [photo, setPhoto] = useState<number | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const viewer = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (photo !== null) viewer.current?.showModal(); }, [photo]);
  const attempt = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    setProblem(null);
    try {
      await fn();
    } catch (e) {
      setProblem((e as Error).message);
    }
    setBusy(null);
  };
  const add = (files: File[]) => files.length && attempt("Adding…", async () => {
    for (const f of files) {
      if (f.size > 25 << 20) throw new Error(`${f.name} is over 25 MB, the most a photo or document can be.`);
      await (/^image\/(jpeg|png|webp|heic|heif)$/.test(f.type) ? addPhoto(f) : addDocument(f));
    }
  });
  if (!canEdit && !on.photoIds.length && !on.documents.length) return null;
  return (
    <section className="documents" aria-label="Photos and documents">
      {on.photoIds.length > 0 && <div className="photos">{on.photoIds.map((id, i) => <button type="button" key={id} aria-label={`Open photo ${i + 1} of ${on.photoIds.length}`} onClick={() => setPhoto(id)}><img src={`/api/photos/${id}?size=thumb`} alt="" loading="lazy" /></button>)}</div>}
      {on.documents.length > 0 && <ul>{on.documents.map((d) => (
        <li key={d.id}><div className="row"><button type="button" className="open" onClick={() => attempt("Opening…", () => api.openDocument(d))}><Icon name="file" /><span>{d.name}<small>{fileSize(d.size)}</small></span></button>
          {canEdit && <button type="button" className="icon-btn" aria-label={`Remove ${d.name}`} onClick={() => setAsking(asking === `d${d.id}` ? null : `d${d.id}`)}><Icon name="trash" /></button>}</div>
          {asking === `d${d.id}` && <div className="row"><button type="button" className="btn" onClick={() => setAsking(null)}>Keep it</button><button type="button" className="btn danger" disabled={!!busy} onClick={() => attempt("Removing…", () => library.deleteFile("documents", d.id))}>Delete for good</button></div>}</li>
      ))}</ul>}
      {canEdit && <label className={busy ? "btn busy" : "btn"}><Icon name="plus" />{busy ?? "Photos or documents"}<input type="file" multiple disabled={!!busy} onChange={(e) => { void add([...e.target.files!]); e.target.value = ""; }} /></label>}
      <Problem text={problem} />
      {photo !== null && (
        <dialog ref={viewer} className="viewer" aria-label={`Photo of ${on.name}`} onClose={() => { setPhoto(null); setAsking(null); }} onClick={(e) => e.target === viewer.current && viewer.current!.close()}>
          <img src={`/api/photos/${photo}`} alt={on.name} />
          <div className="viewer-bar">
            {asking === "photo" ? <><button type="button" className="btn" autoFocus onClick={() => setAsking(null)}>Keep it</button><button type="button" className="btn danger" onClick={() => attempt("Removing…", async () => { await library.deleteFile("photos", photo); viewer.current?.close(); })}>Delete photo for good</button></>
              : <><button type="button" className="btn primary" autoFocus onClick={() => viewer.current!.close()}>Close</button>
                {on.photoIds.length > 1 && <button type="button" className="btn" onClick={() => setPhoto(on.photoIds[(on.photoIds.indexOf(photo) + 1) % on.photoIds.length]!)}>Next photo</button>}
                {canEdit && <button type="button" className="btn" onClick={() => setAsking("photo")}>Remove photo</button>}</>}
          </div>
        </dialog>
      )}
    </section>
  );
}
