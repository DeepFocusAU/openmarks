import { useContext, useState, type FormEvent } from "react";
import type { Collection, Mark, Sharing } from "../../shared/types.ts";
import { api } from "./api.ts";
import { collectionSharedWith } from "./Share.tsx";
import { isLight, symbolUrl } from "./symbols.ts";
import { EyeButton, EyeLinks, HiddenContext } from "./Visibility.tsx";
import { Dialog, Icon, Problem } from "./ui.tsx";

interface Props {
  collections: Collection[];
  marks: Mark[];
  onShow: (c: Collection) => void;
  onExport: (c: Collection, marks: Mark[]) => void;
  onShare: (c: Collection) => void;
  sharing: Sharing;
  onChanged: () => Promise<void>;
}
export function Collections({ collections, marks, onShow, onExport, onShare, sharing, onChanged }: Props) {
  const [editing, setEditing] = useState<Collection | "new" | null>(null);
  const hidden = useContext(HiddenContext), count = (list: Mark[]) => list.filter((m) => hidden.ids.has(m.id)).length;
  const row = (c: Collection) => {
    const inside = marks.filter((m) => m.collectionIds.includes(c.id));
    const away = count(inside);
    const who = c.owner ? null : collectionSharedWith(c.id, sharing);
    return (
      <li key={c.id} className={away && away === inside.length ? "collection hid" : "collection"}>
        <button type="button" className="item" onClick={() => onShow(c)}>{c.color && <i className="swatch" style={{ background: c.color }} />}<span className="name">{c.name}<small>{inside.length} {inside.length === 1 ? "mark" : "marks"}{away > 0 && (away === inside.length ? ", hidden" : `, ${away} hidden`)}{c.owner && `, from ${c.owner}`}{c.description && `, ${c.description}`}</small>{who && <small>Shared with {who === "Everyone" ? "everyone" : who}</small>}</span></button>
        <button type="button" className="icon-btn" aria-label={c.owner || c.isDefault ? `Link to ${c.name}` : `Share ${c.name}`} onClick={() => onShare(c)}><Icon name="share" /></button>
        {inside.length > 0 && <button type="button" className="icon-btn" aria-label={`Export ${c.name}`} onClick={() => onExport(c, inside)}><Icon name="download" /></button>}
        {!c.isDefault && !c.owner && <button type="button" className="icon-btn" aria-label={`Edit ${c.name}`} onClick={() => setEditing(c)}><Icon name="edit" /></button>}
        <EyeButton marks={inside} name={c.name} />
      </li>
    );
  };
  const theirs = collections.filter((c) => c.owner);
  return (
    <section className="view" aria-label="Collections">
      <div className="filters"><p className="count"><span>{collections.length} {collections.length === 1 ? "collection" : "collections"}{count(marks) > 0 && <small>{count(marks)} marks hidden</small>}</span><EyeLinks marks={marks} name="all marks" /></p></div>
      <ul className="scroll list">
        {collections.filter((c) => !c.owner).map(row)}
        {theirs.length > 0 && <li className="group"><h3>Shared with me</h3></li>}
        {theirs.map(row)}
      </ul>
      <footer className="view-foot row"><button type="button" className="btn primary" onClick={() => setEditing("new")}><Icon name="plus" />New collection</button></footer>
      {editing && <Editor key={editing === "new" ? 0 : editing.id} collection={editing === "new" ? null : editing} onClose={() => setEditing(null)} onChanged={onChanged} />}
    </section>
  );
}

function Editor({ collection, onClose, onChanged }: { collection: Collection | null; onClose: () => void; onChanged: () => Promise<void> }) {
  const [name, setName] = useState(collection?.name ?? "");
  const [description, setDescription] = useState(collection?.description ?? "");
  const [color, setColor] = useState(collection?.color ?? null);
  const [labelColor, setLabelColor] = useState(collection?.labelColor ?? null);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await onChanged();
      onClose();
    } catch (e) {
      setProblem((e as Error).message);
    }
  };
  return (
    <Dialog title={collection ? "Edit collection" : "New collection"} onClose={onClose}>
      <form className="form" onSubmit={(e: FormEvent) => { e.preventDefault(); void run(() => api.saveCollection({ name, description, color, labelColor }, collection?.id)); }}>
        <label className="field"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} autoFocus /></label>
        <label className="field"><span>Description</span><textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} /></label>
        <fieldset className="field"><legend>Colours on the chart</legend>
          <div className="colours">
            <ColourPick label="Symbols" value={color} fallback="#0a66c2" onChange={setColor} />
            <ColourPick label="Names" value={labelColor} fallback="#0b2233" onChange={setLabelColor} />
            <p className="sample"><img src={symbolUrl("wreck", true, 28, color)} alt="" width={28} height={28} /><span style={labelColor ? { color: labelColor, textShadow: `0 0 3px ${isLight(labelColor) ? "#0b2233" : "#fff"}` } : { color: "#0b2233" }}>Example mark</span></p>
          </div>
          <small>The usual colours show the type of each mark. The shape of the symbol always does.</small>
        </fieldset>
        <Problem text={problem} />
        <div className="row collection-end">
          <button className="btn primary">{collection ? "Save collection" : "Create collection"}</button>
          {collection && <button type="button" className="btn danger-text" onClick={() => run(() => api.deleteCollection(collection.id))}>Delete collection</button>}
        </div>
        {collection && <small>Deleting a collection keeps its marks. Any that belong nowhere else move to Unsorted.</small>}
      </form>
    </Dialog>
  );
}

function ColourPick({ label, value, fallback, onChange }: { label: string; value: string | null; fallback: string; onChange: (v: string | null) => void }) {
  return (
    <div className="row">
      <label><input type="color" value={value ?? fallback} onChange={(e) => onChange(e.target.value)} />{label}<small>{value ? "" : "Usual colour"}</small></label>
      {value && <button type="button" className="link" onClick={() => onChange(null)} aria-label={`Use the usual colour for ${label.toLowerCase()}`}>Reset</button>}
    </div>
  );
}
