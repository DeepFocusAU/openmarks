import { expect, test } from "vitest";
import { formatCoord, parseCoord, parsePosition } from "../shared/coords.ts";
import { bearing, distance, interpolate, samplePath } from "../shared/geo.ts";

test("formats positions", () => {
  expect(formatCoord(-33.85395, "lat", "ddm")).toBe("33° 51.237' S");
  expect(formatCoord(151.2, "lng", "dms")).toBe(`151° 12' 00.0" E`);
  expect(formatCoord(-33.99999999, "lat", "ddm")).toBe("34° 00.000' S");
  expect(formatCoord(9.5, "lng", "ddm")).toBe("009° 30.000' E");
});
test("reads coordinates people type", () => {
  expect(parseCoord("33 51.234 S", "lat")).toBeCloseTo(-33.8539, 6);
  expect(parseCoord(`S33°51'14.04"`, "lat")).toBeCloseTo(-33.8539, 6);
  expect(parseCoord("-33.8539", "lat")).toBeCloseTo(-33.8539, 6);
  for (const bad of ["", "abc", "33 61 S", "95", "33.5 12 S", "151 E", "-33 S", "1 2 3 4"]) expect(parseCoord(bad, "lat")).toBeNull();
});
test("reads a pasted position", () => {
  for (const s of ["-33.8539, 151.29", "-33.8539 151.29", "33° 51.234' S, 151° 17.4' E", "33 51.234S 151 17.4E", "S33 51.234 E151 17.4"]) {
    const p = parsePosition(s)!;
    expect(p.lat).toBeCloseTo(-33.8539, 5);
    expect(p.lng).toBeCloseTo(151.29, 5);
  }
  expect(parsePosition("Sydney")).toBeNull();
});
test("measures", () => {
  expect(distance([151, -33], [151, -34]) / 1852).toBeCloseTo(60.04, 1);
  expect(bearing([151, -33], [152, -33])).toBeCloseTo(90.27, 1);
  expect(bearing([151, -33], [151, -34])).toBeCloseTo(180);
  expect(interpolate([151, -33], [151, -34], 0.5)[1]).toBeCloseTo(-33.5);
  const path = samplePath([[151, -33], [151, -33.1], [151.1, -33.1]], 50);
  expect(path.some((p) => p.point[1] === -33.1 && p.point[0] === 151)).toBe(true);
  expect(path.at(-1)!.along).toBeCloseTo(distance([151, -33], [151, -33.1]) + distance([151, -33.1], [151.1, -33.1]));
});
