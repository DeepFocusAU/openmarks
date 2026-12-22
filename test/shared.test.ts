import { expect, test } from "vitest";
import { places } from "../server/places.ts";
import { findPlaces } from "../shared/places.ts";
import { formatCoord, formatPosition, parseCoord, parsePosition } from "../shared/coords.ts";
import { bearing, distance, interpolate, samplePath } from "../shared/geo.ts";

test("formats positions", () => {
  expect(formatCoord(-33.85395, "lat", "ddm")).toBe("33° 51.237' S");
  expect(formatPosition(-33.415, 151.35, "ddm")).toBe("33° 24.900' S, 151° 21.000' E");
  expect(formatPosition(-33.415, 151.35, "dd")).toBe("-33.41500, 151.35000");
  expect(formatCoord(-0.000001, "lat", "dd")).toBe("0.00000");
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
test("reads positions however they're written", () => {
  for (const s of [
    "33 51.234 S 151 17.4 E", "33 51 14.04 S 151 17 24 E", "S33° 51' 14.04\" E151° 17' 24\"", "33d 51m 14.04s S, 151d 17m 24s E", "33°51'14.04\"S 151°17'24\"E",
    "33 degrees 51.234 minutes south, 151 degrees 17.4 minutes east", "Lat: -33.8539 Long: 151.29", "Latitude -33.8539, Longitude 151.29", "(-33.8539; 151.29)",
    "33.8539S 151.29E", "33.8539° S / 151.29° E", "151° 17.4' E, 33° 51.234' S", "−33.8539, 151.29", "-33 51.234 151 17.4", "geo:-33.8539,151.29?z=12",
    "https://www.google.com/maps/@-33.8539,151.29,14z", "https://maps.google.com/?q=-33.8539%2C151.29",
    "https://www.google.com/maps/place/X/@-33.1,151.1,14z/data=!3m1!4b1!4m5!3m4!1s0x0:0x0!8m2!3d-33.8539!4d151.29",
  ]) {
    const p = parsePosition(s);
    expect(p?.lat, s).toBeCloseTo(-33.8539, 5);
    expect(p?.lng, s).toBeCloseTo(151.29, 5);
  }
  for (const s of ["33 51 S", "Shark Point", "3 Dive Rock", "1898", "12 Mile Reef 4", "95, 200", "33 51.2 S 151 17.4 S", ""]) expect(parsePosition(s), s).toBeNull();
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
test("finds places by name, nearest first", () => {
  const sydney = { lat: -33.85, lng: 151.25 };
  expect(findPlaces(places(), "shark point", sydney)[0]).toMatchObject({ kind: "Headland", near: "Clovelly" });
  expect(findPlaces(places(), "shark point onslow", sydney)[0]!.near).toBe("Onslow");
  expect(findPlaces(places(), "long reef", sydney)[0]!.near).toBe("Collaroy");
  expect(findPlaces(places(), "terrigal", null)[0]).toMatchObject({ name: "Terrigal", kind: "Town" });
  expect(findPlaces(places(), "zzzz", sydney)).toEqual([]);
  expect(findPlaces(places(), "a", sydney)).toEqual([]);
});
