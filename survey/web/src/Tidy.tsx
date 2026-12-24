import { useEffect, useMemo, useState } from "react";
import { distance } from "../../../shared/geo.ts";
import { Dialog, Problem, Segmented, Toggle } from "../../../web/src/ui.tsx";
import { load, store } from "../../../web/src/settings.ts";
import { OUTCOME_NAMES, RANKINGS, type Outcome, type Target } from "../../shared/types.ts";
import type { Change, Library } from "./library.ts";
import { count, Mark1, pathOf } from "./looks.tsx";
import { askJson } from "./net.ts";
import { LABELS, metres, type Step } from "./TargetDetail.tsx";
import { merged, twins } from "./tidy.ts";

type Tab = "changes" | "twins" | "files";
interface Props {
  library: Library; canEdit: boolean;
  onClose: () => void;
  onOpen: (t: Target) => void;
  onShow: (t: Target[]) => void;
  onFile: (file: string) => void;
  onChange: (changes: Change[], done: string) => Promise<void>;
}
/** What has been done to the database lately, and what could be tidied in it. */
export function TidyDialog(p: Props) {
  const [tab, setTab] = useState<Tab>("changes");
  return (
    <Dialog title="Tidy up" onClose={p.onClose}>
      <div className="form">
        <Segmented label="What to look at" value={tab} options={[["changes", "Changes"], ["twins", "Duplicates"], ["files", "Imports"]]} onChange={setTab} />
        {tab === "changes" ? <Changes {...p} /> : tab === "twins" ? <Twins {...p} /> : <Imports {...p} />}
      </div>
    </Dialog>
  );
}

