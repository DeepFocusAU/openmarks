import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { load, store } from "./settings.ts";
import { Icon } from "./ui.tsx";

/** A mark, or a target in OpenSurvey. */
interface Item { id: number }
export interface Hidden {
  /** Marks kept off the map. They stay in the lists. */
  ids: ReadonlySet<number>;
  set: (marks: Item[], hide: boolean) => void;
}
export const HiddenContext = createContext<Hidden>({ ids: new Set(), set: () => {} });

/**
 * Which marks are hidden, remembered on this device for each person.
 * Only marks are recorded: hiding a collection hides the marks in it, and it counts as hidden while they all are.
 * So a mark in two collections has one answer, and either collection, or the mark itself, can change it.
 */
export function useHidden(username: string, marks: Item[], app = "openmarks"): Hidden {
  const key = `${app}.hidden.${username}`;
  const [ids, setIds] = useState<ReadonlySet<number>>(() => new Set(load(key, { ids: [] as number[] }).ids));
  const set = useCallback((some: Item[], hide: boolean) => {
    const next = new Set(ids);
    for (const { id } of some) if (hide) next.add(id); else next.delete(id);
    // Forgets marks that have since been deleted.
    const there = new Set(marks.map((m) => m.id)), kept = [...next].filter((id) => there.has(id));
    store(key, { ids: kept });
    setIds(new Set(kept));
  }, [ids, marks, key]);
  return useMemo(() => ({ ids, set }), [ids, set]);
}

/** Shows or hides one mark, or all the marks in a collection. */
export function EyeButton({ marks, name }: { marks: Item[]; name: string }) {
  const hidden = useContext(HiddenContext);
  if (!marks.length) return null;
  const all = marks.every((m) => hidden.ids.has(m.id)), label = `${all ? "Show" : "Hide"} ${name} on the map`;
  return <button type="button" className={all ? "icon-btn eye off" : "icon-btn eye"} aria-label={label} title={label} onClick={() => hidden.set(marks, !all)}><Icon name={all ? "eyeOff" : "eye"} /></button>;
}

/** "Hide all" and "Show all" for a list. Both are there when only some of its marks are hidden. */
export function EyeLinks({ marks, name }: { marks: Item[]; name: string }) {
  const hidden = useContext(HiddenContext), away = marks.filter((m) => hidden.ids.has(m.id)).length;
  return (
    <>
      {away < marks.length && <button type="button" className="link eye" aria-label={`Hide ${name} on the map`} onClick={() => hidden.set(marks, true)}><Icon name="eyeOff" />Hide all</button>}
      {away > 0 && <button type="button" className="link eye" aria-label={`Show ${name} on the map`} onClick={() => hidden.set(marks, false)}><Icon name="eye" />Show all</button>}
    </>
  );
}
