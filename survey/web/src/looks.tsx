import type { Mark, MarkType } from "../../../shared/types.ts";
import { PALETTES, type ChartMark, type DepthScale } from "../../../web/src/chart.ts";
import { GLYPHS, symbolUrl } from "../../../web/src/symbols.ts";
import type { Target, Technology } from "../../shared/types.ts";
import type { Dataset } from "./library.ts";
import { colourOf, GREY, pathOf, type Categories } from "./paths.ts";

export { colourOf, GREY, pathOf, type Categories };

/** Symbols for what a target turned out to be. Its colour comes from its category. */
Object.assign(GLYPHS, {
  unknown: { color: "#5b6b78", draw: `<path d="M12.300 13.200a3.800 3.800 0 1 1 5.600 3.300c-1.300.7-1.900 1.300-1.900 2.700" stroke="INK" stroke-width="2.300" stroke-linecap="round"/><circle cx="16" cy="22.600" r="1.500" fill="INK"/>` },
  rock: { color: "#5b6b78", draw: `<path d="M7.500 21.500l3.200-7.200 4.300-4.300 5.200 2.200 4.300 9.300z" fill="INK"/>` },
  nothing: { color: "#5b6b78", draw: `<path d="M11 11l10 10M21 11 11 21" stroke="INK" stroke-width="2.600" stroke-linecap="round"/>` },
  cleared: { color: "#5b6b78", draw: `<g transform="rotate(-18 16 16)"><path d="M7 16.500h18l-3 5.500H10z" fill="INK"/></g><path d="M9 9l14 14" stroke="BASE" stroke-width="5"/><path d="M9 9l14 14" stroke="INK" stroke-width="2.200" stroke-linecap="round"/>` },
});
type Glyph = "wreck" | "reef" | "rock" | "nothing" | "unknown" | "cleared";
const glyphOf = (t: Pick<Target, "outcome" | "notWreck">): Glyph => (t.outcome === "" ? (t.notWreck ? "cleared" : "unknown") : t.outcome);

export const Mark1 = ({ target: t, categories }: { target: Target; categories: Categories }) => (
  <img className="symbol" src={symbolUrl(glyphOf(t) as MarkType, t.outcome !== "" || t.notWreck, undefined, colourOf(t, categories))} alt="" width={28} height={28} />
);
export const Glyphs = ({ list }: { list: [Glyph, string][] }) => (
  <ul className="legend">{list.map(([g, name]) => <li key={g}><img className="symbol" src={symbolUrl(g as MarkType, g !== "unknown")} alt="" width={28} height={28} />{name}</li>)}</ul>
);
/** A target in the form the OpenMarks chart draws. */
export const chartMark = (t: Target, c: Categories): ChartMark => ({ id: t.id, name: t.name, lat: t.lat, lng: t.lng, type: glyphOf(t) as MarkType, confirmed: t.outcome !== "" || t.notWreck, color: colourOf(t, c) }) as ChartMark;
/** And in the form its export and Go to position use. */
export const asMark = (t: Target): Mark => ({
  id: t.id, name: t.name, lat: t.lat, lng: t.lng, depth: t.depth, type: t.outcome === "wreck" ? "wreck" : t.outcome === "reef" ? "reef" : "other", confirmed: t.outcome !== "", description: t.description, notes: t.notes, links: t.links, extra: t.extra,
  origin: t.source, collectionIds: [], photoIds: t.photoIds, documents: t.documents, createdAt: t.createdAt, updatedAt: t.updatedAt,
}) as unknown as Mark;

export const TECHNOLOGY: Record<Technology, { name: string; color: string }> = {
  multibeam: { name: "Multibeam", color: "#0a66c2" }, "side scan": { name: "Side scan sonar", color: "#b35c00" }, magnetometer: { name: "Magnetometer", color: "#8a2fb8" }, "single beam": { name: "Single beam sounder", color: "#0f7c8a" },
  lidar: { name: "Lidar", color: "#2f7d32" }, satellite: { name: "Satellite", color: "#a1343c" }, "sub-bottom": { name: "Sub-bottom profiler", color: "#6b4a2b" }, diver: { name: "Divers", color: "#c2185b" }, other: { name: "Other", color: "#4b5b67" },
};

/** Palettes for a data set. Depths use the chart's. Other values, which can go either way from normal, start with one that shows both. */
export const VALUE_PALETTES: Record<string, { name: string; colours: readonly string[] }> = {
  both: { name: "Blue to red", colours: ["#123f8c", "#3b7ec9", "#9cc7e8", "#f3f3ee", "#f3b48a", "#d3573a", "#7e1020"] },
  viridis: { name: "Viridis", colours: [...PALETTES.viridis].reverse() }, turbo: { name: "Turbo", colours: [...PALETTES.turbo].reverse() }, grey: { name: "Grey", colours: ["#101214", "#f4f4f2"] }, copper: { name: "Copper", colours: ["#120a04", "#7a4a1c", "#d99a4e", "#ffe9c4"] },
};
/** Which colours a data set is drawn in, and the values at the first and last of them. */
export function drawnIn(d: Dataset, chart: DepthScale | null): { colours: readonly string[]; from: number; to: number } {
  const n = d.facts.numbers, look = d.facts.look ?? {};
  if (!n) return { colours: ["#0a66c2", "#0a66c2"], from: 0, to: 1 };
  if (d.kind === "depth") {
    const [top, bottom] = look.range ?? (chart ? [chart.stops[0]!.depth, chart.stops.at(-1)!.depth] : [-n.high, -n.low]);
    return { colours: PALETTES[(look.palette ?? "") as keyof typeof PALETTES] ?? chart?.stops.map((s) => s.color) ?? PALETTES.relief, from: -top, to: -Math.max(bottom, top + 0.5) };
  }
  const reach = n.low < 0 && n.high > 0 ? Math.max(-n.low, n.high) : 0, [from, to] = look.range ?? (reach ? [-reach, reach] : [n.low, n.high]);
  return { colours: (VALUE_PALETTES[look.palette ?? (d.facts.unit === "°" ? "viridis" : "")] ?? VALUE_PALETTES.both!).colours, from, to: to > from ? to : from + 1 };
}
const round = (v: number, span: number) => (span < 1 ? v.toFixed(3) : span < 20 ? v.toFixed(1) : Math.round(v).toLocaleString("en-AU"));
/** A measurement as people write it: depths as metres down, and anything else in its own unit. */
export const measured = (v: number, d: Pick<Dataset, "kind" | "facts">) => (d.kind === "depth" ? (v > 0 ? `${v.toFixed(1)} m above` : `${(-v).toFixed(-v < 100 ? 1 : 0)} m`) : `${round(v, (d.facts.numbers?.max ?? 100) - (d.facts.numbers?.min ?? 0))}${d.facts.unit && ` ${d.facts.unit}`}`);
export const area = (m2: number) => (m2 >= 1e6 ? `${(m2 / 1e6).toFixed(m2 < 1e7 ? 2 : 1)} km²` : m2 >= 1e4 ? `${(m2 / 1e4).toFixed(1)} ha` : `${Math.round(m2)} m²`);
export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-AU")} ${n === 1 ? one : many}`;
export const day = (iso: string) => new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
