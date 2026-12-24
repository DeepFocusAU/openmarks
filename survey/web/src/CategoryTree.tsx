import { useContext, useMemo, useState, type FormEvent } from "react";
import { Dialog, Icon, Problem, Segmented } from "../../../web/src/ui.tsx";
import type { Category } from "../../shared/types.ts";
import { under } from "./CategoryPick.tsx";
import { EyeLinks, HiddenContext } from "../../../web/src/Visibility.tsx";
import { applyFilter, NO_FILTER, tree, type Branch, type Filter } from "./filter.ts";
import type { Library } from "./library.ts";
import { count, GREY } from "./looks.tsx";

type Editing = { category: Category } | { level: 1 | 2 | 3; parent: Category | null };
/** Every category, with the groups and kinds in it, and how many targets each has. */
export function CategoryTree({ library, canEdit, onShow, onLink }: { library: Library; canEdit: boolean; onShow: (f: Partial<Filter>) => void; onLink: (c: Category) => void }) {
  const hidden = useContext(HiddenContext);
  const branches = useMemo(() => tree(library.targets, library.categories, hidden.ids), [library.version, hidden.ids]);
  const [open, setOpen] = useState(() => new Set<string>());
  const [editing, setEditing] = useState<Editing | null>(null);
  const flip = (path: string) => setOpen((old) => { const next = new Set(old); if (!next.delete(path)) next.add(path); return next; });
  const row = (b: Branch, path: string, depth: number, main: Branch, colour: string | null, above: string | null) => {
    const shade = b.color ?? colour, wide = open.has(path), away = b.count > 0 && b.hidden === b.count, label = `${away ? "Show" : "Hide"} ${b.name} on the map`;
    const these: Partial<Filter> = { category: main.key === "none" ? "none" : Number(main.key), second: depth === 1 ? b.key : above, third: depth === 2 ? b.key : null };
    return (
      <li key={path}>
        <div className={`branch deep-${depth}${away ? " hid" : ""}`}>
          {b.inside.length ? <button type="button" className="icon-btn fold" aria-expanded={wide} aria-label={`${wide ? "Close" : "Open"} ${b.name}`} onClick={() => flip(path)}><Icon name="back" /></button> : <i className="fold" />}
          <button type="button" className="item" onClick={() => onShow(these)}>
            <i className="swatch" style={{ background: shade ?? GREY }} /><span className="name">{b.name}</span><small>{b.count.toLocaleString("en-AU")}{b.hidden > 0 && (away ? ", hidden" : `, ${b.hidden.toLocaleString("en-AU")} hidden`)}</small></button>
          {canEdit && b.category && <button type="button" className="icon-btn" aria-label={`Change ${b.name}`} onClick={() => setEditing({ category: b.category! })}><Icon name="edit" /></button>}
          {b.count === 0 ? <i className="gap" /> : <button type="button" className={away ? "icon-btn eye off" : "icon-btn eye"} aria-label={label} title={label} onClick={() => hidden.set(applyFilter(library.targets, { ...NO_FILTER, ...these }, library.categories), !away)}><Icon name={away ? "eyeOff" : "eye"} /></button>}
        </div>
        {wide && <ul>{b.inside.map((c) => row(c, `${path}/${c.key}`, depth + 1, main, shade, depth === 0 ? (c.key[0] === "k" || c.key[0] === "r" ? null : c.key) : b.key))}</ul>}
      </li>
    );
  };
  return (
    <section className="view" aria-label="Categories">
      <div className="filters"><p className="count"><span>{count(library.targets.length, "target")}{hidden.ids.size > 0 && <small>{hidden.ids.size.toLocaleString("en-AU")} hidden</small>}</span><EyeLinks marks={library.targets} name="all targets" /></p></div>
      <ul className="scroll list branches">{branches.map((b) => row(b, b.key, 0, b, null, null))}</ul>
      {canEdit && <footer className="view-foot row"><button type="button" className="btn primary" onClick={() => setEditing({ level: 1, parent: null })}><Icon name="plus" />Add category</button></footer>}
      {editing && <CategoryDialog key={"category" in editing ? editing.category.id : `new${editing.parent?.id ?? ""}${editing.level}`} editing={editing} library={library} onEdit={setEditing} onLink={onLink} onClose={() => setEditing(null)} />}
    </section>
  );
}

