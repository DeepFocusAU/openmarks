import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import sharp from "sharp";
import { zipSync, strToU8, unzipSync } from "fflate";
import { beforeAll, expect, test } from "vitest";
import { buildApp as node } from "../../server/app.ts";
import { Layers, project } from "../../server/layers.ts";
import { Loader } from "../../server/loader.ts";
import { decodeTerrarium, encodeTerrarium, TILE } from "../../server/terrarium.ts";
import { hashToken } from "../../server/auth.ts";
import { buildApp as php } from "./app.ts";
import { openStore } from "./db.ts";

/** Asks both servers the same things. */
const tmp = (name: string) => mkdtempSync(join(tmpdir(), `${name}-`));
const dir = tmp("depth");
let ask: ((o: { method?: "GET" | "POST"; url: string; payload?: object | Buffer; headers?: Record<string, string | undefined> }) => Promise<{ statusCode: number; rawPayload: Buffer; body: string; headers: Record<string, unknown> }>)[];

async function survey(id: string, maxzoom: number, bounds: number[], at: [number, number][], height: (px: number, py: number) => number) {
  const db = new Database(join(dir, `${id}.mbtiles`));
  db.exec("CREATE TABLE metadata (name TEXT, value TEXT); CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB)");
  for (const [k, v] of Object.entries({ name: id, minzoom: maxzoom, maxzoom, bounds: bounds.join() })) db.prepare("INSERT INTO metadata VALUES (?, ?)").run(k, String(v));
  for (const [x, y] of at) {
    const rgb = encodeTerrarium(Float32Array.from({ length: TILE * TILE }, (_, i) => height(x * TILE + (i % TILE), y * TILE + Math.floor(i / TILE))));
    db.prepare("INSERT INTO tiles VALUES (?, ?, ?, ?)").run(maxzoom, x, 2 ** maxzoom - 1 - y, await sharp(rgb, { raw: { width: TILE, height: TILE, channels: 3 } }).webp({ lossless: true }).toBuffer());
  }
  db.close();
}
const at = (z: number) => project(151.3, -33.8, z).map((v) => Math.floor(v / TILE)) as [number, number];
const [fx, fy] = at(6), [cx, cy] = at(3);

beforeAll(async () => {
  await survey("fine", 6, [145, -40, 155, -28], [[fx, fy], [fx + 1, fy]], (x, y) => ((x >> 5) + (y >> 6)) % 7 === 0 ? NaN : -40 - 30 * Math.sin(x / 9) * Math.cos(y / 13) - (x % 512) / 10);
  await survey("coarse", 3, [90, -60, 172, -8], [[cx, cy]], (x, y) => (x % 97 < 6 ? NaN : -1500 + 1400 * Math.sin(x / 40) + y / 9));
  ask = [node, php].map((build) => {
    const store = openStore(":memory:");
    store.createUser("damo", "x");
    store.addSession(hashToken("t"), 1, Date.now() + 1e7);
    const layers = new Layers(dir);
    const app = build({ store, layers, loader: new Loader(layers, tmp("work")), webDir: "/nonexistent", secureCookies: true });
    return ({ method = "GET", url, payload, headers }) =>
      app.inject({ method, url, payload: payload as Buffer, cookies: { openmarks_session: "t" }, headers: { "x-openmarks": "1", ...headers, ...(Buffer.isBuffer(payload) && { "content-type": "application/octet-stream" }) } }) as never;
  });
});