interface Batch extends Step { batch: number; /** The others it was sent with, when there were too many for one. */ also?: number[]; count: number; gone: number; id: number; name: string }
function told(b: Batch, library: Library): string {
  const what = b.count === 1 ? b.name : count(b.count, "target"), { now } = b, keys = Object.keys(now).filter((k) => k !== "names");
  if (b.gone && b.gone < b.count) return `Merged ${count(b.gone, "duplicate")}${b.count - b.gone > 1 ? ` into ${count(b.count - b.gone, "target")}` : ""}`;
  if (now.deleted === true) return `Deleted ${what}`;
  if (now.deleted === false) return `Brought back ${what}`;
  if (keys.some((k) => /^(category|group|kind)Id$/.test(k))) return `Moved ${what} to ${now.names?.categoryId ?? library.categories.get(now.categoryId as number)?.name ?? (now.categoryId === null ? "no category" : "another group")}`;
  if (keys.every((k) => k === "outcome" || k === "notWreck")) return `Set the result of ${what} to ${now.notWreck ? "not a wreck" : OUTCOME_NAMES[(now.outcome ?? "") as Outcome].toLowerCase()}`;
  if (keys.length === 1 && keys[0] === "ranking") return `Ranked ${what} ${RANKINGS[now.ranking as number]?.toLowerCase()}`;
  if (keys.every((k) => k === "lat" || k === "lng")) return `Moved the position of ${what}`;
  const names = [...new Set(keys.map((k) => (k === "lat" || k === "lng" ? "position" : LABELS[k]?.toLowerCase())).filter(Boolean))];
  return `Changed the ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "details"} of ${what}`;
}
/** Large changes are sent a thousand at a time, but they were one thing to whoever made them. */
function together(list: Batch[]): Batch[] {
  const out: Batch[] = [];
  for (const b of list) {
    const last = out.at(-1), full = b.count === 1000 && last && last.by === b.by && JSON.stringify(last.now) === JSON.stringify(b.now) && Date.parse(last.at) - Date.parse(b.at) < 120_000 && b.now.lat === undefined;
    if (full) Object.assign(last, { count: last.count + b.count, gone: last.gone + b.gone, also: [...(last.also ?? []), b.batch], at: b.at });
    else out.push({ ...b });
  }
  return out;
}
function Changes({ library, canEdit, onOpen, onClose }: Props) {
  const [list, setList] = useState<Batch[] | null>(null), [more, setMore] = useState(false), [undone, setUndone] = useState(new Set<number>());
  const [busy, setBusy] = useState<number | null>(null), [problem, setProblem] = useState<string | null>(null);
  const get = (before?: number) => askJson<Batch[]>("GET", `/api/batches${before ? `?before=${before}` : ""}`).then((l) => { setList((old) => [...(before && old ? old : []), ...l]); setMore(l.length === 50); }, (e: Error) => setProblem(e.message));
  useEffect(() => void get(), []);
  const undo = async (b: Batch) => {
    setBusy(b.batch);
    setProblem(null);
    try {
      await library.undo([...(b.also ?? []).toReversed(), b.batch]);
      setUndone((s) => new Set(s).add(b.batch));
      await get();
    } catch (e) {
      setProblem((e as Error).message);
    }
    setBusy(null);
  };
  return (
    <>
      {!list && !problem && <p role="status">Loading…</p>}
      {list?.length === 0 && <p>Nothing has been changed yet.</p>}
      {!!list?.length && <p className="hint">Undoing puts targets back as they were. Anything changed again since then stays.</p>}
      <ol className="tidy">{together(list ?? []).map((b) => {
        const t = b.count === 1 ? library.get(b.id) : undefined;
        return <li key={b.batch}><div><strong>{told(b, library)}</strong><small>{new Date(b.at).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" })}{b.by && `, ${b.by}`}{b.count > 1 && `, such as ${b.name}`}</small></div>
          {t && <button type="button" className="link" onClick={() => { onClose(); onOpen(t); }}>Open</button>}
          {canEdit && (undone.has(b.batch) ? <small>Undone</small> : <button type="button" className="link" disabled={busy !== null} aria-label={`Undo: ${told(b, library)}`} onClick={() => undo(b)}>{busy === b.batch ? "Undoing…" : "Undo"}</button>)}</li>;
      })}</ol>
      {more && <button type="button" className="btn" onClick={() => get(list!.at(-1)!.batch)}>Show older changes</button>}
      <Problem text={problem} />
    </>
  );
}

const APART = "opensurvey.apart", SOME = 50;
function Twins({ library, canEdit, onShow, onClose, onChange }: Props) {
  const [reach, setReach] = useState("25"), [named, setNamed] = useState(false), [keeping, setKeeping] = useState<Record<string, number>>({}), [seen, setSeen] = useState(SOME);
  const [apart, setApart] = useState<string[]>(() => load(APART, { keys: [] as string[] }).keys), [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null);
  const key = (g: Target[]) => g.map((t) => t.id).sort((a, b) => a - b).join(".");
  const all = useMemo(() => twins(library.targets, Number(reach), named), [library.version, reach, named]), groups = useMemo(() => { const no = new Set(apart); return all.filter((g) => !no.has(key(g))); }, [all, apart]);
  const extra = groups.reduce((n, g) => n + g.length - 1, 0);
  const merge = async (these: Target[][]) => {
    setBusy(true);
    setProblem(null);
    try {
      const pairs = these.map((g) => { const keep = g.find((t) => t.id === keeping[key(g)]) ?? g[0]!; return [keep, g.filter((t) => t !== keep)] as const; });
      // Their photos and documents go across first, so that nothing is lost if that fails.
      for (const [keep, others] of pairs) for (const t of others) {
        const get = async (path: string) => { const r = await fetch(path); if (!r.ok) throw new Error(`A photo or document of ${t.name} couldn't be copied, so nothing was merged.`); return r.blob(); };
        for (const id of t.photoIds) await library.addPhoto(keep.id, await get(`/api/photos/${id}`));
        for (const d of t.documents) await library.addDocument(keep.id, new File([await get(`/api/documents/${d.id}`)], d.name));
      }
      const gone = pairs.reduce((n, [, o]) => n + o.length, 0);
      await onChange(pairs.flatMap(([keep, others]) => merged(library.get(keep.id) ?? keep, others)), pairs.length === 1 ? `Merged ${count(gone + 1, "target")} into ${pairs[0]![0].name}.` : `Merged ${count(gone, "duplicate")} into ${count(pairs.length, "target")}.`);
    } catch (e) {
      setProblem((e as Error).message);
    }
    setAsking(false);
    setBusy(false);
  };
  const keep = (g: Target[]) => { const next = [...apart, key(g)].slice(-5000); setApart(next); store(APART, { keys: next }); };
  return (
    <>
      <label className="field"><span>Targets this close together</span><select value={reach} onChange={(e) => { setReach(e.target.value); setSeen(SOME); }}>{[1, 5, 10, 25, 50, 100, 250].map((m) => <option key={m} value={m}>{m} m</option>)}</select></label>
      <Toggle label="Only with a matching name" checked={named} onChange={(v) => { setNamed(v); setSeen(SOME); }} />
      <p role="status">{groups.length ? `${count(groups.length, "group")}, with ${count(extra, "possible duplicate")}.` : "None found."}{apart.length > 0 && all.length > groups.length && <> <button type="button" className="link" onClick={() => { setApart([]); store(APART, { keys: [] }); }}>Show {all.length - groups.length} set aside</button></>}</p>
      {canEdit && groups.length > 0 && <p className="hint">Merging keeps the chosen one, fills in what it lacks, and lists the others in its details. It can be undone.</p>}
      <ul className="twins">{groups.slice(0, seen).map((g) => {
        const k = key(g), kept = g.find((t) => t.id === keeping[k]) ?? g[0]!;
        return <li key={k}><fieldset disabled={busy} aria-label="Which to keep">
          {g.map((t) => <label key={t.id} className="twin">{canEdit && <input type="radio" name={k} checked={t === kept} onChange={() => setKeeping({ ...keeping, [k]: t.id })} />}<Mark1 target={t} categories={library.categories} />
            <span><b>{t.name}</b><small>{[t === kept ? (canEdit ? "Keep" : "") : `${metres(distance([kept.lng, kept.lat], [t.lng, t.lat]))} away`, pathOf(t, library.categories), t.source, t.depth !== null && `${t.depth} m`].filter(Boolean).join(", ")}</small></span></label>)}</fieldset>
          <div className="row">{canEdit && <button type="button" className="btn" disabled={busy} onClick={() => merge([g])}>Merge</button>}<button type="button" className="link" onClick={() => { onClose(); onShow(g); }}>Show on the map</button><button type="button" className="link" onClick={() => keep(g)}>Not the same</button></div></li>;
      })}</ul>
      {groups.length > seen && <button type="button" className="btn" onClick={() => setSeen(seen + 100)}>Show more</button>}
      {canEdit && groups.length > 1 && (asking
        ? <><p className="ask">Merge all {count(groups.length, "group")}, also those not listed yet? {count(extra, "target")} will go into the ones kept. You can undo it here, under Changes.</p><div className="row"><button type="button" className="btn" disabled={busy} onClick={() => setAsking(false)}>Cancel</button><button type="button" className="btn danger" disabled={busy} onClick={() => merge(groups)}>{busy ? "Merging…" : "Merge all"}</button></div></>
        : <button type="button" className="btn" disabled={busy} onClick={() => setAsking(true)}>Merge all {groups.length.toLocaleString("en-AU")}…</button>)}
      <Problem text={problem} />
    </>
  );
}

function Imports({ library, onFile, onClose }: Props) {
  const files = useMemo(() => {
    const all = new Map<string, number>();
    for (const t of library.targets) if (t.first.file) all.set(t.first.file, (all.get(t.first.file) ?? 0) + 1);
    return [...all].sort((a, b) => a[0].localeCompare(b[0]));
  }, [library.version]);
  if (!files.length) return <p>No targets have come from a file yet.</p>;
  return (
    <>
      <p className="hint">Show the targets from one file to look through them, change them together, or take an import back with Select, Select all and Delete.</p>
      <ul className="tidy">{files.map(([f, n]) => <li key={f}><div><strong>{f}</strong><small>{count(n, "target")}</small></div><button type="button" className="link" aria-label={`Show the targets from ${f}`} onClick={() => { onClose(); onFile(f); }}>Show</button></li>)}</ul>
    </>
  );
}
