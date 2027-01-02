import type { CoordFormat } from "../../shared/coords.ts";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Collection, Mark, MarkType } from "../../shared/types.ts";
import { symbolUrl } from "./symbols.ts";

const ICONS = {
  plus: "M12 5v14M5 12h14", close: "M6 6l12 12M18 6 6 18", back: "M15 5l-7 7 7 7", search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM16.500 16.500 21 21",
  file: "M6 3h8l5 5v13H6zM14 3v5h5M9 13h6M9 17h6", swap: "M7 4 3 8l4 4M3 8h14M17 12l4 4-4 4M21 16H7", place: "M12 21s7-6.200 7-11.500a7 7 0 1 0-14 0C5 14.800 12 21 12 21ZM12 7a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5",
  layers: "M12 3 3 8l9 5 9-5-9-5ZM3 13l9 5 9-5", ruler: "M3 16 16 3l5 5L8 21l-5-5ZM7 12l2 2M10 9l2 2M13 6l2 2", target: "M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10ZM12 2v5M12 17v5M2 12h5M17 12h5",
  fit: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5", zoomIn: "M12 6v12M6 12h12", zoomOut: "M6 12h12", user: "M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM4 21c0-4 3.500-6 8-6s8 2 8 6",
  panel: "M4 5h16v14H4zM10 5v14", undo: "M9 6 4 11l5 5M4 11h10a6 6 0 0 1 0 12", trash: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13", edit: "M4 20l1-4L16 5l3 3L8 19l-4 1Z",
  download: "M12 4v11M7 11l5 5 5-5M5 20h14", upload: "M12 16V5M7 9l5-5 5 5M5 20h14", check: "M5 12.500 10 17 19 7",
  phone: "M7 3h10v18H7zM11 18h2",
  share: "M18 3a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5ZM6 9.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5ZM18 16a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5ZM8.200 10.800l7.600-4.100M8.200 13.200l7.600 4.100",
  locate: "M20.500 3.500 3 10.800l7.300 2.900 2.900 7.300Z",
  box: "M4 7V5h3M10.500 5h3M17 5h3v2M20 10.500v3M20 17v2h-3M13.500 19h-3M7 19H4v-2M4 13.500v-3", select: "M4 8V5h3M11 5h3M18 5h2v3M4 12v3M4 19h3M11 11l10 3.500-4.500 1.700L14.700 21Z", shape: "M5 18 7 6l11-2 2 10-8 6Z", move: "M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3",
  copy: "M9 9h11v11H9zM15 9V4H4v11h5", filter: "M4 6h16M7 12h10M10 18h4",
  up: "M5 15l7-7 7 7", down: "M5 9l7 7 7-7", north: "M12 3 17 20l-5-3.500L7 20Z", sliders: "M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4",
  eye: "M2 12s3.600-6.500 10-6.500S22 12 22 12s-3.600 6.500-10 6.500S2 12 2 12ZM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z", eyeOff: "M4 4l16 16M9.500 5.800A10.500 10.500 0 0 1 12 5.500c6.400 0 10 6.500 10 6.500a17 17 0 0 1-3 3.700M6 7.600A17 17 0 0 0 2 12s3.600 6.500 10 6.500c1.600 0 3-.4 4.200-1M9.900 9.900a3 3 0 0 0 4.200 4.200",
  buoy: "M10 9h4l2.500 8h-9zM12 9V6M10 3h4v3h-4zM3 17h18M3 21c2 0 2-1.200 4.500-1.200S10 21 12 21s2-1.200 4.500-1.200S19 21 21 21",
  cube: "M12 3 4 7.500v9L12 21l8-4.500v-9L12 3ZM4 7.500l8 4.500 8-4.500M12 12v9",
} as const;
/** Whether the panel is a sheet at the bottom. The same width is in style.css. */
export const isPhone = () => matchMedia("(max-width: 560px)").matches;
export type IconName = keyof typeof ICONS;
export const Icon = ({ name }: { name: IconName }) => (
  <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[name]} /></svg>
);
/** Switches every position between degrees and decimal minutes (DDM) and decimal degrees (DD). */
export const FormatToggle = ({ coords, onChange }: { coords: CoordFormat; onChange: (f: CoordFormat) => void }) => {
  const other = coords === "ddm" ? "dd" : "ddm", label = `Show positions in ${other === "dd" ? "decimal degrees" : "degrees and decimal minutes"}`;
  return <button type="button" className="format" aria-label={label} title={label} onClick={() => onChange(other)}>{coords.toUpperCase()}<Icon name="swap" /></button>;
};
export const GoogleLogo = () => (
  <svg viewBox="0 0 48 48" width={20} height={20} aria-hidden="true">
    <path fill="#EA4335" d="M24 9.500c3.540 0 6.710 1.220 9.210 3.600l6.850-6.850C35.900 2.380 30.470 0 24 0 14.620 0 6.510 5.380 2.560 13.220l7.980 6.190C12.430 13.720 17.740 9.500 24 9.500z" />
    <path fill="#4285F4" d="M46.980 24.550c0-1.570-.15-3.090-.38-4.550H24v9.020h12.940c-.58 2.960-2.260 5.480-4.780 7.180l7.730 6c4.510-4.180 7.090-10.360 7.090-17.650z" />
    <path fill="#FBBC05" d="M10.530 28.590c-.48-1.450-.76-2.990-.76-4.590s.27-3.140.76-4.590l-7.980-6.190C.92 16.460 0 20.120 0 24c0 3.880.92 7.540 2.560 10.780l7.970-6.190z" />
    <path fill="#34A853" d="M24 48c6.480 0 11.930-2.130 15.890-5.810l-7.730-6c-2.150 1.450-4.920 2.300-8.160 2.300-6.260 0-11.570-4.220-13.470-9.910l-7.980 6.190C6.510 42.620 14.620 48 24 48z" />
  </svg>
);
export const Symbol = ({ type, confirmed, color }: { type: MarkType; confirmed: boolean; color?: string | null }) => (
  <img className="symbol" src={symbolUrl(type, confirmed, undefined, color)} alt="" width={28} height={28} />
);
/** The colours a mark takes from its collections. The first collection with a colour decides. */
export const lookOf = (m: Mark, collections: Collection[]) => {
  const mine = collections.filter((c) => m.collectionIds.includes(c.id));
  return { color: mine.find((c) => c.color)?.color ?? null, label: mine.find((c) => c.labelColor)?.labelColor ?? null };
};
export const CollectionsContext = createContext<Collection[]>([]);
export const MarkSymbol = ({ mark }: { mark: Mark }) => <Symbol type={mark.type} confirmed={mark.confirmed} color={lookOf(mark, useContext(CollectionsContext)).color} />;

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
  }, []);
  return (
    <dialog ref={ref} aria-label={title} onClose={onClose} onMouseDown={(e) => e.target === ref.current && ref.current!.close()}>
      <div className="dialog-body">
        <header className="dialog-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={() => ref.current!.close()}><Icon name="close" /></button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

export const Problem = ({ text }: { text: string | null }) => (text ? <p className="problem" role="alert">{text}</p> : null);

export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([v, text]) => <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>{text}</button>)}
    </div>
  );
}
export const Toggle = ({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }) => (
  <label className="toggle">
    <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    <span>{label}{hint && <small>{hint}</small>}</span>
  </label>
);
export const Slider = ({ label, value, min, max, step = 1, text, onChange }: { label: string; value: number; min: number; max: number; step?: number; text: string; onChange: (v: number) => void }) => (
  <label className="slider">
    <span>{label}<b>{text}</b></span>
    <input type="range" min={min} max={max} step={step} value={value} aria-valuetext={text} onChange={(e) => onChange(Number(e.target.value))} />
  </label>
);

/** The box is selected first, which the older way of copying needs. Browsers only offer the newer one on https. */
const copy = async (link: string) => {
  try {
    await navigator.clipboard.writeText(link);
    return true;
  } catch {
    return document.execCommand("copy");
  }
};

/** A web address with a button that copies it. */
export function LinkBox({ label, link }: { label: string; link: string }) {
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  return (
    <div className="row">
      <input ref={box} readOnly aria-label={label} value={link} onFocus={(e) => e.target.select()} />
      <button type="button" className="btn" aria-label={`Copy ${label[0]!.toLowerCase()}${label.slice(1)}`} onClick={() => { box.current!.select(); copy(link).then(setCopied, () => {}); }}>{copied ? "Copied" : "Copy"}</button>
    </div>
  );
}
