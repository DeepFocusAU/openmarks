import { describe, expect, test } from "vitest";
import geomagnetism from "geomagnetism";
import { bearing, distance, type LngLat } from "../shared/geo.ts";
import { ahead, arrival, checkLine, formatArrival, formatDuration, formatSpeed, offTrack, progress, secondsToGo, shortest, smooth, turnBetween } from "../shared/steer.ts";

const KNOT = 1852 / 3600;
// A minute of latitude is a nautical mile, give or take a few metres.
const start: LngLat = [151.3, -33.8], mark: LngLat = [151.3, -33.7];

describe("navigating to a mark", () => {
  test("on the line, straight at it", () => {
    const p = progress(start, mark, { at: [151.3, -33.75], speed: 10 * KNOT, course: 0 });
    expect(p.range / 1852).toBeCloseTo(3, 1);
    expect(p.bearing).toBeCloseTo(0, 5);
    expect(p.turn).toBeCloseTo(0, 5);
    expect(p.closing).toBeCloseTo(10 * KNOT, 5);
    expect(p.offTrack).toBeCloseTo(0, 3);
    expect(secondsToGo(p.range, p.closing)! / 60).toBeCloseTo(18, 0);
  });
  test("off to the right of the line is positive, left is negative, whichever way it runs", () => {
    const east: LngLat = [151.31, -33.75], metres = distance(east, [151.3, -33.75]);
    expect(offTrack(start, mark, east)).toBeCloseTo(metres, 0);
    expect(offTrack(start, mark, [151.29, -33.75])).toBeCloseTo(-metres, 0);
    expect(offTrack(mark, start, east)).toBeCloseTo(-metres, 0);
  });
  test("says which way to turn, the short way round", () => {
    expect(turnBetween(350, 10)).toBe(20);
    expect(turnBetween(10, 350)).toBe(-20);
    expect(progress(start, mark, { at: [151.3, -33.75], speed: 5, course: 350 }).turn).toBeCloseTo(10, 5);
  });
  test("has no time to go while heading away, drifting or stopped", () => {
    const away = progress(start, mark, { at: [151.3, -33.75], speed: 5, course: 180 });
    expect(away.closing).toBeCloseTo(-5, 5);
    expect(secondsToGo(away.range, away.closing)).toBeNull();
    expect(secondsToGo(1000, 0.1)).toBeNull();
    expect(progress(start, mark, { at: start, speed: 0, course: null })).toMatchObject({ turn: null, closing: null });
  });
  test("has no line to be off before the start is known, or when starting at the mark", () => {
    expect(progress(null, mark, { at: start, speed: 1, course: 0 }).offTrack).toBeNull();
    expect(offTrack(mark, mark, start)).toBeNull();
  });
  test("arrives once, and doesn't flicker at the edge", () => {
    expect(arrival("away", 51, 50)).toBe("away");
    expect(arrival("away", 50, 50)).toBe("arrived");
    expect(arrival("arrived", 70, 50)).toBe("arrived");
    expect(arrival("arrived", 96, 50)).toBe("away");
    expect(arrival("away", 0, 0)).toBe("away");
  });
  test("points ahead along the course", () => {
    const to = ahead({ at: start, speed: 10, course: 60 }, 360)!;
    expect(distance(start, to)).toBeCloseTo(3600, 0);
    expect(bearing(start, to)).toBeCloseTo(60, 3);
  });
  test("draws a long line as the curve it is", () => {
    expect(shortest(start, mark)).toEqual([start, mark]);
    const far = shortest([151, -34], [174, -36]);
    expect(far.length).toBeGreaterThan(30);
    expect(Math.min(...far.map((p) => p[1]))).toBeLessThan(-36);
  });
  test("evens out a jumpy reading, and starts again after a gap", () => {
    expect(smooth(null, 5, 1)).toBe(5);
    expect(smooth(5, null, 1)).toBeNull();
    expect(smooth(0, 10, 6)).toBeCloseTo(6.32, 2);
  });
});

test("speeds, times and arrivals are written for people", () => {
  expect(formatSpeed(10 * KNOT, "nm")).toBe("10.0");
  expect(formatSpeed(10, "km")).toBe("36.0");
  expect(formatSpeed(null, "nm")).toBe("–");
  expect(formatDuration(59.6)).toBe("1:00");
  expect(formatDuration(754)).toBe("12:34");
  expect(formatDuration(3599.7)).toBe("1h 00m");
  expect(formatDuration(7500)).toBe("2h 05m");
  const now = new Date(2027, 0, 2, 23, 30);
  expect(formatArrival(600, now)).toBe("23:40");
  expect(formatArrival(3600, now)).toBe("00:30 +1d");
});

test("the line is checked for land, shallows and places without depths", () => {
  expect(checkLine([-20, -3.2, -40])).toEqual({ land: false, shallowest: 3.2, gaps: false });
  expect(checkLine([-20, 0, null])).toEqual({ land: true, shallowest: 20, gaps: true });
  expect(checkLine([-20, -1.5, null, null, -12])).toMatchObject({ land: true });
  expect(checkLine([-20, null, -12])).toEqual({ land: false, shallowest: 12, gaps: true });
  expect(checkLine([null])).toEqual({ land: false, shallowest: null, gaps: true });
});

test("magnetic variation off Sydney is about 13 degrees east", () => {
  const { decl } = geomagnetism.model(new Date(Date.UTC(2027, 0, 2))).point([-33.8, 151.3]);
  expect(decl).toBeGreaterThan(12);
  expect(decl).toBeLessThan(13.5);
});
