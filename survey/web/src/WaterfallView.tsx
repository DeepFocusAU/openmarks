import { useEffect, useMemo, useRef, useState } from "react";
import { formatPosition, type CoordFormat } from "../../../shared/coords.ts";
import { distance } from "../../../shared/geo.ts";
import { Icon, Problem, Segmented, Slider } from "../../../web/src/ui.tsx";
import type { Target } from "../../shared/types.ts";
import type { About, Piece, Spot } from "./data/waterfall.ts";
import type { Dataset, Library, NewTarget } from "./library.ts";
import { seenIn } from "./CategoryPick.tsx";
import { caller } from "./rpc.ts";

const ROWS = 256, LOGS = /\.(sl2|sl3|son|xtf|jsf)$/i;
/** The recording that a side scan picture was made from. It can be kept with the depths that were loaded along with it. */
export function recordingOf(d: Dataset, library: Library): Dataset | null {
  if (d.kind !== "image" || !d.facts.laid) return null;
  const has = (o: Dataset) => o.facts.files.some((f) => LOGS.test(f.name));
  return has(d) ? d : [...library.datasets.values()].filter((o) => o.surveyId === d.surveyId && o.id < d.id && has(o)).sort((a, b) => b.id - a.id)[0] ?? null;
}
type Ask = ReturnType<typeof caller>["ask"];
interface Place { x: number; y: number; spot: Spot }

/** One stretch of the picture. It's only drawn while it's near the window. */
function Strip({ ask, piece, n, dots }: { ask: Ask; piece: Omit<Piece, "top" | "rows">; n: number; dots: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const abort = new AbortController();
    ask<ArrayBuffer>("strip", { ...piece, top: n * ROWS, rows: ROWS }, { abort: abort.signal }).then((b) => canvas.current?.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(b), piece.width, ROWS), 0, 0), () => {});
    return () => abort.abort();
  }, [piece, n]);
  return <canvas ref={canvas} width={piece.width} height={ROWS} style={{ top: (n * ROWS) / dots }} />;
}