function CategoryDialog({ editing, library, onEdit, onLink, onClose }: { onLink: (c: Category) => void; editing: Editing; library: Library; onEdit: (e: Editing) => void; onClose: () => void }) {
  const c = "category" in editing ? editing.category : null, level = "category" in editing ? editing.category.level : editing.level, parent = c ? library.categories.get(c.parentId ?? 0) ?? null : "parent" in editing ? editing.parent : null;
  const [name, setName] = useState(c?.name ?? "");
  const [color, setColor] = useState(c ? c.color : level === 1 ? "#0a66c2" : null);
  const [second, setSecond] = useState<Category["second"]>(c?.second ?? "own");
  const [third, setThird] = useState<Category["third"]>(c?.third ?? "own");
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const attempt = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
      parent ? onEdit({ category: parent }) : onClose();
    } catch (e) {
      setProblem((e as Error).message);
      setAsking(false);
    }
    setBusy(false);
  };
  const what = level === 1 ? "category" : level === 2 ? "group" : "kind", used = c ? library.targets.filter((t) => t[level === 1 ? "categoryId" : level === 2 ? "groupId" : "kindId"] === c.id).length : 0;
  const list = (l: 2 | 3, title: string) => c && (
    <fieldset className="field"><legend>{title}</legend>
      <ul className="own">{under(library.categories, c.id, l).map((x) => <li key={x.id}><button type="button" onClick={() => onEdit({ category: x })}><i className="swatch" style={{ background: x.color ?? c.color ?? GREY }} />{x.name}<Icon name="edit" /></button></li>)}</ul>
      <div><button type="button" className="btn" onClick={() => onEdit({ level: l, parent: c })}><Icon name="plus" />Add a {l === 2 ? "group" : "kind"}</button></div>
    </fieldset>
  );
  return (
    <Dialog title={c ? `Change ${c.name}` : `New ${what}${parent ? ` in ${parent.name}` : ""}`} onClose={onClose}>
      <form className="form" onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void attempt(() => library.saveCategory({ name, color, ...(!c && { level, parentId: parent?.id ?? null }), ...(level === 1 && { second, third }) }, c?.id));
      }}>
        <label className="field"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} autoFocus /></label>
        <div className="colours"><label><input type="color" value={color ?? parent?.color ?? GREY} onChange={(e) => setColor(e.target.value)} />Colour on the map</label>
          {level > 1 && (color ? <button type="button" className="link" onClick={() => setColor(null)}>Use the colour of {parent?.name}</button> : <small>Same as {parent?.name}.</small>)}</div>
        {level === 1 && (
          <>
            <fieldset className="field"><legend>Group its targets by</legend><Segmented label="Group by" value={second} onChange={setSecond} options={[["own", "Your own list"], ["source", "Their source"]]} /></fieldset>
            {second === "own" && list(2, "Groups")}
            <fieldset className="field"><legend>And then by</legend><Segmented label="Then by" value={third} onChange={setThird} options={[["own", "Your own list"], ["ranking", "Their ranking"]]} /></fieldset>
            {third === "own" && list(3, "Kinds")}
            {!c && <small>Save it first, then add groups and kinds to it.</small>}
          </>
        )}
        <Problem text={problem} />
        {asking ? <><p className="ask">{used ? `Its ${used.toLocaleString("en-AU")} targets stay in ${parent?.name}. ` : ""}Delete {c!.name}?</p><div className="row"><button type="button" className="btn" onClick={() => setAsking(false)}>Keep it</button><button type="button" className="btn danger" disabled={busy} onClick={() => attempt(() => library.deleteCategory(c!.id))}>Delete</button></div></>
          : <div className="row"><button className="btn primary" disabled={busy}>Save</button>{parent && <button type="button" className="btn" onClick={() => onEdit({ category: parent })}>Back to {parent.name}</button>}
            {c && level === 1 && <button type="button" className="icon-btn end" aria-label={`Link to ${c.name}`} title="Link" onClick={() => onLink(c)}><Icon name="share" /></button>}
            {c && <button type="button" className={level === 1 ? "icon-btn" : "icon-btn end"} aria-label={`Delete ${c.name}`} onClick={() => (level === 1 && used ? setProblem(`Move its ${used.toLocaleString("en-AU")} targets to another category first.`) : setAsking(true))}><Icon name="trash" /></button>}</div>}
      </form>
    </Dialog>
  );
}
