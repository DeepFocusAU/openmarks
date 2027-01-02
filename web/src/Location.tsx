import { Marker } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { distance, type LngLat } from "../../shared/geo.ts";
import { turnBetween } from "../../shared/steer.ts";
import type { Chart, Padding } from "./chart.ts";
import { load, store } from "./settings.ts";
import { Icon } from "./ui.tsx";

export interface Fix { at: LngLat; accuracy: number; /** Degrees true. Null unless moving. */ heading: number | null; /** Metres a second, where the device gives it. */ speed: number | null; time: number }
export interface Location { on: boolean; following: boolean; fix: Fix | null; stale: boolean; problem: string | null; /** False hides the button: this browser can't say where it is. */ offered: boolean; press: () => void; /** Turns it on, and leaves the map where it is. */ begin: () => void; follow: (yes: boolean) => void }

const KEY = "openmarks.location";
const LOST_AFTER = 30_000, LOST_WHILE_STEERING = 10_000;
/** A website is given whatever the browser can work out. Beyond this many metres it's a guess at the town, not a position. */
const TOO_ROUGH = 1000;
const GIVE_UP_AFTER = 45_000;
/** Browsers give a location only to secure addresses. */
const SUPPORTED = PHONE || (window.isSecureContext && !!navigator.geolocation);
const DENIED = IPHONE ? "OpenMarks isn't allowed to use your location. In the iPhone's Settings, open Privacy & Security, Location Services, Safari Websites, and choose While Using the App. Then close OpenMarks and open it again."
  : PHONE ? "OpenMarks isn't allowed to use your location. Allow it in the phone's settings, under Apps, OpenMarks, Permissions."
  : "Your browser isn't allowed to use your location. To use it, allow it in the browser's settings for this site.";
const NOWHERE = "This browser can't find your position, so the location button is hidden. Reload the page to try again.";

/** Whether the person has blocked this website. Null while that isn't known yet, and "unknown" in a browser that doesn't say. */
function usePermission() {
  const [state, setState] = useState<PermissionState | "unknown" | null>(null);
  useEffect(() => {
    if (PHONE || !SUPPORTED) return;
    let status: PermissionStatus | null = null, dead = false;
    const read = () => setState(status!.state);
    (navigator.permissions?.query({ name: "geolocation" }) ?? Promise.reject()).then((s) => {
      if (dead) return;
      status = s;
      read();
      s.addEventListener("change", read);
    }, () => { if (!dead) setState("unknown"); });
    return () => { dead = true; status?.removeEventListener("change", read); };
  }, []);
  return state;
}

