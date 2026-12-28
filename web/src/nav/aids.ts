import type * as GeoJSON from "geojson";
import type { LngLat } from "../../../shared/geo.ts";
import { isSign } from "./symbols.ts";

/** What pipeline/navigation.py writes. Short names and lists, because a phone downloads it whole. */
export interface NavigationFile {
  /** Dates of the two sources. NSW Maritime's is empty if its files weren't used. */
  nsw: string;
  osm: string;
  points: [lng: number, lat: number, form: Form, kind: Kind, source: 1 | 2 | 3, more?: More][];
  /** Coordinates are hundred-thousandths of a degree, each after the first as the step from the one before. */
  shapes: [kind: Kind, source: 1 | 2 | 3, closed: 0 | 1, steps: number[], more?: More][];
}
export interface More {
  name?: string;
  /** Colour of the light when nothing else is known of it. Empty when not even that is. */
  lit?: "r" | "g" | "y" | "b" | "";
  lights?: Light[];
  top?: "up" | "down" | "square" | "top";
  /** Knots, metres and so on, as [name, value]. */
  facts?: [string, string][];
}
export interface Light {
  character?: string;
  group?: string;
  colour?: string;
  period?: string;
  height?: string;
  range?: string;
  from?: number;
  to?: number;
  along?: number;
}

export const GROUPS = { navAids: "Buoys, beacons and lights", navAnchoring: "Anchorages and moorings", navZones: "Speed, cable and restricted zones", navHazards: "Rocks, wrecks and obstructions", navFacilities: "Ramps, fuel and pump-outs" } as const;
export type Group = keyof typeof GROUPS;
export type Form = "pile" | "pole" | "light" | "major" | "lead" | "cone" | "can" | "pillar" | "spar" | "ball" | "board" | "post" | "mooring" | "anchor" | "hazard" | "facility";

const port = "Keep it on your left when heading into port or upstream, and on your right when heading out.";
const stbd = "Keep it on your right when heading into port or upstream, and on your left when heading out.";
/** What each kind is called, which switch shows it, and what it asks of a skipper. Australia uses IALA region A, with red to port. */
export const KINDS = {
  port: ["Port", "navAids", port], stbd: ["Starboard", "navAids", stbd],
  pport: ["Preferred channel to starboard", "navAids", "The channel divides here. The main one is to the right when heading into port."],
  pstbd: ["Preferred channel to port", "navAids", "The channel divides here. The main one is to the left when heading into port."],
  north: ["North cardinal", "navAids", "Pass to the north of it."], south: ["South cardinal", "navAids", "Pass to the south of it."],
  east: ["East cardinal", "navAids", "Pass to the east of it."], west: ["West cardinal", "navAids", "Pass to the west of it."],
  danger: ["Isolated danger", "navAids", "A danger is right here, with clear water around it."],
  safe: ["Safe water", "navAids", "Clear water all around it."],
  special: ["Special", "navAids", "Marks something particular here, such as an area, a pipeline or a race course."],
  lead: ["Lead", "navAids", "Line it up with its partner to stay in the channel."],
  light: ["Light", "navAids", ""], sector: ["Sector light", "navAids", "Its colour changes with your direction from it."],
  unknown: ["Marker", "navAids", "NSW Maritime's data doesn't say what this is."],
  anchorage: ["Anchorage", "navAnchoring", ""], berth: ["Anchor berth", "navAnchoring", ""],
  public: ["Public mooring", "navAnchoring", "Pink courtesy mooring, free for up to 24 hours, one boat at a time."],
  emergency: ["Emergency mooring", "navAnchoring", "Kept for police and Transport for NSW. Don't use it."],
  commercial: ["Commercial or club mooring", "navAnchoring", ""], private: ["Private mooring", "navAnchoring", ""], mooring: ["Mooring", "navAnchoring", ""],
  moorings: ["Mooring area", "navAnchoring", "Set aside for moored boats, so not a place to anchor."],
  noanchor: ["No anchoring", "navAnchoring", "Anchoring isn't allowed here."],
  speed4: ["4 knots maximum", "navZones", ""], speed8: ["8 knots maximum", "navZones", ""],
  cable: ["Submarine cable", "navZones", "Don't anchor or trawl near it."], pipeline: ["Submarine pipeline", "navZones", "Don't anchor or trawl near it."],
  restricted: ["Restricted area", "navZones", ""], caution: ["Caution area", "navZones", ""], military: ["Military practice area", "navZones", ""],
  lane: ["Shipping lane", "navZones", ""], farm: ["Marine farm", "navZones", ""], fairway: ["Fairway", "navZones", "Keep clear of ships, and don't anchor."], dumping: ["Dumping ground", "navZones", ""],
  rock: ["Rock", "navHazards", ""], wreck: ["Wreck", "navHazards", ""], obstruction: ["Obstruction", "navHazards", ""],
  ramp: ["Boat ramp", "navFacilities", ""], fuel: ["Fuel", "navFacilities", ""], pumpout: ["Pump-out", "navFacilities", ""],
} as const satisfies Record<string, readonly [string, Group, string]>;
export type Kind = keyof typeof KINDS;