/** A side scan recording as it was made, to look through for targets. */
export function WaterfallView({ data: d, recording, library, coords, canEdit, onAdded, onClose }: { data: Dataset; recording: Dataset; library: Library; coords: CoordFormat; canEdit: boolean; onAdded: (made: number[]) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null), box = useRef<HTMLDivElement>(null);
  const worker = useMemo(() => caller(() => new Worker(new URL("./data/worker.ts", import.meta.url), { type: "module" })), []), survey = library.surveys.get(d.surveyId)!;
  const [about, setAbout] = useState<About | null>(null), [far, setFar] = useState(0), [problem, setProblem] = useState<string | null>(null);
  const [flat, setFlat] = useState(true), [bright, setBright] = useState(100), [zoom, setZoom] = useState(1);
  const [wide, setWide] = useState(0), [view, setView] = useState<[number, number]>([0, 3]);
  const [marks, setMarks] = useState<Place[]>([]), [seen, setSeen] = useState<{ t: Target; x: number; y: number }[]>([]);
  const [name, setName] = useState(""), [busy, setBusy] = useState(false), [said, setSaid] = useState<string | null>(null);
  // Browsers don't draw pictures much wider than this.
  const dots = Math.min(2, devicePixelRatio || 1, 8192 / (wide * zoom || 1));
  useEffect(() => {
    dialog.current!.showModal();
    const abort = new AbortController();
    worker.ask<About>("fall", { of: recording.id, files: recording.facts.files, laid: d.facts.laid }, { abort: abort.signal, tell: setFar }).then(setAbout, (e: Error) => { if (!abort.signal.aborted) setProblem(e.message); });
    const watch = new ResizeObserver(([e]) => setWide(Math.floor(e!.contentRect.width)));
    watch.observe(box.current!);
    return () => { abort.abort(); worker.end(); watch.disconnect(); };
  }, []);
  // Whole dots, and the same number on each side.
  const width = Math.max(2, Math.round((wide * zoom * dots) / 2) * 2), cell = about ? (about.range * 2) / width : 1, metre = 1 / cell / dots, tall = about ? about.along * metre : 0;
  const piece = useMemo(() => ({ width, cell, flat, bright: (bright / 100) ** 2 }), [width, cell, flat, bright]);
  const look = () => { const b = box.current!; const h = ROWS / dots; setView([Math.max(0, Math.floor(b.scrollTop / h) - 1), Math.ceil((b.scrollTop + b.clientHeight) / h) + 1]); };
  /** What was in the middle stays there when the size changes. The start of the recording is at the bottom. */
  const kept = useRef<{ y: number; x: number; metre: number } | null>(null);
  useEffect(() => {
    const b = box.current!;
    if (!about || !wide) return;
    const k = kept.current;
    b.scrollTop = k ? (k.y / k.metre) * metre - b.clientHeight / 2 : tall;
    b.scrollLeft = ((k ? k.x / k.metre : 0) * metre) + (wide * zoom) / 2 - b.clientWidth / 2;
    kept.current = { y: b.scrollTop + b.clientHeight / 2, x: b.scrollLeft + b.clientWidth / 2 - (wide * zoom) / 2, metre };
    look();
  }, [about, wide, zoom]);
  useEffect(() => {
    if (!about) return;
    const [w, s, e, n] = d.facts.bounds, near = library.targets.filter((t) => t.lng >= w && t.lng <= e && t.lat >= s && t.lat <= n).slice(0, 300);
    worker.ask<[number, number][][]>("seen", { points: near.map((t) => [t.lng, t.lat]) }).then((all) => setSeen(all.flatMap((l, i) => l.map(([x, y]) => ({ t: near[i]!, x, y })))), () => {});
  }, [about, library.version]);

  /** How far across the seabed is drawn: as it was heard, further out by the height of the sonar. */
  const drawn = (x: number, high: number) => (flat ? x : Math.sign(x) * Math.hypot(x, high));
  const mark = async (e: { clientX: number; clientY: number }) => {
    const r = box.current!.firstElementChild!.getBoundingClientRect(), y = (e.clientY - r.top) / metre;
    let x = (e.clientX - r.left - r.width / 2) / metre, spot = await worker.ask<Spot | null>("where", { x, y });
    if (spot && !flat) {
      if (Math.abs(x) <= spot.high) return setSaid("That's in the water under the sonar, before the first echo from the bottom.");
      x = Math.sign(x) * Math.sqrt(x * x - spot.high ** 2);
      spot = await worker.ask<Spot | null>("where", { x, y });
    }
    if (!spot) return;
    setSaid(null);
    setMarks((m) => [...(m.length > 1 ? [] : m), { x, y, spot: spot! }]);
  };
  const [a, b] = marks, apart = a && b ? distance(a.spot.at, b.spot.at) : 0;
  // From the thing itself to the end of its shadow, which lies straight out from the sonar.
  const shadow = a && b && a.x * b.x > 0 && Math.abs(b.x) > Math.abs(a.x) && Math.abs(a.y - b.y) < Math.max(1.5, apart * 0.35) && a.spot.high > 0 ? (a.spot.high * (Math.abs(b.x) - Math.abs(a.x))) / Math.abs(b.x) : null;
  const next = useMemo(() => { const taken = new Set(library.targets.map((t) => t.name)); let i = 1; while (taken.has(`${survey.name.slice(0, 180)} ${i}`)) i++; return `${survey.name.slice(0, 180)} ${i}`; }, [library.version]);
  /** The picture around a place, to keep with the target. */
  const snap = async (p: Place): Promise<Blob> => {
    const side = 480, size = Math.min(cell, 40 / side), w = Math.round((about!.range * 2) / size / 2) * 2, one = (about!.range * 2) / w, left = Math.min(w - side, Math.max(0, Math.round(p.x / one + w / 2 - side / 2)));
    const px = await worker.ask<ArrayBuffer>("strip", { top: Math.round(p.y / one - side / 2), rows: side, width: w, cell: one, flat: true, bright: piece.bright }), c = new OffscreenCanvas(side, side), g = c.getContext("2d")!;
    g.fillRect(0, 0, side, side);
    g.putImageData(new ImageData(new Uint8ClampedArray(px), w, side), -left, 0);
    return c.convertToBlob({ type: "image/jpeg", quality: 0.9 });
  };
  const add = async () => {
    if (!a) return;
    setBusy(true);
    setProblem(null);
    try {
      const s = a.spot, extra = [...(b ? [shadow ? { name: "Height from its shadow (m)", value: shadow.toFixed(1) } : { name: "Length (m)", value: apart.toFixed(1) }] : []), { name: "Seen", value: `${Math.abs(a.x).toFixed(0)} m to ${a.x < 0 ? "port" : "starboard"}, with the sonar ${s.high.toFixed(1)} m above the bottom` }, ...(s.t ? [{ name: "Recorded", value: new Date(s.t).toISOString().slice(0, 19).replace("T", " ") + " UTC" }] : [])];
      const t: NewTarget = { ...seenIn(library.categories), name: name.trim() || next, lng: +s.at[0].toFixed(7), lat: +s.at[1].toFixed(7), depth: s.depth && +s.depth.toFixed(1), surveyId: survey.id, source: survey.organisation || survey.person || survey.name, description: `Seen in ${d.name}.`, extra };
      const picture = await snap(a).catch(() => null), ids = await library.add([t]);
      if (picture) await library.addPhoto(ids[0]!, picture);
      onAdded(ids);
      setSaid(`Added ${t.name}${picture ? ", with a picture of it" : ""}.`);
      setMarks([]);
      setName("");
    } catch (e) {
      setProblem((e as Error).message);
    }
    setBusy(false);
  };
  const pin = (x: number, y: number, high: number) => ({ left: (wide * zoom) / 2 + drawn(x, high) * metre, top: y * metre });
  return (
    <dialog ref={dialog} className="fall" aria-label={`Recording of ${d.name}`} onClose={onClose}>
      <header className="view-head"><h2>{d.name}</h2>
        <button type="button" className="icon-btn" aria-label="Zoom out" disabled={zoom <= 1} onClick={() => setZoom(zoom / 2)}><Icon name="zoomOut" /></button><button type="button" className="icon-btn" aria-label="Zoom in" disabled={zoom >= 8} onClick={() => setZoom(zoom * 2)}><Icon name="zoomIn" /></button>
        <button type="button" className="icon-btn" aria-label="Close" onClick={() => dialog.current!.close()}><Icon name="close" /></button></header>
      <div className="fall-tools"><Segmented label="Across" value={flat ? "flat" : "heard"} onChange={(v) => { setFlat(v === "flat"); }} options={[["flat", "Along the bottom"], ["heard", "With the water"]]} /><Slider label="Brightness" value={bright} min={50} max={200} step={5} text={`${bright}%`} onChange={setBright} /></div>
      <div className="fall-box" ref={box} tabIndex={0} aria-label="The recording, from its start at the bottom to its end at the top" onScroll={() => { const e = box.current!; kept.current = { y: e.scrollTop + e.clientHeight / 2, x: e.scrollLeft + e.clientWidth / 2 - (wide * zoom) / 2, metre }; look(); }}>
        <div className="fall-all" style={{ width: wide * zoom || "100%", height: tall || "100%", "--dots": dots } as React.CSSProperties} onClick={(e) => about && void mark(e)}>
          {about && wide > 0 && Array.from({ length: Math.max(0, Math.min(Math.ceil((tall * dots) / ROWS), view[1]) - view[0]) }, (_, i) => view[0] + i).map((n) => <Strip key={n} n={n} ask={worker.ask} piece={piece} dots={dots} />)}
          {flat && seen.map((s, i) => <span key={i} className="fall-pin known" style={pin(s.x, s.y, 0)}>{s.t.name}</span>)}
          {marks.map((m, i) => <span key={i} className="fall-pin" style={pin(m.x, m.y, m.spot.high)} />)}
        </div>
      </div>
      <footer className="view-foot">
        {!about && !problem && <div className="load"><span role="status">Opening the recording, {Math.floor(far * 100)}%</span><progress value={far} max={1} aria-label="Opening the recording" /></div>}
        <Problem text={problem} />
        {about && !a && <p className="hint" role="status">{said ?? "It starts at the bottom, and port is on the left. Tap something to see where it is, then a second place to measure."}</p>}
        {a && <>
          <p role="status"><strong className="mono">{formatPosition(a.spot.at[1], a.spot.at[0], coords)}</strong><small className="block">{Math.abs(a.x).toFixed(0)} m to {a.x < 0 ? "port" : "starboard"}{a.spot.depth !== null && `, in ${a.spot.depth.toFixed(1)} m of water`}{b ? `. ${apart.toFixed(1)} m between the two` : ""}{shadow !== null && `. If that's its shadow, it's ${shadow.toFixed(1)} m high`}</small></p>
          <div className="row">{canEdit && <input aria-label="Name" value={name} placeholder={next} maxLength={200} onChange={(e) => setName(e.target.value)} />}{canEdit && <button type="button" className="btn primary" disabled={busy} onClick={() => void add()}>{busy ? "Adding…" : "Add target"}</button>}<button type="button" className="btn" onClick={() => setMarks([])}>Clear</button></div>
        </>}
      </footer>
    </dialog>
  );
}
