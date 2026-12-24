import * as maplibregl from "maplibre-gl";
import type * as GeoJSON from "geojson";
import type { GeoJSONSource, GeoJSONSourceDiff, StyleSpecification } from "maplibre-gl";
import type { LngLat } from "../../../../shared/geo.ts";
import type { DepthSample, LayerStatus } from "../../../../shared/types.ts";
import { Chart, EMPTY, iconId, ownSpacing, SPACING, type ChartEvents, type ChartMark, type LayerSettings } from "../../../../web/src/chart.ts";
import type { Ring } from "../../../shared/types.ts";
import { caller } from "../rpc.ts";
import type { PointInfo, Scene, Shadow } from "./worker.ts";

/** The OpenMarks chart, with surveys, their points and very many targets on it. */
const worker = caller(() => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }));
const at = (url: string) => {
  const [z, x, y] = url.split("?")[0]!.split("/").slice(-3).map(Number) as [number, number, number];
  return { z, x, y };
};
let clear: Promise<ImageBitmap> | undefined;
const nothing = async () => createImageBitmap(await (clear ??= createImageBitmap(new ImageData(1, 1))));
for (const [scheme, method] of [["survey-view", "view"], ["survey-dem", "dem"], ["survey-points", "points"]] as const)
  maplibregl.addProtocol(scheme, async ({ url }, abort) => ({ data: (await worker.ask<ImageBitmap | ArrayBuffer | null>(method, at(url), { abort: abort.signal })) ?? (await nothing()) }));

/** Reads depths off the surveys being shown. */
export const surveyDepths = (points: LngLat[]) => worker.ask<DepthSample[]>("depths", { at: points });

export const shadowOf = (a: LngLat, b: LngLat) => worker.ask<Shadow | null>("shadow", { a, b });

export interface Outline { id: number; name: string; color: string; rings: Ring[]; /** Whether its data shows, which a tint would discolour. */ drawn: boolean }

/** The finest squares of the map that anything is drawn at. */
const FINEST = 20;
const COLOUR: maplibregl.ExpressionSpecification = ["coalesce", ["get", "color"], "#5b6b78"];

export class SurveyChart extends Chart {
  protected override pressable = ["marks", "dots"];
  protected override alwaysDepth = true;
  protected override contourZoom = 19;
  protected override close = (z: number) => z >= 14;
  protected override manager = {
    loaded: Promise.resolve(),
    fetchTile: () => Promise.reject(new Error("Not used.")),
    fetchAndParseTile: () => Promise.reject(new Error("Not used.")),
    fetchContourTile: (z: number, x: number, y: number, options: object, abort: AbortController) => worker.ask<{ arrayBuffer: ArrayBuffer }>("contours", { z, x, y, options }, { abort: abort.signal }),
  } as NonNullable<Chart["manager"]>;
  protected override terrain = (s: maplibregl.RasterDEMSourceSpecification) => ({ ...s, maxzoom: 18, tiles: [this.url("dem")] });
  protected override thresholds = () => {
    const usual = this.density === "custom" ? ownSpacing(this.step) : SPACING[this.density === "off" ? "normal" : this.density];
    // Surveys are finer than the chart, so close in there's more to show.
    return this.density === "custom" || this.density === "off" ? usual : { ...usual, 17: this.density === "fewer" ? [1, 5] : [0.5, 2.5], 18: this.density === "more" ? [0.2, 1] : this.density === "fewer" ? [1, 5] : [0.5, 2.5] } as typeof usual;
  };
  /** Goes up when the surveys look different, so that the map asks for its tiles again. */
  private version = 0;
  private url = (what: "view" | "dem" | "points") => `survey-${what}://${this.version}/{z}/{x}/{y}?v=${this.version}`;
  private base: Scene["base"] = null;

  constructor(container: HTMLElement, style: StyleSpecification, view: { center: LngLat; zoom: number }, layers: LayerStatus, events: ChartEvents) {
    super(container, style, view, layers, events);
    this.map.setMaxZoom(21);
  }

  override setSources(status: LayerStatus) {
    const depths = status.layers.filter((l) => l.kind === "depth");
    this.base = depths.length ? { url: `${location.origin}/tiles/depth/{z}/{x}/{y}.webp?v=${status.version}`, maxzoom: status.maxzoom, id: "chart", bounds: [-180, -85, 180, 85] } : null;
    const { map } = this;
    if (map.getLayer("surveys")) map.removeLayer("surveys"), map.removeSource("surveys");
    super.setSources(status);
    map.addSource("surveys", { type: "raster", tileSize: 512, maxzoom: FINEST, tiles: [this.url("view")] });
    map.addLayer({ id: "surveys", type: "raster", source: "surveys", paint: { "raster-fade-duration": 100, "raster-resampling": "linear" } }, "depth-contours");
  }

  /** What the map shows now, as a picture. */
  snapshot(): Promise<string> {
    return new Promise((ok) => {
      this.map.once("render", () => ok(this.map.getCanvas().toDataURL("image/jpeg", 0.9)));
      this.map.triggerRepaint();
    });
  }

