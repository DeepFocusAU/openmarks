import { useEffect, useState, type RefObject } from "react";
import { formatPosition, type CoordFormat } from "../../shared/coords.ts";
import type { LngLat } from "../../shared/geo.ts";
import type { DepthSample } from "../../shared/types.ts";
import { utmText } from "../../shared/utm.ts";
import { api } from "./api.ts";
import type { Location } from "./Location.tsx";
import { depthText } from "./settings.ts";

export type Pointer = (at: LngLat | null) => void;
interface Props {
  /** Set here, for the map to call as the mouse moves. Only this part of the page is then drawn again. */
  pointer: RefObject<Pointer>;
  popup: { at: LngLat; depth: DepthSample | null } | null;
  location: Location;
  /** The depth under the person. */
  below: DepthSample | null;
  hasDepth: boolean;
  coords: CoordFormat;
  utm: boolean;
}

/** The position and depth at the top of the map. */
export function Readout({ pointer, popup, location, below, hasDepth, coords, utm }: Props) {
  const [cursor, setCursor] = useState<LngLat | null>(null);
  const [cursorDepth, setCursorDepth] = useState<DepthSample | null>(null);
  useEffect(() => { pointer.current = setCursor; }, [pointer]);
  // The depth is asked for only once the mouse pauses.
  useEffect(() => {
    if (!cursor || !hasDepth) return setCursorDepth(null);
    const abort = new AbortController();
    const wait = setTimeout(() => api.depth([cursor], abort.signal).then(([d]) => setCursorDepth(d!), () => {}), 60);
    return () => {
      clearTimeout(wait);
      abort.abort();
    };
  }, [cursor, hasDepth]);

  // A touch screen has no pointer to follow, so the bar shows the place last tapped, or where the person is.
  const mine = !cursor && !popup && location.fix;
  const spot = cursor ?? popup?.at ?? location.fix?.at ?? null, depth = cursor ? cursorDepth : popup ? popup.depth : below;
  return (
    <p className="readout mono">
      {spot ? <b>{mine && <i className={location.stale ? "stale" : ""} role="img" aria-label={location.stale ? "Your last known location" : "Your location"} />}{formatPosition(spot[1], spot[0], coords)}{utm && <small>{utmText(spot[1], spot[0])}</small>}</b> : <span>{matchMedia("(hover: none)").matches ? "Tap the map for a position" : "Point at the map for a position"}</span>}
      {spot && hasDepth && <strong>{depth ? depthText(depth.elevation) : "…"}</strong>}
    </p>
  );
}