test("combined depths are the same to a hair", async () => {
  for (const [z, x, y] of [[6, fx, fy], [8, fx * 4 + 3, fy * 4 + 1], [7, fx * 2 + 3, fy * 2], [15, fx * 512 + 700, fy * 512 + 77], [3, cx, cy], [3, 0, 0], [2, cx >> 1, cy >> 1]]) {
    const [a, b] = await Promise.all(ask.map(async (get) => {
      const r = await get({ url: `/tiles/depth/${z}/${x}/${y}.webp` });
      expect(r.statusCode).toBe(200);
      const { data, info } = await sharp(r.rawPayload).raw().toBuffer({ resolveWithObject: true });
      return decodeTerrarium(data, info.channels);
    }));
    let worst = 0, differ = 0;
    a!.forEach((v, i) => {
      const d = Math.abs(v - b![i]!);
      if (d) differ++;
      worst = Math.max(worst, d);
    });
    // Node works in single precision, so now and then a height falls on the other side of a rounding step.
    expect(worst, `${z}/${x}/${y}`).toBeLessThanOrEqual(0.5);
    expect(differ / a!.length, `${z}/${x}/${y}`).toBeLessThan(0.01);
  }
  for (const bad of ["99/0/0", "3/8/0", "3/x/0", "-1/0/0"]) expect((await ask[1]!({ url: `/tiles/depth/${bad}.webp` })).statusCode).toBe(404);
});
test("spot depths, sizes and downloads are the same", async () => {
  const points = Array.from({ length: 400 }, (_, i) => [146 + ((i * 37) % 400) / 45, -39 + ((i * 53) % 400) / 40]);
  const [a, b] = await Promise.all(ask.map(async (get) => JSON.parse((await get({ method: "POST", url: "/api/depth", payload: { points } })).body) as { elevation: number | null; source: string | null }[]));
  a!.forEach((v, i) => {
    expect(b![i]!.source).toBe(v.source);
    if (v.elevation !== null) expect(Math.abs(b![i]!.elevation! - v.elevation)).toBeLessThan(0.011);
  });
  for (const url of ["/api/sync/size?bounds=145,-40,160,-30", "/api/sync/pack/fine?bounds=145,-40,160,-30&maxzoom=6", `/api/sync/pack/fine?bounds=145,-40,160,-30&after=6/${fx}/${fy}`, `/api/sync/tile/coarse/3/${cx}/${cy}`, "/api/sync/tile/coarse/3/0/0", "/api/sync/pack/none?bounds=145,-40,160,-30", "/api/sync/size?bounds=5,5,1,1"]) {
    const [n, p] = await Promise.all(ask.map((get) => get({ url })));
    expect([p!.statusCode, p!.rawPayload.equals(n!.rawPayload)], url).toEqual([n!.statusCode, true]);
  }
});
test("place searches are the same", async () => {
  for (const q of ["long reef", "st peters", "shark point clovelly", "a", "", "Woolloomooloo", "sydney", "(", "é"]) for (const near of ["", "&lat=-33.8&lng=151.3"]) {
    const [n, p] = await Promise.all(ask.map(async (get) => JSON.parse((await get({ url: `/api/places?q=${encodeURIComponent(q)}${near}` })).body)));
    expect(p, q + near).toEqual(n);
  }
});

