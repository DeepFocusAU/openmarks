import { useEffect, useState } from "react";
import { factsOf, KINDS, navigation, sourceOf, symbolOf, titleOf, type Aid } from "./aids.ts";
import { navUrl } from "./symbols.ts";

export const AidSymbol = ({ aid }: { aid: Pick<Aid, "form" | "kind" | "more"> }) => <img className="aid-symbol" src={navUrl(symbolOf(aid.form, aid.kind, aid.more))} alt="" width={44} height={48} />;

/** What's known about a buoy, light, anchorage and so on, at the top of its popup. */
export function AidCard({ aid }: { aid: Aid }) {
  const [source, setSource] = useState("");
  useEffect(() => { navigation().then((file) => setSource(sourceOf(aid.source, file)), () => {}); }, [aid]);
  const title = titleOf(aid), { name } = aid.more, facts = factsOf(aid), note = KINDS[aid.kind][2];
  return (
    <>
      <header className="aid-head"><AidSymbol aid={aid} /><h2>{name ?? title}{name && <small>{title}</small>}</h2></header>
      {note && <p>{note}</p>}
      {facts.length > 0 && <dl>{facts.map(([label, value], i) => <div key={i}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
      <small className="aid-source">{source}</small>
    </>
  );
}

const KEY: [Pick<Aid, "form" | "kind" | "more">, string][] = [
  [{ form: "can", kind: "port", more: {} }, "Port"], [{ form: "cone", kind: "stbd", more: {} }, "Starboard"],
  [{ form: "pillar", kind: "north", more: {} }, "North cardinal"], [{ form: "pillar", kind: "south", more: {} }, "South cardinal"],
  [{ form: "pillar", kind: "east", more: {} }, "East cardinal"], [{ form: "pillar", kind: "west", more: {} }, "West cardinal"],
  [{ form: "pillar", kind: "danger", more: {} }, "Isolated danger"], [{ form: "pillar", kind: "safe", more: {} }, "Safe water"],
  [{ form: "pillar", kind: "special", more: {} }, "Special mark"], [{ form: "pile", kind: "lead", more: { top: "up" } }, "Lead"],
  [{ form: "major", kind: "light", more: { lit: "" } }, "Major light"], [{ form: "light", kind: "light", more: { lit: "" } }, "Light"],
  [{ form: "anchor", kind: "anchorage", more: {} }, "Anchorage"], [{ form: "mooring", kind: "public", more: {} }, "Public mooring"],
];
/** What the symbols mean. */
export const AidKey = () => <details><summary>What the symbols mean</summary><ul className="legend aids">{KEY.map(([aid, name]) => <li key={name}><AidSymbol aid={aid} />{name}</li>)}</ul></details>;
