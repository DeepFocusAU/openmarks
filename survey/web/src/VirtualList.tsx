import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** A list that only makes the rows that can be seen, so a hundred thousand scroll like a hundred. It works inside whichever part of the page scrolls. */
export function VirtualList<T>({ items, row, empty, top }: { items: T[]; row: (item: T, index: number) => ReactNode; empty: ReactNode; /** Goes back to the top when this changes. */ top: unknown }) {
  const list = useRef<HTMLUListElement>(null);
  const [tall, setTall] = useState(58);
  const [range, setRange] = useState<[number, number]>([0, 30]);
  const measure = () => {
    const el = list.current;
    if (!el) return;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize), t = Math.round(rem * 3.625);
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
  useEffect(() => { list.current?.closest(".scroll")?.scrollTo(0, 0); }, [top]);
  const from = Math.min(range[0], Math.max(0, items.length - 1)), some = items.slice(from, range[1]);
  return (
    <div className="scroll list">
      {items.length ? (
        <ul ref={list} className="virtual" style={{ height: items.length * tall }}>
          <li aria-hidden="true" style={{ height: from * tall }} />
          {some.map((t, i) => row(t, from + i))}
        </ul>
      ) : <div className="empty">{empty}</div>}
    </div>
  );
}