test("imports and exports are the same", async () => {
  const jpg = await sharp({ create: { width: 90, height: 60, channels: 3, background: "red" } }).jpeg().toBuffer();
  const kml = `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document>
    <Placemark><name> Dunbar  wreck </name><description><![CDATA[<p>Line&nbsp;one &amp; two</p><img src="files/a%20b.jpg"/><br>&#8217;s <b>end</b> 5 < 6]]></description><Point><coordinates> 151.27,-33.85,0 </coordinates></Point></Placemark>
    <Placemark><name>Émile's "bommie" &lt;x&gt;</name><description>plain \u{1F41F}\ttab</description><TimeStamp><when>2019-03-04T05:06:07+10:00</when></TimeStamp><MultiGeometry><Point><coordinates>151,-34</coordinates></Point></MultiGeometry></Placemark>
    <Placemark><name>line</name><LineString><coordinates>1,2 3,4</coordinates></LineString></Placemark>
    <Placemark><Point><coordinates>999,1</coordinates></Point></Placemark><Placemark><Point><coordinates>10.5,1e1</coordinates></Point></Placemark></Document></kml>`;
  const gpx = `<gpx xmlns="http://www.topografix.com/GPX/1/1"><wpt lat="-33.5" lon="151.123456789"><time>2020-01-02T03:04:05Z</time><name>Dive one</name><cmt>c</cmt><src>GPS</src><sym>Diver Down Flag 1</sym></wpt><wpt lat="x" lon="1"/><trk/><rte/></gpx>`;
  // The same details by each route: a mark made in the app, our own files, and other people's files with odd values.
  const our = (v: Record<string, string>) => Object.entries({ "om:type": "wreck", ...v }).map(([k, x]) => `<Data name="${k}"><value>${x}</value></Data>`).join("");
  const place = (name: string, v: Record<string, string>) => `<Placemark><name>${name}</name><ExtendedData>${our(v)}</ExtendedData><Point><coordinates>150,-30</coordinates></Point></Placemark>`;
  const details = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>${place("d1", { "om:depth": "31.5", "om:notes": "N &amp; é", "om:links": '["https://a.example/x?y=1","javascript:x","http://","https://b c",7]', "om:extra": '[{"name":" Bottom ","value":"Sand"},{"name":"","value":"x"},null,{"name":"n"}]' })}
    ${place("d2", { "om:depth": "", "om:links": "not json", "om:extra": '{"a":1}' })}${place("d3", { "om:depth": "99999" })}${place("d4", { "om:depth": "0" })}${place("d5", { "om:depth": "deep" })}</Document></kml>`;
  const wpt = (name: string, inside: string) => `<wpt lat="-31" lon="150"><name>${name}</name>${inside}</wpt>`;
  const heights = `<gpx xmlns="http://www.topografix.com/GPX/1/1" xmlns:om="https://openmarks.app/ns/1">${wpt("h1", '<ele>-18.25</ele><link href="https://a.example"/><link href="ftp://x"/>')}${wpt("h2", "<ele>12</ele>")}
    ${wpt("h3", "<ele>0</ele><extensions><om:mark><om:notes>hi</om:notes><om:extra>[{&quot;name&quot;:&quot;A&quot;,&quot;value&quot;:&quot;&quot;}]</om:extra></om:mark></extensions>")}${wpt("h4", "<ele>-99999</ele>")}${wpt("h5", "<ele>3</ele><extensions><om:mark/></extensions>")}</gpx>`;
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`<?xml version="1.0" encoding="UTF-16"?>${gpx.replaceAll("Dive one", "Wide")}`, "utf16le")]);
  const files: Record<string, Buffer> = {
    kmz: Buffer.from(zipSync({ "doc.kml": strToU8(kml), "files/a b.jpg": jpg })), kml: Buffer.from(kml), gpx: Buffer.from(gpx), utf16, details: Buffer.from(details), heights: Buffer.from(heights),
    doctype: Buffer.from(`<!DOCTYPE x [<!ENTITY a "b">]>${gpx}`), junk: Buffer.from("hello"), broken: Buffer.from("<gpx><wpt>"), empty: Buffer.from("<gpx/>"), html: Buffer.from("<html/>"), zip: Buffer.from("PK nonsense"),
  };
  for (const [name, file] of Object.entries(files)) {
    const [n, p] = await Promise.all(ask.map((get) => get({ method: "POST", url: "/api/import?type=reef&origin=Mate&confirmed=1&newCollection=New%20%26%20old", payload: file })));
    expect([p!.statusCode, JSON.parse(p!.body)], name).toEqual([n!.statusCode, JSON.parse(n!.body)]);
  }
  for (const depth of [31.5, 0, -2, 1234.567, null]) for (const get of ask) {
    const made = await get({ method: "POST", url: "/api/marks", payload: { name: `Made ${depth}`, type: "wreck", lat: -35, lng: 150, description: depth ? "Hull" : "", depth, notes: "Line\none \u2028 \"q\"",
      links: ["https://example.com/a?b=1&c='2'", "http://[::1]:80/é"], extra: [{ name: "Bottom / type", value: "Sand\t<b> \u{1F41F}" }, { name: "Empty", value: "" }] } });
    expect(made.statusCode).toBe(200);
  }
  for (const link of ["https://", "https://a b", "https://a:99999/", "https:/a", "//a.b", "https://a%b", "http://ok.example:8080/x#y", "HTTPS://CAPS.example", "https://münchen.de/ü", "https://user@host.example/"]) {
    const [n, p] = await Promise.all(ask.map((get) => get({ method: "POST", url: "/api/marks", payload: { name: "Link", type: "wreck", lat: -36, lng: 150, links: [link] } })));
    expect([link, p!.statusCode, JSON.parse(p!.body).error]).toEqual([link, n!.statusCode, JSON.parse(n!.body).error]);
  }
  // Marks in coloured collections, one with only digits for a name, at places where UTM and minutes round or change zone.
  const spots = [[-33.8568, 151.2153], [60.5, 5.3], [78.2, 15.6], [84.5, 10], [-80.5, 0], [0, 0], [-0.0000001, 179.9999999], [12.99999999, -180], [-33.99999, 149.999995], [83.9, 41.9]];
  for (const get of ask) {
    const at: number[] = [];
    for (const c of [{ name: "2003", color: "#ff8800" }, { name: "Blue <&>", color: "#0000ff", labelColor: "#112233" }, { name: "Label", labelColor: "#abcdef" }, { name: "Plain" }])
      at.push((JSON.parse((await get({ method: "POST", url: "/api/collections", payload: { description: "", ...c } })).body) as { id: number }).id);
    for (const [i, [lat, lng]] of spots.entries())
      expect((await get({ method: "POST", url: "/api/marks", payload: { name: `Spot ${i}`, type: i % 2 ? "reef" : "spear", lat, lng, collectionIds: [at[i % 4], at[(i + 1) % 4]], notes: "See www.a.example/x, or\u00a0https://b.example\u00a0now  \n\n\n\nend  ",
        description: "HTTPS://c.example\ntext \r\nxhttps://d.example (http://e.example/a_(b)) 'www.f.example' \u2028", origin: "www.g.example", links: ["https://h.example"], extra: [{ name: "Site", value: "http://i.example é" }] } })).statusCode).toBe(200);
  }
  const marks = await Promise.all(ask.map(async (get) => (JSON.parse((await get({ url: "/api/marks" })).body) as { id: number; createdAt: string; updatedAt: string; name: string }[])));
  // Marks without a date get the time they were imported, which differs between the two.
  const steady = (s: string) => s.replace(/20[2-9]\d-\d\d-\d\dT[\d:.]+Z/g, (d) => (d.startsWith("2020") ? d : "now"));
  expect(steady(JSON.stringify(marks[1]))).toBe(steady(JSON.stringify(marks[0]).replace(/"lat":(-?\d+),"lng"/g, '"lat":$1,"lng"')));
  const markIds = marks[0]!.map((m) => m.id);
  for (const [format, withoutLinks] of [["gpx"], ["kml"], ["kmz"], ["gpx", true], ["kml", true]] as const) {
    const [n, p] = await Promise.all(ask.map((get) => get({ method: "POST", url: "/api/export", payload: { format, title: "A & B", markIds, withoutLinks } })));
    if (format !== "kmz") expect(steady(p!.body)).toBe(steady(n!.body));
    else {
      const [a, b] = [n!, p!].map((r) => unzipSync(r.rawPayload)) as [Record<string, Uint8Array>, Record<string, Uint8Array>];
      expect(Object.keys(b)).toEqual(Object.keys(a));
      expect(steady(Buffer.from(b["doc.kml"]!).toString())).toBe(steady(Buffer.from(a["doc.kml"]!).toString()));
      expect(Buffer.from(b["files/photo-1.jpg"]!).equals(jpg)).toBe(true);
    }
    // And the PHP server's file can be read back in.
    const back = await ask[0]!({ method: "POST", url: "/api/import?type=other", payload: p!.rawPayload });
    expect(JSON.parse(back.body), format).toMatchObject({ added: 0, skipped: markIds.length });
  }
});

test("large and turned photos are made fit for a browser", async () => {
  const get = ask[1]!;
  const mark = JSON.parse((await get({ method: "POST", url: "/api/marks", payload: { name: "P", type: "other", lat: 1, lng: 1, confirmed: false } })).body) as { id: number };
  // Red on the left and blue on the right as stored. Orientation 6 means it's to be shown turned a quarter clockwise, with red on top.
  const half = await sharp({ create: { width: 1500, height: 2000, channels: 3, background: "blue" } }).png().toBuffer();
  const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "red" } }).composite([{ input: half, left: 1500, top: 0 }]).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const { id } = JSON.parse((await get({ method: "POST", url: `/api/marks/${mark.id}/photos`, payload: big })).body) as { id: number };
  for (const [size, w, h] of [["", 1600, 2400], ["?size=thumb", 480, 360]] as const) {
    const { data, info } = await sharp((await get({ url: `/api/photos/${id}${size}` })).rawPayload).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([w, h]);
    const px = (y: number) => data.subarray((y * w + (w >> 1)) * 3, (y * w + (w >> 1)) * 3 + 3);
    expect([px(10)[0]! > 200, px(h - 10)[2]! > 200], size).toEqual([true, true]);
  }
  for (const f of ["png", "webp", "gif"] as const) {
    const r = await get({ method: "POST", url: `/api/marks/${mark.id}/photos`, payload: await sharp({ create: { width: 20, height: 9, channels: 3, background: "red" } })[f]().toBuffer() });
    expect(r.statusCode, f).toBe(200);
  }
});

test("pages may load from the same places", async () => {
  const [, policy] = /Content-Security-Policy "(.*)"/.exec(readFileSync(new URL("../public/.htaccess", import.meta.url), "utf8"))!;
  expect(policy).toBe((await ask[0]!({ url: "/api/health" })).headers["content-security-policy"]);
});

test("the return from Google drops the web address that firewalls refuse", async () => {
  const r = await ask[1]!({ url: "/api/google/callback" });
  const script = /<script>(.*)<\/script>/.exec(r.body)![1]!;
  expect(r.headers["content-security-policy"]).toContain(`'sha256-${createHash("sha256").update(script).digest("base64")}'`);
  let to = "";
  new Function("location", script)({ hash: "#iss=https%3A%2F%2Faccounts.google.com&state=s&code=4%2F0A", pathname: "/x", replace: (u: string) => (to = u) });
  expect(to).toBe("/x?state=s&code=4%2F0A");
});

test("lists are compressed for whoever can read that, and keep their tag", async () => {
  const [plain, zipped, refused] = await Promise.all([undefined, "gzip, br", "gzip;q=0"].map((accept) => ask[1]!({ url: "/api/marks", headers: { "accept-encoding": accept } })));
  expect(zipped!.headers["content-encoding"]).toBe("gzip");
  expect(gunzipSync(zipped!.rawPayload).equals(plain!.rawPayload)).toBe(true);
  expect([plain!.headers["content-encoding"], refused!.headers["content-encoding"]]).toEqual([undefined, undefined]);
  const tag = zipped!.headers.etag as string;
  expect(tag).toBe(plain!.headers.etag);
  const again = await ask[1]!({ url: "/api/marks", headers: { "accept-encoding": "gzip", "if-none-match": tag } });
  expect([again.statusCode, again.rawPayload.length]).toEqual([304, 0]);
});
