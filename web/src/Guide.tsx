import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { circle, distance, formatDistance, samplePath, type DistanceUnit, type LngLat } from "../../shared/geo.ts";
import { ahead, arrival, checkLine, formatArrival, formatDuration, formatSpeed, progress, secondsToGo, shortest, smooth, type Arrival, type LineCheck } from "../../shared/steer.ts";
import type { DepthSample, Mark } from "../../shared/types.ts";
import { api } from "./api.ts";
import { alarm, keepAwake, readySound } from "./awake.ts";
import type { Chart } from "./chart.ts";
import type { Location } from "./Location.tsx";
import { depthText, load, store } from "./settings.ts";
import { Dialog, Icon, Segmented, Toggle } from "./ui.tsx";

/** Where the person is being guided to. */
export interface Trip {
  /** Set when it's a mark, so that moving the mark moves the trip's end with it. */
  mark: number | null;
  name: string;
  at: LngLat;
  /** Where the line to the mark begins: the first good position after starting. */
  from: LngLat | null;
  since: number;
}
interface Options { courseUp: boolean; /** Metres from the mark that count as arriving, or 0 for no alarm. */ radius: number; magnetic: boolean; sound: boolean }
const TRIP = "openmarks.trip", OPTIONS = "openmarks.guide", DAY = 86_400_000;
const RADII = [0, 20, 50, 100, 200];
/** The dashed line ahead of the boat ends where it will be after this long. */
const AHEAD = 6 * 60;

/** The trip under way. It's kept, so that closing the page or the phone stopping the app doesn't lose it. */
export function useTrip(username: string, marks: Mark[]) {
  const [trip, setTrip] = useState<Trip | null>(() => {
    const kept = load<{ username?: string; trip?: Trip | null }>(TRIP, {});
    return kept.trip && kept.username === username && Date.now() - kept.trip.since < DAY ? kept.trip : null;
  });
  const [options, setOptions] = useState(() => load<Options>(OPTIONS, { courseUp: false, radius: 50, magnetic: false, sound: true }));
  const keep = (t: Trip | null) => {
    store(TRIP, { username, trip: t });
    setTrip(t);
  };
  const mark = trip?.mark ? marks.find((m) => m.id === trip.mark) : undefined;
  const lng = mark?.lng ?? trip?.at[0], lat = mark?.lat ?? trip?.at[1], name = mark?.name ?? trip?.name;
  const now = useMemo<Trip | null>(() => (trip ? { ...trip, name: name!, at: [lng!, lat!] } : null), [trip, name, lng, lat]);
  return {
    trip: now, options,
    start: (to: Pick<Trip, "mark" | "name" | "at">) => { readySound(); keep({ ...to, from: null, since: Date.now() }); },
    stop: () => keep(null),
    /** Draws the line again from here, as after going around something. */
    restart: (from: LngLat | null) => { if (now) keep({ ...now, from }); },
    change: (patch: Partial<Options>) => setOptions((o) => { const next = { ...o, ...patch }; store(OPTIONS, next); return next; }),
  };
}
export type Guide = ReturnType<typeof useTrip>;

/** How far east of true north a compass points, to take away from true bearings. Null until it's known. */
function useVariation(at: LngLat | null, wanted: boolean) {
  const [point, setPoint] = useState<((lat: number, lng: number) => number) | null>(null);
  useEffect(() => {
    if (!wanted || point) return;
    let dead = false;
    import("geomagnetism").then(({ default: g }) => {
      const model = g.model(new Date(), { allowOutOfBoundsModel: true });
      if (!dead) setPoint(() => (lat: number, lng: number) => model.point([lat, lng]).decl);
    }, () => {});
    return () => { dead = true; };
  }, [wanted, point]);
  // It hardly changes within a tenth of a degree.
  const lng = at && Math.round(at[0] * 10) / 10, lat = at && Math.round(at[1] * 10) / 10;
  return useMemo(() => (wanted && point && lat !== null && lng !== null ? point(lat, lng) : null), [wanted, point, lat, lng]);
}

