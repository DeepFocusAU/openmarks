import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { bearing, distance, formatBearing, formatDistance, samplePath, type DistanceUnit, type LngLat } from "../../shared/geo.ts";
import type { DepthSample } from "../../shared/types.ts";
import { api } from "./api.ts";
import { depthText } from "./settings.ts";
import { Icon, Segmented } from "./ui.tsx";

interface Props {
  path: LngLat[];
  hasDepth: boolean;
  unit: DistanceUnit;
  onUnit: (u: DistanceUnit) => void;
  onPath: (p: LngLat[]) => void;
  onHover: (p: LngLat | null) => void;
  onClose: () => void;
  /** Shown under the figures. */
  children?: ReactNode;
}
const SAMPLES = 240;

export function Measure({ path, hasDepth, unit, onUnit, onPath, onHover, onClose, children }: Props) {
  const samples = useMemo(() => samplePath(path, SAMPLES), [path]);
  const [depths, setDepths] = useState<DepthSample[] | null>(null);
  useEffect(() => {
    setDepths(null);
    if (path.length < 2 || !hasDepth) return;
    const abort = new AbortController();
    const wait = setTimeout(() => api.depth(samples.map((s) => s.point), abort.signal).then(setDepths, () => {}), 150);
    return () => {
      clearTimeout(wait);
      abort.abort();
    };
  }, [samples, path.length, hasDepth]);

  const legs = path.slice(1).map((p, i) => ({ length: distance(path[i]!, p), bearing: bearing(path[i]!, p) }));
  const total = legs.reduce((s, l) => s + l.length, 0);
  return (
    <section className="measure" aria-label="Measure">
      <header>
        <p className="total">{path.length < 2 ? <span className="hint">{path.length ? "Tap the next point." : "Tap the map to start measuring."}</span> : <><strong>{formatDistance(total, unit)}</strong>{legs.length === 1 ? <span>{formatBearing(legs[0]!.bearing)}</span> : <span>{legs.length} legs</span>}</>}</p>
        <Segmented label="Distance units" value={unit} onChange={onUnit} options={[["nm", "nm"], ["km", "km"]]} />
        <button type="button" className="icon-btn" aria-label="Undo last point" disabled={!path.length} onClick={() => onPath(path.slice(0, -1))}><Icon name="undo" /></button>
        <button type="button" className="icon-btn" aria-label="Clear measurement" disabled={!path.length} onClick={() => onPath([])}><Icon name="trash" /></button>
        <button type="button" className="icon-btn" aria-label="Stop measuring" onClick={onClose}><Icon name="close" /></button>
      </header>
      {legs.length > 1 && <ol className="legs">{legs.map((l, i) => <li key={i}>{formatDistance(l.length, unit)}, {formatBearing(l.bearing)}</li>)}</ol>}
      {path.length > 1 && hasDepth && (depths && depths.length === samples.length
        ? <Profile samples={samples} depths={depths} total={total} unit={unit} onHover={onHover} corners={legs.slice(0, -1).reduce<number[]>((a, l) => [...a, (a.at(-1) ?? 0) + l.length], [])} />
        : <div className="profile loading">Reading depths…</div>)}
      {children}
    </section>
  );
}

function niceStep(span: number): number {
  const p = 10 ** Math.floor(Math.log10(span / 3 || 1));
  return [1, 2, 5, 10].map((k) => k * p).find((s) => span / s <= 4) ?? 10 * p;
}

function Profile({ samples, depths, total, unit, corners, onHover }: {
  samples: { point: LngLat; along: number }[]; depths: DepthSample[]; total: number; unit: DistanceUnit; corners: number[]; onHover: (p: LngLat | null) => void;
}) {
  const box = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(360);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    const watch = new ResizeObserver(([e]) => setWidth(e!.contentRect.width));
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);
  const value = (i: number) => {
    const e = depths[i]!.elevation;
    return e === null ? null : Math.max(0, -e);
  };
  const known = depths.flatMap((_, i) => value(i) ?? []);
  if (!known.length) return <div className="profile loading" ref={box as never}>No depth data along this line.</div>;
  const min = known.reduce((a, b) => Math.min(a, b)), max = known.reduce((a, b) => Math.max(a, b));
  const step = niceStep(Math.max(max - min, 1));
  const top = Math.floor(min / step) * step, bottom = Math.max(Math.ceil(max / step) * step, top + step);
  const H = 118, L = 38, R = 8, T = 8, B = 8;
  const x = (m: number) => L + (m / (total || 1)) * (width - L - R);
  const y = (d: number) => T + ((d - top) / (bottom - top)) * (H - T - B);
  const ticks: number[] = [];
  for (let d = top; d <= bottom + 1e-9; d += step) ticks.push(d);
  // Break the line wherever there is no data.
  const runs: number[][] = [];
  depths.forEach((_, i) => {
    if (value(i) === null) return;
    if (i && value(i - 1) !== null) runs.at(-1)!.push(i);
    else runs.push([i]);
  });
  const line = (run: number[]) => run.map((i, k) => `${k ? "L" : "M"}${x(samples[i]!.along).toFixed(1)} ${y(value(i)!).toFixed(1)}`).join("");
  const move = (e: PointerEvent) => {
    const m = ((e.clientX - box.current!.getBoundingClientRect().left - L) / (width - L - R)) * total;
    let best = 0;
    samples.forEach((s, i) => { if (Math.abs(s.along - m) < Math.abs(samples[best]!.along - m)) best = i; });
    setAt(best);
    onHover(samples[best]!.point);
  };
  const leave = () => { setAt(null); onHover(null); };
  return (
    <figure className="profile">
      <svg ref={box} height={H} role="img" aria-label={`Depth profile, from ${min.toFixed(1)} to ${max.toFixed(1)} metres deep`} onPointerMove={move} onPointerDown={move} onPointerLeave={leave}>
        {ticks.map((d) => <g key={d}><line className="grid" x1={L} x2={width - R} y1={y(d)} y2={y(d)} /><text x={L - 6} y={y(d) + 3.500} textAnchor="end">{Number(d.toFixed(2))}</text></g>)}
        {corners.map((m) => <line key={m} className="corner" x1={x(m)} x2={x(m)} y1={T} y2={H - B} />)}
        {runs.map((run) => <path key={run[0]} className="ground" d={`${line(run)}L${x(samples[run.at(-1)!]!.along)} ${H - B}L${x(samples[run[0]!]!.along)} ${H - B}Z`} />)}
        {runs.map((run) => <path key={run[0]} className="floor" d={line(run)} />)}
        {at !== null && value(at) !== null && <><line className="cross" x1={x(samples[at]!.along)} x2={x(samples[at]!.along)} y1={T} y2={H - B} /><circle cx={x(samples[at]!.along)} cy={y(value(at)!)} r="4.500" /></>}
      </svg>
      <figcaption>{at === null ? `Shallowest ${min.toFixed(1)} m, deepest ${max.toFixed(1)} m` : `${depthText(depths[at]!.elevation)} at ${formatDistance(samples[at]!.along, unit)}`}</figcaption>
    </figure>
  );
}
