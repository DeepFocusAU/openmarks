import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { formatPosition } from "../../../shared/coords.ts";
import { distance } from "../../../shared/geo.ts";
import { utmText } from "../../../shared/utm.ts";
import { OUTCOME_NAMES, RANKINGS, type Target } from "../../shared/types.ts";
import type { Library } from "./library.ts";
import { count, day, Mark1, pathOf } from "./looks.tsx";
import { metres } from "./TargetDetail.tsx";

export const MOST_PRINTED = 300;
export interface Printed { title: string; targets: Target[]; map: { picture: string; credit: string } | null; photos: boolean }
/** Targets on paper. It's on the page only while it's being printed, when it's all that shows. */
export function Report({ title, targets, map, photos, library, onDone }: Printed & { library: Library; onDone: () => void }) {
  const box = useRef<HTMLDivElement>(null), many = targets.length > 1;
  useEffect(() => {
    const was = document.title;
    let over = false;
    const wait = Promise.all([...box.current!.querySelectorAll("img")].map((i) => i.decode().catch(() => {})));
    void wait.then(() => {
      if (over) return;
      document.documentElement.classList.add("printing");
      // Browsers offer this as the name of a PDF.
      document.title = title;
      addEventListener("afterprint", onDone, { once: true });
      print();
    });
    return () => {
      over = true;
      removeEventListener("afterprint", onDone);
      document.documentElement.classList.remove("printing");
      document.title = was;
    };
  }, []);
  return createPortal(
    <div className="report" ref={box}>
      <header><h1>{title}</h1><p>{many ? `${count(targets.length, "target")}, printed` : "Printed"} {day(new Date().toISOString())} from OpenSurvey. Positions are WGS84.</p></header>
      {map && <figure><img src={map.picture} alt="Map" /><figcaption>{map.credit}</figcaption></figure>}
      {many && <table><thead><tr><th>Name</th><th>Position</th><th>Depth</th><th>Category</th><th>Ranking</th><th>Result</th></tr></thead><tbody>{targets.map((t) => <tr key={t.id}><td>{t.name}</td><td className="mono">{formatPosition(t.lat, t.lng, "ddm")}</td><td>{t.depth === null ? "" : `${t.depth} m`}</td><td>{pathOf(t, library.categories)}</td><td>{t.ranking ? RANKINGS[t.ranking] : ""}</td><td>{t.notWreck ? "Not a wreck" : t.outcome && OUTCOME_NAMES[t.outcome]}</td></tr>)}</tbody></table>}
      {targets.map((t) => <Page key={t.id} target={t} library={library} photos={photos} heading={many} />)}
    </div>, document.body);
}

function Page({ target: t, library, photos, heading }: { target: Target; library: Library; photos: boolean; heading: boolean }) {
  const { first } = t, moved = first.lat !== undefined && first.lng !== undefined ? distance([first.lng, first.lat], [t.lng, t.lat]) : 0, utm = utmText(t.lat, t.lng);
  const rows: [string, string | false | null | undefined][] = [
    ["Position", formatPosition(t.lat, t.lng, "ddm")], ["In degrees", formatPosition(t.lat, t.lng, "dd")], ["UTM", utm], ["Depth", t.depth !== null && `${t.depth} m`], ["Result", `${OUTCOME_NAMES[t.outcome]}${t.notWreck ? ", confirmed not a wreck" : ""}`], ["Ranking", RANKINGS[t.ranking]], ["Source", t.source], ["Survey", library.surveys.get(t.surveyId ?? 0)?.name],
    ...t.extra.map((d): [string, string] => [d.name, d.value]),
  ];
  const then: [string, string | false | undefined][] = [["Name", first.name !== t.name && first.name], ["Position", moved > 0.5 && `${formatPosition(first.lat!, first.lng!, "ddm")}, ${metres(moved)} from here`], ["Depth", first.depth !== undefined && `${first.depth} m`], ["Category", first.category], ["Source", first.source], ["Ranking", first.ranking ? RANKINGS[first.ranking] : ""], ["File", first.file], ["Added", `${day(t.createdAt)}${t.createdBy && ` by ${t.createdBy}`}`]];
  const list = (all: typeof rows | typeof then) => <dl>{all.map(([k, v], i) => v && <div key={i}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
  return (
    <article>
      {heading && <h2>{t.name}</h2>}
      <p className="kind"><Mark1 target={t} categories={library.categories} />{pathOf(t, library.categories)}</p>
      {list(rows)}
      {t.description && <p className="words">{t.description}</p>}
      {t.notes && <><h3>Notes</h3><p className="words">{t.notes}</p></>}
      {photos && t.photoIds.length > 0 && <div className="pictures">{t.photoIds.map((id) => <img key={id} src={`/api/photos/${id}`} alt="" />)}</div>}
      <h3>As first recorded</h3>{list(then)}
    </article>
  );
}
