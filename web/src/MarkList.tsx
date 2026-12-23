import { memo, useCallback, useContext, useRef, useState } from "react";
import { formatPosition, type CoordFormat } from "../../shared/coords.ts";
import type { DistanceUnit } from "../../shared/geo.ts";
import { MARK_TYPES, type Collection, type Mark, type MarkType } from "../../shared/types.ts";
import { api, type BulkChange } from "./api.ts";
import { radiusText } from "./Filters.tsx";
import { NO_FILTER, oneCollection, type Filter } from "./filter.ts";
import { typeLabel } from "./symbols.ts";
import { EyeButton, EyeLinks, HiddenContext } from "./Visibility.tsx";
import { Icon, MarkSymbol, Problem } from "./ui.tsx";

interface Props {
  /** The marks haven't arrived yet. */
  loading: boolean;
  marks: Mark[];
  shown: Mark[];
  collections: Collection[];
  filter: Filter;
  onFilter: (f: Filter) => void;
  onOpen: (m: Mark) => void;
  onFilters: () => void;
  coords: CoordFormat;
  unit: DistanceUnit;
  /** The marks ticked for changing together. Null when not selecting. */
  picked: Set<number> | null;
  onPicked: (p: Set<number> | null) => void;
  /** The ticked marks that are listed. */
  chosen: Mark[];
  onAdd: () => void;
  onImport: () => void;
  onExport: (marks: Mark[]) => void;
  onChanged: () => Promise<void>;
}

/** What the filter does, how to undo that part, and "inside" when a small screen only offers it in the filter window. */
type Chip = [string, Partial<Filter>, "inside"?];
const kind = (m: Mark) => `${typeLabel(m.type)}${m.confirmed ? "" : ", not confirmed"}${m.owner ? `, from ${m.owner}` : ""}`;

/** Drawn again only when something about it changes, because there can be thousands. */
const Row = memo(function Row({ mark: m, away, ticked, onOpen, onToggle }: { mark: Mark; away: boolean; ticked: boolean | null; onOpen: (m: Mark) => void; onToggle: (id: number) => void }) {
  return (
    <li className={away ? "mark hid" : "mark"}>
      {ticked !== null ? (
        <label className="item"><input type="checkbox" checked={ticked} onChange={() => onToggle(m.id)} /><MarkSymbol mark={m} /><span className="name">{m.name}<small>{kind(m)}</small></span></label>
      ) : (
        <button type="button" className="item" onClick={() => onOpen(m)}><MarkSymbol mark={m} /><span className="name">{m.name}<small>{kind(m)}</small></span></button>
      )}
      {ticked === null && <EyeButton marks={[m]} name={m.name} />}
    </li>
  );
});