  private last = "";
  /** Shows these data sets, coloured like this. */
  async setScene(scene: Omit<Scene, "base">) {
    const next = { ...scene, base: this.base }, text = JSON.stringify(next);
    if (text === this.last) return;
    this.last = text;
    await worker.ask("scene", next);
    if (this.last !== text) return;
    this.version++;
    const tiles = (id: string, t: string[]) => (this.map.getSource(id) as maplibregl.RasterTileSource | undefined)?.setTiles(t);
    tiles("surveys", [this.url("view")]);
    tiles("survey-points", [this.url("points")]);
    tiles("terrain", [this.url("dem")]);
    tiles("contours", this.contourTiles());
  }
  protected override contourTiles = () => [`${this.dem!.contourProtocolUrl({ thresholds: this.thresholds(), contourLayer: "contours", elevationKey: "ele", levelKey: "level", overzoom: 1 })}&v=${this.version}`];
  forget = () => worker.ask("forget", {});

  protected override addOverlays() {
    const { map } = this;
    map.addSource("outlines", { type: "geojson", data: EMPTY });
    map.addSource("outline-names", { type: "geojson", data: EMPTY });
    map.addSource("survey-points", { type: "vector", maxzoom: FINEST, tiles: [this.url("points")] });
    super.addOverlays();
    const under = "measure-casing";
    map.addLayer({ id: "outline-fill", type: "fill", source: "outlines", paint: { "fill-color": ["get", "color"], "fill-opacity": ["get", "fill"] } }, under);
    map.addLayer({ id: "outline-casing", type: "line", source: "outlines", paint: { "line-color": "rgba(255,255,255,.8)", "line-width": ["case", ["get", "on"], 6, 3.5] }, layout: { "line-join": "round" } }, under);
    map.addLayer({ id: "outline", type: "line", source: "outlines", paint: { "line-color": ["get", "color"], "line-width": ["case", ["get", "on"], 3.5, 1.8] }, layout: { "line-join": "round" } }, under);
    map.addLayer({ id: "survey-points", type: "circle", source: "survey-points", "source-layer": "points", paint: {
      "circle-color": ["get", "c"], "circle-stroke-color": "rgba(255,255,255,.9)",
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 13, 1, 17, 2.2, 20, 4.5], "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 15, 0.3, 19, 1],
    } }, under);
    map.addLayer({ id: "outline-names", type: "symbol", source: "outline-names", minzoom: 7, layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": 12, "text-max-width": 12, "text-padding": 6 }, paint: { "text-color": "#0b2233", "text-halo-color": "rgba(255,255,255,.9)", "text-halo-width": 1.6 } }, "marks");
    // Far out, a hundred thousand symbols would hide the map, and each other.
    map.addLayer({ id: "dots", type: "circle", source: "marks", maxzoom: 11, paint: { "circle-color": COLOUR, "circle-stroke-color": "#fff", "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 1.8, 8, 3, 11, 5.5], "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 4, 0.3, 8, 0.8, 11, 1.4] } }, "marks");
    map.setLayerZoomRange("marks", 11, 24);
    map.addSource("plan", { type: "geojson", data: EMPTY });
    map.addLayer({ id: "plan-casing", type: "line", source: "plan", paint: { "line-color": "rgba(255,255,255,.85)", "line-width": 4.5 }, layout: { "line-join": "round" } });
    map.addLayer({ id: "plan", type: "line", source: "plan", paint: { "line-color": ["case", ["get", "on"], "#d4145a", "#5b6b78"], "line-width": ["case", ["get", "on"], 2.2, 1.2] }, layout: { "line-join": "round" } });
    map.addLayer({ id: "plan-names", type: "symbol", source: "plan", minzoom: 13, filter: ["get", "on"], layout: { "symbol-placement": "line", "text-field": ["get", "n"], "text-font": ["Noto Sans Regular"], "text-size": 12 }, paint: { "text-color": "#8c0d3b", "text-halo-color": "#fff", "text-halo-width": 2 } });
    map.addSource("finds", { type: "geojson", data: EMPTY });
    map.addLayer({ id: "finds", type: "circle", source: "finds", paint: { "circle-color": "rgba(255,255,255,.05)", "circle-radius": ["case", ["get", "now"], 17, 12], "circle-stroke-width": ["case", ["get", "now"], 4, 2.5], "circle-stroke-color": ["case", ["get", "on"], "#ff2e7e", "#5b6b78"] } });
    map.addLayer({ id: "find-names", type: "symbol", source: "finds", minzoom: 13, layout: { "text-field": ["get", "n"], "text-font": ["Noto Sans Regular"], "text-size": 12, "text-anchor": "left", "text-offset": [1.4, 0] }, paint: { "text-color": "#0b2233", "text-halo-color": "#fff", "text-halo-width": 1.8 } });
    map.addSource("ghost", { type: "geojson", data: EMPTY });
    map.addLayer({ id: "ghost", type: "symbol", source: "ghost", layout: { "icon-image": ["get", "icon"], "icon-allow-overlap": true, "icon-ignore-placement": true } });
  }

