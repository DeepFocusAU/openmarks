import { useRef } from "react";

export type Sheet = "low" | "half" | "full";

/** On a phone, the panel is a sheet that can be dragged or tapped between three heights. */
export function SheetHandle({ sheet, onSheet }: { sheet: Sheet; onSheet: (s: Sheet) => void }) {
  const start = useRef<number | null>(null);
  const order: Sheet[] = ["low", "half", "full"];
  return (
    <button type="button" className="sheet-handle" aria-label={sheet === "full" ? "Shrink the panel" : "Enlarge the panel"}
      onPointerDown={(e) => { start.current = e.clientY; e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerUp={(e) => {
        const dy = start.current === null ? 0 : e.clientY - start.current;
        start.current = null;
        if (Math.abs(dy) < 12) return;
        const next = order.indexOf(sheet) + (dy < 0 ? 1 : -1) * (Math.abs(dy) > innerHeight * 0.4 ? 2 : 1);
        onSheet(order[Math.max(0, Math.min(2, next))]!);
        e.currentTarget.dataset.dragged = "1";
      }}
      onClick={(e) => {
        if (e.currentTarget.dataset.dragged) return void delete e.currentTarget.dataset.dragged;
        onSheet(sheet === "low" ? "half" : sheet === "half" ? "full" : "low");
      }}><span /></button>
  );
}
