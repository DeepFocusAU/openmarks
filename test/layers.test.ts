import { zipSync } from "fflate";
import { fromArrayBuffer, writeArrayBuffer } from "geotiff";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import sharp from "sharp";
import { beforeEach, describe, expect, test } from "vitest";
import { Layers } from "../server/layers.ts";
import { Loader } from "../server/loader.ts";
import { Blocks, needsRetiling, retile } from "../server/retile.ts";
import { projection } from "../shared/projections.ts";
import { decodeTerrarium } from "../server/terrarium.ts";

const W = 60, H = 40;
/** A slope 10 m deep in the west and 69 m in the east, off Sydney, with an empty cell at column 30, row 20. */
async function depthTiff(over: Record<string, unknown> = {}, sign = -1): Promise<Uint8Array> {
  const v = Float32Array.from({ length: W * H }, (_, i) => sign * (10 + (i % W)));
  v[20 * W + 30] = -9999;
  return new Uint8Array(await writeArrayBuffer(v, {
    width: W, height: H, GeographicTypeGeoKey: 4326, GTModelTypeGeoKey: 2, GTRasterTypeGeoKey: 1, ModelPixelScale: [0.001, 0.001, 0],
    ModelTiepoint: [0, 0, 0, 151.3, -33.8, 0], GDAL_NODATA: "-9999", BitsPerSample: [32], SampleFormat: [3], ...over,
  } as never) as ArrayBuffer);
}
const middle = (col: number, row: number): [number, number] => [151.3 + (col + 0.5) * 0.001, -33.8 - (row + 0.5) * 0.001];

let layers: Layers, loader: Loader, work: string;
beforeEach(() => {
  layers = new Layers(mkdtempSync(join(tmpdir(), "layers-")));
  work = mkdtempSync(join(tmpdir(), "work-"));
  loader = new Loader(layers, work);
});
const load = async (bytes: Uint8Array, opts = {}) => {
  await loader.receive(Readable.from([Buffer.from(bytes)]), { name: "Survey", attribution: "Me", ...opts });
  await loader.idle();
};

