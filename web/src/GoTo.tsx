import { useEffect, useMemo, useState, type ReactNode } from "react";
import { formatPosition, parseCoord, parsePosition, type CoordFormat } from "../../shared/coords.ts";
import type { LngLat } from "../../shared/geo.ts";
import type { Mark, Place } from "../../shared/types.ts";
import { api } from "./api.ts";
import { brand } from "./brand.ts";
import { typeLabel } from "./symbols.ts";
import { Dialog, FormatToggle, Icon, MarkSymbol, Problem } from "./ui.tsx";

interface Props {
  marks: Mark[];
  coords: CoordFormat;
  onCoords: (f: CoordFormat) => void;
  /** The middle of the chart, which decides between places that share a name. */
  centre: LngLat | null;
  onGo: (p: LngLat) => void;
  onMark: (m: Mark) => void;
  onClose: () => void;
  /** How to show what's found, when it isn't OpenMarks' own marks. */
  look?: (m: Mark) => { icon: ReactNode; detail: string };
}
interface Result { key: string; icon: ReactNode; title: string; detail: string; go: () => void }

const markLook = (m: Mark) => ({ icon: <MarkSymbol mark={m} />, detail: `Your mark, ${typeLabel(m.type).toLowerCase()}` });
export function GoToDialog({ marks, coords, onCoords, centre, onGo, onMark, onClose, look = markLook }: Props) {
  const [text, setText] = useState("");
  const [places, setPlaces] = useState<{ q: string; found: Place[]; problem?: string } | null>(null);
  const q = text.trim();
  const at = useMemo(() => parsePosition(q), [q]);

  useEffect(() => {
    if (at || q.length < 2) return;
    const abort = new AbortController();
    const wait = setTimeout(() => {
      api.places(q, centre, abort.signal).then((found) => setPlaces({ q, found }), (e: Error) => e.name !== "AbortError" && setPlaces({ q, found: [], problem: e.message }));
    }, 150);
    return () => { clearTimeout(wait); abort.abort(); };
    // The chart doesn't move while this is open.
  }, [q, at]);

  const go = (p: LngLat) => { onGo(p); onClose(); };
  const results: Result[] = [];
  if (at) {
    const spots = [at];
    // Many people leave the S off, which would land them in the northern hemisphere.
    if (at.lat > 0 && !/[nsew+-]/i.test(q.replace(/\b(?:lat|long?|lng|latitude|longitude|degrees?|deg|minutes?|mins?|seconds?|secs?)\b/gi, ""))) spots[centre && centre[1] < 0 ? "unshift" : "push"]({ ...at, lat: -at.lat });
    for (const p of spots) results.push({ key: `${p.lat}`, icon: <Icon name="target" />, title: formatPosition(p.lat, p.lng, coords), detail: `Position, ${p.lat < 0 ? "southern" : "northern"} hemisphere`, go: () => go([p.lng, p.lat]) });
  } else if (q) {
    const words = q.toLowerCase().split(/\s+/);
    const starts = (m: Mark) => (m.name.toLowerCase().startsWith(q.toLowerCase()) ? 0 : 1);
    for (const m of marks.filter((m) => words.every((w) => m.name.toLowerCase().includes(w))).sort((a, b) => starts(a) - starts(b)).slice(0, 5))
      results.push({ key: `m${m.id}`, ...look(m), title: m.name, go: () => { onMark(m); onClose(); } });
    if (q.length > 1) for (const p of places?.found ?? []) results.push({ key: `p${p.lat},${p.lng},${p.kind}`, icon: <Icon name="place" />, title: p.name, detail: p.near ? `${p.kind} near ${p.near}` : p.kind, go: () => go([p.lng, p.lat]) });
  }
  const settled = at || q.length < 2 || places?.q === q;

  return (
    <Dialog title="Go to position" onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); if (settled) results[0]?.go(); }}>
        <label className="field"><span>Find a {brand.thing}, place or position</span><input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Long Reef, or 33 24.9 S 151 21 E" autoFocus autoComplete="off" /></label>
        {results.length > 0 && (
          <ul className="results">
            {results.map((r) => <li key={r.key}><button type="button" onClick={r.go}>{r.icon}<span>{r.title}<small>{r.detail}</small></span></button></li>)}
          </ul>
        )}
        {!at && places && places.found.length > 0 && q.length > 1 && <small className="credit">Place names © OpenStreetMap contributors, Overture Maps Foundation</small>}
        {q && settled && !results.length && <Problem text={places?.problem ?? "Nothing matches. Check the spelling, or enter a position such as 33 24.9 S 151 21 E or -33.415, 151.35. UTM works too, such as 56H 334873 6252266."} />}
      </form>
      <PositionFields coords={coords} onCoords={onCoords} centre={centre} onGo={go} />
    </Dialog>
  );
}

