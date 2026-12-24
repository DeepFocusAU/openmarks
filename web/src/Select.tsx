import type { LngLat } from "../../shared/geo.ts";
import { brand } from "./brand.ts";
import { Icon } from "./ui.tsx";

/** A box or shape being drawn on the map, to select the marks in it or to filter by it. */
export interface Draw { shape: "box" | "area"; for: "select" | "filter"; path: LngLat[] }

interface SelectProps {
  count: number;
  moving: boolean;
  /** What was just dragged, so that a slip can be put back. */
  moved: string | null;
  problem: string | null;
  onDraw: (shape: "box" | "area") => void;
  onMoving: (on: boolean) => void;
  onUndo: () => void;
  onActions: () => void;
  onClear: () => void;
  onDone: () => void;
}
export function SelectBar({ count, moving, moved, problem, onDraw, onMoving, onUndo, onActions, onClear, onDone }: SelectProps) {
  return (
    <section className="card select-bar" aria-label={`Select ${brand.thing}s`}>
      <header><p><strong>{count.toLocaleString("en-AU")} selected</strong><small className={problem || moved ? "news" : undefined}>{problem ?? (moved ? `Moved ${moved}` : moving ? `Drag your own ${brand.thing}s to move them` : `Tap ${brand.thing}s to select them`)}</small></p>
        {moved && <button type="button" className="link" onClick={onUndo}>Undo</button>}
        {count > 0 && <button type="button" className="link" onClick={onClear}>Clear</button>}
        <button type="button" className="icon-btn" aria-label="Stop selecting" onClick={onDone}><Icon name="close" /></button></header>
      <div className="row">
        <button type="button" className="btn" onClick={() => onDraw("box")}><Icon name="box" />Box</button>
        <button type="button" className="btn" onClick={() => onDraw("area")}><Icon name="shape" />Area</button>
        <button type="button" className="btn" aria-label={`Move ${brand.thing}s by dragging`} aria-pressed={moving} onClick={() => onMoving(!moving)}><Icon name="move" />Move</button>
        {count > 0 && <button type="button" className="btn primary" onClick={onActions}>Actions</button>}
      </div>
    </section>
  );
}

export function DrawBar({ draw, onPath, onFinish, onCancel }: { draw: Draw; onPath: (p: LngLat[]) => void; onFinish: () => void; onCancel: () => void }) {
  const n = draw.path.length;
  return (
    <section className="card select-bar draw-bar" aria-label="Draw on the map">
      <header><p><strong>{draw.shape === "box" ? "Drag a box" : "Draw a shape"}</strong>
        <small>{draw.shape === "box" ? `Press on the map and drag across the ${brand.thing}s` : n < 3 ? `Tap the corners, at least ${3 - n} more` : "Tap more corners, or finish"}</small></p></header>
      <div className="row">
        {draw.shape === "area" && <><button type="button" className="btn" disabled={!n} onClick={() => onPath(draw.path.slice(0, -1))}><Icon name="undo" />Undo</button>
          <button type="button" className="btn primary" disabled={n < 3} onClick={onFinish}>Finish</button></>}
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
      </div>
    </section>
  );
}
