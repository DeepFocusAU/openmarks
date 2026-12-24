import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

/** A list that only makes the rows that can be seen, so a hundred thousand scroll like a hundred. It works inside whichever part of the page scrolls. */
/** Where a list was scrolled to, for coming back to it. */
export interface Spot { top: unknown; y: number }
export function VirtualList<T>({ items, row, empty, top, head, rows = 3.625, spot }: { items: T[]; /** Stays above the rows. */ head?: ReactNode; /** How high each is, in rem. */ rows?: number; spot?: Spot; row: (item: T, index: number) => ReactNode; empty: ReactNode; /** Goes back to the top when this changes. */ top: unknown }) {
  const list = useRef<HTMLUListElement>(null);
  const [tall, setTall] = useState(58);
  const [range, setRange] = useState<[number, number]>([0, 30]);
  const measure = () => {
    const el = list.current;
    if (!el) return;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize), t = Math.round(rem * rows);
    if (t !== tall) setTall(t);
    const above = -el.getBoundingClientRect().top, from = Math.max(0, Math.floor(above / t) - 8), to = Math.ceil((above + innerHeight) / t) + 8;
    setRange((old) => (old[0] === from && old[1] === to ? old : [from, to]));
  };
  useLayoutEffect(measure);
  useEffect(() => {
    // Scrolling doesn't bubble, so it's caught on its way down.
    addEventListener("scroll", measure, { capture: true, passive: true });
    addEventListener("resize", measure);
    return () => {
      removeEventListener("scroll", measure, { capture: true });
      removeEventListener("resize", measure);
    };
  });
  useLayoutEffect(() => {
    // In a small window the search and filters scroll with the list, so it isn't always the list itself.
    let box: Element | null | undefined = list.current?.parentElement;
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
    box?.scrollTo(0, spot && spot.top === top ? spot.y : 0);
    measure();
    if (!spot || !box) return;
    spot.top = top;
    const note = () => { spot.y = box!.scrollTop; };
    note();
    box.addEventListener("scroll", note, { passive: true });
    return () => box!.removeEventListener("scroll", note);
  }, [top, !items.length]);
  const from = Math.min(range[0], Math.max(0, items.length - 1)), some = items.slice(from, range[1]);
  return (
    <div className="scroll list">
      {items.length > 0 && head}
      {items.length ? (
        <ul ref={list} className="virtual" style={{ height: items.length * tall, "--rows": rows } as CSSProperties}>
          <li aria-hidden="true" style={{ height: from * tall }} />
          {some.map((t, i) => row(t, from + i))}
        </ul>
      ) : <div className="empty">{empty}</div>}
    </div>
  );
}
