import proj4 from "proj4";
import { projection } from "../../../../shared/projections.ts";

/** A place as a fraction of the whole Web Mercator world, from its north west corner. */
export type World = [number, number];
export const EARTH = 40075016.686;
export const toWorld = (lng: number, lat: number): World => {
  const s = Math.sin((lat * Math.PI) / 180);
  return [lng / 360 + 0.5, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
};
export const fromWorld = ([x, y]: World): [number, number] => [(x - 0.5) * 360, (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI];
/** How many metres on the ground the width of the world is worth at this distance down it. */
export const metresAt = (y: number) => EARTH / Math.cosh(Math.PI * (1 - 2 * y));

export interface System { epsg: number; name: string; group: string }
const zones = (group: string, name: string, base: number, from: number, to: number): System[] =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ epsg: base + from + i, name: `${name} zone ${from + i}`, group }));
/** What can be chosen when a file doesn't say. */
export const SYSTEMS: System[] = [
  { epsg: 4326, name: "Latitude and longitude, WGS84 or GDA2020", group: "Degrees" }, { epsg: 4283, name: "Latitude and longitude, GDA94", group: "Degrees" }, { epsg: 4202, name: "Latitude and longitude, AGD66", group: "Degrees" },
  ...zones("GDA2020", "MGA2020", 7800, 49, 58), ...zones("GDA94", "MGA94", 28300, 49, 58), ...zones("WGS84", "UTM south", 32700, 1, 60), ...zones("WGS84 north", "UTM north", 32600, 1, 60),
  ...zones("AGD66", "AMG66", 20200, 49, 58), { epsg: 3857, name: "Web Mercator", group: "Other" }, { epsg: 3308, name: "NSW Lambert, GDA94", group: "Other" }, { epsg: 8058, name: "NSW Lambert, GDA2020", group: "Other" },
  { epsg: 3111, name: "VicGrid94", group: "Other" }, { epsg: 7899, name: "VicGrid2020", group: "Other" }, { epsg: 3577, name: "Australian Albers, GDA94", group: "Other" }, { epsg: 9473, name: "Australian Albers, GDA2020", group: "Other" },
];
/** Australia has moved 1.8 m since GDA94 was set, which is enough to miss a small wreck. Charts here are in WGS84, taken as equal to GDA2020. */
const FROM_GDA94 = " +towgs84=0.06155,-0.01087,-0.04019,0.0394924,0.0327221,0.0328979,-0.009994";
const FROM_AGD66 = " +towgs84=-117.808,-51.536,137.784,0.303,0.446,0.234,-0.29";
/** The older the datum, the more it matters to say how it differs. */
export function definition(epsg: number): string | null {
  if (epsg === 4202) return `+proj=longlat +ellps=aust_SA${FROM_AGD66} +no_defs`;
  if (epsg >= 20248 && epsg <= 20258) return `+proj=utm +zone=${epsg - 20200} +south +ellps=aust_SA${FROM_AGD66} +units=m +no_defs`;
  const def = projection(epsg);
  if (!def || def.startsWith("EPSG:")) return def;
  const old = epsg === 4283 || epsg === 4939 || (epsg >= 28346 && epsg <= 28359) || [3577, 3308, 3111].includes(epsg);
  return old ? def.replace("+datum=WGS84", "+ellps=GRS80").replace(" +no_defs", `${FROM_GDA94} +no_defs`) : def;
}
export const isDegrees = (epsg: number) => !!definition(epsg)?.includes("longlat");

/** Turns positions in a file into places in the world, and back. */
export function converter(epsg: number): { to: (x: number, y: number) => World; from: (p: World) => [number, number] } {
  const def = definition(epsg);
  if (!def) throw new Error(`OpenSurvey doesn't know the coordinate system EPSG:${epsg}.`);
  if (def === "+proj=longlat +datum=WGS84 +no_defs") return { to: toWorld, from: fromWorld };
  const p = proj4(def, "EPSG:4326");
  return {
    to(x, y) {
      const [lng, lat] = p.forward([x, y]) as [number, number];
      return toWorld(lng, lat);
    },
    from: (w) => p.inverse(fromWorld(w)) as [number, number],
  };
}

/** The likeliest system for some positions, taking the zone from where the map is. Null when nothing fits. */
export function guessSystem(x: number, y: number, near: [number, number]): number | null {
  if (Math.abs(x) <= 180 && Math.abs(y) <= 90) return 4326;
  if (x > 100_000 && x < 900_000 && y > 0 && y < 10_000_000) {
    const zone = Math.min(60, Math.floor((near[0] + 180) / 6) + 1);
    if (near[1] >= 0) return 32600 + zone;
    return zone >= 49 && zone <= 58 ? 7800 + zone : 32700 + zone;
  }
  return Math.abs(x) <= 20037509 && Math.abs(y) <= 20037509 && Math.abs(x) > 1e6 ? 3857 : null;
}
/** The system described by the .prj file that often comes beside another. */
export function readPrj(text: string): number | null {
  const id = [...text.matchAll(/(?:AUTHORITY|ID)\["EPSG",\s*"?(\d+)"?\]/gi)].at(-1)?.[1];
  if (id && definition(Number(id))) return Number(id);
  const zone = /zone[_ ](\d+)([NS])?/i.exec(text), n = Number(zone?.[1]);
  const degrees = !/^\s*PROJ/i.test(text);
  if (/GDA_?2020/i.test(text)) return degrees ? 4326 : n ? 7800 + n : null;
  if (/GDA_?(19)?94/i.test(text)) return degrees ? 4283 : n ? 28300 + n : null;
  if (/AGD_?(19)?66|Australian_1966/i.test(text)) return degrees ? 4202 : n ? 20200 + n : null;
  if (/Web_Mercator|Pseudo-Mercator/i.test(text)) return 3857;
  if (/WGS_?(19)?84/i.test(text)) return degrees ? 4326 : n ? (/south|\dS\b/i.test(text) || zone?.[2]?.toUpperCase() === "S" ? 32700 : 32600) + n : null;
  return null;
}

/** A distance between lines that gives about 15 of them. */
export function usualEvery(span: number) {
  const rough = span / 15, ten = 10 ** Math.floor(Math.log10(rough || 1));
  return Number(([1, 2, 5, 10].find((k) => k * ten >= rough * 0.8)! * ten).toPrecision(1));
}
