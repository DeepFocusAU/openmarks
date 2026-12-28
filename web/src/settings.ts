import { useState } from "react";
import type { CoordFormat } from "../../shared/coords.ts";
import type { DistanceUnit } from "../../shared/geo.ts";
import type { LayerSettings, Palette } from "./chart.ts";

export interface Settings extends LayerSettings {
  coords: CoordFormat;
  /** Shows UTM as well in the position bar. */
  utm: boolean;
  unit: DistanceUnit;
  palette: Palette;
  /** Depths the colours are spread over: all, those on screen (which brings out low reef), or a chosen range. */
  colours: "all" | "view" | "custom";
  colourRange: [number, number];
}
const DEFAULTS: Settings = {
  shading: true, palette: "chart", colours: "all", colourRange: [0, 40], backdrop: "chart", relief: true, reliefStrength: 60, light: 315, contours: "normal", contourStep: 5, labels: true,
  highlight: false, highlightRange: [0, 10], exaggeration: 4, images: {}, night: false,
  nav: true, navAids: true, navAnchoring: true, navZones: true, navHazards: true, navFacilities: true, coords: "ddm", utm: false, unit: "nm",
};

export function load<T extends object>(key: string, fallback: T): T {
  try {
    return { ...fallback, ...(JSON.parse(localStorage.getItem(key) ?? "{}") as Partial<T>) };
  } catch {
    return fallback;
  }
}
export function store(key: string, value: object) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private browsing can refuse storage. The setting still applies until the page closes.
  }
}
export function useSettings() {
  const [settings, set] = useState(() => {
    const s = load("openmarks.settings.2", DEFAULTS);
    // Degrees, minutes and seconds used to be a choice.
    return { ...s, coords: s.coords === "dd" ? "dd" : "ddm" } satisfies Settings;
  });
  const change = (patch: Partial<Settings>) =>
    set((s) => {
      const next = { ...s, ...patch };
      store("openmarks.settings.2", next);
      return next;
    });
  return [settings, change] as const;
}
export const depthText = (elevation: number | null | undefined) =>
  elevation === null || elevation === undefined ? "No depth data" : elevation >= 0 ? "Land" : `${(-elevation).toFixed(-elevation < 100 ? 1 : 0)} m`;
