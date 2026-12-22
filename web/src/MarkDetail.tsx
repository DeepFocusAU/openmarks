import { useEffect, useRef, useState } from "react";
import { formatPosition, type CoordFormat } from "../../shared/coords.ts";
import type { Collection, DepthSample, ChartLayer, Mark } from "../../shared/types.ts";
import { api } from "./api.ts";
import { depthText } from "./settings.ts";
import { typeLabel } from "./symbols.ts";
import { FormatToggle, Icon, Problem, Symbol } from "./ui.tsx";

interface Props {
  mark: Mark;
  collections: Collection[];
  sources: ChartLayer[];
  coords: CoordFormat;
  onCoords: (f: CoordFormat) => void;
  onBack: () => void;
  onEdit: () => void;
  onExport: () => void;
  onChanged: () => Promise<void>;
  onDeleted: () => void;
}
const day = (iso: string) => new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });

export function MarkDetail({ mark, collections, sources, coords, onCoords, onBack, onEdit, onExport, onChanged, onDeleted }: Props) {
  const [depth, setDepth] = useState<DepthSample | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [photo, setPhoto] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const viewer = useRef<HTMLDialogElement>(null);
  const position = formatPosition(mark.lat, mark.lng, coords);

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
  const upload = (files: FileList | null) =>
    files?.length && attempt("Adding photos…", async () => {
      try {
        for (const f of files) await api.addPhoto(mark.id, f);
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
        <button type="button" className="icon-btn" aria-label="Edit mark" onClick={onEdit}><Icon name="edit" /></button>
      </header>
      <div className="scroll detail">
        <p className="kind"><Symbol type={mark.type} confirmed={mark.confirmed} />{typeLabel(mark.type)}<span className={mark.confirmed ? "tag yes" : "tag"}>{mark.confirmed ? "Confirmed" : "Not confirmed"}</span></p>
        <div className="position-row">
          <button type="button" className="position mono" aria-label={`Copy position ${position}`} onClick={() => navigator.clipboard?.writeText(position).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>
            {position}<small>{copied ? "Copied" : "Copy"}</small>
          </button>
          <FormatToggle coords={coords} onChange={onCoords} />
        </div>
        {sources.length > 0 && <p className="depth-line"><strong>{depth ? depthText(depth.elevation) : "…"}</strong>{source && <small>{source.name}</small>}</p>}
        {mark.photoIds.length > 0 && (
          <div className="photos">
            {mark.photoIds.map((id, i) => <button type="button" key={id} aria-label={`Open photo ${i + 1} of ${mark.photoIds.length}`} onClick={() => setPhoto(id)}><img src={`/api/photos/${id}?size=thumb`} alt="" loading="lazy" /></button>)}
          </div>
        )}
        {mark.description && <p className="description">{mark.description}</p>}
        <dl>
          <dt>Origin</dt><dd>{mark.origin || "Not recorded"}</dd>
          <dt>Collections</dt><dd>{collections.filter((c) => mark.collectionIds.includes(c.id)).map((c) => c.name).join(", ")}</dd>
          <dt>Created</dt><dd>{day(mark.createdAt)}</dd>
          <dt>Modified</dt><dd>{day(mark.updatedAt)}</dd>
        </dl>
        <Problem text={problem} />
      </div>
      <footer className="view-foot row">
        {asking ? (
          <>
            <p className="ask">Delete this mark{mark.photoIds.length ? " and its photos" : ""}? This can't be undone.</p>
            <button type="button" className="btn" onClick={() => setAsking(false)}>Keep it</button>
            <button type="button" className="btn danger" disabled={!!busy} onClick={() => attempt("Deleting…", async () => { await api.deleteMark(mark.id); onDeleted(); })}>Delete mark</button>
          </>
        ) : (
          <>
            <label className={busy ? "btn busy" : "btn"}><Icon name="plus" />{busy ?? "Photos"}<input type="file" accept="image/*" multiple disabled={!!busy} onChange={(e) => { void upload(e.target.files); e.target.value = ""; }} /></label>
            <button type="button" className="btn" onClick={onExport}><Icon name="download" />Export</button>
            <button type="button" className="icon-btn" aria-label="Delete mark" onClick={() => setAsking(true)}><Icon name="trash" /></button>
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
                <button type="button" className="btn" onClick={() => setRemoving(true)}>Remove photo</button>
              </>
            )}
          </div>
        </dialog>
      )}
    </section>
  );
}