const FORMS: Partial<Record<Form, string>> = { pile: "beacon", pole: "beacon", cone: "buoy", can: "buoy", pillar: "buoy", spar: "buoy", ball: "buoy", board: "board" };
const LETTERS: Record<string, string> = { white: "W", red: "R", green: "G", yellow: "Y", amber: "Y", orange: "Or", blue: "Bu", violet: "Vi" };
const RHYTHMS: Record<string, string> = {
  F: "steady", Fl: "flashing", LFl: "long flashes", Q: "quick flashing", VQ: "very quick flashing", UQ: "ultra quick flashing", IQ: "bursts of quick flashes", IVQ: "bursts of very quick flashes",
  Iso: "equal light and dark", Oc: "steady with short breaks", Mo: "Morse code", Al: "changing colour", FFl: "steady with flashes", FlLFl: "flashes then a long flash", "Q+LFl": "quick flashes then a long flash", "VQ+LFl": "very quick flashes then a long flash",
};
const colours = (l: Light) => (l.colour ?? "").split(";").map((c) => c.trim()).filter(Boolean);

/** The way a chart writes a light, such as "Fl(3)W 10s 38m 18M". */
export function lightCode(l: Light): string {
  const what = `${l.character ?? ""}${l.group ? `(${l.group})` : ""}${colours(l).map((c) => LETTERS[c] ?? "").join("")}`;
  return [what, l.period && `${l.period}s`, l.height && `${l.height}m`, l.range && `${l.range}M`].filter(Boolean).join(" ");
}
/** The same in words, such as "White, flashing 3 times every 10 s". */
export function lightWords(l: Light): string {
  const colour = colours(l).join(" and "), rhythm = l.character && (RHYTHMS[l.character] ?? l.character);
  const times = l.group && /^\d+$/.test(l.group) && +l.group > 1 ? ` ${l.group} times` : l.group && !/^1$/.test(l.group) ? ` (${l.group})` : "";
  const text = [colour, rhythm && `${rhythm}${times}${l.period ? ` every ${l.period} s` : ""}`].filter(Boolean).join(", ");
  return text && text[0]!.toUpperCase() + text.slice(1);
}
const LIT = { r: "Red light", g: "Green light", y: "Yellow light", b: "Blue light", "": "Lit" };

/** Something on the navigation overlay, as the chart shows and describes it. */
export interface Aid {
  id: number;
  at: LngLat;
  form: Form;
  kind: Kind;
  source: 1 | 2 | 3;
  more: More;
}
export const titleOf = ({ form, kind, more }: Pick<Aid, "form" | "kind" | "more">): string => {
  if (kind === "lead") return more.lit !== undefined || more.lights ? "Lead light" : "Lead";
  if (form === "major") return "Major light";
  const noun = KINDS[kind][1] === "navAids" && kind !== "light" && kind !== "sector" && kind !== "unknown" ? FORMS[form] : undefined;
  return noun ? `${KINDS[kind][0]} ${noun}` : KINDS[kind][0];
};
/** Each line that's known about it, as a label and a value. */
export function factsOf({ more }: Pick<Aid, "more">): [string, string][] {
  const lights = more.lights?.map((l): [string, string] => {
    const sector = l.from !== undefined && l.to !== undefined ? `, on bearings of ${l.from}° to ${l.to}° towards it` : "";
    const reach = [l.range && `${l.range} nm range`, l.height && `${l.height} m high`].filter(Boolean).join(", ");
    return ["Light", `${lightWords(l) || "Lit"}${sector}${reach ? `. ${reach[0]!.toUpperCase()}${reach.slice(1)}` : ""}`];
  }) ?? (more.lit !== undefined ? [["Light", LIT[more.lit]] as [string, string]] : []);
  return [...lights, ...(more.facts ?? [])];
}
export const sourceOf = (source: 1 | 2 | 3, file: Pick<NavigationFile, "nsw" | "osm">) =>
  source === 1 ? `NSW Maritime, ${file.nsw}` : source === 2 ? `OpenStreetMap, ${file.osm}` : `NSW Maritime, with details from OpenStreetMap, ${file.osm}`;

