import proj4 from "proj4";
import { expect, test } from "vitest";
import { parsePosition } from "../shared/coords.ts";
import { formatUtm, fromUtm, parseUtm, toUtm } from "../shared/utm.ts";

test("UTM agrees with PROJ and comes back to the same place", () => {
  for (let lat = -79; lat < 84; lat += 7.3) for (let lng = -179; lng < 180; lng += 13.7) {
    const u = toUtm(lat, lng)!;
    const [x, y] = proj4(`+proj=utm +zone=${u.zone} ${lat < 0 ? "+south " : ""}+datum=WGS84`, [lng, lat]) as [number, number];
    expect(Math.hypot(u.easting - x, u.northing - y)).toBeLessThan(0.01);
    const back = fromUtm(u.zone, lat < 0, u.easting, u.northing)!;
    expect(Math.abs(back.lat - lat)).toBeLessThan(1e-7);
    expect(Math.abs(back.lng - lng)).toBeLessThan(1e-7);
  }
  expect(toUtm(-85, 0)).toBeNull();
});
test("reads UTM as people write it", () => {
  const at = { lat: -33.8568, lng: 151.2153 }, u = toUtm(at.lat, at.lng)!, e = Math.round(u.easting), n = Math.round(u.northing);
  expect(formatUtm(u)).toBe(`56H ${e} E ${n} N`);
  for (const s of [formatUtm(u), `56H ${e} ${n}`, `56S ${e}, ${n}`, `zone 56 H ${e}mE ${n}mN`, `UTM 56h E ${e} N ${n}`]) {
    const p = parsePosition(s)!;
    expect([s, p.lat.toFixed(4), p.lng.toFixed(4)]).toEqual([s, "-33.8568", "151.2153"]);
  }
  for (const s of ["33 51.2 S 151 17.4 E", "56H 34 62", "61H 334873 6252266", "56I 334873 6252266"]) expect(parseUtm(s)).toBeNull();
});