/** Looks along the rest of the way for land and shallows, again each time the boat has gone a little further. */
function useLineCheck(at: LngLat | null, to: LngLat, hasDepth: boolean) {
  const [check, setCheck] = useState<LineCheck | null>(null);
  const last = useRef<{ at: LngLat; to: LngLat; hasDepth: boolean } | null>(null), busy = useRef(false);
  useEffect(() => {
    if (!at || !hasDepth) return setCheck(null);
    const l = last.current, [lng, lat] = to, same = l && l.to[0] === lng && l.to[1] === lat && l.hasDepth === hasDepth;
    if (busy.current || (same && distance(l.at, at) < Math.min(200, Math.max(30, distance(at, to) / 20)))) return;
    last.current = { at, to, hasDepth };
    if (!same) setCheck(null);
    // The berth or ramp being left may itself be land on the chart.
    const points = samplePath([at, to], 240).filter((s) => s.along > 40).map((s) => s.point);
    if (!points.length) return setCheck(null);
    busy.current = true;
    api.depth(points).then((d) => setCheck(checkLine(d.map((s) => s.elevation))), () => { last.current = null; }).finally(() => { busy.current = false; });
  }, [at, to, hasDepth]);
  return check;
}

interface Props {
  guide: Guide;
  trip: Trip;
  chart: Chart | null;
  location: Location;
  below: DepthSample | null;
  hasDepth: boolean;
  unit: DistanceUnit;
  onUnit: (u: DistanceUnit) => void;
  /** Leaves out all but the main numbers, while something else needs the room. */
  small: boolean;
  more: boolean;
  onMore: (more: boolean) => void;
  onOverview: () => void;
  box: RefObject<HTMLElement | null>;
}

