import { useEffect, useState, type FormEvent } from "react";
import { formatPosition, parsePosition, type CoordFormat } from "../../shared/coords.ts";
import type { LngLat } from "../../shared/geo.ts";
import { MARK_TYPES, type Collection, type Detail, type Mark, type MarkInput, type MarkType } from "../../shared/types.ts";
import { api } from "./api.ts";
import { typeLabel } from "./symbols.ts";
import { Icon, Problem, Symbol } from "./ui.tsx";

interface Props {
  mark: Mark | null;
  collections: Collection[];
  startIn: number[];
  origins: string[];
  coords: CoordFormat;
  position: LngLat;
  onPosition: (p: LngLat) => void;
  onSaved: (m: Mark) => void;
  onNewCollection: (name: string) => Promise<number>;
  onCancel: () => void;
}

export function MarkForm({ mark, collections, startIn, origins, coords, position, onPosition, onSaved, onNewCollection, onCancel }: Props) {
  const [m, setM] = useState<Omit<MarkInput, "lat" | "lng">>(() =>
    mark ? { ...mark } : { name: "", type: "dive site", description: "", origin: "", confirmed: false, collectionIds: startIn });
  const [text, setText] = useState(() => formatPosition(position[1], position[0], coords));
  const [depth, setDepth] = useState(mark?.depth == null ? "" : String(mark.depth));
  const [links, setLinks] = useState((mark?.links ?? []).join("\n"));
  const [extra, setExtra] = useState<Detail[]>(mark?.extra ?? []);
  const [newName, setNewName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const typed = parsePosition(text);

  // Tapping the map moves the mark, so show that position unless it's the one just typed.
  useEffect(() => {
    if (!typed || Math.abs(typed.lat - position[1]) > 1e-9 || Math.abs(typed.lng - position[0]) > 1e-9) setText(formatPosition(position[1], position[0], coords));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [position, coords]);

  const patch = (p: Partial<typeof m>) => setM((old) => ({ ...old, ...p }));
  const typePosition = (value: string) => {
    setText(value);
    const p = parsePosition(value);
    if (p) onPosition([p.lng, p.lat]);
  };
  async function addCollection() {
    const name = newName.trim();
    if (!name) return;
    try {
      const id = await onNewCollection(name);
      patch({ collectionIds: [...m.collectionIds, id] });
      setNewName("");
    } catch (e) {
      setProblem((e as Error).message);
    }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!typed) return setProblem("That position can't be read. Try 33° 51.234' S, 151° 17.400' E or -33.8539, 151.29, or UTM such as 56H 334873 6252266.");
    const metres = depth.trim() ? Number(depth.trim().replace(/\s*m$/i, "").replace(",", ".")) : null;
    if (metres !== null && !Number.isFinite(metres)) return setProblem("Enter the depth as a number of metres, such as 24.5.");
    const web = links.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => (/^[a-z][a-z0-9+.-]*:/i.test(l) ? l : `https://${l}`));
    const wrong = web.find((l) => !/^https?:\/\/[^\s/]+\.?[^\s]*$/i.test(l));
    if (wrong) return setProblem(`"${wrong}" isn't a web address. Put one address on each line.`);
    const details = extra.map((d) => ({ name: d.name.trim(), value: d.value.trim() })).filter((d) => d.name || d.value);
    if (details.some((d) => !d.name)) return setProblem("Give each extra detail a name.");
    setBusy(true);
    setProblem(null);
    try {
      onSaved(await api.saveMark({ ...m, depth: metres, links: web, extra: details, lat: position[1], lng: position[0] }, mark?.id));
    } catch (err) {
      setProblem((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form className="view" onSubmit={save}>
      <header className="view-head">
        <button type="button" className="icon-btn" aria-label="Cancel" onClick={onCancel}><Icon name="back" /></button>
        <h2>{mark ? "Edit mark" : "New mark"}</h2>
      </header>
      <div className="scroll form">
        <label className="field"><span>Name</span>
          <input value={m.name} onChange={(e) => patch({ name: e.target.value })} required maxLength={200} autoFocus={matchMedia("(pointer: fine)").matches} />
        </label>
        <label className="field"><span>Position</span>
          <input className="mono" value={text} onChange={(e) => typePosition(e.target.value)} aria-invalid={!typed} aria-describedby="position-hint" autoComplete="off" />
          <small id="position-hint">Tap the map to move it, or type or paste a position. UTM works too.</small>
        </label>
        <fieldset className="field"><legend>Type</legend>
          <div className="types">
            {MARK_TYPES.map((t: MarkType) => (
              <label key={t}><input type="radio" name="type" checked={m.type === t} onChange={() => patch({ type: t })} /><Symbol type={t} confirmed />{typeLabel(t)}</label>
            ))}
          </div>
        </fieldset>
        <label className="toggle"><input type="checkbox" role="switch" checked={m.confirmed} onChange={(e) => patch({ confirmed: e.target.checked })} />
          <span>Confirmed<small>Turn on once the position has been checked.</small></span></label>
        <label className="field"><span>Origin</span>
          <input value={m.origin} onChange={(e) => patch({ origin: e.target.value })} list="origins" maxLength={500} placeholder="Own GPS, a friend, a book" />
          <datalist id="origins">{origins.map((o) => <option key={o} value={o} />)}</datalist>
        </label>
        <label className="field"><span>Description</span>
          <textarea rows={5} value={m.description} onChange={(e) => patch({ description: e.target.value })} maxLength={10000} />
        </label>
        <label className="field"><span>Depth in metres</span>
          <input value={depth} onChange={(e) => setDepth(e.target.value)} inputMode="decimal" autoComplete="off" placeholder="As recorded, such as 24.5" />
        </label>
        <details className="more" open={!!(m.notes || links || extra.length) || undefined}><summary>Notes, web links and more</summary>
          <div className="form">
            <label className="field"><span>Notes</span><textarea rows={3} value={m.notes ?? ""} onChange={(e) => patch({ notes: e.target.value })} maxLength={10000} /></label>
            <label className="field"><span>Web links</span><textarea rows={2} value={links} onChange={(e) => setLinks(e.target.value)} inputMode="url" autoCapitalize="none" spellCheck={false} placeholder="One address on each line" /></label>
            <fieldset className="field"><legend>Extra details</legend>
              {extra.map((d, i) => {
                const edit = (p: Partial<Detail>) => setExtra(extra.map((o, k) => (k === i ? { ...o, ...p } : o)));
                return (
                  <div className="extra-row" key={i}>
                    <input aria-label={`Name of detail ${i + 1}`} placeholder="Bottom" value={d.name} onChange={(e) => edit({ name: e.target.value })} maxLength={100} />
                    <input aria-label={`Value of detail ${i + 1}`} placeholder="Sand" value={d.value} onChange={(e) => edit({ value: e.target.value })} maxLength={2000} />
                    <button type="button" className="icon-btn" aria-label={`Remove detail ${i + 1}`} onClick={() => setExtra(extra.filter((_, k) => k !== i))}><Icon name="close" /></button>
                  </div>
                );
              })}
              <div><button type="button" className="btn" onClick={() => setExtra([...extra, { name: "", value: "" }])}><Icon name="plus" />Add a detail</button></div>
            </fieldset>
          </div>
        </details>
        <fieldset className="field"><legend>Collections</legend>
          <div className="checks">
            {collections.filter((c) => !c.isDefault).map((c) => (
              <label key={c.id}><input type="checkbox" checked={m.collectionIds.includes(c.id)}
                onChange={(e) => patch({ collectionIds: e.target.checked ? [...m.collectionIds.filter((i) => !collections.some((d) => d.isDefault && d.id === i)), c.id] : m.collectionIds.filter((i) => i !== c.id) })} />{c.name}</label>
            ))}
          </div>
          <div className="inline">
            <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New collection" aria-label="New collection name" maxLength={100}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addCollection(); } }} />
            <button type="button" className="btn" onClick={addCollection} disabled={!newName.trim()}>Add</button>
          </div>
          <small>With none chosen, the mark goes into Unsorted.</small>
        </fieldset>
      </div>
      <footer className="view-foot">
        <Problem text={problem} />
        <button className="btn primary" disabled={busy}>{busy ? "Saving…" : "Save mark"}</button>
      </footer>
    </form>
  );
}
