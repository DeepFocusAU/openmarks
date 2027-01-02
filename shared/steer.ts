import { bearing, distance, interpolate, type DistanceUnit, type LngLat } from "./geo.ts";

/** What the receiver says: metres, metres a second and degrees true. The course is missing while hardly moving. */
export interface Motion { at: LngLat; speed: number | null; course: number | null }
export interface Progress {
  /** Metres to go, and the bearing to steer by. */
  range: number;
  bearing: number;
  /** How far to turn from the present course, from -180 (left) to 180 (right). */
  turn: number | null;
  /** Speed towards the mark, in metres a second. Negative while getting further away. */
  closing: number | null;
  /** Metres off the line from the start to the mark: positive to the right of it. */
  offTrack: number | null;
}

const R = 6371008.8, rad = Math.PI / 180;
/** The smaller way round from one direction to another, from -180 to 180. */
export const turnBetween = (from: number, to: number) => ((to - from + 540) % 360) - 180;

/** How far a place is off the line between two others. Null if the line is too short to have a direction. */
export function offTrack(from: LngLat, to: LngLat, at: LngLat): number | null {
  if (distance(from, to) < 20) return null;
  const d = distance(from, at) / R;
  return Math.asin(Math.sin(d) * Math.sin((bearing(from, at) - bearing(from, to)) * rad)) * R;
}

export function progress(from: LngLat | null, to: LngLat, { at, speed, course }: Motion): Progress {
  const range = distance(at, to), direct = bearing(at, to);
  const turn = course === null ? null : turnBetween(course, direct);
  return {
    range, bearing: direct, turn,
    closing: speed === null || turn === null ? null : speed * Math.cos(turn * rad),
    offTrack: from && offTrack(from, to, at),
  };
}

/** Evens out a reading that jumps about, over several seconds. */
export const smooth = (before: number | null, now: number | null, seconds: number, over = 6) =>
  now === null || before === null ? now : before + (now - before) * (1 - Math.exp(-Math.max(0, seconds) / over));

/** Slower than this towards the mark, in metres a second, a time to go would mean nothing. */
const CREEPING = 0.25;
/** Seconds to go at the present speed towards the mark. Null if that isn't getting there. */
export const secondsToGo = (range: number, closing: number | null) => (closing === null || closing < CREEPING || range / closing > 100 * 3600 ? null : range / closing);

export type Arrival = "away" | "arrived";
/** Whether the mark has been reached. Leaving needs more room than arriving, so that it doesn't flicker on the edge. */
export const arrival = (was: Arrival, range: number, radius: number): Arrival =>
  radius && range <= radius ? "arrived" : was === "arrived" && radius && range <= radius * 1.5 + 20 ? "arrived" : "away";

/** Where the present course leads in so many seconds. */
export function ahead({ at, speed, course }: Motion, seconds: number): LngLat | null {
  if (speed === null || course === null) return null;
  const d = (speed * seconds) / R, p = at[1] * rad, b = course * rad;
  const p2 = Math.asin(Math.sin(p) * Math.cos(d) + Math.cos(p) * Math.sin(d) * Math.cos(b));
  return [at[0] + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p), Math.cos(d) - Math.sin(p) * Math.sin(p2)) / rad, p2 / rad];
}

/** The shortest way between two places, which over a long distance is a curve on the chart. */
export const shortest = (from: LngLat, to: LngLat): LngLat[] => {
  const n = Math.min(64, Math.max(1, Math.ceil(distance(from, to) / 20_000)));
  return Array.from({ length: n + 1 }, (_, i) => (i === 0 ? from : i === n ? to : interpolate(from, to, i / n)));
};

export function formatSpeed(speed: number | null, unit: DistanceUnit): string {
  if (speed === null) return "–";
  const v = unit === "nm" ? (speed * 3600) / 1852 : speed * 3.6;
  return v.toFixed(1);
}
export function formatDuration(seconds: number | null): string {
  if (seconds === null) return "–";
  const s = Math.round(seconds);
  if (s < 3600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  const m = Math.round(s / 60);
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}
/** The time of day it will be after so many seconds, with the number of days from today if it isn't today. */
export function formatArrival(seconds: number | null, now = new Date()): string {
  if (seconds === null) return "–";
  const then = new Date(now.getTime() + seconds * 1000), midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(then) - midnight(now)) / 86_400_000);
  return `${String(then.getHours()).padStart(2, "0")}:${String(then.getMinutes()).padStart(2, "0")}${days ? ` +${days}d` : ""}`;
}

/** What the charts say about a straight line, from depths read along it. */
export interface LineCheck { land: boolean; shallowest: number | null; gaps: boolean }
/** Surveys of the seabed stop at the shore, so a gap that begins or ends in water shallower than this is taken as land. */
const SHORE = -2;
export function checkLine(elevations: (number | null)[]): LineCheck {
  const wet = elevations.filter((e) => e !== null && e < 0) as number[];
  const shore = (e: number | null | undefined) => typeof e === "number" && e > SHORE;
  return {
    land: elevations.some((e, i) => (e !== null ? e >= 0 : shore(elevations[i - 1]) || shore(elevations[i + 1]))),
    shallowest: wet.length ? -wet.reduce((a, b) => Math.max(a, b)) : null, gaps: elevations.some((e) => e === null),
  };
}