  override setLayers(s: LayerSettings & { points?: boolean; outlines?: boolean }) {
    super.setLayers(s);
    const { map } = this, show = (id: string, on: boolean) => map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    map.setLayoutProperty("marks", "text-field", s.labels ? ["step", ["zoom"], "", 12, ["get", "name"]] : "");
    show("survey-points", s.points !== false);
    for (const id of ["outline-fill", "outline-casing", "outline", "outline-names"]) show(id, s.outlines !== false);
    map.setPaintProperty("outline-names", "text-color", s.night ? "#fff" : "#0b2233");
    map.setPaintProperty("outline-names", "text-halo-color", s.night ? "rgba(0,0,0,.85)" : "rgba(255,255,255,.9)");
  }

  /** Draws the edge of each survey. One can stand out. */
  setOutlines(list: Outline[], on: number | null) {
    const { map } = this, data = (features: GeoJSON.Feature[]) => ({ type: "FeatureCollection" as const, features });
    (map.getSource("outlines") as GeoJSONSource | undefined)?.setData(data(list.map((o) => ({ type: "Feature", properties: { id: o.id, color: o.color, on: o.id === on, fill: o.drawn ? 0 : o.id === on ? 0.2 : 0.05 }, geometry: { type: "MultiPolygon", coordinates: o.rings.map((r) => [[...r, r[0]!]]) } }))));
    (map.getSource("outline-names") as GeoJSONSource | undefined)?.setData(data(list.flatMap((o) => {
      const all = o.rings.flat(), xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
      return all.length ? [Chart.point([(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2], { name: o.name })] : [];
    })));
  }
  /** Search lines, joined in the order they're followed. */
  setPlan(lines: LngLat[][]) {
    const line = (coordinates: LngLat[], properties: object): GeoJSON.Feature => ({ type: "Feature", properties, geometry: { type: "LineString", coordinates } });
    this.set("plan", [...lines.slice(1).map((l, i) => line([lines[i]!.at(-1)!, l[0]!], { on: false })), ...lines.map((l, i) => line(l, { on: true, n: lines.length > 1 ? String(i + 1) : "" }))]);
  }
  setFinds(list: { at: LngLat; on: boolean }[], now: number | null) {
    this.set("finds", list.map((f, i) => Chart.point(f.at, { i, n: String(i + 1), on: f.on, now: i === now })));
  }
  findAt(at: LngLat): number | null {
    return (this.under(this.map.project(at), ["finds"], 6)[0]?.properties.i as number | undefined) ?? null;
  }
  private under(p: { x: number; y: number }, layers: string[], pad = 0) {
    const there = layers.filter((l) => this.map.getLayer(l));
    return there.length ? this.map.queryRenderedFeatures([[p.x - pad, p.y - pad], [p.x + pad, p.y + pad]], { layers: there }) : [];
  }
  /** The surveys at a place, and the measured point there if one was pressed. */
  async whatIsAt(at: LngLat): Promise<{ surveys: number[]; point: PointInfo | null }> {
    const p = this.map.project(at), pad = matchMedia("(pointer: coarse)").matches ? 10 : 4, surveys = [...new Set(this.under(p, ["outline-fill"]).map((f) => f.properties.id as number))];
    let best: { s: number; x: number; y: number; i: number } | null = null, least = Infinity;
    for (const f of this.under(p, ["survey-points"], pad)) {
      const q = this.map.project((f.geometry as GeoJSON.Point).coordinates as LngLat), d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d < least) [best, least] = [f.properties as { s: number; x: number; y: number; i: number }, d];
    }
    return { surveys, point: best && (await worker.ask<PointInfo | null>("point", best).catch(() => null)) };
  }

  /** What the map has now, to send it only what's different. */
  private drawn = new Map<number, ChartMark>();
  protected override drawMarks(moved?: { id: number; to: LngLat }) {
    if (moved) {
      const m = this.drawn.get(moved.id);
      return this.set("ghost", m ? [Chart.point(moved.to, { icon: iconId(m) })] : []);
    }
    this.set("ghost", []);
    const feature = (m: ChartMark): GeoJSON.Feature => ({ ...Chart.point([m.lng, m.lat], { id: m.id, name: m.name, icon: iconId(m), color: m.color }), id: m.id });
    const next = new Map(this.shown.map((m) => [m.id, m])), add: GeoJSON.Feature[] = [], remove: number[] = [];
    for (const m of this.shown) {
      const old = this.drawn.get(m.id);
      if (!old || old.lat !== m.lat || old.lng !== m.lng || old.name !== m.name || iconId(old) !== iconId(m)) add.push(feature(m));
    }
    for (const id of this.drawn.keys()) if (!next.has(id)) remove.push(id);
    this.drawn = next;
    const source = this.map.getSource("marks") as GeoJSONSource | undefined;
    if (add.length + remove.length > 3000) source?.setData({ type: "FeatureCollection", features: this.shown.map(feature) });
    else if (add.length || remove.length) source?.updateData({ add, remove } satisfies GeoJSONSourceDiff);
  }
}