/** Latitude and longitude in their own boxes, laid out for the chosen format. */
function PositionFields({ coords, onCoords, centre, onGo }: { coords: CoordFormat; onCoords: (f: CoordFormat) => void; centre: LngLat | null; onGo: (p: LngLat) => void }) {
  const [v, setV] = useState(() => ({
    lat: "", lng: "", latDeg: "", latMin: "", lngDeg: "", lngMin: "", ns: centre && centre[1] > 0 ? "N" : "S", ew: centre && centre[0] < 0 ? "W" : "E",
  }));
  const [problem, setProblem] = useState<string | null>(null);
  const read = () => {
    const [lat, lng] = coords === "dd" ? [v.lat, v.lng] : [`${v.latDeg} ${v.latMin || 0} ${v.ns}`, `${v.lngDeg} ${v.lngMin || 0} ${v.ew}`];
    return { lat: parseCoord(lat, "lat"), lng: parseCoord(lng, "lng") };
  };
  /** Carries what has been typed across to the other format. */
  const swap = (f: CoordFormat) => {
    const p = read();
    if (p.lat !== null && p.lng !== null) {
      const [la, ln] = formatPosition(p.lat, p.lng, "ddm").split(", ").map((s) => s.match(/(\d+)° ([\d.]+)' (\w)/)!) as [RegExpMatchArray, RegExpMatchArray];
      setV({ lat: String(+p.lat.toFixed(6)), lng: String(+p.lng.toFixed(6)), latDeg: la[1]!, latMin: la[2]!, ns: la[3]!, lngDeg: ln[1]!, lngMin: ln[2]!, ew: ln[3]! });
    }
    setProblem(null);
    onCoords(f);
  };
  const box = (key: keyof typeof v, label: string, placeholder: string) => (
    <input className="mono" aria-label={label} placeholder={placeholder} value={v[key]} inputMode={coords === "dd" ? "text" : "decimal"} autoComplete="off" onChange={(e) => { setV({ ...v, [key]: e.target.value }); setProblem(null); }} />
  );
  const side = (key: "ns" | "ew", label: string, options: string[]) => (
    <select aria-label={label} value={v[key]} onChange={(e) => setV({ ...v, [key]: e.target.value })}>{options.map((o) => <option key={o}>{o}</option>)}</select>
  );
  return (
    <form className="form position-fields" onSubmit={(e) => {
      e.preventDefault();
      const { lat, lng } = read();
      if (lat === null) return setProblem(coords === "dd" ? "Latitude should be between -90 and 90, such as -33.41500." : "Latitude should be 0 to 90 degrees, with minutes under 60.");
      if (lng === null) return setProblem(coords === "dd" ? "Longitude should be between -180 and 180, such as 151.35000." : "Longitude should be 0 to 180 degrees, with minutes under 60.");
      onGo([lng, lat]);
    }}>
      <header><h3>Or enter latitude and longitude</h3><FormatToggle coords={coords} onChange={swap} /></header>
      {coords === "dd" ? (
        <>
          <div className="coord"><span>Latitude</span>{box("lat", "Latitude", "-33.41500")}<i>°</i></div>
          <div className="coord"><span>Longitude</span>{box("lng", "Longitude", "151.35000")}<i>°</i></div>
          <small className="credit">South and west are negative.</small>
        </>
      ) : (
        <>
          <div className="coord"><span>Latitude</span>{box("latDeg", "Latitude degrees", "33")}<i>°</i>{box("latMin", "Latitude minutes", "24.900")}<i>'</i>{side("ns", "North or south", ["S", "N"])}</div>
          <div className="coord"><span>Longitude</span>{box("lngDeg", "Longitude degrees", "151")}<i>°</i>{box("lngMin", "Longitude minutes", "21.000")}<i>'</i>{side("ew", "East or west", ["E", "W"])}</div>
        </>
      )}
      <Problem text={problem} />
      <button className="btn primary">Go to position</button>
    </form>
  );
}
