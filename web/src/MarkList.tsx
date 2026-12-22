import { useMemo, useState } from "react";
import { MARK_TYPES, type Collection, type Mark, type MarkType } from "../../shared/types.ts";
import { api, type BulkChange } from "./api.ts";
import { typeLabel } from "./symbols.ts";
import { Icon, Problem, Symbol } from "./ui.tsx";

export interface Filter {
  text: string;
  /** Only my own marks, or only the ones other people shared with me. */
  from: "mine" | "shared" | null;
  collection: number | null;
  type: MarkType | null;
  confirmed: boolean | null;
}
export const NO_FILTER: Filter = { text: "", from: null, collection: null, type: null, confirmed: null };

export function applyFilter(marks: Mark[], f: Filter): Mark[] {
  const words = f.text.toLowerCase().split(/\s+/).filter(Boolean);
  return marks.filter((m) => {
    if (f.from !== null && (f.from === "shared") !== !!m.owner) return false;
    if (f.collection !== null && !m.collectionIds.includes(f.collection)) return false;
    if (f.type !== null && m.type !== f.type) return false;
    if (f.confirmed !== null && m.confirmed !== f.confirmed) return false;
    const text = `${m.name} ${m.description} ${m.origin}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

interface Props {
  marks: Mark[];
  shown: Mark[];
  collections: Collection[];
  filter: Filter;
  onFilter: (f: Filter) => void;
  onOpen: (m: Mark) => void;
  onAdd: () => void;
  onImport: () => void;
  onExport: (marks: Mark[]) => void;
  onChanged: () => Promise<void>;
}

export function MarkList({ marks, shown, collections, filter, onFilter, onOpen, onAdd, onImport, onExport, onChanged }: Props) {
  const [picked, setPicked] = useState<Set<number> | null>(null);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const chosen = useMemo(() => shown.filter((m) => picked?.has(m.id)), [shown, picked]);
  // Marks that other people shared can be picked for export, but not changed.
  const locked = !chosen.length || chosen.some((m) => m.owner);
  const mine = collections.filter((c) => !c.owner), theirs = collections.filter((c) => c.owner);
  const named = (list: Collection[]) => list.map((c) => <option key={c.id} value={c.id}>{c.name}</option>);
  const kind = (m: Mark) => `${typeLabel(m.type)}${m.confirmed ? "" : ", not confirmed"}${m.owner ? `, from ${m.owner}` : ""}`;
  const patch = (p: Partial<Filter>) => onFilter({ ...filter, ...p });
  const toggle = (id: number) => setPicked((old) => {
    const next = new Set(old);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  async function change(c: Omit<BulkChange, "ids">) {
    setProblem(null);
    try {
      await api.bulk({ ids: chosen.map((m) => m.id), ...c });
      if (c.delete) setPicked(new Set());
      setAsking(false);
      await onChanged();
    } catch (e) {
      setProblem((e as Error).message);
    }
  }

  return (
    <section className="view" aria-label="Marks">
      <div className="filters">
        <label className="search"><Icon name="search" /><input type="search" placeholder="Search marks" aria-label="Search marks" value={filter.text} onChange={(e) => patch({ text: e.target.value })} /></label>
        <div className="selects">
          <select aria-label="Collection" value={filter.collection ?? filter.from ?? ""} onChange={(e) => { const v = e.target.value; patch(v === "mine" || v === "shared" ? { from: v, collection: null } : { from: null, collection: v ? Number(v) : null }); }}>
            <option value="">All collections</option>
            {marks.some((m) => m.owner) && <><option value="mine">My marks</option><option value="shared">Shared with me</option></>}
            {theirs.length ? <><optgroup label="Mine">{named(mine)}</optgroup><optgroup label="Shared with me">{named(theirs)}</optgroup></> : named(mine)}
          </select>
          <select aria-label="Type" value={filter.type ?? ""} onChange={(e) => patch({ type: (e.target.value || null) as MarkType | null })}>
            <option value="">All types</option>{MARK_TYPES.map((t) => <option key={t} value={t}>{typeLabel(t)}</option>)}
          </select>
          <select aria-label="Confirmed" value={filter.confirmed === null ? "" : String(filter.confirmed)} onChange={(e) => patch({ confirmed: e.target.value ? e.target.value === "true" : null })}>
            <option value="">Any status</option><option value="true">Confirmed</option><option value="false">Not confirmed</option>
          </select>
        </div>
        <p className="count">
          <span>{shown.length === marks.length ? `${marks.length} marks` : `${shown.length} of ${marks.length} marks`}</span>
          {marks.length > 0 && <button type="button" className="link" onClick={() => { setPicked(picked ? null : new Set()); setAsking(false); }}>{picked ? "Done" : "Select"}</button>}
          {picked && <button type="button" className="link" onClick={() => setPicked(new Set(chosen.length === shown.length ? [] : shown.map((m) => m.id)))}>{chosen.length === shown.length && shown.length ? "Clear" : "Select all"}</button>}
        </p>
      </div>
      <ul className="scroll list">
        {shown.map((m) => (
          <li key={m.id}>
            {picked ? (
              <label className="item"><input type="checkbox" checked={picked.has(m.id)} onChange={() => toggle(m.id)} /><Symbol type={m.type} confirmed={m.confirmed} /><span className="name">{m.name}<small>{kind(m)}</small></span></label>
            ) : (
              <button type="button" className="item" onClick={() => onOpen(m)}><Symbol type={m.type} confirmed={m.confirmed} /><span className="name">{m.name}<small>{kind(m)}</small></span></button>
            )}
          </li>
        ))}
        {!shown.length && (
          <li className="empty">
            {marks.length ? <>No marks match. <button type="button" className="link" onClick={() => onFilter(NO_FILTER)}>Clear the filters</button></>
              : <>No marks yet. Add one on the map, or import a GPX, KML or KMZ file.</>}
          </li>
        )}
      </ul>
      <footer className={picked ? "view-foot bulk" : "view-foot row"}>
        {!picked && <><button type="button" className="btn primary" onClick={onAdd}><Icon name="plus" />Add mark</button><button type="button" className="btn" onClick={onImport}><Icon name="upload" />Import</button></>}
        {picked && !asking && (
          <>
            <p className="count"><strong>{chosen.length} selected</strong>{chosen.some((m) => m.owner) && <span>Shared marks can only be exported</span>}</p>
            <div className="selects">
              <select aria-label="Add to collection" value="" disabled={locked} onChange={(e) => change({ addCollection: Number(e.target.value) })}>
                <option value="">Add to…</option>{named(mine.filter((c) => !c.isDefault))}
              </select>
              <select aria-label="Set type" value="" disabled={locked} onChange={(e) => change({ type: e.target.value as MarkType })}>
                <option value="">Set type…</option>{MARK_TYPES.map((t) => <option key={t} value={t}>{typeLabel(t)}</option>)}
              </select>
              <select aria-label="Set confirmed" value="" disabled={locked} onChange={(e) => change({ confirmed: e.target.value === "true" })}>
                <option value="">Set status…</option><option value="true">Confirmed</option><option value="false">Not confirmed</option>
              </select>
            </div>
            <div className="row">
              <button type="button" className="btn" disabled={!chosen.length} onClick={() => onExport(chosen)}><Icon name="download" />Export</button>
              {mine.some((c) => c.id === filter.collection && !c.isDefault) && <button type="button" className="btn" disabled={locked} onClick={() => change({ removeCollection: filter.collection! })}>Take out of collection</button>}
              <button type="button" className="icon-btn" aria-label="Delete selected marks" disabled={locked} onClick={() => setAsking(true)}><Icon name="trash" /></button>
            </div>
          </>
        )}
        {picked && asking && (
          <>
            <p className="ask">Delete {chosen.length} {chosen.length === 1 ? "mark" : "marks"} and their photos? This can't be undone.</p>
            <div className="row"><button type="button" className="btn" onClick={() => setAsking(false)}>Keep them</button><button type="button" className="btn danger" onClick={() => change({ delete: true })}>Delete {chosen.length} {chosen.length === 1 ? "mark" : "marks"}</button></div>
          </>
        )}
        <Problem text={problem} />
      </footer>
    </section>
  );
}
