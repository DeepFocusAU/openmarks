export type CoordFormat = "ddm" | "dd" | "dms";

const pad = (n: number, w: number) => String(n).padStart(w, "0");

export function formatCoord(value: number, axis: "lat" | "lng", format: CoordFormat): string {
  const hemi = axis === "lat" ? (value < 0 ? "S" : "N") : value < 0 ? "W" : "E";
  const width = axis === "lat" ? 2 : 3;
  const abs = Math.abs(value);
  if (format === "dd") return `${abs.toFixed(6)}° ${hemi}`;
  if (format === "ddm") {
    // Work in whole thousandths of a minute so rounding can never print 60.000'.
    const total = Math.round(abs * 60000);
    const deg = Math.floor(total / 60000);
    return `${pad(deg, width)}° ${((total % 60000) / 1000).toFixed(3).padStart(6, "0")}' ${hemi}`;
  }
  const total = Math.round(abs * 36000);
  const deg = Math.floor(total / 36000);
  const min = Math.floor((total % 36000) / 600);
  return `${pad(deg, width)}° ${pad(min, 2)}' ${((total % 600) / 10).toFixed(1).padStart(4, "0")}" ${hemi}`;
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

/** Reads "lat, lng" as one string, such as a position pasted from another app. */
export function parsePosition(text: string): { lat: number; lng: number } | null {
  const tries: [string, string][] = [];
  const byHemi = text.match(/^(.*?[NS])[\s,;]*(.*[EW])\s*$/i) ?? text.match(/^\s*([NS].*?)[\s,;]*([EW].*)$/i);
  if (byHemi) tries.push([byHemi[1]!, byHemi[2]!]);
  const byComma = text.split(/[,;]/);
  if (byComma.length === 2) tries.push([byComma[0]!, byComma[1]!]);
  const bySpace = text.trim().split(/\s+/);
  if (bySpace.length === 2) tries.push([bySpace[0]!, bySpace[1]!]);
  for (const [a, b] of tries) {
    const lat = parseCoord(a, "lat");
    const lng = parseCoord(b, "lng");
    if (lat !== null && lng !== null) return { lat, lng };
  }
  return null;
}
