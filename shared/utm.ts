/** UTM positions on WGS84, by Krüger's series. Good to well under a millimetre inside a zone. */
const A = 6378137, F = 1 / 298.257223563, K0 = 0.9996, N = F / (2 - F), E = Math.sqrt(F * (2 - F));
const R = (A / (1 + N)) * (1 + N ** 2 / 4 + N ** 4 / 64);
const ALPHA = [N / 2 - (2 * N ** 2) / 3 + (5 * N ** 3) / 16, (13 * N ** 2) / 48 - (3 * N ** 3) / 5, (61 * N ** 3) / 240];
const BETA = [N / 2 - (2 * N ** 2) / 3 + (37 * N ** 3) / 96, N ** 2 / 48 + N ** 3 / 15, (17 * N ** 3) / 480];
const DELTA = [2 * N - (2 * N ** 2) / 3 - 2 * N ** 3, (7 * N ** 2) / 3 - (8 * N ** 3) / 5, (56 * N ** 3) / 15];
const BANDS = "CDEFGHJKLMNPQRSTUVWX";
const rad = Math.PI / 180;

export interface Utm { zone: number; band: string; easting: number; northing: number }

function zoneOf(lat: number, lng: number): number {
  // Norway and Svalbard have wider zones, so that each stays in one.
  if (lat >= 56 && lat < 64 && lng >= 3 && lng < 12) return 32;
  if (lat >= 72 && lng >= 0 && lng < 42) return lng < 9 ? 31 : lng < 21 ? 33 : lng < 33 ? 35 : 37;
  return Math.min(60, Math.floor((lng + 180) / 6) + 1);
}

/** Null near the poles, which UTM doesn't cover. */
export function toUtm(lat: number, lng: number): Utm | null {
  if (lat < -80 || lat > 84) return null;
  const zone = zoneOf(lat, lng), l = (lng - (zone * 6 - 183)) * rad, s = Math.sin(lat * rad);
  const t = Math.sinh(Math.atanh(s) - E * Math.atanh(E * s));
  const xi = Math.atan2(t, Math.cos(l)), eta = Math.atanh(Math.sin(l) / Math.hypot(1, t));
  let x = eta, y = xi;
  ALPHA.forEach((a, i) => {
    const j = 2 * (i + 1);
    x += a * Math.cos(j * xi) * Math.sinh(j * eta);
    y += a * Math.sin(j * xi) * Math.cosh(j * eta);
  });
  return { zone, band: BANDS[Math.min(19, Math.floor((lat + 80) / 8))]!, easting: 500000 + K0 * R * x, northing: K0 * R * y + (lat < 0 ? 1e7 : 0) };
}

export function fromUtm(zone: number, south: boolean, easting: number, northing: number): { lat: number; lng: number } | null {
  if (zone < 1 || zone > 60 || easting < 100000 || easting > 900000 || northing < 0 || northing > 1e7) return null;
  const xi = (northing - (south ? 1e7 : 0)) / (K0 * R), eta = (easting - 500000) / (K0 * R);
  let x = xi, y = eta;
  BETA.forEach((b, i) => {
    const j = 2 * (i + 1);
    x -= b * Math.sin(j * xi) * Math.cosh(j * eta);
    y -= b * Math.cos(j * xi) * Math.sinh(j * eta);
  });
  const chi = Math.asin(Math.sin(x) / Math.cosh(y));
  const lat = (chi + DELTA.reduce((sum, d, i) => sum + d * Math.sin(2 * (i + 1) * chi), 0)) / rad;
  const lng = zone * 6 - 183 + Math.atan2(Math.sinh(y), Math.cos(x)) / rad;
  return Math.abs(lat) <= 84 ? { lat, lng: ((lng + 540) % 360) - 180 } : null;
}

export const formatUtm = (u: Utm) => `${u.zone}${u.band} ${Math.round(u.easting)} E ${Math.round(u.northing)} N`;

/** Reads a position such as 56H 334873 6252266. A letter N or S means the hemisphere, as most people write it. */
export function parseUtm(text: string): { lat: number; lng: number } | null {
  const m = /^(?:utm\s*)?(?:zone\s*)?(\d{1,2})\s*([a-hj-np-z])[\s,:]+(?:e(?:asting)?\s*[:=]?\s*)?(\d{6}(?:\.\d+)?)\s*(?:m\s*)?e?[\s,]+(?:n(?:orthing)?\s*[:=]?\s*)?(\d{1,8}(?:\.\d+)?)\s*(?:m\s*)?n?$/i.exec(text.trim());
  if (!m) return null;
  const letter = m[2]!.toUpperCase();
  if (!BANDS.includes(letter)) return null;
  return fromUtm(Number(m[1]), letter === "S" || letter < "N", Number(m[3]), Number(m[4]));
}

/** Blank near the poles, where UTM isn't used. */
export function utmText(lat: number, lng: number): string {
  const u = toUtm(lat, lng);
  return u ? formatUtm(u) : "";
}
