import { Marker } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { distance, type LngLat } from "../../shared/geo.ts";
import type { Chart, Padding } from "./chart.ts";
import { load, store } from "./settings.ts";
import { Icon } from "./ui.tsx";

export interface Fix { at: LngLat; accuracy: number; heading: number | null; time: number }
export interface Location { on: boolean; following: boolean; fix: Fix | null; stale: boolean; problem: string | null; press: () => void }

const KEY = "openmarks.location";
const LOST_AFTER = 30_000;
const DENIED = PHONE ? "OpenMarks isn't allowed to use your location. Allow it in the phone's settings, under Apps, OpenMarks, Permissions."
  : "Your browser isn't allowed to use your location. Allow it in the browser's settings for this site.";

/** Where the person is, on the chart. It comes from the device itself, so on a phone it works without a connection. */
export function useLocation(chart: Chart | null, padding: () => Padding): Location {
  const [on, setOn] = useState(() => load(KEY, { on: false }).on);
  const [following, setFollowing] = useState(false);
  const [fix, setFix] = useState<Fix | null>(null);
  const [stale, setStale] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const jump = useRef(false);

  useEffect(() => {
    if (!on) return setFix(null);
    let watch: number | null = null;
    let slow: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(slow);
      if (watch !== null) navigator.geolocation.clearWatch(watch);
      watch = null;
    };
    const start = () => {
      if (watch !== null) return;
      slow = setTimeout(() => setProblem("Still looking for your location. Check that Location is turned on. A clear view of the sky helps."), 20_000);
      watch = navigator.geolocation.watchPosition(({ coords: c }) => {
        clearTimeout(slow);
        setProblem(null);
        setStale(false);
        // The direction means something only while moving.
        const moving = c.heading !== null && !Number.isNaN(c.heading) && (c.speed ?? 0) > 0.7;
        setFix({ at: [c.longitude, c.latitude], accuracy: c.accuracy, heading: moving ? c.heading : null, time: Date.now() });
      }, (e) => {
        if (e.code !== e.PERMISSION_DENIED) return setProblem("Can't find your location. Check that Location is turned on.");
        store(KEY, { on: false });
        setOn(false);
        setFollowing(false);
        setProblem(DENIED);
      }, { enableHighAccuracy: true, maximumAge: 5000 });
    };
    // The satellite receiver uses a lot of battery, so it's off while nobody is looking.
    const look = () => (document.visibilityState === "visible" ? start() : stop());
    look();
    document.addEventListener("visibilitychange", look);
    return () => { stop(); document.removeEventListener("visibilitychange", look); };
  }, [on]);

  // A browser on a computer reports only changes. A phone reports all the time, so silence there means the signal is gone.
  useEffect(() => {
    if (!PHONE || !fix) return;
    const wait = setTimeout(() => setStale(true), LOST_AFTER);
    return () => clearTimeout(wait);
  }, [fix]);
  useEffect(() => {
    if (!problem) return;
    const wait = setTimeout(() => setProblem(null), 9000);
    return () => clearTimeout(wait);
  }, [problem]);

  // The dot, and a circle as large as the position is uncertain.
  const dot = useRef<{ marker: Marker; circle: HTMLElement } | null>(null);
  useEffect(() => {
    if (!chart || !fix) return;
    if (!dot.current) {
      const el = document.createElement("div"), circle = document.createElement("i");
      el.className = "me";
      el.append(circle, document.createElement("b"));
      dot.current = { circle, marker: new Marker({ element: el, pitchAlignment: "map", rotationAlignment: "map", opacityWhenCovered: "1" }).setLngLat(fix.at).addTo(chart.map) };
    }
    const { marker, circle } = dot.current, el = marker.getElement();
    marker.setLngLat(fix.at).setRotation(fix.heading ?? 0);
    el.classList.toggle("moving", fix.heading !== null);
    el.classList.toggle("stale", stale);
    const size = () => {
      const metres = (40_075_016.686 * Math.cos((fix.at[1] * Math.PI) / 180)) / (512 * 2 ** chart.map.getZoom());
      circle.style.width = `${Math.min(4000, (2 * fix.accuracy) / metres)}px`;
    };
    size();
    chart.map.on("zoom", size);
    return () => void chart.map.off("zoom", size);
  }, [chart, fix, stale]);
  useEffect(() => {
    if (fix || !dot.current) return;
    dot.current.marker.remove();
    dot.current = null;
  }, [fix]);

  useEffect(() => {
    if (!chart || !following) return;
    const stop = () => setFollowing(false);
    chart.map.on("dragstart", stop);
    return () => void chart.map.off("dragstart", stop);
  }, [chart, following]);
  useEffect(() => {
    if (!chart || !fix || !following) return;
    const p = padding();
    if (jump.current) {
      jump.current = false;
      return chart.goTo(fix.at, 13, p);
    }
    if (chart.map.isMoving()) return;
    // Small steps are left alone, so that the chart isn't redrawn every second.
    const { clientWidth: w, clientHeight: h } = chart.map.getContainer(), spot = chart.map.project(fix.at);
    if (Math.hypot(spot.x - w / 2, spot.y - (h - p.bottom) / 2) > 30) chart.goTo(fix.at, 0, p);
  }, [chart, fix, following]);

  const press = () => {
    if (!on && !navigator.geolocation) return setProblem("This browser can't show your location.");
    if (!on && !window.isSecureContext) return setProblem("Browsers show your location only on a secure (https) address.");
    setProblem(null);
    const next = !(on && following);
    jump.current = next;
    setFollowing(next);
    setOn(next);
    store(KEY, { on: next });
  };
  return { on, following, fix, stale, problem, press };
}

export function LocationButton({ location: l }: { location: Location }) {
  const label = !l.on ? "Show my location" : l.following ? "Hide my location" : "Centre on my location";
  return <button type="button" className={`tool locate ${l.on ? (l.fix ? "on" : "looking") : ""}`} aria-label={label} title={label} aria-pressed={l.following} onClick={l.press}><Icon name="locate" /></button>;
}

/** Far enough apart to read the depth again. */
export const movedOn = (a: LngLat | null, b: LngLat | null) => !a || !b || distance(a, b) > 5;