/** Where the person is, on the chart. It comes from the device itself, so on a phone it works without a connection. */
export function useLocation(chart: Chart | null, padding: () => Padding, guiding: { courseUp: boolean } | null = null): Location {
  const steering = !!guiding, courseUp = !!guiding?.courseUp;
  const [on, setOn] = useState(() => SUPPORTED && load(KEY, { on: false }).on);
  const permission = usePermission(), known = useRef(permission);
  known.current = permission;
  /** Set once the browser has shown that it can't give a position. */
  const [none, setNone] = useState(false);
  const [following, setFollowing] = useState(false);
  const [fix, setFix] = useState<Fix | null>(null);
  const [stale, setStale] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const jump = useRef(false);

  useEffect(() => {
    if (!on) return setFix(null);
    let watch: number | null = null;
    let slow: ReturnType<typeof setTimeout> | undefined, last: ReturnType<typeof setTimeout> | undefined, found = false;
    const off = (why: string) => {
      store(KEY, { on: false });
      setOn(false);
      setFollowing(false);
      setProblem(why);
    };
    const giveUp = () => { setNone(true); off(NOWHERE); };
    const stop = () => {
      clearTimeout(slow);
      clearTimeout(last);
      if (watch !== null) navigator.geolocation.clearWatch(watch);
      watch = null;
    };
    const start = () => {
      if (watch !== null) return;
      slow = setTimeout(() => setProblem("Still looking for your location. Check that Location is turned on. A clear view of the sky helps."), 20_000);
      if (!PHONE && !found) last = setTimeout(giveUp, GIVE_UP_AFTER);
      watch = navigator.geolocation.watchPosition(({ coords: c }) => {
        // A rough one often comes first, with a better one to follow.
        if (!PHONE && c.accuracy > TOO_ROUGH) return;
        found = true;
        clearTimeout(slow);
        clearTimeout(last);
        setProblem(null);
        setStale(false);
        // The direction means something only while moving.
        const moving = c.heading !== null && !Number.isNaN(c.heading) && (c.speed ?? 0) > 0.7;
        setFix({ at: [c.longitude, c.latitude], accuracy: c.accuracy, heading: moving ? c.heading : null, speed: c.speed === null || Number.isNaN(c.speed) ? null : c.speed, time: Date.now() });
      }, (e) => {
        if (e.code !== e.PERMISSION_DENIED) return PHONE || found ? setProblem("Can't find your location. Check that Location is turned on.") : giveUp();
        // Closing the question without answering isn't a refusal, and then the browser will ask again.
        if (known.current === "unknown") setNone(true);
        off(DENIED);
      }, { enableHighAccuracy: true, maximumAge: 1000 });
    };
    // The satellite receiver uses a lot of battery, so it's off while nobody is looking.
    const look = () => (document.visibilityState === "visible" ? start() : stop());
    look();
    document.addEventListener("visibilitychange", look);
    return () => { stop(); document.removeEventListener("visibilitychange", look); };
  }, [on]);

  // A browser on a computer reports only changes. A phone reports all the time, so silence there means the signal is gone.
  useEffect(() => {
    if (!fix || !(PHONE || (steering && matchMedia("(pointer: coarse)").matches))) return;
    // Counted from the position itself, because it may be an old one by the time steering starts.
    const wait = setTimeout(() => setStale(true), Math.max(0, fix.time + (steering ? LOST_WHILE_STEERING : LOST_AFTER) - Date.now()));
    return () => clearTimeout(wait);
  }, [fix, steering]);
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
    const { clientWidth: w, clientHeight: h } = chart.map.getContainer(), p = padding();
    const up = courseUp ? fix.heading ?? chart.map.getBearing() : undefined;
    // With the way ahead at the top, more of it shows if the boat is lower down.
    if (courseUp) p.top += (h - p.top - p.bottom) * 0.35;
    if (jump.current) {
      jump.current = false;
      return chart.goTo(fix.at, 13, p, up);
    }
    if (chart.map.isMoving()) return;
    // Small steps are left alone, so that the chart isn't redrawn every second.
    const spot = chart.map.project(fix.at), turned = up !== undefined && Math.abs(turnBetween(chart.map.getBearing(), up)) > 6;
    if (turned || Math.hypot(spot.x - (w + p.left - p.right) / 2, spot.y - (h + p.top - p.bottom) / 2) > 30) chart.goTo(fix.at, 0, p, up);
  }, [chart, fix, following, courseUp]);
  // Back to north up once the chart no longer has to turn with the boat.
  useEffect(() => {
    if (chart && courseUp) return () => void chart.north();
  }, [chart, courseUp]);

  const press = () => {
    setProblem(null);
    // Someone steering by the map needs the position, so then this only centres it.
    const next = steering || !(on && following);
    jump.current = next;
    setFollowing(next);
    setOn(next);
    store(KEY, { on: next });
  };
  const offered = PHONE || (SUPPORTED && permission !== null && permission !== "denied" && !none);
  const begin = () => {
    setProblem(null);
    setOn(true);
    store(KEY, { on: true });
  };
  const follow = (yes: boolean) => {
    jump.current = yes;
    setFollowing(yes);
  };
  return { on, following, fix, stale, problem, offered, press, begin, follow };
}

export function LocationButton({ location: l, steering }: { location: Location; steering: boolean }) {
  if (!l.offered) return null;
  const label = !l.on ? "Show my location" : l.following && !steering ? "Hide my location" : "Centre on my location";
  return <button type="button" className={`tool locate ${l.on ? (l.fix ? "on" : "looking") : ""}`} aria-label={label} title={label} aria-pressed={l.following} onClick={l.press}><Icon name="locate" /></button>;
}

/** Far enough apart to read the depth again. */
export const movedOn = (a: LngLat | null, b: LngLat | null) => !a || !b || distance(a, b) > 5;