/** The zoom level each thing appears from, so that a view of the whole coast shows lighthouses and not every beacon. */
function zoomOf(form: Form, kind: Kind, more: More): number {
  if (form === "major") return 5;
  if (kind === "unknown") return 13;
  if (Math.max(0, ...(more.lights ?? []).map((l) => parseFloat(l.range ?? "0") || 0)) >= 10) return 7;
  if (form === "facility") return 11;
  return more.lights || more.lit !== undefined || form === "anchor" ? 9 : 10;
}
/** Which of two things that would touch is drawn first. Lower wins. */
const order = (form: Form, kind: Kind, more: More) => (form === "major" ? 0 : kind === "danger" ? 1 : more.lights ? 2 : more.lit !== undefined ? 3 : form === "facility" ? 7 : kind === "unknown" ? 9 : 5);

/** The name of a symbol, which says everything needed to draw it: see symbols.ts. */
export const symbolOf = (form: Form, kind: Kind, more: More): string => {
  const colour = more.lights?.flatMap(colours)[0], lit = more.lights || more.lit !== undefined ? (colour ? { red: "r", green: "g", yellow: "y", amber: "y", orange: "y", blue: "b" }[colour] ?? "w" : more.lit || "w") : "";
  return ["nav", form, kind, more.top ?? "", lit].join("/");
};

export interface Navigation {
  nsw: string;
  osm: string;
  aids: Aid[];
  points: GeoJSON.FeatureCollection;
  shapes: GeoJSON.FeatureCollection;
}
export function readNavigation(file: NavigationFile): Navigation {
  const aids = file.points.map(([lng, lat, form, kind, source, more = {}], id): Aid => ({ id, at: [lng, lat], form, kind, source, more }));
  const points = aids.map(({ id, at, form, kind, more }): GeoJSON.Feature => ({
    type: "Feature", geometry: { type: "Point", coordinates: at },
    properties: { id, icon: symbolOf(form, kind, more), sign: isSign(kind), group: KINDS[kind][1], from: zoomOf(form, kind, more), order: order(form, kind, more), light: more.lights?.map(lightCode).find((c) => c.length > 1) ?? "", name: KINDS[kind][1] === "navAnchoring" ? more.name ?? "" : "" },
  }));
  const shapes = file.shapes.map(([kind, source, closed, steps, more = {}]): GeoJSON.Feature => {
    const line: LngLat[] = [];
    for (let i = 0, x = 0, y = 0; i < steps.length; i += 2) line.push([(x += steps[i]!) / 1e5, (y += steps[i + 1]!) / 1e5]);
    return {
      type: "Feature", geometry: closed ? { type: "Polygon", coordinates: [line] } : { type: "LineString", coordinates: line },
      properties: { kind, group: KINDS[kind][1], source, name: more.name ?? "", facts: (more.facts ?? []).map((f) => f.join(": ")).join(". "), label: kind === "speed4" ? "4 kn" : kind === "speed8" ? "8 kn" : more.name ?? KINDS[kind][0] },
    };
  });
  return { nsw: file.nsw, osm: file.osm, aids, points: { type: "FeatureCollection", features: points }, shapes: { type: "FeatureCollection", features: shapes } };
}

let loading: Promise<Navigation> | undefined;
/** The file is its own script, fetched the first time the overlay is shown, and part of the phone apps so that it works offline. */
export const navigation = () => (loading ??= import("./navigation.json?raw").then((m) => readNavigation(JSON.parse(m.default) as NavigationFile)).catch((e: unknown) => {
  loading = undefined;
  throw e;
}));