export function MarkList({ loading, marks, shown, collections, filter, onFilter, onFilters, coords, unit, picked, onPicked, chosen, onOpen, onAdd, onImport, onExport, onChanged }: Props) {
  const hidden = useContext(HiddenContext), away = shown.filter((m) => hidden.ids.has(m.id)).length;
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Marks that other people shared can be picked for export, but not changed.
  const locked = busy || !chosen.length || chosen.some((m) => m.owner);
  const mine = collections.filter((c) => !c.owner), theirs = collections.filter((c) => c.owner);
  const named = (list: Collection[]) => list.map((c) => <option key={c.id} value={c.id}>{c.name}</option>);
  const patch = (p: Partial<Filter>) => onFilter({ ...filter, ...p });
  const toggle = (id: number) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    onPicked(next);
  };
  // The rows get functions that never change, which call the latest ones.
  const latest = useRef({ onOpen, toggle });
  latest.current = { onOpen, toggle };
  const openRow = useCallback((m: Mark) => latest.current.onOpen(m), []), toggleRow = useCallback((id: number) => latest.current.toggle(id), []);
  const plural = `${chosen.length} ${chosen.length === 1 ? "mark" : "marks"}`;
  async function run(work: () => Promise<unknown>, done: string) {
    setProblem(null);
    setSaid(null);
    setBusy(true);
    try {
      await work();
      setAsking(false);
      await onChanged();
      setSaid(done);
    } catch (e) {
      setProblem((e as Error).message);
    }
    setBusy(false);
  }
  const change = (c: Omit<BulkChange, "ids">, done: string) => run(async () => {
    await api.bulk({ ids: chosen.map((m) => m.id), ...c });
    if (c.delete) onPicked(new Set());
  }, done);
  const nameOf = (id: number) => collections.find((c) => c.id === id)?.name ?? "the collection";
  const only = oneCollection(filter), several = filter.collections && only === null;
  const chips: Chip[] = [
    ...(several ? [[filter.collections!.length ? `${filter.collections!.length} of ${collections.length} collections` : "No collections", { collections: null }] as Chip] : []),
    ...(filter.type ? [[typeLabel(filter.type), { type: null }, "inside"] as Chip] : []),
    ...(filter.confirmed !== null ? [[filter.confirmed ? "Confirmed" : "Not confirmed", { confirmed: null }, "inside"] as Chip] : []),
    ...(filter.near ? [[`Within ${radiusText(filter.near.km, unit)} of ${formatPosition(filter.near.at[1], filter.near.at[0], coords)}`, { near: null }] as Chip] : []),
    ...(filter.area ? [["Inside the drawn area", { area: null }] as Chip] : []),
  ];

  return (
    <section className="view" aria-label="Marks">
      <div className="filters">
        <div className="search-row"><label className="search"><Icon name="search" /><input type="search" placeholder="Search marks" aria-label="Search marks" value={filter.text} onChange={(e) => patch({ text: e.target.value })} /></label>
          <button type="button" className="btn" aria-pressed={chips.length > 0} onClick={onFilters}><Icon name="filter" />Filter</button></div>
        <div className="selects">
          <select aria-label="Collection" value={several ? "several" : only ?? filter.from ?? ""} onChange={(e) => { const v = e.target.value; patch(v === "mine" || v === "shared" ? { from: v, collections: null } : { from: null, collections: v ? [Number(v)] : null }); }}>
            <option value="">All collections</option>{several && <option value="several" disabled>{filter.collections!.length} collections</option>}
            {marks.some((m) => m.owner) && <><option value="mine">My marks</option><option value="shared">Shared with me</option></>}
            {theirs.length ? <><optgroup label="Mine">{named(mine)}</optgroup><optgroup label="Shared with me">{named(theirs)}</optgroup></> : named(mine)}
          </select>
          <select className="roomy" aria-label="Type" value={filter.type ?? ""} onChange={(e) => patch({ type: (e.target.value || null) as MarkType | null })}>
            <option value="">All types</option>{MARK_TYPES.map((t) => <option key={t} value={t}>{typeLabel(t)}</option>)}
          </select>
          <select className="roomy" aria-label="Confirmed" value={filter.confirmed === null ? "" : String(filter.confirmed)} onChange={(e) => patch({ confirmed: e.target.value ? e.target.value === "true" : null })}>
            <option value="">Any status</option><option value="true">Confirmed</option><option value="false">Not confirmed</option>
          </select>
        </div>
        {chips.length > 0 && <div className="filter-chips">{chips.map(([text, clear, where]) => <button type="button" key={text} className={where} aria-label={`Clear filter: ${text}`} onClick={() => patch(clear)}>{text}<Icon name="close" /></button>)}</div>}
        <p className="count">
          <span>{loading ? "Marks" : shown.length === marks.length ? `${marks.length} marks` : `${shown.length} of ${marks.length} marks`}{away > 0 && <small>{away} hidden</small>}</span>
          {!picked && <EyeLinks marks={shown} name="all listed marks" />}
          {marks.length > 0 && <button type="button" className="link" onClick={() => { onPicked(picked ? null : new Set()); setAsking(false); setSaid(null); setProblem(null); }}>{picked ? "Done" : "Select"}</button>}
          {!picked && shown.length > 0 && <button type="button" className="link" aria-label={shown.length < marks.length ? "Export the listed marks" : "Export all marks"} onClick={() => onExport(shown)}>Export</button>}
          {picked && <button type="button" className="link" onClick={() => onPicked(new Set(chosen.length === shown.length ? [] : shown.map((m) => m.id)))}>{chosen.length === shown.length && shown.length ? "Clear" : "Select all"}</button>}
        </p>
      </div>
      <ul className="scroll list">
        {shown.map((m) => <Row key={m.id} mark={m} away={hidden.ids.has(m.id)} ticked={picked && picked.has(m.id)} onOpen={openRow} onToggle={toggleRow} />)}
        {!shown.length && (
          <li className="empty">
            {loading ? "Loading your marks…" : marks.length ? <>{filter.collections?.length === 0 ? "No collection is ticked in the filter." : "No marks match."} <button type="button" className="link" onClick={() => onFilter(NO_FILTER)}>Clear the filters</button></>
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
              <select aria-label="Move to collection" value="" disabled={locked} onChange={(e) => { const c = Number(e.target.value); void change({ moveTo: c }, `Moved ${plural} to ${nameOf(c)}.`); }}>
                <option value="">Move to…</option>{named(mine)}
              </select>
              <select aria-label="Copy to collection" value="" disabled={locked} onChange={(e) => {
                const c = Number(e.target.value) || undefined;
                void run(() => api.copyMarks(chosen.map((m) => m.id), c), `Copied ${plural}${c ? ` to ${nameOf(c)}` : ""}.`);
              }}>
                <option value="">Copy to…</option><option value="same">Same collections</option>{named(mine)}
              </select>
              <select aria-label="Add to collection" value="" disabled={locked} onChange={(e) => { const c = Number(e.target.value); void change({ addCollection: c }, `Added ${plural} to ${nameOf(c)}.`); }}>
                <option value="">Also add to…</option>{named(mine.filter((c) => !c.isDefault))}
              </select>
              <select aria-label="Set type" value="" disabled={locked} onChange={(e) => change({ type: e.target.value as MarkType }, `Changed ${plural}.`)}>
                <option value="">Set type…</option>{MARK_TYPES.map((t) => <option key={t} value={t}>{typeLabel(t)}</option>)}
              </select>
              <select aria-label="Set confirmed" value="" disabled={locked} onChange={(e) => change({ confirmed: e.target.value === "true" }, `Changed ${plural}.`)}>
                <option value="">Set status…</option><option value="true">Confirmed</option><option value="false">Not confirmed</option>
              </select>
            </div>
            <div className="row">
              <button type="button" className="btn" disabled={!chosen.length} onClick={() => onExport(chosen)}><Icon name="download" />Export</button>
              <button type="button" className="icon-btn" aria-label="Hide selected marks on the map" title="Hide on the map" disabled={!chosen.some((m) => !hidden.ids.has(m.id))} onClick={() => hidden.set(chosen, true)}><Icon name="eyeOff" /></button>
              <button type="button" className="icon-btn" aria-label="Show selected marks on the map" title="Show on the map" disabled={!chosen.some((m) => hidden.ids.has(m.id))} onClick={() => hidden.set(chosen, false)}><Icon name="eye" /></button>
              {mine.some((c) => c.id === only && !c.isDefault) && <button type="button" className="btn" disabled={locked} onClick={() => change({ removeCollection: only! }, `Took ${plural} out of ${nameOf(only!)}.`)}>Take out</button>}
              <button type="button" className="icon-btn" aria-label="Delete selected marks" disabled={locked} onClick={() => setAsking(true)}><Icon name="trash" /></button>
            </div>
          </>
        )}
        {picked && asking && (
          <>
            <p className="ask">Delete {plural} and their photos and documents? This can't be undone.</p>
            <div className="row"><button type="button" className="btn" onClick={() => setAsking(false)}>Keep them</button><button type="button" className="btn danger" disabled={busy} onClick={() => change({ delete: true }, `Deleted ${plural}.`)}>Delete {plural}</button></div>
          </>
        )}
        {picked && (busy || said) && <p role="status" className="hint">{busy ? "Working…" : said}</p>}
        <Problem text={problem} />
      </footer>
    </section>
  );
}
