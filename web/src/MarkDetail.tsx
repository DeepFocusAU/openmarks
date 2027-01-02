import { Fragment, useEffect, useRef, useState } from "react";
import { formatPosition, type CoordFormat } from "../../shared/coords.ts";
import { bearing, distance, formatBearing, formatDistance, type DistanceUnit, type LngLat } from "../../shared/geo.ts";
import { utmText } from "../../shared/utm.ts";
import type { Collection, DepthSample, ChartLayer, Mark } from "../../shared/types.ts";
import { api } from "./api.ts";
import { depthText } from "./settings.ts";
import { typeLabel } from "./symbols.ts";
import { EyeButton } from "./Visibility.tsx";
import { FormatToggle, Icon, MarkSymbol, Problem } from "./ui.tsx";

interface Props {
  mark: Mark;
  collections: Collection[];
  sources: ChartLayer[];
  coords: CoordFormat;
  onCoords: (f: CoordFormat) => void;
  unit: DistanceUnit;
  /** Where the person is, if that's known. */
  me: LngLat | null;
  /** Whether they're being guided to this mark. Null if this browser can't say where they are. */
  navigating: boolean | null;
  onNavigate: () => void;
  onBack: () => void;
  onEdit: () => void;
  onExport: () => void;
  onShare: () => void;
  onCopied: (id: number) => Promise<void>;
  /** Who else can see it, when it's mine. */
  sharedWith: string[];
  onChanged: () => Promise<void>;
  onDeleted: () => void;
}
const day = (iso: string) => new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });

export const fileSize = (n: number) => (n < 1 << 20 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / (1 << 20)).toFixed(1)} MB`);

export function MarkDetail({ mark, collections, sources, coords, onCoords, unit, me, navigating, onNavigate, onBack, onEdit, onExport, onShare, onCopied, sharedWith, onChanged, onDeleted }: Props) {
  const [depth, setDepth] = useState<DepthSample | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [photo, setPhoto] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [dropping, setDropping] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const viewer = useRef<HTMLDialogElement>(null);
  const position = formatPosition(mark.lat, mark.lng, coords), utm = utmText(mark.lat, mark.lng);

  useEffect(() => {
    const abort = new AbortController();
    setDepth(null);
    if (sources.length) api.depth([[mark.lng, mark.lat]], abort.signal).then(([d]) => setDepth(d!), () => {});
    return () => abort.abort();
  }, [mark.lat, mark.lng, sources]);
  useEffect(() => {
    if (photo !== null) viewer.current?.showModal();
  }, [photo]);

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
  // These take a copy of the chosen files, because resetting the box empties its own list partway through.
  const upload = (files: File[]) =>
    files.length && attempt("Adding photos…", async () => {
      try {
        for (const f of files) await api.addPhoto(mark.id, f);
      } finally {
        await onChanged();
      }
    });
  const attach = (files: File[]) =>
    files.length && attempt("Attaching…", async () => {
      try {
        for (const f of files) {
          if (f.size > 25 << 20) throw new Error(`${f.name} is over 25 MB, the most a document can be.`);
          await api.addDocument(mark.id, f);
        }
      } finally {
        await onChanged();
      }
    });
  const source = sources.find((s) => s.id === depth?.source);

  return (
    <section className="view" aria-label={mark.name}>
      <header className="view-head">
        <button type="button" className="icon-btn" aria-label="Back to the list" onClick={onBack}><Icon name="back" /></button>
        <h2>{mark.name}</h2>
        <button type="button" className="icon-btn" aria-label={mark.owner ? "Link to this mark" : "Share mark"} onClick={onShare}><Icon name="share" /></button>
        {!mark.owner && <button type="button" className="icon-btn" aria-label="Edit mark" onClick={onEdit}><Icon name="edit" /></button>}
      </header>
      <div className="scroll detail">
        <p className="kind"><MarkSymbol mark={mark} />{typeLabel(mark.type)}<span className={mark.confirmed ? "tag yes" : "tag"}>{mark.confirmed ? "Confirmed" : "Not confirmed"}</span><EyeButton marks={[mark]} name={mark.name} /></p>
        {navigating !== null && (
          <button type="button" className={navigating ? "btn navigate" : "btn primary navigate"} onClick={onNavigate}>
            <Icon name={navigating ? "close" : "locate"} />{navigating ? "Stop navigating" : "Navigate here"}{!navigating && me && <small>{formatDistance(distance(me, [mark.lng, mark.lat]), unit)}, {formatBearing(bearing(me, [mark.lng, mark.lat]))}</small>}
          </button>
        )}
        <div className="position-row">
          <button type="button" className="position mono" aria-label={`Copy position ${position}`} onClick={() => navigator.clipboard?.writeText(position).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>
            {position}<small>{copied ? "Copied" : "Copy"}</small>
          </button>
          <FormatToggle coords={coords} onChange={onCoords} />
        </div>
        {utm && <p className="mono hint">UTM {utm}</p>}
        {mark.depth !== null && <p className="depth-line"><strong>{mark.depth} m</strong><small>Recorded depth</small></p>}
        {sources.length > 0 && <p className="depth-line"><strong>{depth ? depthText(depth.elevation) : "…"}</strong>{source && <small>{source.name}</small>}</p>}
        {mark.photoIds.length > 0 && (
          <div className="photos">
            {mark.photoIds.map((id, i) => <button type="button" key={id} aria-label={`Open photo ${i + 1} of ${mark.photoIds.length}`} onClick={() => setPhoto(id)}><img src={`/api/photos/${id}?size=thumb`} alt="" loading="lazy" /></button>)}
          </div>
        )}
        {(!mark.owner || mark.documents.length > 0) && <section className="documents" aria-label="Documents">
          {mark.documents.length > 0 && (
            <ul>
              {mark.documents.map((d) => (
                <li key={d.id}>
                  <div className="row">
                    <button type="button" className="open" onClick={() => api.openDocument(d).catch((e: Error) => setProblem(e.message))}><Icon name="file" /><span>{d.name}<small>{fileSize(d.size)}</small></span></button>
                    {!mark.owner && <button type="button" className="icon-btn" aria-label={`Remove ${d.name}`} onClick={() => setDropping(dropping === d.id ? null : d.id)}><Icon name="trash" /></button>}
                  </div>
                  {dropping === d.id && <div className="row"><button type="button" className="btn" onClick={() => setDropping(null)}>Keep it</button><button type="button" className="btn danger" disabled={!!busy} onClick={() => attempt("Removing…", async () => { await api.deleteDocument(d.id); setDropping(null); await onChanged(); })}>Delete for good</button></div>}
                </li>
              ))}
            </ul>
          )}
          {!mark.owner && <label className={busy ? "btn busy" : "btn"}><Icon name="plus" />{busy ?? "Attach document"}<input type="file" multiple disabled={!!busy} accept=".pdf,.txt,.md,.log,.csv,.rtf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.odp,.jpg,.jpeg,.png,.webp,.gif,.heic,.tif,.tiff,.gpx,.kml,.kmz,.zip" onChange={(e) => { void attach([...e.target.files!]); e.target.value = ""; }} /></label>}
        </section>}
        {mark.description && <p className="description">{mark.description}</p>}
        {mark.notes && <section aria-label="Notes"><h3>Notes</h3><p className="description">{mark.notes}</p></section>}
        {mark.links.length > 0 && <section className="links" aria-label="Web links"><h3>Web links</h3>{mark.links.map((l) => <a key={l} href={l} target="_blank" rel="noopener noreferrer">{l}</a>)}</section>}
        <dl>
          {mark.extra.map((d, i) => <Fragment key={i}><dt>{d.name}</dt><dd>{d.value}</dd></Fragment>)}
          <dt>Origin</dt><dd>{mark.origin || "Not recorded"}</dd>
          {mark.owner && <><dt>Shared by</dt><dd>{mark.owner}</dd></>}
          {mark.collectionIds.length > 0 && <><dt>Collections</dt><dd>{collections.filter((c) => mark.collectionIds.includes(c.id)).map((c) => c.name).join(", ")}</dd></>}
          {sharedWith.length > 0 && <><dt>Shared with</dt><dd>{sharedWith.join(", ")}</dd></>}
          <dt>Created</dt><dd>{day(mark.createdAt)}</dd>
          <dt>Modified</dt><dd>{day(mark.updatedAt)}</dd>
        </dl>
        <Problem text={problem} />
      </div>
      <footer className="view-foot row">
        {asking ? (
          <>
            <p className="ask">Delete this mark{mark.photoIds.length && mark.documents.length ? ", its photos and documents" : mark.photoIds.length ? " and its photos" : mark.documents.length ? " and its documents" : ""}? This can't be undone.</p>
            <button type="button" className="btn" onClick={() => setAsking(false)}>Keep it</button>
            <button type="button" className="btn danger" disabled={!!busy} onClick={() => attempt("Deleting…", async () => { await api.deleteMark(mark.id); onDeleted(); })}>Delete mark</button>
          </>
        ) : (
          <>
            {!mark.owner && <label className={busy ? "btn busy" : "btn"}><Icon name="plus" />{busy ?? "Photos"}<input type="file" accept="image/*" multiple disabled={!!busy} onChange={(e) => { void upload([...e.target.files!]); e.target.value = ""; }} /></label>}
            <button type="button" className="btn" onClick={onExport}><Icon name="download" />Export</button>
            {!mark.owner && <button type="button" className="icon-btn" aria-label="Make a copy of this mark" title="Make a copy" disabled={!!busy} onClick={() => attempt("Copying…", async () => { const [id] = (await api.copyMarks([mark.id])).ids; await onCopied(id!); })}><Icon name="copy" /></button>}
            {!mark.owner && <button type="button" className="icon-btn" aria-label="Delete mark" onClick={() => setAsking(true)}><Icon name="trash" /></button>}
          </>
        )}
      </footer>
      {photo !== null && (
        <dialog ref={viewer} className="viewer" aria-label={`Photo of ${mark.name}`} onClose={() => { setPhoto(null); setRemoving(false); }} onClick={(e) => e.target === viewer.current && viewer.current!.close()}>
          <img src={`/api/photos/${photo}`} alt={mark.name} />
          <div className="viewer-bar">
            {removing ? (
              <>
                <button type="button" className="btn" autoFocus onClick={() => setRemoving(false)}>Keep it</button>
                <button type="button" className="btn danger" onClick={() => attempt("Removing…", async () => { await api.deletePhoto(photo); viewer.current?.close(); await onChanged(); })}>Delete photo for good</button>
              </>
            ) : (
              <>
                <button type="button" className="btn primary" autoFocus onClick={() => viewer.current!.close()}>Close</button>
                {mark.photoIds.length > 1 && <button type="button" className="btn" onClick={() => setPhoto(mark.photoIds[(mark.photoIds.indexOf(photo) + 1) % mark.photoIds.length]!)}>Next photo</button>}
                {!mark.owner && <button type="button" className="btn" onClick={() => setRemoving(true)}>Remove photo</button>}
              </>
            )}
          </div>
        </dialog>
      )}
    </section>
  );
}
