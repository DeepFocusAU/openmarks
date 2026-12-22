import * as maplibregl from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import mlcontour from "maplibre-contour";
import type * as GeoJSON from "geojson";
import type { ExpressionSpecification, GeoJSONSource, LayerSpecification, Map as MlMap, RasterDEMSourceSpecification, StyleSpecification } from "maplibre-gl";
import type { LngLat } from "../../shared/geo.ts";
import { MARK_TYPES, type LayerStatus, type Mark } from "../../shared/types.ts";
import { symbolUrl } from "./symbols.ts";

maplibregl.setWorkerUrl(workerUrl);

const STYLE_URL = "https://tiles.openfreemap.org/styles/positron";
const LAND = "#efe6cf";
const PLAIN_STYLE: StyleSpecification = { version: 8, sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": "#dde2e4" } }] };
const EMPTY = { type: "FeatureCollection" as const, features: [] };

/** Shallow to deep, evenly spaced over the depth range being shown. */
export const PALETTES = {
  chart: ["#d9f1ec", "#aedde3", "#7fc3d8", "#4fa3c8", "#2f7fb0", "#215d92", "#18406f", "#102a4c"],
  relief: ["#c8321f", "#ee7d2f", "#f6c945", "#a6d25c", "#3fb68b", "#2a8fc4", "#3b52a8", "#4a2272"],
  contrast: ["#fffbe0", "#ffe27a", "#8fd694", "#2fa7a0", "#1b6f9c", "#203a7d", "#1a1446", "#07040f"],
} as const;
export type Palette = keyof typeof PALETTES;
/** Depths in metres for the fixed scale, one per ramp colour. */
const FIXED = [0, 10, 20, 40, 80, 200, 2000, 5000];

export interface DepthScale {
  stops: { depth: number; color: string }[];
}
export function depthScale(palette: Palette, range: [number, number] | null): DepthScale {
  const ramp = PALETTES[palette];
  return { stops: ramp.map((color, i) => ({ color, depth: range ? range[0] + ((range[1] - range[0]) * i) / (ramp.length - 1) : FIXED[i]! })) };
}
function reliefColor(scale: DepthScale): ExpressionSpecification {
  const stops = [...scale.stops].reverse().flatMap((s) => [-Math.max(s.depth, 0.2), s.color]);
  return ["interpolate", ["linear"], ["elevation"], ...stops, -0.1, "rgba(217,241,236,0)"] as unknown as ExpressionSpecification;
}
const HIGHLIGHT = "rgba(255,176,0,.62)", CLEAR = "rgba(255,176,0,0)";
function highlightColor([from, to]: [number, number]): ExpressionSpecification {
  const top = -Math.max(Math.min(from, to), 0.2), bottom = Math.min(-Math.max(from, to), top - 0.05);
  return ["interpolate", ["linear"], ["elevation"], bottom - 0.02, CLEAR, bottom, HIGHLIGHT, top, HIGHLIGHT, top + 0.02, CLEAR] as unknown as ExpressionSpecification;
}

export type Density = "off" | "fewer" | "normal" | "more";
/** Metres between lines, and between the heavier labelled lines, from each zoom level in. */
const SPACING: Record<Exclude<Density, "off">, Record<number, [number, number]>> = {
  fewer: { 4: [2000, 4000], 7: [500, 1000], 9: [100, 500], 10: [50, 200], 11: [20, 100], 12: [10, 50], 14: [5, 20], 15: [2, 10] },
  normal: { 4: [1000, 5000], 6: [500, 1000], 8: [100, 500], 9: [50, 200], 10: [20, 100], 11: [10, 50], 12: [5, 25], 13: [5, 20], 14: [2, 10], 15: [1, 5] },
  more: { 4: [500, 1000], 6: [200, 1000], 8: [50, 200], 9: [20, 100], 10: [10, 50], 11: [5, 25], 12: [2, 10], 13: [1, 5], 15: [0.5, 5] },
};

export interface LayerSettings {
  shading: boolean;
  relief: boolean;
  /** From 0 to 100. */
  reliefStrength: number;
  /** Compass bearing the light comes from. */
  light: number;
  contours: Density;
  labels: boolean;
  highlight: boolean;
  highlightRange: [number, number];
  exaggeration: number;
  night: boolean;
  /** Image layers: opacity from 0 to 100, where 0 is hidden. Those not listed are fully visible. */
  images: Record<string, number>;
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
      // Water without depth data is grey, so it can't be mistaken for shallows.
      if (l.id === "water" && l.type === "fill") l.paint = { ...l.paint, "fill-color": "#dde2e4" };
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

  constructor(container: HTMLElement, style: StyleSpecification, view: { center: LngLat; zoom: number }, layers: LayerStatus, events: ChartEvents) {
    const map = (this.map = new maplibregl.Map({
      container, style, center: view.center, zoom: view.zoom, maxZoom: 19, attributionControl: false,
      dragRotate: false, rollEnabled: false, touchPitch: false, maxPitch: 75,
    }));
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    map.addControl(new maplibregl.ScaleControl({ unit: "nautical", maxWidth: 110 }), "bottom-left");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric", maxWidth: 110 }), "bottom-left");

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
        this.addOverlays();
        this.setSources(layers);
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

  private attribution: maplibregl.AttributionControl | null = null;
  private dem: InstanceType<typeof mlcontour.DemSource> | null = null;
  private imageIds: string[] = [];
  private density: Density = "normal";

  /** Puts the depth and image layers on the map, replacing any from before. */
  setSources(status: LayerStatus) {
    const { map } = this;
    map.setTerrain(null);
    for (const id of ["depth-labels", "depth-contours", "depth-relief", "depth-highlight", "depth-shading"]) if (map.getLayer(id)) map.removeLayer(id);
    for (const id of this.imageIds) map.removeLayer(id);
    for (const id of ["depth", "relief", "terrain", "contours", ...this.imageIds]) if (map.getSource(id)) map.removeSource(id);
    this.imageIds = [];
    this.dem = null;

    if (this.attribution) map.removeControl(this.attribution);
    this.attribution = new maplibregl.AttributionControl({ compact: true, customAttribution: [...new Set(status.layers.map((l) => l.attribution).filter(Boolean))] });
    map.addControl(this.attribution, "bottom-right");
    // Starts as a button, because the full credits would cover the scale bars on a small screen.
    map.getContainer().querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
    map.getContainer().querySelector(".maplibregl-ctrl-attrib")?.removeAttribute("open");

    const layers = map.getStyle().layers;
    const water = layers.findIndex((l) => l.id === "water");
    const above = layers[water + 1]?.id, under = layers.find((l) => l.type === "symbol")?.id;
    const hasDepth = status.layers.some((l) => l.kind === "depth");
    if (hasDepth) this.addDepth(status, above);
    // Images go over the depth colours, under the contour lines. The first listed is the finest, so it goes on top.
    for (const l of status.layers.filter((l) => l.kind === "image").reverse()) {
      const id = `image-${l.id}`;
      map.addSource(id, { type: "raster", tileSize: 512, maxzoom: l.maxzoom, bounds: l.bounds, tiles: [`${location.origin}/tiles/image/${l.id}/{z}/{x}/{y}.webp?v=${status.version}`] });
      map.addLayer({ id, type: "raster", source: id }, hasDepth ? "depth-contours" : above);
      this.imageIds.push(id);
    }
    if (hasDepth)
      map.addLayer({
        id: "depth-labels", type: "symbol", source: "contours", "source-layer": "contours", filter: ["all", ["<", ["get", "ele"], 0], [">", ["get", "level"], 0]],
        layout: {
          "symbol-placement": "line", "symbol-spacing": 260, "text-size": 11, "text-font": ["Noto Sans Regular"],
          "text-field": ["concat", ["to-string", ["abs", ["get", "ele"]]], " m"], "text-padding": 6,
        },
        paint: { "text-color": "#0d2f4b", "text-halo-color": "rgba(255,255,255,.8)", "text-halo-width": 1.3 },
      }, under);
  }

  private contourTiles = () => [this.dem!.contourProtocolUrl({
    thresholds: SPACING[this.density === "off" ? "normal" : this.density], contourLayer: "contours", elevationKey: "ele", levelKey: "level", overzoom: 0,
  })];

  private addDepth(status: LayerStatus, above: string | undefined) {
    const { map } = this;
    const { maxzoom } = status, url = `${location.origin}/tiles/depth/{z}/{x}/{y}.webp?v=${status.version}`;
    this.dem = new mlcontour.DemSource({ url, encoding: "terrarium", maxzoom, worker: true, cacheSize: 120, timeoutMs: 60_000, id: `depth-${status.version}` });
    this.dem.setupMaplibre(maplibregl as never);
    const source: RasterDEMSourceSpecification = { type: "raster-dem", encoding: "terrarium", tileSize: 512, maxzoom, tiles: [url] };
    // Colours, shading and 3D sample tiles differently, so each needs its own copy of the source.
    for (const id of ["depth", "relief", "terrain"]) map.addSource(id, source);
    map.addSource("contours", { type: "vector", maxzoom: 15, tiles: this.contourTiles() });
    const add = (l: LayerSpecification) => map.addLayer(l, above);
    add({ id: "depth-shading", type: "color-relief", source: "depth", paint: { "color-relief-color": reliefColor(depthScale("chart", null)) } });
    add({ id: "depth-highlight", type: "color-relief", source: "depth", layout: { visibility: "none" }, paint: { "color-relief-color": highlightColor([0, 10]) } });
    add({
      id: "depth-relief", type: "hillshade", source: "relief",
      paint: { "hillshade-illumination-anchor": "map", "hillshade-shadow-color": "#0a2740", "hillshade-highlight-color": "rgba(255,255,255,.75)", "hillshade-accent-color": "rgba(10,39,64,.25)" },
    });
    add({
      id: "depth-contours", type: "line", source: "contours", "source-layer": "contours", filter: ["<", ["get", "ele"], 0],
      layout: { "line-join": "round" },
      paint: { "line-color": "#0d2f4b", "line-opacity": ["match", ["get", "level"], 1, 0.62, 0.32], "line-width": ["match", ["get", "level"], 1, 1.2, 0.6] },
    });
  }

  private tilted = false;
  /** Switches between the flat chart and the 3D seabed. */
  set3d(on: boolean, exaggeration: number) {
    const { map } = this;
    if (!map.getSource("terrain")) on = false;
    map.setTerrain(on ? { source: "terrain", exaggeration } : null);
    if (on === this.tilted) return;
    this.tilted = on;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (on) {
      map.dragRotate.enable();
      map.touchZoomRotate.enableRotation();
      map.touchPitch.enable();
      map.keyboard.enableRotation();
      map.easeTo({ pitch: 60, duration: still ? 0 : 900 });
    } else {
      map.dragRotate.disable();
      map.touchZoomRotate.disableRotation();
      map.touchPitch.disable();
      map.keyboard.disableRotation();
      map.easeTo({ pitch: 0, bearing: 0, duration: still ? 0 : 600 });
    }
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
    const { map } = this;
    const show = (id: string, on: boolean) => map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    if (map.getLayer("depth-shading")) {
      show("depth-shading", s.shading);
      show("depth-highlight", s.highlight);
      map.setPaintProperty("depth-highlight", "color-relief-color", highlightColor(s.highlightRange));
      show("depth-relief", s.relief);
      const k = s.reliefStrength / 100;
      map.setPaintProperty("depth-relief", "hillshade-exaggeration", ["interpolate", ["linear"], ["zoom"], 6, 0.55 * k, 12, k, 16, k]);
      map.setPaintProperty("depth-relief", "hillshade-illumination-direction", s.light);
      show("depth-contours", s.contours !== "off");
      show("depth-labels", s.contours !== "off");
      if (s.contours !== "off" && s.contours !== this.density) {
        this.density = s.contours;
        (map.getSource("contours") as maplibregl.VectorTileSource).setTiles(this.contourTiles());
      }
    }
    for (const id of this.imageIds) {
      const opacity = s.images[id.slice(6)] ?? 100;
      show(id, opacity > 0);
      map.setPaintProperty(id, "raster-opacity", opacity / 100);
    }
    // The whole map is dimmed at night, so names switch to light on dark to stay readable.
    for (const id of ["marks", "depth-labels"]) if (map.getLayer(id)) {
      map.setPaintProperty(id, "text-color", s.night ? "#fff" : id === "marks" ? "#0b2233" : "#0d2f4b");
      map.setPaintProperty(id, "text-halo-color", s.night ? "rgba(0,0,0,.85)" : id === "marks" ? "rgba(255,255,255,.92)" : "rgba(255,255,255,.8)");
    }
    map.setLayoutProperty("marks", "text-field", s.labels ? ["step", ["zoom"], "", 10, ["get", "name"]] : "");
  }
  setScale(scale: DepthScale) {
    if (this.map.getLayer("depth-shading")) this.map.setPaintProperty("depth-shading", "color-relief-color", reliefColor(scale));
  }

  /** Moves to a point, keeping it clear of the panel that covers part of the map. */
  goTo(p: LngLat, zoom: number, padding: Padding) {
    // An offset, because the map would keep padding and add it to every later move.
    const offset: [number, number] = [(padding.left - padding.right) / 2, (padding.top - padding.bottom) / 2];
    this.map.flyTo({ center: p, zoom: Math.max(this.map.getZoom(), zoom), offset, duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 900 });
  }
  /** What the map shows now. */
  get bounds(): [number, number, number, number] {
    const b = this.map.getBounds();
    return [Math.max(-180, b.getWest()), Math.max(-85, b.getSouth()), Math.min(180, b.getEast()), Math.min(85, b.getNorth())];
  }
  fitBounds([w, s, e, n]: [number, number, number, number], padding: Padding) {
    this.fit([{ lng: w, lat: s }, { lng: e, lat: n }], padding, 16);
  }
  fit(marks: { lat: number; lng: number }[], padding: Padding, maxZoom = 13) {
    if (!marks.length) return;
    const b = new maplibregl.LngLatBounds();
    for (const m of marks) b.extend([m.lng, m.lat]);
    const pad = { top: padding.top + 50, bottom: padding.bottom + 50, left: padding.left + 50, right: padding.right + 50 };
    this.map.fitBounds(b, { padding: pad, maxZoom, duration: 700 });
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
