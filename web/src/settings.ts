import { useState } from "react";
import type { CoordFormat } from "../../shared/coords.ts";
import type { DistanceUnit } from "../../shared/geo.ts";
import type { LayerSettings } from "./chart.ts";

export interface Settings extends LayerSettings {
  coords: CoordFormat;
  unit: DistanceUnit;
  /** Spreads the colours over only the depths on screen, which brings out low reef. */
  fitColours: boolean;
}
const DEFAULTS: Settings = { shading: true, relief: true, contours: true, labels: true, coords: "ddm", unit: "nm", fitColours: false };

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
  const [settings, set] = useState(() => load("openmarks.settings", DEFAULTS));
  const change = (patch: Partial<Settings>) =>
    set((s) => {
      const next = { ...s, ...patch };
      store("openmarks.settings", next);
      return next;
    });
  return [settings, change] as const;
}
export const depthText = (elevation: number | null | undefined) =>
  elevation === null || elevation === undefined ? "No depth data" : elevation >= 0 ? "Land" : `${(-elevation).toFixed(-elevation < 100 ? 1 : 0)} m`;