export function GuidePanel({ guide, trip, chart, location, below, hasDepth, unit, onUnit, small, more, onMore, onOverview, box }: Props) {
  const { options, change } = guide, { fix, stale } = location;
  const variation = useVariation(fix?.at ?? null, options.magnetic);
  const check = useLineCheck(stale ? null : fix?.at ?? null, trip.at, hasDepth);
  const live = fix && !stale ? fix : null;
  const now = fix && progress(trip.from, trip.at, { at: fix.at, speed: fix.speed, course: fix.heading });

  useEffect(() => {
    keepAwake(true);
    return () => keepAwake(false);
  }, []);
  // The line starts at the first position worth trusting. A rough one often comes first.
  useEffect(() => { if (live && !trip.from && live.accuracy <= 100) guide.restart(live.at); }, [live, trip.from]);

  // The speed towards the mark jumps about with each wave, and the time to go would too.
  const pace = useRef<{ time: number; closing: number | null }>({ time: 0, closing: null });
  if (live && live.time !== pace.current.time) {
    const gap = (live.time - pace.current.time) / 1000;
    pace.current = { time: live.time, closing: smooth(gap > 30 || (now!.closing ?? 0) <= 0 ? null : pace.current.closing, now!.closing, gap) };
  }
  const closing = live ? pace.current.closing : null, seconds = now && live ? secondsToGo(now.range, closing) : null;

  const [reached, setReached] = useState<Arrival>("away");
  const was = useRef<{ to: string; state: Arrival | null }>({ to: "", state: null });
  const range = now?.range ?? null, to = `${trip.at}/${trip.since}/${options.radius}`;
  useEffect(() => {
    if (!live || range === null) return;
    if (was.current.to !== to) was.current = { to, state: null };
    const before = was.current.state, next = arrival(before ?? "away", range, options.radius);
    was.current.state = next;
    setReached(next);
    // Nothing sounds for a mark that was already this close at the start.
    if (next === "arrived" && before === "away" && options.sound) alarm(3);
  }, [live, range, to]);
  const lost = !!fix && stale;
  useEffect(() => { if (lost && options.sound) alarm(1); }, [lost]);

  useEffect(() => {
    chart?.setCourse({ leg: trip.from ? shortest(trip.from, trip.at) : null, direct: fix && shortest(fix.at, trip.at), ahead: live && ahead({ at: live.at, speed: live.speed, course: live.heading }, AHEAD), from: fix?.at ?? null, goal: options.radius ? circle(trip.at, options.radius) : null });
  }, [chart, trip, fix, live, options.radius]);
  useEffect(() => () => chart?.setCourse(null), [chart]);

  const degrees = (d: number | null) => (d === null ? "–" : variation === null ? `${String(Math.round(d) % 360).padStart(3, "0")}°T` : `${String(Math.round(d - variation + 720) % 360).padStart(3, "0")}°M`);
  const turn = live ? now!.turn : null, off = now?.offTrack ?? null;
  const turning = turn === null ? null : Math.abs(turn) < 3 ? "On course" : `Turn ${Math.round(Math.abs(turn))}° ${turn < 0 ? "left" : "right"}`;
  const [words, warn] = !location.on ? ["Your location is off", true]
    : !fix ? ["Waiting for your location…", false]
    : stale ? [`GPS signal lost. Last position at ${new Date(fix.time).toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit", hour12: false })}`, true]
    : reached === "arrived" ? [`Arrived, within ${options.radius} m`, false]
    : fix.accuracy > 100 ? [`Position is only good to ${Math.round(fix.accuracy)} m`, true]
    : check?.land ? ["The straight line ahead meets the shore", true]
    : check?.shallowest != null && check.shallowest < 3 ? [`Charted only ${check.shallowest.toFixed(1)} m deep on the line ahead`, true]
    : [turning ?? "Move off to see which way to turn", false];
  const [settings, setSettings] = useState(false);
  const speedUnit = unit === "nm" ? "kn" : "km/h";

  return (
    <section ref={box} className={`guide ${small ? "small" : ""} ${more ? "more-open" : ""} ${live ? "" : "no-fix"} ${reached === "arrived" && live ? "arrived" : ""}`} aria-label={`Navigating to ${trip.name}`}>
      <header>
        <p><b>{trip.name}</b><small className={warn ? "warn" : ""} role="status">{words}</small></p>
        {!location.on ? <button type="button" className="btn" onClick={location.begin}>Turn on</button> : <>
          <button type="button" className="icon-btn" aria-label="Show me and the mark" title="Show me and the mark" disabled={!fix} onClick={onOverview}><Icon name="fit" /></button>
          <button type="button" className="icon-btn" aria-label={more ? "Fewer numbers" : "More numbers"} title={more ? "Fewer numbers" : "More numbers"} aria-expanded={more} onClick={() => onMore(!more)}><Icon name={more ? "down" : "up"} /></button>
        </>}
        <button type="button" className="icon-btn" aria-label="Stop navigating" title="Stop navigating" onClick={guide.stop}><Icon name="close" /></button>
      </header>
      <div className="guide-main">
        <svg className="turn" viewBox="-32 -32 64 64" role="img" aria-label={turning ?? "No course yet"}>
          <circle r="29" />
          <path className="tick" d="M0-29v7" />
          {turn !== null && <path className="needle" transform={`rotate(${turn.toFixed(1)})`} d="M0-22 12 15 0 8-12 15Z" />}
        </svg>
        <dl className="big">
          <div><dt>Distance</dt><dd>{now ? formatDistance(now.range, unit) : "–"}</dd></div>
          <div><dt>Bearing</dt><dd>{degrees(now?.bearing ?? null)}</dd></div>
        </dl>
      </div>
      {!small && <>
        <OffTrack metres={off} unit={unit} />
        <dl className="cells">
          <div><dt>Speed</dt><dd>{formatSpeed(live?.speed ?? null, unit)}<small>{speedUnit}</small></dd></div>
          <div><dt>Course</dt><dd>{degrees(live?.heading ?? null)}</dd></div>
          <div><dt>Time to go</dt><dd>{formatDuration(seconds)}</dd></div>
          <div><dt>Arrive</dt><dd>{formatArrival(seconds)}</dd></div>
          {more && <>
            <div><dt title="Speed towards the mark">Closing at</dt><dd>{formatSpeed(closing, unit)}<small>{speedUnit}</small></dd></div>
            <div><dt>Charted here</dt><dd>{!hasDepth || !fix ? "–" : below ? (below.elevation === null ? "–" : depthText(below.elevation)) : "…"}</dd></div>
            <div><dt>Shallowest ahead</dt><dd>{check?.shallowest == null ? "–" : `${check.shallowest.toFixed(1)} m`}</dd></div>
            <div><dt>GPS within</dt><dd>{fix ? `${Math.round(fix.accuracy)} m` : "–"}</dd></div>
          </>}
        </dl>
        {more && check?.gaps && <small>Part of the line ahead has no depth data, so land or shallows there aren't shown.</small>}
        {more && <button type="button" className="btn" onClick={() => setSettings(true)}><Icon name="sliders" />Navigation settings</button>}
      </>}
      {settings && (
        <Dialog title="Navigation settings" onClose={() => setSettings(false)}>
          <div className="form">
            <div className="field"><span>Arrival alarm</span><Segmented label="Arrival alarm distance" value={String(options.radius)} onChange={(r) => change({ radius: Number(r) })} options={RADII.map((r) => [String(r), r ? `${r} m` : "Off"])} /></div>
            <div className="field"><span>Bearings</span><Segmented label="Bearings" value={options.magnetic ? "m" : "t"} onChange={(v) => change({ magnetic: v === "m" })} options={[["t", "True"], ["m", "Magnetic"]]} />
              <small>{variation === null ? "Magnetic bearings match a ship's compass." : `A compass here points ${Math.abs(variation).toFixed(0)}° ${variation < 0 ? "west" : "east"} of true north.`}</small></div>
            <div className="field"><span>Units</span><Segmented label="Units" value={unit} onChange={onUnit} options={[["nm", "nm, knots"], ["km", "km, km/h"]]} /></div>
            <Toggle label="Sound" hint="When you arrive, or the GPS signal is lost" checked={options.sound} onChange={(sound) => { readySound(); change({ sound }); }} />
            <button type="button" className="btn" disabled={!live} onClick={() => { guide.restart(live!.at); setSettings(false); }}>Restart the line from here</button>
            <small>The line is straight. Watch for land, shallows and hazards between you and the mark.</small>
          </div>
        </Dialog>
      )}
    </section>
  );
}

/** A boat on a road: how far it is to either side of the line from the start to the mark. */
function OffTrack({ metres, unit }: { metres: number | null; unit: DistanceUnit }) {
  const size = Math.abs(metres ?? 0), limit = [50, 100, 200, 500, 1000, 2000, 5000].find((l) => size <= l) ?? 10_000;
  const at = metres === null ? 0 : Math.max(-1, Math.min(1, metres / limit));
  return (
    <div className="off-track">
      <i className="road"><i style={{ left: `${50 + at * 48}%` }} hidden={metres === null} /></i>
      <span>{metres === null ? "No line yet" : size < 5 ? "On the line" : <><b>{formatDistance(size, unit)}</b> {metres < 0 ? "left" : "right"} of the line</>}</span>
    </div>
  );
}

/** Points north. Pressed, it turns the chart so that up is the way the boat is going, and back. */
export function CompassButton({ chart, courseUp, onPress }: { chart: Chart | null; courseUp: boolean; onPress: () => void }) {
  const needle = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!chart) return;
    const turn = () => { needle.current!.style.rotate = `${-chart.map.getBearing()}deg`; };
    turn();
    chart.map.on("rotate", turn);
    return () => void chart.map.off("rotate", turn);
  }, [chart]);
  const label = courseUp ? "Turn the chart north up" : "Turn the chart the way I'm going";
  return <button type="button" className="tool compass" aria-label={label} title={label} aria-pressed={courseUp} onClick={onPress}><span ref={needle}><Icon name="north" /></span></button>;
}
