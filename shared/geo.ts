export type LngLat = [number, number];
export type DistanceUnit = "nm" | "km";

const R = 6371008.8;
const rad = Math.PI / 180;

export function distance(a: LngLat, b: LngLat): number {
  const dLat = (b[1] - a[1]) * rad;
  const dLng = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial great-circle bearing in degrees true, 0 to 360. */
export function bearing(a: LngLat, b: LngLat): number {
  const p1 = a[1] * rad, p2 = b[1] * rad, dl = (b[0] - a[0]) * rad;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return ((Math.atan2(y, x) / rad) + 360) % 360;
}

export function interpolate(a: LngLat, b: LngLat, t: number): LngLat {
  const d = distance(a, b) / R;
  if (d < 1e-9) return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const A = Math.sin((1 - t) * d) / Math.sin(d), B = Math.sin(t * d) / Math.sin(d);
  const [la, pa, lb, pb] = [a[0] * rad, a[1] * rad, b[0] * rad, b[1] * rad];
  const x = A * Math.cos(pa) * Math.cos(la) + B * Math.cos(pb) * Math.cos(lb);
  const y = A * Math.cos(pa) * Math.sin(la) + B * Math.cos(pb) * Math.sin(lb);
  const z = A * Math.sin(pa) + B * Math.sin(pb);
  return [Math.atan2(y, x) / rad, Math.atan2(z, Math.hypot(x, y)) / rad];
}

/** Evenly spaced points along a multi-leg line, always including each corner. */
export function samplePath(path: LngLat[], count: number): { point: LngLat; along: number }[] {
  if (path.length < 2) return path.map((point) => ({ point, along: 0 }));
  const legs = path.slice(1).map((p, i) => distance(path[i]!, p));
  const total = legs.reduce((s, l) => s + l, 0);
  const out = [{ point: path[0]!, along: 0 }];
  let start = 0;
  legs.forEach((len, i) => {
    const n = Math.max(1, Math.round((count * len) / (total || 1)));
    for (let k = 1; k <= n; k++) {
      out.push({ point: k === n ? path[i + 1]! : interpolate(path[i]!, path[i + 1]!, k / n), along: start + (len * k) / n });
    }
    start += len;
  });
  return out;
}

export function formatDistance(m: number, unit: DistanceUnit): string {
  if (unit === "nm") {
    const nm = m / 1852;
    return nm < 0.1 ? `${Math.round(m)} m` : `${nm.toFixed(nm < 10 ? 2 : 1)} nm`;
  }
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10000 ? 2 : 1)} km`;
}

export const formatBearing = (deg: number) => `${String(Math.round(deg) % 360).padStart(3, "0")}°T`;

/** Whether a point is inside a drawn shape, by counting the edges crossed on the way out. */
export function inside([x, y]: LngLat, ring: LngLat[]): boolean {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!, [xj, yj] = ring[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) within = !within;
  }
  return within;
}
/** The outline of everywhere within so many metres of a point. */
export function circle([lng, lat]: LngLat, metres: number, corners = 72): LngLat[] {
  const d = metres / R, p = lat * rad;
  return Array.from({ length: corners }, (_, i) => {
    const b = (i / corners) * 2 * Math.PI, p2 = Math.asin(Math.sin(p) * Math.cos(d) + Math.cos(p) * Math.sin(d) * Math.cos(b));
    return [lng + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p), Math.cos(d) - Math.sin(p) * Math.sin(p2)) / rad, p2 / rad];
  });
}
