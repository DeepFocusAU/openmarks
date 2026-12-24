import { useCallback, useContext, useMemo, useRef, useState } from "react";
import { formatPosition, type CoordFormat } from "../../../shared/coords.ts";
import type { DistanceUnit } from "../../../shared/geo.ts";
import { Dialog, Icon, Problem, Toggle } from "../../../web/src/ui.tsx";
import { EyeButton, EyeLinks, HiddenContext } from "../../../web/src/Visibility.tsx";
import { radiusText } from "../../../web/src/Filters.tsx";
import { OUTCOME_NAMES, OUTCOMES, RANKINGS, type Target } from "../../shared/types.ts";
import { CategoryPick, isCleared, mains, RankingSelect, type Place } from "./CategoryPick.tsx";
import { levelName, NO_FILTER, second, third, type Filter } from "./filter.ts";
import type { Change, Library } from "./library.ts";
import { count, Mark1, pathOf } from "./looks.tsx";
import { BY_NAME, downFirst, SORTS, type Key, type Sort } from "./order.ts";
import { day } from "./looks.tsx";
import { VirtualList, type Spot } from "./VirtualList.tsx";

export type Act = "move" | "publish" | "export";
const spot: Spot = { top: null, y: 0 };
const COLUMNS: [Key, string][] = [["name", "Name"], ["category", "Category"], ["depth", "Depth"], ["source", "Source"], ["ranking", "Ranking"], ["result", "Result"], ["survey", "Survey"], ["changed", "Changed"]];
interface Props {
  sort: Sort;
  onSort: (s: Sort) => void;
  /** Rows with columns, where there's room. */
  table: boolean;
  onTable: (on: boolean) => void;
  onTidy: () => void;
  library: Library;
  shown: Target[];
  loading: boolean;
  canEdit: boolean;
  filter: Filter;
  onFilter: (f: Filter) => void;
  onFilters: () => void;
  coords: CoordFormat;
  unit: DistanceUnit;
  picked: Set<number> | null;
  onPicked: (p: Set<number> | null) => void;
  chosen: Target[];
  onOpen: (t: Target) => void;
  onAdd: () => void;
  onImport: () => void;
  onExport: (t: Target[]) => void;
  onPublish: (t: Target[]) => void;
  /** Makes copies, which can be undone. */
  onCopy: (targets: Target[], set: Change["set"], done: string) => Promise<void>;
  /** Changes made together, which can be undone. */
  onChange: (changes: Change[], done: string) => Promise<void>;
}

