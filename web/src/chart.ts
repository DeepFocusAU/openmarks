import * as maplibregl from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import mlcontour from "maplibre-contour";
import type * as GeoJSON from "geojson";
import type { ExpressionSpecification, GeoJSONSource, LayerSpecification, Map as MlMap, RasterDEMSourceSpecification, StyleSpecification } from "maplibre-gl";
import type { LngLat } from "../../shared/geo.ts";
import { MARK_TYPES, type DepthSource, type Mark } from "../../shared/types.ts";
import { symbolUrl } from "./symbols.ts";

maplibregl.setWorkerUrl(workerUrl);

const STYLE_URL = "https://tiles.openfreemap.org/styles/positron";
const LAND = "#efe6cf";
const PLAIN_STYLE: StyleSpecification = { version: 8, sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": "#d4ebf0" } }] };
const EMPTY = { type: "FeatureCollection" as const, features: [] };

/** Shallow to deep, as fractions of the depth range being shown. */
const RAMP = ["#d9f1ec", "#aedde3", "#7fc3d8", "#4fa3c8", "#2f7fb0", "#215d92", "#18406f", "#102a4c"];
/** Depths in metres for the fixed scale, one per ramp colour. */
const FIXED = [0, 10, 20, 40, 80, 200, 2000, 5000];

export interface DepthScale {
  stops: { depth: number; color: string }[];
}
export function depthScale(range: [number, number] | null): DepthScale {
  return { stops: RAMP.map((color, i) => ({ color, depth: range ? range[0] + ((range[1] - range[0]) * i) / (RAMP.length - 1) : FIXED[i]! })) };
}
function reliefColor(scale: DepthScale): ExpressionSpecification {
  const stops = [...scale.stops].reverse().flatMap((s) => [-Math.max(s.depth, 0.2), s.color]);
  return ["interpolate", ["linear"], ["elevation"], ...stops, -0.1, "rgba(217,241,236,0)"] as unknown as ExpressionSpecification;
}

export interface LayerSettings {
  shading: boolean;
  relief: boolean;
  contours: boolean;
  labels: boolean;
}
export type Padding = { top: number; bottom: number; left: number; right: number };
export interface ChartEvents {
  move: (p: LngLat | null) => void;
  click: (p: LngLat, markId: number | null) => void;
  view: () => void;
}

export async function loadStyle(): Promise<{ style: StyleSpecification; basemap: boolean }> {
  try {
    const res = await fetch(STYLE_URL, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(String(res.status));
    const style = (await res.json()) as StyleSpecification;
    for (const l of style.layers) {
      if (l.type === "background") l.paint = { "background-color": LAND };
      if (l.id === "water" && l.type === "fill") l.paint = { ...l.paint, "fill-color": "#d9f1ec" };
      if (l.id === "landcover_wood" && l.type === "fill") l.paint = { ...l.paint, "fill-color": "#dfdcbd" };
      if (l.id === "landuse_residential" && l.type === "fill") l.paint = { ...l.paint, "fill-color": "#e8dcc2" };
    }
    return { style, basemap: true };
  } catch {
    return { style: PLAIN_STYLE, basemap: false };
  }
}

export class Chart {
  readonly map: MlMap;
  readonly ready: Promise<void>;

  constructor(container: HTMLElement, style: StyleSpecification, view: { center: LngLat; zoom: number }, depth: { sources: DepthSource[]; maxzoom: number }, events: ChartEvents) {
    const map = (this.map = new maplibregl.Map({
      container, style, center: view.center, zoom: view.zoom, maxZoom: 19, attributionControl: false,
      dragRotate: false, pitchWithRotate: false, rollEnabled: false, touchPitch: false,
    }));
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    map.addControl(new maplibregl.ScaleControl({ unit: "nautical", maxWidth: 110 }), "bottom-left");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric", maxWidth: 110 }), "bottom-left");
    map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: depth.sources.map((s) => s.attribution) }), "bottom-right");

    map.on("mousemove", (e) => {
      events.move([e.lngLat.lng, e.lngLat.lat]);
      map.getCanvas().style.cursor = this.markAt(e.point) === null ? "" : "pointer";
    });
    map.on("mouseout", () => events.move(null));
    map.on("click", (e) => events.click([e.lngLat.lng, e.lngLat.lat], this.markAt(e.point)));
    map.on("moveend", () => events.view());

    this.ready = new Promise((resolve) => {
      map.once("style.load", async () => {
        await this.addSymbols();
        if (depth.sources.length) this.addDepth(depth.maxzoom);
        this.addOverlays();
        resolve();
        events.view();
      });
    });
  }

  private markAt(point: maplibregl.Point): number | null {
    if (!this.map.getLayer("marks")) return null;
    const pad = matchMedia("(pointer: coarse)").matches ? 14 : 3;
    const hits = this.map.queryRenderedFeatures([[point.x - pad, point.y - pad], [point.x + pad, point.y + pad]], { layers: ["marks"] });
    let best: number | null = null, bestDistance = Infinity;
    for (const f of hits) {
      const p = this.map.project((f.geometry as GeoJSON.Point).coordinates as LngLat);
      const d = Math.hypot(p.x - point.x, p.y - point.y);
      if (d < bestDistance) [best, bestDistance] = [f.properties.id as number, d];
    }
    return best;
  }

  private async addSymbols() {
    await Promise.all(
      MARK_TYPES.flatMap((t) => [true, false].map(async (confirmed) => {
        const img = new Image(64, 64);
        img.src = symbolUrl(t, confirmed, 64);
        await img.decode();
        this.map.addImage(`${t}-${confirmed}`, img, { pixelRatio: 2 });
      })),
    );
  }

  private addDepth(maxzoom: number) {
    const url = `${location.origin}/tiles/depth/{z}/{x}/{y}.png`;
    const dem = new mlcontour.DemSource({ url, encoding: "terrarium", maxzoom, worker: true, cacheSize: 120 });
    dem.setupMaplibre(maplibregl as never);
    const { map } = this;
    const source: RasterDEMSourceSpecification = { type: "raster-dem", encoding: "terrarium", tileSize: 512, maxzoom, tiles: [url] };
    // Shading and relief sample tiles differently, so each needs its own copy of the source.
    map.addSource("depth", source);
    map.addSource("relief", source);
    map.addSource("contours", {
      type: "vector", maxzoom: 15,
      tiles: [dem.contourProtocolUrl({
        thresholds: { 4: [1000, 5000], 6: [500, 1000], 8: [100, 500], 9: [50, 200], 10: [20, 100], 11: [10, 50], 12: [5, 25], 13: [5, 20], 14: [2, 10], 15: [1, 5] },
        contourLayer: "contours", elevationKey: "ele", levelKey: "level", overzoom: 0,
      })],
    });
    const layers = map.getStyle().layers;
    const water = layers.findIndex((l) => l.id === "water");
    const above = water >= 0 ? layers[water + 1]?.id : undefined;
    const under = layers.find((l) => l.type === "symbol")?.id;
    const add = (l: LayerSpecification, before?: string) => map.addLayer(l, before);
    add({ id: "depth-shading", type: "color-relief", source: "depth", paint: { "color-relief-color": reliefColor(depthScale(null)), "color-relief-opacity": 1 } }, above);
    add({
      id: "depth-relief", type: "hillshade", source: "relief",
      paint: { "hillshade-exaggeration": ["interpolate", ["linear"], ["zoom"], 6, 0.35, 12, 0.6, 16, 0.75], "hillshade-shadow-color": "#0a2740", "hillshade-highlight-color": "rgba(255,255,255,.75)", "hillshade-accent-color": "rgba(10,39,64,.25)" },
    }, above);
    const underwater: ExpressionSpecification = ["<", ["get", "ele"], 0];
    add({
      id: "depth-contours", type: "line", source: "contours", "source-layer": "contours", filter: underwater,
      layout: { "line-join": "round" },
      paint: { "line-color": "#0d2f4b", "line-opacity": ["match", ["get", "level"], 1, 0.62, 0.32], "line-width": ["match", ["get", "level"], 1, 1.2, 0.6] },
    }, above);
    add({
      id: "depth-labels", type: "symbol", source: "contours", "source-layer": "contours", filter: ["all", underwater, [">", ["get", "level"], 0]],
      layout: {
        "symbol-placement": "line", "symbol-spacing": 260, "text-size": 11, "text-font": ["Noto Sans Regular"],
        "text-field": ["concat", ["to-string", ["abs", ["get", "ele"]]], " m"], "text-padding": 6,
      },
      paint: { "text-color": "#0d2f4b", "text-halo-color": "rgba(255,255,255,.8)", "text-halo-width": 1.3 },
    }, under);
  }

  private addOverlays() {
    const { map } = this;
    for (const id of ["marks", "selected", "measure", "measure-points", "draft"]) map.addSource(id, { type: "geojson", data: EMPTY });
    const magenta = "#b0127b";
    map.addLayer({ id: "measure-casing", type: "line", source: "measure", paint: { "line-color": "#fff", "line-width": 5, "line-opacity": 0.85 }, layout: { "line-cap": "round", "line-join": "round" } });
    map.addLayer({ id: "measure", type: "line", source: "measure", paint: { "line-color": magenta, "line-width": 2.5 }, layout: { "line-cap": "round", "line-join": "round" } });
    map.addLayer({ id: "selected", type: "circle", source: "selected", paint: { "circle-radius": 22, "circle-color": "rgba(176,18,123,.18)", "circle-stroke-color": magenta, "circle-stroke-width": 2.5 } });
    map.addLayer({
      id: "marks", type: "symbol", source: "marks",
      layout: {
        "icon-image": ["concat", ["get", "type"], "-", ["to-string", ["get", "confirmed"]]],
        "icon-size": ["interpolate", ["linear"], ["zoom"], 5, 0.4, 9, 0.6, 12, 0.85, 14, 1], "icon-allow-overlap": true, "icon-ignore-placement": true,
        "text-field": ["step", ["zoom"], "", 10, ["get", "name"]], "text-font": ["Noto Sans Regular"], "text-size": 12, "text-optional": true,
        "text-anchor": "left", "text-offset": [1.35, 0], "text-max-width": 11, "text-justify": "left",
      },
      paint: { "text-color": "#0b2233", "text-halo-color": "rgba(255,255,255,.92)", "text-halo-width": 1.6 },
    });
    map.addLayer({ id: "measure-points", type: "circle", source: "measure-points", paint: { "circle-radius": 5, "circle-color": "#fff", "circle-stroke-color": magenta, "circle-stroke-width": 2.5 } });
    map.addLayer({ id: "draft-ring", type: "circle", source: "draft", paint: { "circle-radius": 15, "circle-color": "rgba(176,18,123,.15)", "circle-stroke-color": magenta, "circle-stroke-width": 2 } });
    map.addLayer({ id: "draft-dot", type: "circle", source: "draft", paint: { "circle-radius": 3.5, "circle-color": magenta, "circle-stroke-color": "#fff", "circle-stroke-width": 1.5 } });
  }

  private set(source: string, features: GeoJSON.Feature[]) {
    (this.map.getSource(source) as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features });
  }
  private static point = (p: LngLat, properties = {}): GeoJSON.Feature => ({ type: "Feature", properties, geometry: { type: "Point", coordinates: p } });

  setMarks(marks: Mark[]) {
    this.set("marks", marks.map((m) => Chart.point([m.lng, m.lat], { id: m.id, name: m.name, type: m.type, confirmed: m.confirmed })));
  }
  setSelected(m: Mark | null) {
    this.set("selected", m ? [Chart.point([m.lng, m.lat])] : []);
  }
  setDraft(p: LngLat | null) {
    this.set("draft", p ? [Chart.point(p)] : []);
  }
  setMeasure(path: LngLat[], hover?: LngLat | null) {
    this.set("measure", path.length > 1 ? [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: path } }] : []);
    this.set("measure-points", [...path, ...(hover ? [hover] : [])].map((p) => Chart.point(p)));
  }
  setLayers(s: LayerSettings) {
    const show = (id: string, on: boolean) => this.map.getLayer(id) && this.map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    show("depth-shading", s.shading);
    show("depth-relief", s.relief);
    show("depth-contours", s.contours);
    show("depth-labels", s.contours);
    if (this.map.getLayer("marks")) this.map.setLayoutProperty("marks", "text-field", s.labels ? ["step", ["zoom"], "", 10, ["get", "name"]] : "");
  }
  setScale(scale: DepthScale) {
    if (this.map.getLayer("depth-shading")) this.map.setPaintProperty("depth-shading", "color-relief-color", reliefColor(scale));
  }

  /** Moves to a point, keeping it clear of the panel that covers part of the map. */
  goTo(p: LngLat, zoom: number, padding: Padding) {
    this.map.flyTo({ center: p, zoom: Math.max(this.map.getZoom(), zoom), padding, duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 900 });
  }
  fit(marks: { lat: number; lng: number }[], padding: Padding) {
    if (!marks.length) return;
    const b = new maplibregl.LngLatBounds();
    for (const m of marks) b.extend([m.lng, m.lat]);
    const pad = { top: padding.top + 50, bottom: padding.bottom + 50, left: padding.left + 50, right: padding.right + 50 };
    this.map.fitBounds(b, { padding: pad, maxZoom: 13, duration: 700 });
  }
  /** A grid of points across the visible map, for reading the range of depths on screen. */
  viewGrid(n: number, padding: Padding): LngLat[] {
    const { clientWidth: w, clientHeight: h } = this.map.getContainer();
    const out: LngLat[] = [];
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const p = this.map.unproject([
        padding.left + ((i + 0.5) / n) * (w - padding.left - padding.right), padding.top + ((j + 0.5) / n) * (h - padding.top - padding.bottom)]);
      out.push([((p.lng + 540) % 360) - 180, p.lat]);
    }
    return out;
  }
}
