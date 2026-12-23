import { parseUtm } from "./utm.ts";

/** DDM is degrees and decimal minutes, as most GPS units show. DD is signed decimal degrees, as apps and spreadsheets use. */
export type CoordFormat = "ddm" | "dd";

export function formatCoord(value: number, axis: "lat" | "lng", format: CoordFormat): string {
  if (format === "dd") return (Math.round(value * 1e5) / 1e5 || 0).toFixed(5);
  const hemi = axis === "lat" ? (value < 0 ? "S" : "N") : value < 0 ? "W" : "E";
  // Work in whole thousandths of a minute so rounding can never print 60.000'.
  const total = Math.round(Math.abs(value) * 60000);
  return `${String(Math.floor(total / 60000)).padStart(axis === "lat" ? 2 : 3, "0")}° ${((total % 60000) / 1000).toFixed(3).padStart(6, "0")}' ${hemi}`;
}

export function formatPosition(lat: number, lng: number, format: CoordFormat): string {
  return `${formatCoord(lat, "lat", format)}, ${formatCoord(lng, "lng", format)}`;
}

/** Reads one coordinate in decimal degrees, degrees-minutes or degrees-minutes-seconds. */
export function parseCoord(text: string, axis: "lat" | "lng"): number | null {
  const s = text.trim().toUpperCase();
  const letters = s.match(/[A-Z]/g) ?? [];
  if (letters.length > 1) return null;
  const hemi = letters[0];
  if (hemi && !(axis === "lat" ? "NS" : "EW").includes(hemi)) return null;
  const rest = s.replace(/[A-Z]/g, " ");
  if (/[^\d\s.°º'"′″’”:+-]/.test(rest)) return null;
  const negative = /^\s*-/.test(rest);
  if (rest.replace(/^\s*[+-]/, "").match(/[+-]/)) return null;
  if (negative && hemi) return null;
  const nums = rest.match(/\d+(?:\.\d+)?|\.\d+/g);
  if (!nums || nums.length > 3) return null;
  // Only the last part may have a fraction: 33.5° 12' is ambiguous.
  if (nums.slice(0, -1).some((n) => n.includes("."))) return null;
  const [d, m = 0, sec = 0] = nums.map(Number);
  if (m >= 60 || sec >= 60) return null;
  let v = d! + m / 60 + sec / 3600;
  if (negative || hemi === "S" || hemi === "W") v = -v;
  return Math.abs(v) <= (axis === "lat" ? 90 : 180) ? v : null;
}

/** Reads a whole position in any common form, such as one pasted from another app or a map link. */
export function parsePosition(input: string): { lat: number; lng: number } | null {
  let text = input.trim().replace(/[−–]/g, "-").replace(/[()[\]]/g, " ");
  // In Google Maps links, !3d!4d is the pin and @ only the middle of the view. Phones share geo:lat,lng.
  const link = decodeSafely(text);
  const spot = link.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) ?? link.match(/(?:@|[?&](?:q|ll|query|daddr)=|^geo:)(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/i);
  if (spot) text = `${spot[1]}, ${spot[2]}`;
  text = text
    .replace(/\b(?:latitude|longitude|lat|long|lng|lon)\b\.?\s*[:=]?/gi, " ")
    .replace(/\b(north|south|east|west)\b/gi, (w) => w[0]!)
    .replace(/\b(?:degrees|degree|deg)\b\.?|(?<=\d)\s*(?:degrees|degree|deg|d)(?![a-z])\.?/gi, "° ")
    .replace(/(?<=\d)\s*(?:minutes|minute|mins|min|m)(?![a-z])\.?/gi, "' ")
    .replace(/(?<=\d)\s*(?:seconds|second|secs|sec)(?![a-z])\.?/gi, "\" ")
    // After minutes, "14s S" is seconds then south, but "14S, 151" is just south.
    .replace(/('\s*\d+(?:\.\d+)?)\s*s(?=\s*(?:[NS]|[EW]\s*$))/gi, "$1\" ")
    .replace(/\s+/g, " ").trim();
  const utm = parseUtm(input);
  if (utm) return utm;
  const tries: [string, string][] = [];
  const add = (a?: string, b?: string) => {
    if (a && b) tries.push([a, b]);
  };
  const after = text.match(/^([^NSEW]*[NS])[\s,;/]*([^NSEW]*[EW])$/i) ?? text.match(/^([NS][^NSEW]*?)[\s,;/]*([EW][^NSEW]*)$/i);
  add(after?.[1], after?.[2]);
  // Longitude first is only taken when letters say so.
  const swapped = text.match(/^([^NSEW]*[EW])[\s,;/]*([^NSEW]*[NS])$/i) ?? text.match(/^([EW][^NSEW]*?)[\s,;/]*([NS][^NSEW]*)$/i);
  add(swapped?.[2], swapped?.[1]);
  const halves = text.split(/[,;/]/);
  if (halves.length === 2) add(halves[0], halves[1]);
  // Without a comma, the numbers have to split evenly: 33 51.2 151 17.4.
  const words = text.split(" ");
  if (words.length % 2 === 0) add(words.slice(0, words.length / 2).join(" "), words.slice(words.length / 2).join(" "));
  for (const [a, b] of tries) {
    const lat = parseCoord(a, "lat");
    const lng = parseCoord(b, "lng");
    if (lat !== null && lng !== null) return { lat, lng };
  }
  return null;
}
const decodeSafely = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