export function TargetList({ sort, onSort, table, onTable, onTidy, library, shown, loading, canEdit, filter, onFilter, onFilters, coords, unit, picked, onPicked, chosen, onOpen, onAdd, onImport, onExport, onPublish, onCopy, onChange }: Props) {
  const hidden = useContext(HiddenContext), away = useMemo(() => (hidden.ids.size ? shown.filter((t) => hidden.ids.has(t.id)).length : 0), [shown, hidden.ids]);
  const { categories, surveys } = library, total = library.targets.length;
  const [asking, setAsking] = useState(false);
  const [moving, setMoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const patch = (p: Partial<Filter>) => onFilter({ ...filter, ...p });
  const main = typeof filter.category === "number" ? categories.get(filter.category) : undefined;
  // What there is to choose at the second and third level, of the targets in the category.
  const [seconds, thirds] = useMemo(() => {
    const a = new Set<string>(), b = new Set<string>();
    if (main) for (const t of library.targets) if (t.categoryId === main.id) {
      const s = second(t, main);
      a.add(s);
      if (filter.second === null || filter.second === s) b.add(third(t, main));
    }
    for (const [set, key] of [[a, filter.second], [b, filter.third]] as const) if (key !== null) set.add(key);
    const list = (s: Set<string>) => [...s].map((k) => [k, levelName(k, categories)] as const).sort((x, y) => Number(x[0].length === 1) - Number(y[0].length === 1) || (x[0][0] === "r" ? y[0].localeCompare(x[0]) : x[1].localeCompare(y[1])));
    return [list(a), list(b)];
  }, [library.version, main, filter.second, filter.third]);
  const chips: [string, Partial<Filter>][] = [
    ...(filter.several ? [[filter.several.length === 1 ? (filter.several[0] === "none" ? "No category" : categories.get(filter.several[0]!)?.name ?? "Deleted category") : count(filter.several.length, "category", "categories"), { several: null }] as [string, Partial<Filter>]] : []),
    ...(filter.ranking !== null ? [[RANKINGS[filter.ranking], { ranking: null }] as [string, Partial<Filter>]] : []),
    ...(filter.result !== null ? [[filter.result === "cleared" ? "Not a wreck" : OUTCOME_NAMES[filter.result], { result: null }] as [string, Partial<Filter>]] : []),
    ...(filter.survey !== null ? [[filter.survey === "none" ? "Not from a survey" : surveys.get(filter.survey)?.name ?? "Deleted survey", { survey: null }] as [string, Partial<Filter>]] : []),
    ...(filter.source !== null ? [[filter.source || "No source", { source: null }] as [string, Partial<Filter>]] : []),
    ...(filter.file !== null ? [[filter.file ? `From ${filter.file}` : "Not from a file", { file: null }] as [string, Partial<Filter>]] : []),
    ...(filter.near ? [[`Within ${radiusText(filter.near.km, unit)} of ${formatPosition(filter.near.at[1], filter.near.at[0], coords)}`, { near: null }] as [string, Partial<Filter>]] : []),
    ...(filter.area ? [["Inside the drawn area", { area: null }] as [string, Partial<Filter>]] : []),
  ];
  if (sort.by !== "name" || sort.down) chips.push([sort.by === "near" ? "Nearest first" : `By ${SORTS[sort.by].toLowerCase()}`, {}]);
  const toggle = (id: number) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    onPicked(next);
  };
  const latest = useRef({ onOpen, toggle });
  latest.current = { onOpen, toggle };
  const row = useCallback((t: Target) => {
    if (table) {
      const cells = <><span className="name"><Mark1 target={t} categories={categories} /><b>{t.name}</b></span><span>{pathOf(t, categories)}</span><span className="number">{t.depth === null ? "" : `${t.depth} m`}</span><span>{t.source}</span><span>{t.ranking ? RANKINGS[t.ranking] : ""}</span><span>{t.notWreck ? "Not a wreck" : t.outcome && OUTCOME_NAMES[t.outcome]}</span><span>{surveys.get(t.surveyId ?? 0)?.name}</span><span>{day(t.updatedAt)}</span></>;
      return <li key={t.id} className={hidden.ids.has(t.id) ? "target hid" : "target"}>{picked ? <label className="item cells"><input type="checkbox" checked={picked.has(t.id)} onChange={() => latest.current.toggle(t.id)} />{cells}</label> : <button type="button" className="item cells" onClick={() => latest.current.onOpen(t)}>{cells}</button>}</li>;
    }
    const about = <><Mark1 target={t} categories={categories} /><span className="name"><span>{t.name}</span><small>{pathOf(t, categories)}</small></span></>;
    return <li key={t.id} className={hidden.ids.has(t.id) ? "target hid" : "target"}>{picked
      ? <label className="item"><input type="checkbox" checked={picked.has(t.id)} onChange={() => latest.current.toggle(t.id)} />{about}</label>
      : <button type="button" className="item" onClick={() => latest.current.onOpen(t)}>{about}{t.publishedAt && <span className="published" title="In OpenMarks"><Icon name="share" /></span>}</button>}{!picked && <EyeButton marks={[t]} name={t.name} />}</li>;
  }, [picked, categories, library.version, hidden, table]);

  const n = count(chosen.length, "target"), locked = busy || !chosen.length || !canEdit;
  const change = async (set: Change["set"], done: string, copies = false) => {
    setBusy(true);
    setProblem(null);
    try {
      await (copies ? onCopy(chosen, set, done) : onChange(chosen.map((t) => ({ id: t.id, set })), done));
      setAsking(false);
      setMoving(false);
    } catch (e) {
      setProblem((e as Error).message);
    }
    setBusy(false);
  };

  return (
    <section className="view" aria-label="Targets">
      <div className="filters">
        <div className="search-row"><label className="search"><Icon name="search" /><input type="search" placeholder="Search targets" aria-label="Search targets" value={filter.text} onChange={(e) => patch({ text: e.target.value })} /></label>
          <button type="button" className="btn" aria-pressed={chips.length > 0} onClick={onFilters}><Icon name="filter" />Filter</button></div>
        <div className={main && thirds.length > 1 ? "selects" : "selects two"}>
          <select aria-label="Category" value={filter.category ?? ""} onChange={(e) => patch({ several: null, category: e.target.value === "none" ? "none" : Number(e.target.value) || null, second: null, third: null })}>
            <option value="">All categories</option>{mains(categories).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}<option value="none">No category</option>
          </select>
          {main && <select aria-label={main.second === "source" ? "Source" : "Group"} value={filter.second ?? ""} onChange={(e) => patch({ second: e.target.value || null, third: null })}>
            <option value="">{main.second === "source" ? "All sources" : "All groups"}</option>{seconds.map(([k, name]) => <option key={k} value={k}>{name}</option>)}
          </select>}
          {main && thirds.length > 1 && <select aria-label={main.third === "ranking" ? "Ranking" : "Kind"} value={filter.third ?? ""} onChange={(e) => patch({ third: e.target.value || null })}>
            <option value="">{main.third === "ranking" ? "All rankings" : "All kinds"}</option>{thirds.map(([k, name]) => <option key={k} value={k}>{name}</option>)}
          </select>}
        </div>
        {chips.length > 0 && <div className="filter-chips">{chips.map(([text, clear]) => <button type="button" key={text} aria-label={`Clear filter: ${text}`} onClick={() => (Object.keys(clear).length ? patch(clear) : onSort(BY_NAME))}>{text}<Icon name="close" /></button>)}</div>}
        <p className="count">
          <span>{loading ? "Targets" : shown.length === total ? count(total, "target") : `${shown.length.toLocaleString("en-AU")} of ${total.toLocaleString("en-AU")}`}{away > 0 && <small>{away.toLocaleString("en-AU")} hidden</small>}</span>
          {!picked && <EyeLinks marks={shown} name="all listed targets" />}
          {total > 0 && <button type="button" className="link" onClick={() => { onPicked(picked ? null : new Set()); setAsking(false); setProblem(null); }}>{picked ? "Done" : "Select"}</button>}
          {!picked && shown.length > 0 && <button type="button" className="link" onClick={() => onExport(shown)}>Export</button>}
          {total > 0 && <button type="button" className="link table-switch" onClick={() => onTable(!table)}>{table ? "List" : "Table"}</button>}
          {picked && <button type="button" className="link" onClick={() => onPicked(new Set(chosen.length === shown.length ? [] : shown.map((t) => t.id)))}>{chosen.length === shown.length && shown.length ? "Clear" : "Select all"}</button>}
        </p>
      </div>
      <VirtualList items={shown} row={row} rows={table ? 2.75 : 3.625} spot={spot} top={`${JSON.stringify(filter)}${JSON.stringify(sort)}${table}`}
        head={table && <div className={picked ? "cells heads picking" : "cells heads"}>{COLUMNS.map(([k, name]) => { const on = sort.by === k; return <button type="button" key={k} className={on ? (sort.down ? "on down" : "on") : ""} aria-pressed={on} aria-label={`Sort by ${name.toLowerCase()}${on ? `, ${sort.down ? "last" : "first"} first now` : ""}`} onClick={() => onSort({ by: k, down: on ? !sort.down : downFirst(k) })}>{name}</button>; })}</div>} empty={loading ? "Loading the targets…" : total ? <>No targets match. <button type="button" className="link" onClick={() => onFilter(NO_FILTER)}>Clear the filters</button></>
        : canEdit ? "No targets yet. Add one on the map, or import a file, such as GPX, KML or Excel." : "No targets yet."} />
      {(canEdit || picked) && <footer className={picked ? (chosen.length ? "view-foot bulk" : "view-foot bulk none") : "view-foot row"}>
        {!picked && <><button type="button" className="btn primary" onClick={onAdd}><Icon name="plus" />Add target</button><button type="button" className="btn" onClick={onImport}><Icon name="upload" />Import</button><button type="button" className="icon-btn" aria-label="Tidy up" title="Recent changes, duplicates and imports" onClick={onTidy}><Icon name="history" /></button></>}
        {picked && !asking && (
          <>
            <p className="count"><strong>{chosen.length ? `${chosen.length.toLocaleString("en-AU")} selected` : "Tick the targets you want"}</strong></p>
            {canEdit && <div className="selects">
              <select aria-label="Set result" value="" disabled={locked} onChange={(e) => {
                const v = e.target.value;
                void change(v === "cleared" ? { notWreck: true } : { outcome: (v === "none" ? "" : v) as Target["outcome"] }, `Changed the result of ${n}.`);
              }}>
                <option value="">Result…</option>{OUTCOMES.map((o) => <option key={o} value={o || "none"}>{OUTCOME_NAMES[o]}</option>)}<option value="cleared">Not a wreck</option>
              </select>
              <select aria-label="Set ranking" value="" disabled={locked} onChange={(e) => change({ ranking: Number(e.target.value) }, `Ranked ${n} ${RANKINGS[Number(e.target.value)]!.toLowerCase()}.`)}>
                <option value="">Ranking…</option>{[4, 3, 2, 1, 0].map((r) => <option key={r} value={r}>{RANKINGS[r]}</option>)}
              </select>
              <select aria-label="Set survey" value="" disabled={locked} onChange={(e) => change({ surveyId: Number(e.target.value) || null }, `Changed the survey of ${n}.`)}>
                <option value="">Survey…</option><option value="none">None</option>{[...surveys.values()].sort((a, b) => a.name.localeCompare(b.name)).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>}
            <div className="row">
              {canEdit && <button type="button" className="btn primary" disabled={locked} onClick={() => setMoving(true)}>Move to…</button>}
              {canEdit && !PHONE && <button type="button" className="icon-btn" aria-label="Publish selected targets to OpenMarks" title="Publish to OpenMarks" disabled={locked} onClick={() => onPublish(chosen)}><Icon name="upload" /></button>}
              <button type="button" className="icon-btn" aria-label="Hide selected targets on the map" title="Hide on the map" disabled={!chosen.some((t) => !hidden.ids.has(t.id))} onClick={() => hidden.set(chosen, true)}><Icon name="eyeOff" /></button>
              <button type="button" className="icon-btn" aria-label="Show selected targets on the map" title="Show on the map" disabled={!chosen.some((t) => hidden.ids.has(t.id))} onClick={() => hidden.set(chosen, false)}><Icon name="eye" /></button>
              <button type="button" className="icon-btn" aria-label="Export selected targets" title="Export" disabled={!chosen.length} onClick={() => onExport(chosen)}><Icon name="download" /></button>
              {canEdit && <button type="button" className="icon-btn" aria-label="Delete selected targets" disabled={locked} onClick={() => setAsking(true)}><Icon name="trash" /></button>}
            </div>
          </>
        )}
        {picked && asking && (
          <>
            <p className="ask">Delete {n}? You can undo this straight afterwards.</p>
            <div className="row"><button type="button" className="btn" onClick={() => setAsking(false)}>Keep them</button><button type="button" className="btn danger" disabled={busy} onClick={() => change({ deleted: true }, `Deleted ${n}.`)}>Delete {n}</button></div>
          </>
        )}
        {busy && <p role="status" className="hint">Working…</p>}
        <Problem text={problem} />
      </footer>}
      {moving && <MoveDialog targets={chosen} library={library} busy={busy} problem={problem} onClose={() => setMoving(false)} onMove={(set, where, copies) => change(set, `${copies ? "Copied" : "Moved"} ${n} to ${where}.`, copies)} />}
    </section>
  );
}

/** Moves targets to another category. What they brought with them stays on them. */
export function MoveDialog({ targets, library, busy, problem, onMove, onClose }: { targets: Target[]; library: Library; busy: boolean; problem: string | null; onMove: (set: Change["set"], where: string, copies: boolean) => Promise<void>; onClose: () => void }) {
  const { categories } = library, same = <K extends keyof Target>(k: K) => (targets.every((t) => t[k] === targets[0]![k]) ? targets[0]![k] : undefined);
  const [place, setPlace] = useState<Partial<Place>>({ categoryId: same("categoryId"), groupId: same("groupId"), kindId: same("kindId") });
  const [ranking, setRanking] = useState<number | null>(null);
  const [source, setSource] = useState("");
  const [copies, setCopies] = useState(false);
  const main = categories.get(place.categoryId ?? 0), blank = targets.filter((t) => !t.source).length, unranked = targets.filter((t) => !t.ranking).length;
  return (
    <Dialog title={`${copies ? "Copy" : "Move"} ${count(targets.length, "target")}`} onClose={onClose}>
      <form className="form" onSubmit={(e) => {
        e.preventDefault();
        const cleared = main && isCleared(main);
        const chosen = Object.fromEntries(Object.entries(place).filter(([, v]) => v !== undefined));
        void onMove({ ...chosen, ...(ranking !== null && { ranking }), ...(source.trim() && { source: source.trim() }), ...(cleared && { notWreck: true }) }, [main?.name ?? "no category", categories.get(place.groupId ?? 0)?.name, categories.get(place.kindId ?? 0)?.name].filter(Boolean).join(" › "), copies);
      }}>
        <CategoryPick place={place} categories={categories} onChange={setPlace} />
        <Toggle label="Copy them there instead" hint="Leaves these where they are. Photos and documents stay with the originals." checked={copies} onChange={setCopies} />
        <p className="hint">Each keeps its source, ranking, survey and what was first recorded about it.</p>
        {main?.second === "source" && blank > 0 && <label className="field"><span>Source for the {blank === targets.length ? "targets" : `${blank} without one`}</span><input value={source} onChange={(e) => setSource(e.target.value)} disabled={blank !== targets.length} maxLength={500} placeholder={blank === targets.length ? "A place, person or survey" : "Select those alone to set it"} /></label>}
        {main?.third === "ranking" && unranked === targets.length && <label className="field"><span>Ranking</span><RankingSelect value={ranking ?? 0} onChange={setRanking} /></label>}
        <Problem text={problem} />
        <button className="btn primary" disabled={busy || place.categoryId === undefined}>{busy ? (copies ? "Copying…" : "Moving…") : copies ? "Copy" : "Move"}</button>
      </form>
    </Dialog>
  );
}
