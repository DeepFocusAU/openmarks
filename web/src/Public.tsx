import { useEffect, useRef, useState } from "react";
import { formatPosition } from "../../shared/coords.ts";
import type { LayerStatus, PublicMark } from "../../shared/types.ts";
import { Chart, loadStyle } from "./chart.ts";
import { fileSize } from "./MarkDetail.tsx";
import { depthText, useSettings } from "./settings.ts";
import { typeLabel } from "./symbols.ts";
import { FormatToggle, Icon, Problem, Symbol, isPhone } from "./ui.tsx";

const NO_LAYERS: LayerStatus = { layers: [], jobs: [], maxzoom: 15, version: 0 };

/** One mark, shown to anyone who has its public link. Nothing else in OpenMarks can be reached from here without signing in. */
export function PublicPage({ token }: { token: string }) {
  const [settings, change] = useSettings();
  const [mark, setMark] = useState<PublicMark | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const base = `/api/public/${token}`;

  useEffect(() => {
    fetch(base).then(async (r) => {
      const body = await r.json() as PublicMark & { error?: string };
      if (r.ok) setMark(body);
      else setProblem(body.error ?? "Something went wrong. Try again.");
    }).catch(() => setProblem("Can't reach the server. Check your connection and try again."));
  }, [base]);
  useEffect(() => {
    if (!mark) return;
    document.title = `${mark.name} - OpenMarks`;
    let chart: Chart | null = null, dead = false;
    void loadStyle().then(async ({ style }) => {
      if (dead) return;
      chart = new Chart(container.current!, style, { center: [mark.lng, mark.lat], zoom: 11 }, NO_LAYERS, { move() {}, click() {}, view() {} });
      await chart.ready;
      const shown = { ...mark, id: 1, origin: "", notes: "", links: [], extra: [], depth: null, collectionIds: [], createdAt: "", updatedAt: "" };
      if (!dead) chart.setMarks([shown]), chart.setSelected(shown), chart.goTo([mark.lng, mark.lat], 12, { top: 0, left: 0, right: 0, bottom: isPhone() ? panel.current!.offsetHeight : 0 });
    });
    return () => {
      dead = true;
      chart?.map.remove();
    };
  }, [mark]);

  if (!mark) return (
    <main className="sign-in"><form className="form"><h1><img src="/icon.svg" alt="" width={44} height={44} />OpenMarks</h1>
      {problem ? <><Problem text={problem} /><p>Ask whoever sent it for a new one.</p></> : <p>Loading the mark…</p>}</form></main>
  );
  const position = formatPosition(mark.lat, mark.lng, settings.coords);
  return (
    <div className="app sheet-half">
      <main className="chart" aria-label="Chart"><div ref={container} className="map" /></main>
      <aside className="panel" ref={panel} aria-label="Shared mark">
        <section className="view" aria-label={mark.name}>
          <header className="view-head public-head"><h2>{mark.name}</h2></header>
          <div className="scroll detail">
            <p className="kind"><Symbol type={mark.type} confirmed={mark.confirmed} />{typeLabel(mark.type)}<span className={mark.confirmed ? "tag yes" : "tag"}>{mark.confirmed ? "Confirmed" : "Not confirmed"}</span></p>
            <div className="position-row">
              <button type="button" className="position mono" aria-label={`Copy position ${position}`} onClick={() => navigator.clipboard?.writeText(position).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>
                {position}<small>{copied ? "Copied" : "Copy"}</small>
              </button>
              <FormatToggle coords={settings.coords} onChange={(coords) => change({ coords })} />
            </div>
            {mark.depth.source && <p className="depth-line"><strong>{depthText(mark.depth.elevation)}</strong><small>{mark.depth.source}</small></p>}
            {mark.photoIds.length > 0 && (
              <div className="photos">
                {mark.photoIds.map((id, i) => <a key={id} href={`${base}/photos/${id}`} target="_blank" rel="noreferrer" aria-label={`Open photo ${i + 1} of ${mark.photoIds.length}`}><img src={`${base}/photos/${id}?size=thumb`} alt="" loading="lazy" /></a>)}
              </div>
            )}
            {mark.documents.length > 0 && (
              <section className="documents" aria-label="Documents"><ul>
                {mark.documents.map((d) => <li key={d.id}><a className="open" href={`${base}/documents/${d.id}`} target="_blank" rel="noreferrer"><Icon name="file" /><span>{d.name}<small>{fileSize(d.size)}</small></span></a></li>)}
              </ul></section>
            )}
            {mark.description && <p className="description">{mark.description}</p>}
          </div>
          <footer className="view-foot row public-foot"><span>Not for navigation</span><a className="link" href="/">OpenMarks sign in</a></footer>
        </section>
      </aside>
    </div>
  );
}
