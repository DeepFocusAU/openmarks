import * as maplibregl from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import mlcontour from "maplibre-contour";
import type * as GeoJSON from "geojson";
import type { ExpressionSpecification, GeoJSONSource, LayerSpecification, Map as MlMap, RasterDEMSourceSpecification, RasterSourceSpecification, StyleSpecification } from "maplibre-gl";
import type { LngLat } from "../../shared/geo.ts";
import { MARK_TYPES, type LayerStatus, type Mark } from "../../shared/types.ts";
import { contourManager, landStyle, serveTiles, throughPhone } from "./iphone/host.ts";
import { GROUPS, KINDS, navigation, type Aid, type Group, type Kind, type Navigation } from "./nav/aids.ts";
import { LIFT, navUrl } from "./nav/symbols.ts";
import { isLight, symbolUrl } from "./symbols.ts";

maplibregl.setWorkerUrl(workerUrl);
if (IPHONE) serveTiles();

const STYLE_URL = "https://tiles.openfreemap.org/styles/positron";
const LAND = "#efe6cf";
const PLAIN_STYLE: StyleSpecification = { version: 8, sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": "#dde2e4" } }] };
const EMPTY = { type: "FeatureCollection" as const, features: [] };

/** Shallow to deep, evenly spaced over the depth range being shown. */
export const PALETTES = {
  chart: ["#d9f1ec", "#aedde3", "#7fc3d8", "#4fa3c8", "#2f7fb0", "#215d92", "#18406f", "#102a4c"],
  relief: ["#c8321f", "#ee7d2f", "#f6c945", "#a6d25c", "#3fb68b", "#2a8fc4", "#3b52a8", "#4a2272"],
  viridis: ["#fde725", "#a0da39", "#4ac16d", "#1fa187", "#277f8e", "#365c8d", "#46327e", "#440154"],
  turbo: ["#a11201", "#e4460a", "#fb8022", "#d3e835", "#5dfc6f", "#1bd0d5", "#4686fb", "#30123b"],
  jet: ["#800000", "#ff2000", "#ff9f00", "#dfff20", "#60ff9f", "#009fff", "#0020ff", "#000080"],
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

export type Backdrop = "chart" | "satellite" | "ocean";
/** Pictures that can go under the depths, lowest first. All are free to use with the credit given. */
const BACKDROPS: Record<Exclude<Backdrop, "chart">, Omit<RasterSourceSpecification, "type">[]> = {
  satellite: [
    { tiles: ["https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg"], tileSize: 256, maxzoom: 14,
      attribution: '<a href="https://cloudless.eox.at" target="_blank" rel="noopener">EOxCloudless</a> by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 &amp; 2017)' },
    { tiles: ["https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_Imagery/MapServer/tile/{z}/{y}/{x}"], tileSize: 256, minzoom: 10, maxzoom: 19, bounds: [140.9, -37.6, 153.8, -28.1],
      attribution: '<a href="https://www.spatial.nsw.gov.au" target="_blank" rel="noopener">© NSW Spatial Services</a> (CC BY)' },
  ],
  ocean: [
    { tiles: ["https://wms.gebco.net/mapserv?service=WMS&version=1.1.1&request=GetMap&layers=gebco_latest&styles=&srs=EPSG:3857&format=image/jpeg&width=256&height=256&bbox={bbox-epsg-3857}"], tileSize: 256, maxzoom: 9,
      attribution: 'Imagery reproduced from the <a href="https://www.gebco.net" target="_blank" rel="noopener">GEBCO Grid</a>, GEBCO Compilation Group' },
  ],
};
const ZONE_COLOUR = "#b0127b";
const isBackdrop = (id: string) => id.startsWith("backdrop-");

export type Density = "off" | "fewer" | "normal" | "more" | "custom";
/** Metres between lines, and between the heavier labelled lines, from each zoom level in. */
const SPACING: Record<Exclude<Density, "off" | "custom">, Record<number, [number, number]>> = {
  fewer: { 4: [2000, 4000], 7: [500, 1000], 9: [100, 500], 10: [50, 200], 11: [20, 100], 12: [10, 50], 14: [5, 20], 15: [2, 10] },
  normal: { 4: [1000, 5000], 6: [500, 1000], 8: [100, 500], 9: [50, 200], 10: [20, 100], 11: [10, 50], 12: [5, 25], 13: [5, 20], 14: [2, 10], 15: [1, 5] },
  more: { 4: [500, 1000], 6: [200, 1000], 8: [50, 200], 9: [20, 100], 10: [10, 50], 11: [5, 25], 12: [2, 10], 13: [1, 5], 15: [0.5, 5] },
};

/** The spacing a person asked for. Further out, it's multiplied until the lines no longer merge into a solid colour. */
function ownSpacing(step: number): Record<number, [number, number]> {
  return Object.fromEntries(Object.entries(SPACING.more).map(([zoom, [least]]) => {
    const k = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000].find((k) => k * step >= least / 5) ?? 10000;
    return [zoom, [k * step, k * step * 5]];
  }));
}

export interface LayerSettings extends Record<Group, boolean> {
  /** Buoys, lights, anchorages and zones. Each group of them has its own switch as well. */
  nav: boolean;
  shading: boolean;
  backdrop: Backdrop;
  relief: boolean;
  /** From 0 to 100. */
  reliefStrength: number;
  /** Compass bearing the light comes from. */
  light: number;
  contours: Density;
  /** Metres between lines, when the density is "custom". */
  contourStep: number;
  labels: boolean;
  highlight: boolean;
  highlightRange: [number, number];
  exaggeration: number;
  night: boolean;
  /** Image layers: opacity from 0 to 100, where 0 is hidden. Those not listed are fully visible. */
  images: Record<string, number>;
}
export type Padding = { top: number; bottom: number; left: number; right: number };
/** A mark as it's drawn, with any colours its collection gives it. */
export type ChartMark = Mark & { color?: string | null; label?: string | null };
const iconId = (m: ChartMark) => `${m.type}-${m.confirmed}${m.color ? `-${m.color}` : ""}`;

export interface ChartEvents {
  move: (p: LngLat | null) => void;
  click: (p: LngLat, markId: number | null, shift: boolean, aid?: Aid) => void;
  view: () => void;
  /** Shift and a drag draws a box around marks. */
  box?: (ring: LngLat[]) => void;
}

export async function loadStyle(): Promise<{ style: StyleSpecification; basemap: boolean }> {
  try {
    const get = async () => {
      const res = await fetch(STYLE_URL, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(String(res.status));
      return res.json() as Promise<unknown>;
    };
    const style = (await (IPHONE ? landStyle(STYLE_URL) : get())) as StyleSpecification;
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

  /** Two opposite corners on the screen, as the four corners of a box on the map. */
  private ring = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    ([[a.x, a.y], [b.x, a.y], [b.x, b.y], [a.x, b.y]] as [number, number][]).map((p) => this.map.unproject(p).toArray());

  constructor(container: HTMLElement, style: StyleSpecification, view: { center: LngLat; zoom: number }, layers: LayerStatus, events: ChartEvents) {
    const map = (this.map = new maplibregl.Map({
      container, style, center: view.center, zoom: view.zoom, maxZoom: 19, attributionControl: false,
      dragRotate: false, rollEnabled: false, touchPitch: false, maxPitch: 75,
      // Phones with three pixels to a point have over twice as many to draw as with two, for a difference hard to see.
      ...(devicePixelRatio > 2 && { pixelRatio: 2 }),
      ...(IPHONE && { transformRequest: throughPhone }),
      boxZoom: { boxZoomEnd: (_, a, b) => (a.dist(b) < 8 ? shiftClick(b) : events.box?.(this.ring(a, b))) },
    }));
    // The map keeps a click with Shift held to itself, as a box that was never dragged.
    const shiftClick = (p: maplibregl.Point) => events.click(map.unproject(p).toArray(), this.markAt(p), true);
    map.on("boxzoomcancel", ({ originalEvent: e }) => {
      const r = map.getCanvas().getBoundingClientRect();
      if (e.type === "mouseup") shiftClick(new maplibregl.Point(e.clientX - r.left, e.clientY - r.top));
    });
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    map.addControl(new maplibregl.ScaleControl({ unit: "nautical", maxWidth: 110 }), "bottom-left");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric", maxWidth: 110 }), "bottom-left");

    map.on("mousemove", (e) => {
      events.move([e.lngLat.lng, e.lngLat.lat]);
      map.getCanvas().style.cursor = this.markAt(e.point) === null && !this.aidAt(e.point) ? "" : "pointer";
    });
    map.on("mouseout", () => events.move(null));
    map.on("click", (e) => events.click([e.lngLat.lng, e.lngLat.lat], this.markAt(e.point), false, this.aidAt(e.point)));
    map.on("moveend", () => events.view());
    map.on("remove", () => { this.gone = true; });
    // Shows a moving line at the top while part of the chart is still on its way.
    map.on("dataloading", () => container.classList.add("fetching"));
    map.on("idle", () => container.classList.remove("fetching"));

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

  private markAt = (point: maplibregl.Point) => this.nearest("marks", point);
  private aidAt(point: maplibregl.Point): Aid | undefined {
    const id = this.nearest("nav", point);
    return id === null ? undefined : this.nav?.aids[id];
  }
  private nearest(layer: "marks" | "nav", point: maplibregl.Point): number | null {
    if (!this.map.getLayer(layer)) return null;
    const pad = matchMedia("(pointer: coarse)").matches ? 14 : 3;
    const hits = this.map.queryRenderedFeatures([[point.x - pad, point.y - pad], [point.x + pad, point.y + pad]], { layers: [layer] });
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
    const above = layers.slice(water + 1).find((l) => !isBackdrop(l.id))?.id, under = layers.find((l) => l.type === "symbol")?.id;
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

  private step = 5;
  private contourTiles = () => [this.dem!.contourProtocolUrl({
    thresholds: this.density === "custom" ? ownSpacing(this.step) : SPACING[this.density === "off" ? "normal" : this.density], contourLayer: "contours", elevationKey: "ele", levelKey: "level", overzoom: 1,
  })];

  private addDepth(status: LayerStatus, above: string | undefined) {
    const { map } = this;
    const { maxzoom } = status, url = `${location.origin}/tiles/depth/{z}/{x}/{y}.webp?v=${status.version}`;
    // Each tile's lines also need the tiles around it. On a phone without a connection those may be outside the downloaded area, so it does without.
    this.dem = new mlcontour.DemSource({ url, encoding: "terrarium", maxzoom, sparse: PHONE, worker: !IPHONE, cacheSize: 120, timeoutMs: 60_000, id: `depth-${status.version}` });
    if (IPHONE) this.dem.manager = contourManager;
    const { contourProtocolV4, contourProtocolId } = this.dem;
    maplibregl.addProtocol(contourProtocolId, (request, abort) => {
      // Up close the lines use every sample, so small rocks keep theirs. Further out, half as many look the same and need far fewer tiles.
      const close = request.url.startsWith(`${contourProtocolId}://14/`);
      return contourProtocolV4(close ? { ...request, url: request.url.replace("overzoom=1", "overzoom=0") } : request, abort);
    });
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

  private backdrop: Backdrop = "chart";
  private setBackdrop(kind: Backdrop) {
    const { map } = this;
    if (kind === this.backdrop) return;
    this.backdrop = kind;
    const layers = map.getStyle().layers;
    for (const { id } of layers.filter((l) => isBackdrop(l.id))) map.removeLayer(id), map.removeSource(id);
    const above = layers.slice(layers.findIndex((l) => l.id === "water") + 1).find((l) => !isBackdrop(l.id))?.id;
    if (kind !== "chart") BACKDROPS[kind].forEach((source, i) => {
      const id = `backdrop-${kind}-${i}`;
      map.addSource(id, { type: "raster", ...source });
      map.addLayer({ id, type: "raster", source: id }, above);
    });
    // Woods, suburbs and buildings would cover the picture.
    for (const l of layers) if (l.type === "fill" && /^(landcover|landuse|building|road_area|aeroway-area)/.test(l.id)) map.setLayoutProperty(l.id, "visibility", kind === "chart" ? "visible" : "none");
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
    for (const id of ["marks", "zones", "picked", "course", "selected", "measure", "measure-points", "draft"]) map.addSource(id, { type: "geojson", data: EMPTY });
    const magenta = "#b0127b";
    map.addLayer({ id: "zones-fill", type: "fill", source: "zones", paint: { "fill-color": magenta, "fill-opacity": 0.06 } });
    map.addLayer({ id: "zones", type: "line", source: "zones", paint: { "line-color": magenta, "line-width": 2, "line-dasharray": [3, 2] } });
    const of = (kind: string): ExpressionSpecification => ["==", ["get", "kind"], kind], round = { "line-cap": "round", "line-join": "round" } as const;
    map.addLayer({ id: "course-goal", type: "line", source: "course", filter: of("goal"), paint: { "line-color": magenta, "line-width": 1.5, "line-dasharray": [2, 2] } });
    map.addLayer({ id: "course-casing", type: "line", source: "course", filter: ["in", ["get", "kind"], ["literal", ["leg", "ahead"]]], paint: { "line-color": "#fff", "line-width": 5, "line-opacity": 0.8 }, layout: round });
    map.addLayer({ id: "course-leg", type: "line", source: "course", filter: of("leg"), paint: { "line-color": magenta, "line-width": 2.5 }, layout: round });
    map.addLayer({ id: "course-direct", type: "line", source: "course", filter: of("direct"), paint: { "line-color": magenta, "line-width": 2, "line-dasharray": [1.5, 2] } });
    map.addLayer({ id: "course-ahead", type: "line", source: "course", filter: of("ahead"), paint: { "line-color": "#1a73e8", "line-width": 2.5 }, layout: round });
    map.addLayer({ id: "measure-casing", type: "line", source: "measure", paint: { "line-color": "#fff", "line-width": 5, "line-opacity": 0.85 }, layout: { "line-cap": "round", "line-join": "round" } });
    map.addLayer({ id: "measure", type: "line", source: "measure", paint: { "line-color": magenta, "line-width": 2.5 }, layout: { "line-cap": "round", "line-join": "round" } });
    map.addLayer({ id: "selected", type: "circle", source: "selected", paint: { "circle-radius": 22, "circle-color": "rgba(176,18,123,.18)", "circle-stroke-color": magenta, "circle-stroke-width": 2.5 } });
    map.addLayer({ id: "picked", type: "circle", source: "picked", paint: { "circle-radius": 19, "circle-color": "rgba(10,102,194,.28)", "circle-stroke-color": "#0a66c2", "circle-stroke-width": 3 } });
    map.addLayer({
      id: "marks", type: "symbol", source: "marks",
      layout: {
        "icon-image": ["get", "icon"],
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

  private nav: Navigation | null = null;
  private navWanted: LayerSettings | null = null;
  private gone = false;
  private navLayers = ["nav-zones-fill", "nav-zones", "nav-lines", "nav-zone-names", "nav"];
  /** Shows the navigation overlay, or the groups of it that are wanted. It's fetched the first time. */
  private setNavigation(s: LayerSettings) {
    this.navWanted = s;
    if (!this.nav) {
      if (s.nav) navigation().then((nav) => {
        if (this.nav || this.gone) return;
        this.addNavigation(nav);
        this.setNavigation(this.navWanted!);
      }, () => {}); // Without a connection, it's asked for again when a setting changes.
      return;
    }
    const groups = (Object.keys(GROUPS) as Group[]).filter((g) => s[g]);
    const wanted: ExpressionSpecification = ["in", ["get", "group"], ["literal", groups]];
    for (const id of this.navLayers) {
      this.map.setLayoutProperty(id, "visibility", s.nav && groups.length ? "visible" : "none");
      const own: ExpressionSpecification[] = id === "nav" ? [["<=", ["get", "from"], ["zoom"]]] : id === "nav-lines" ? [["==", ["geometry-type"], "LineString"]] : [["==", ["geometry-type"], "Polygon"]];
      this.map.setFilter(id, ["all", wanted, ...own]);
    }
    const ink = s.night || (s.backdrop === "satellite" && !s.shading);
    for (const id of ["nav", "nav-zone-names"]) {
      this.map.setPaintProperty(id, "text-color", ink ? "#ffd9f0" : id === "nav" ? "#7d0b57" : ZONE_COLOUR);
      this.map.setPaintProperty(id, "text-halo-color", ink ? "rgba(0,0,0,.85)" : "rgba(255,255,255,.9)");
    }
  }
  private addNavigation(nav: Navigation) {
    const { map } = this;
    this.nav = nav;
    // Drawn the first time each is needed, because most of the hundred or so are never seen.
    map.setMissingStyleImageResolver(async (id) => {
      if (!id.startsWith("nav/")) return;
      const img = new Image();
      img.src = navUrl(id, 2);
      await img.decode();
      if (!map.hasImage(id)) map.addImage(id, img, { pixelRatio: 2 });
    });
    map.addSource("nav", { type: "geojson", data: nav.points, attribution: `Navigation marks: ${nav.nsw && '© <a href="https://opendata.transport.nsw.gov.au" target="_blank" rel="noopener">Transport for NSW</a> (CC BY), '}© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>` });
    map.addSource("nav-shapes", { type: "geojson", data: nav.shapes, tolerance: 0.6 });
    const add = (l: LayerSpecification) => map.addLayer(l, "zones-fill");
    add({ id: "nav-zones-fill", type: "fill", source: "nav-shapes", minzoom: 10.5, paint: { "fill-color": ZONE_COLOUR, "fill-opacity": 0.05 } });
    add({ id: "nav-zones", type: "line", source: "nav-shapes", minzoom: 10.5, paint: { "line-color": ZONE_COLOUR, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.7, 14, 1.6], "line-dasharray": [4, 2.5] } });
    add({ id: "nav-lines", type: "line", source: "nav-shapes", minzoom: 7, paint: { "line-color": ZONE_COLOUR, "line-width": ["interpolate", ["linear"], ["zoom"], 7, 0.8, 14, 1.8], "line-dasharray": [2, 1.5] } });
    add({
      id: "nav-zone-names", type: "symbol", source: "nav-shapes", minzoom: 11.5,
      layout: { "text-field": ["get", "label"], "text-font": ["Noto Sans Regular"], "text-size": 11.5, "text-max-width": 9, "text-padding": 12 }, paint: { "text-halo-width": 1.4 },
    });
    add({
      id: "nav", type: "symbol", source: "nav",
      layout: {
        "icon-image": ["get", "icon"], "icon-offset": ["case", ["get", "sign"], ["literal", [0, 0]], ["literal", [0, LIFT]]], "symbol-sort-key": ["get", "order"], "icon-padding": 0,
        "icon-size": ["interpolate", ["linear"], ["zoom"], 5, 0.5, 9, 0.55, 12, 0.72, 15, 0.95],
        // Crowded symbols give way to each other until there's room for all of them.
        "icon-overlap": ["step", ["zoom"], "never", 14, "always"],
        "text-field": ["step", ["zoom"], "", 12.5, ["case", ["!=", ["get", "light"], ""], ["get", "light"], ["get", "name"]]], "text-font": ["Noto Sans Regular"], "text-size": 11, "text-optional": true,
        "text-anchor": "top", "text-offset": [0, 0.6], "text-max-width": 9,
      },
      paint: { "text-halo-width": 1.4 },
    });
  }
  /** Names the zones a place is in, for its popup. */
  zonesAt(p: LngLat): { name: string; note: string }[] {
    if (!this.nav || !this.navWanted?.nav) return [];
    const at = this.map.project(p), near = 6;
    const hits = [...this.map.queryRenderedFeatures(at, { layers: ["nav-zones-fill"] }), ...this.map.queryRenderedFeatures([[at.x - near, at.y - near], [at.x + near, at.y + near]], { layers: ["nav-lines"] })];
    const seen = new Map(hits.map(({ properties: f }) => {
      const [title, , note] = KINDS[f.kind as Kind], name = f.name as string;
      return [`${f.kind}/${name}`, { name: name ? `${title}: ${name}` : title, note: [note, f.facts as string].filter(Boolean).join(" ") }];
    }));
    return [...seen.values()];
  }

  private images = new Set<string>();
  /** Draws the symbols of marks whose collection has its own colour, the first time each is needed. */
  private async addColours(marks: ChartMark[]) {
    await Promise.all(marks.map(async (m) => {
      const id = iconId(m);
      if (!m.color || this.images.has(id)) return;
      this.images.add(id);
      const img = new Image(64, 64);
      img.src = symbolUrl(m.type, m.confirmed, 64, m.color);
      await img.decode();
      this.map.addImage(id, img, { pixelRatio: 2 });
    }));
  }

  private set(source: string, features: GeoJSON.Feature[]) {
    (this.map.getSource(source) as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features });
  }
  private static point = (p: LngLat, properties = {}): GeoJSON.Feature => ({ type: "Feature", properties, geometry: { type: "Point", coordinates: p } });

  private shown: ChartMark[] = [];
  setMarks(marks: ChartMark[]) {
    this.shown = marks;
    void this.addColours(marks).then(() => { if (this.shown === marks) this.drawMarks(); });
  }
  private drawMarks(moved?: { id: number; to: LngLat }) {
    this.set("marks", this.shown.map((m) => Chart.point(m.id === moved?.id ? moved.to : [m.lng, m.lat], {
      id: m.id, name: m.name, icon: iconId(m), ...(m.label && { label: m.label, halo: isLight(m.label) ? "rgba(11,34,51,.9)" : "rgba(255,255,255,.92)" }),
    })));
  }
  /** Rings the marks that are selected together. */
  setPicked(marks: Mark[]) {
    this.set("picked", marks.map((m) => Chart.point([m.lng, m.lat])));
  }
  /** Outlines the areas that marks are being filtered by. */
  setZones(rings: LngLat[][]) {
    this.set("zones", rings.map((r) => ({ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[...r, r[0]!]] } })));
  }

  /** Lets a finger or the mouse drag a box instead of the map, once. Returns a way to stop waiting for it. */
  dragBox(done: (ring: LngLat[]) => void): () => void {
    const el = this.map.getCanvasContainer(), box = document.createElement("div");
    box.className = "draw-box";
    let from: { x: number; y: number; id: number } | null = null;
    const at = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const down = (e: PointerEvent) => {
      if (from || e.button) return;
      from = { ...at(e), id: e.pointerId };
      el.setPointerCapture(e.pointerId);
      el.append(box);
      move(e);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== from?.id) return;
      const to = at(e);
      Object.assign(box.style, { left: `${Math.min(from.x, to.x)}px`, top: `${Math.min(from.y, to.y)}px`, width: `${Math.abs(to.x - from.x)}px`, height: `${Math.abs(to.y - from.y)}px` });
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== from?.id) return;
      const a = from, b = at(e);
      from = null;
      box.remove();
      // A tap, or a slip of a few pixels, isn't a box.
      if (Math.abs(a.x - b.x) < 8 || Math.abs(a.y - b.y) < 8) return;
      stop();
      done(this.ring(a, b));
    };
    const cancel = () => { from = null; box.remove(); };
    const free = this.holdStill();
    const listen = { pointerdown: down, pointermove: move, pointerup: up, pointercancel: cancel };
    for (const [name, fn] of Object.entries(listen)) el.addEventListener(name, fn as EventListener);
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      for (const [name, fn] of Object.entries(listen)) el.removeEventListener(name, fn as EventListener);
      cancel();
      free();
    };
    return stop;
  }
  /** Stops drags from moving the map until the returned function is called. */
  private holdStill() {
    const { map } = this, canvas = map.getCanvas(), was = canvas.style.touchAction;
    map.dragPan.disable();
    map.boxZoom.disable();
    canvas.style.touchAction = "none";
    return () => {
      map.dragPan.enable();
      map.boxZoom.enable();
      canvas.style.touchAction = was;
    };
  }

  /** Lets marks be dragged to a new place. Returns a way to stop. */
  dragMarks(can: (id: number) => boolean, done: (id: number, to: LngLat) => void): () => void {
    const { map } = this, el = map.getCanvasContainer(), canvas = map.getCanvas();
    let held: { id: number; pointer: number; x: number; y: number; dx: number; dy: number; to: LngLat | null; free: () => void } | null = null;
    const at = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const drop = () => {
      if (!held) return;
      const h = held;
      held = null;
      h.free();
      canvas.style.touchAction = "none";
      return h;
    };
    const down = (e: PointerEvent) => {
      // A second finger means a pinch, not a drag.
      if (held) return void (drop(), this.drawMarks());
      if (e.button) return;
      const p = at(e), id = this.markAt(new maplibregl.Point(p.x, p.y)), m = this.shown.find((m) => m.id === id);
      if (!m || !can(m.id)) return;
      // Kept at the same distance from the finger, so the mark doesn't jump under it.
      const s = map.project([m.lng, m.lat]);
      held = { id: m.id, pointer: e.pointerId, ...p, dx: s.x - p.x, dy: s.y - p.y, to: null, free: this.holdStill() };
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== held?.pointer) return;
      const p = at(e);
      if (!held.to && Math.hypot(p.x - held.x, p.y - held.y) < 6) return;
      held.to = map.unproject([p.x + held.dx, p.y + held.dy]).toArray();
      this.drawMarks({ id: held.id, to: held.to });
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== held?.pointer) return;
      const h = drop()!;
      if (h.to) done(h.id, h.to);
    };
    const cancel = () => { if (drop()) this.drawMarks(); };
    const was = canvas.style.touchAction, listen = { pointerdown: down, pointermove: move, pointerup: up, pointercancel: cancel };
    canvas.style.touchAction = "none";
    // Ahead of the map's own handling, which would otherwise already be panning.
    for (const [name, fn] of Object.entries(listen)) (name === "pointerdown" ? el : window).addEventListener(name, fn as EventListener, true);
    return () => {
      for (const [name, fn] of Object.entries(listen)) (name === "pointerdown" ? el : window).removeEventListener(name, fn as EventListener, true);
      cancel();
      canvas.style.touchAction = was;
    };
  }
  setSelected(m: Mark | null) {
    this.set("selected", m ? [Chart.point([m.lng, m.lat])] : []);
  }
  setDraft(p: LngLat | null) {
    this.set("draft", p ? [Chart.point(p)] : []);
  }
  /** What's drawn while navigating: the line from the start, the way from here to the mark, where the boat is heading, and the circle that counts as arriving. */
  setCourse(c: { leg: LngLat[] | null; direct: LngLat[] | null; from: LngLat | null; ahead: LngLat | null; goal: LngLat[] | null } | null) {
    if (this.gone) return;
    const line = (kind: string, path: LngLat[] | null): GeoJSON.Feature[] => (path ? [{ type: "Feature", properties: { kind }, geometry: { type: "LineString", coordinates: path } }] : []);
    this.set("course", c ? [...line("goal", c.goal && [...c.goal, c.goal[0]!]), ...line("leg", c.leg), ...line("direct", c.direct), ...line("ahead", c.ahead && c.from && [c.from, c.ahead])] : []);
  }
  setMeasure(path: LngLat[], hover?: LngLat | null) {
    this.set("measure", path.length > 1 ? [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: path } }] : []);
    this.set("measure-points", [...path, ...(hover ? [hover] : [])].map((p) => Chart.point(p)));
  }
  setLayers(s: LayerSettings) {
    const { map } = this;
    const show = (id: string, on: boolean) => map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    this.setBackdrop(s.backdrop);
    if (map.getLayer("depth-shading")) {
      show("depth-shading", s.shading);
      show("depth-highlight", s.highlight);
      map.setPaintProperty("depth-highlight", "color-relief-color", highlightColor(s.highlightRange));
      show("depth-relief", s.relief);
      const k = s.reliefStrength / 100;
      map.setPaintProperty("depth-relief", "hillshade-exaggeration", ["interpolate", ["linear"], ["zoom"], 6, 0.55 * k, 12, k, 16, k]);
      map.setPaintProperty("depth-relief", "hillshade-illumination-direction", s.light);
      show("depth-contours", s.contours !== "off");
      // Open sea is nearly black from above.
      map.setPaintProperty("depth-contours", "line-color", s.backdrop === "satellite" && !s.shading ? "#d9f1ec" : "#0d2f4b");
      show("depth-labels", s.contours !== "off");
      if (s.contours !== "off" && (s.contours !== this.density || (s.contours === "custom" && s.contourStep !== this.step))) {
        this.density = s.contours;
        this.step = s.contourStep;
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
      const pale = s.night || (s.backdrop === "satellite" && !s.shading && id === "depth-labels");
      const ink = pale ? "#fff" : id === "marks" ? "#0b2233" : "#0d2f4b", halo = pale ? "rgba(0,0,0,.85)" : id === "marks" ? "rgba(255,255,255,.92)" : "rgba(255,255,255,.8)";
      map.setPaintProperty(id, "text-color", ["coalesce", ["get", "label"], ink]);
      map.setPaintProperty(id, "text-halo-color", ["coalesce", ["get", "halo"], halo]);
    }
    this.setNavigation(s);
    map.setLayoutProperty("marks", "text-field", s.labels ? ["step", ["zoom"], "", 10, ["get", "name"]] : "");
  }
  setScale(scale: DepthScale) {
    if (this.map.getLayer("depth-shading")) this.map.setPaintProperty("depth-shading", "color-relief-color", reliefColor(scale));
  }

  /** Moves to a point, keeping it clear of the panel that covers part of the map. */
  goTo(p: LngLat, zoom: number, padding: Padding, bearing = this.tilted ? this.map.getBearing() : 0) {
    // An offset, because the map would keep padding and add it to every later move.
    const offset: [number, number] = [(padding.left - padding.right) / 2, (padding.top - padding.bottom) / 2];
    this.map.flyTo({ center: p, bearing, zoom: Math.max(this.map.getZoom(), zoom), offset, duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 900 });
  }
  north() {
    if (!this.gone && this.map.getBearing()) this.map.easeTo({ bearing: 0, duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 500 });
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