describe("loading GeoTIFFs", () => {
  test("adds a depth survey that reads back at the right positions", async () => {
    await load(await depthTiff());
    expect(loader.jobs).toEqual([]);
    expect(layers.info).toMatchObject([{ name: "Survey", attribution: "Me", kind: "depth" }]);
    const [a, b, gap, outside] = await layers.sample([middle(10, 10), middle(50, 30), middle(30, 20), [152, -33.8]]);
    expect(a!.elevation).toBeCloseTo(-20, 1);
    expect(b!.elevation).toBeCloseTo(-60, 1);
    expect(gap!.elevation).toBeNull();
    expect(outside!.elevation).toBeNull();
    const { data, info } = await sharp(await layers.depthTile(0, 0, 0)).raw().toBuffer({ resolveWithObject: true });
    expect(decodeTerrarium(data, info.channels).length).toBe(512 * 512);
    expect(readdirSync(work)).toEqual([]);
  });
  test("hands out an area in packs that add up to the whole, exactly as stored", async () => {
    await load(await depthTiff());
    const id = layers.info[0]!.id, all = { bounds: [151, -34, 152, -33] as [number, number, number, number], maxzoom: 24 };
    const { tiles, bytes } = layers.size(all).layers[0]!;
    const got = new Map<string, number>();
    let after: [number, number, number] | null = null, packs = 0;
    for (let more = true; more; packs++) {
      const pack: NonNullable<ReturnType<Layers["pack"]>> = layers.pack(id, all, after, 1)!;
      for (const t of pack.tiles) {
        got.set(`${t.z}/${t.x}/${t.y}`, t.data.length);
        expect(layers.raw(id, t.z, t.x, t.y)).toEqual(t.data);
        after = [t.z, t.x, t.y];
      }
      more = pack.more;
    }
    expect(packs).toBe(tiles);
    expect(tiles).toBeGreaterThan(layers.info[0]!.maxzoom);
    expect([got.size, [...got.values()].reduce((a, b) => a + b, 0)]).toEqual([tiles, bytes]);
    expect(layers.size({ ...all, maxzoom: 3 }).layers[0]!.tiles).toBe(4);
    expect(layers.size({ bounds: [10, 10, 20, 20], maxzoom: 24 }).layers[0]).toMatchObject({ tiles: 0, bytes: 0 });
  });
  test("turns positive depths the right way up", async () => {
    await load(await depthTiff({}, 1), { positiveDepths: true });
    expect((await layers.sample([middle(10, 10)]))[0]!.elevation).toBeCloseTo(-20, 1);
  });
  test("turns centimetres into metres", async () => {
    await load(await depthTiff({}, -100), { unit: "cm" });
    expect((await layers.sample([middle(10, 10)]))[0]!.elevation).toBeCloseTo(-20, 1);
  });
  test("reads metric grids, asking for the system when the file doesn't name one", async () => {
    const nameless = { GeographicTypeGeoKey: undefined, GTModelTypeGeoKey: 1, ModelPixelScale: [50, 50, 0], ModelTiepoint: [0, 0, 0, 345000, 6250000, 0] };
    await load(await depthTiff(nameless));
    expect(loader.jobs[0]!.error).toMatch(/coordinate system/);
    loader.dismiss(loader.jobs[0]!.id);
    await load(await depthTiff(nameless), { epsg: 28356 });
    expect(loader.jobs).toEqual([]);
    // GDA94 / MGA zone 56 (345525, 6249475) is about 33.881 S, 151.330 E.
    const [w, s, e, n] = layers.info[0]!.bounds;
    expect(w).toBeGreaterThan(151.32); expect(e).toBeLessThan(151.37); expect(s).toBeGreaterThan(-33.91); expect(n).toBeLessThan(-33.87);
  });
  test("shows images as their own layer, apart from depth", async () => {
    const rgb = Uint8Array.from({ length: W * H * 3 }, (_, i) => [200, 40, 90][i % 3]!);
    const tiff = new Uint8Array(await writeArrayBuffer(rgb, {
      width: W, height: H, SamplesPerPixel: 3, BitsPerSample: [8, 8, 8], SampleFormat: [1, 1, 1], PhotometricInterpretation: 2, GeographicTypeGeoKey: 4326,
      GTModelTypeGeoKey: 2, GTRasterTypeGeoKey: 1, ModelPixelScale: [0.001, 0.001, 0], ModelTiepoint: [0, 0, 0, 151.3, -33.8, 0],
    } as never) as ArrayBuffer);
    await load(tiff);
    const layer = layers.info[0]!;
    expect(layer.kind).toBe("image");
    expect((await layers.sample([middle(10, 10)]))[0]!.elevation).toBeNull();
    const n = 2 ** layer.maxzoom, [lng, lat] = middle(30, 20), rad = (lat * Math.PI) / 180;
    const x = ((lng + 180) / 360) * n, y = ((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * n;
    const tile = layers.image(layer.id, layer.maxzoom, Math.floor(x), Math.floor(y))!;
    const px = await sharp(tile).extract({ left: Math.floor((x % 1) * 512), top: Math.floor((y % 1) * 512), width: 1, height: 1 }).raw().toBuffer();
    [200, 40, 90, 255].forEach((v, i) => expect(Math.abs(px[i]! - v)).toBeLessThan(8));
  });
  test("unpacks a ZIP, keeps the good files and explains the bad ones", async () => {
    await load(zipSync({ "a/north.tif": await depthTiff(), "bad.tif": new TextEncoder().encode("not a tiff"), "readme.txt": new Uint8Array(3) }));
    expect(layers.info.map((l) => l.name)).toEqual(["Survey: north"]);
    expect(loader.jobs[0]!.error).toMatch(/^bad: /);
    expect(readdirSync(work)).toEqual([]);
  });
  test("won't open a ZIP that tries to write outside its folder", async () => {
    await load(zipSync({ "../../escape.tif": await depthTiff() }));
    expect(loader.jobs[0]!.error).toMatch(/unsafe/);
    expect(layers.info).toEqual([]);
  });
  test("refuses other files straight away", async () => {
    await expect(load(new TextEncoder().encode("hello there"))).rejects.toThrow(/isn't a GeoTIFF/);
    await load(zipSync({ "readme.txt": new Uint8Array(3) }));
    expect(loader.jobs[0]!.error).toMatch(/no GeoTIFF/);
    await expect(load(new Uint8Array())).rejects.toThrow(/isn't a GeoTIFF/);
  });
  test("removes a layer, and survives a damaged file in the folder", async () => {
    await load(await depthTiff());
    writeFileSync(join(layers.dir, "broken.mbtiles"), "junk");
    layers.reload();
    expect(layers.info.length).toBe(1);
    expect(layers.remove(layers.info[0]!.id)).toBe(true);
    expect(layers.remove("nope")).toBe(false);
    expect(readdirSync(layers.dir)).toEqual(["broken.mbtiles"]);
  });
  test("rearranges a wide file stored in rows without changing any value", async () => {
    const w = 2300, h = 700;
    const values = Float32Array.from({ length: w * h }, (_, i) => (i % w < 1100 ? -9999 : Math.sin(i / 50) * 40));
    const image = await (await fromArrayBuffer((await writeArrayBuffer(values, {
      width: w, height: h, GeographicTypeGeoKey: 4326, GTModelTypeGeoKey: 2, ModelPixelScale: [0.001, 0.001, 0], ModelTiepoint: [0, 0, 0, 150, -33, 0], BitsPerSample: [32], SampleFormat: [3],
    } as never)) as ArrayBuffer)).getImage();
    expect(needsRetiling(image)).toBe(true);
    const path = join(work, "copy");
    await retile(image, path);
    const blocks = new Blocks(path);
    for (const window of [[0, 0, w, h], [1000, 500, 1600, 530], [2299, 699, 2300, 700]] as [number, number, number, number][]) {
      const [want] = (await image.readRasters({ window })) as unknown as Float32Array[];
      expect(Buffer.compare(Buffer.from((blocks.read(...window)[0] as Float32Array).buffer), Buffer.from(want!.buffer, want!.byteOffset, want!.byteLength))).toBe(0);
    }
    blocks.close();
  });
  test("knows the Australian grids", () => {
    for (const code of [4326, 28356, 7856, 32756, 3857, 3577, 3308, 3111]) expect(projection(code)).toBeTruthy();
    expect(projection(27700)).toBeNull();
  });
});
