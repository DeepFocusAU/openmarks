import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { formatPosition } from "../../../shared/coords.ts";
import { circle, inside, type LngLat } from "../../../shared/geo.ts";
import type { DepthSample, LayerStatus, Mark } from "../../../shared/types.ts";
import { api } from "../../../web/src/api.ts";
import { depthScale, loadStyle, type Padding } from "../../../web/src/chart.ts";
import { ChartPanel } from "../../../web/src/ChartPanel.tsx";
import { GoToDialog } from "../../../web/src/GoTo.tsx";
import { LocationButton, movedOn, useLocation } from "../../../web/src/Location.tsx";
import { leaving } from "../../../web/src/back.ts";
import { Measure } from "../../../web/src/Measure.tsx";
import { Readout, type Pointer } from "../../../web/src/Readout.tsx";
import { DrawBar, SelectBar, type Draw } from "../../../web/src/Select.tsx";
import { depthText, load, store, useSettings } from "../../../web/src/settings.ts";
import { SheetHandle, type Sheet } from "../../../web/src/Sheet.tsx";
import { PhoneDialog, SyncButton, UpdateNotice } from "../../../web/src/phone/Phone.tsx";
import { isLocal } from "../../../web/src/Share.tsx";
import { Gate, inviteIn, news, oldNews } from "../../../web/src/SignIn.tsx";
import { HiddenContext, useHidden } from "../../../web/src/Visibility.tsx";
import { Dialog, FormatToggle, Icon, isPhone, LinkBox, Problem, Toggle } from "../../../web/src/ui.tsx";
import type { Target, TargetFields } from "../../shared/types.ts";
import { AccountDialog } from "./Account.tsx";
import { CategoryTree } from "./CategoryTree.tsx";
import { applyFilter, NO_FILTER, type Filter } from "./filter.ts";
import { BY_NAME, order, type Sort } from "./order.ts";
import { FindTargets } from "./FindTargets.tsx";
import { Report, type Printed } from "./Report.tsx";
import { seenIn } from "./CategoryPick.tsx";
import { FilterDialog } from "./FilterDialog.tsx";
import type { Change } from "./library.ts";
import { hashOf, linkOf, takeLink, type Link } from "./links.ts";
import { LoadDialog } from "./LoadDialog.tsx";
import { useLoads } from "./loader.ts";
import { asMark, chartMark, drawnIn, Glyphs, Mark1, measured, pathOf } from "./looks.tsx";
import { MeasureMore } from "./MeasureMore.tsx";
import { PlanSearch } from "./PlanSearch.tsx";
import { SurveyChart } from "./map/chart.ts";
import type { PointInfo } from "./map/worker.ts";
import { chartHas, library as kept, useLibrary } from "./store.ts";
import { colourOfSurvey, dataOf, ringsOf, SurveyDetail, SurveyForm, SurveyList, type Shown } from "./Surveys.tsx";
import { TargetDetail } from "./TargetDetail.tsx";
import { WaterfallView } from "./WaterfallView.tsx";
import { TidyDialog } from "./Tidy.tsx";
import { ExportDialog, ImportDialog, PublishDialog, TargetForm } from "./TargetDialogs.tsx";
import { TargetList } from "./TargetList.tsx";

addEventListener("hashchange", () => { if (inviteIn(location.hash)) location.reload(); });
export const App = () => <Gate onSignedOut={() => { early = null; }}>{(user, out) => <Workspace key={user.username} username={user.username} admin={!!user.admin} canEdit={(user as { canEdit?: boolean }).canEdit !== false} onSignedOut={out} />}</Gate>;

type View = { name: "targets" | "surveys" | "categories" } | { name: "target"; id: number } | { name: "form"; id: number | null; position: LngLat; start: Partial<TargetFields> } | { name: "survey"; id: number } | { name: "find"; id: number; data: number } | { name: "plan"; title: string; ring: LngLat[] | null; at: LngLat | null; back: number | null } | { name: "survey-form"; id: number | null; drawn: LngLat[] | null };
type Popup = { at: LngLat; depth: DepthSample | null; surveys: number[]; point: PointInfo | null };
type Open = { name: "export"; title: string; targets: Target[] } | { name: "publish"; targets: Target[] } | { name: "import" } | { name: "tidy" } | { name: "recording"; data: number; of: number } | { name: "filters" } | { name: "goto" } | { name: "phone" } | { name: "account"; note?: string; connect?: boolean } | { name: "load"; survey: number } | { name: "link"; link: Link; title: string } | { name: "missing"; kind: Link["kind"] } | null;
/** The shape being drawn can also be a survey's boundary. */
type Drawing = Omit<Draw, "for"> & { for: Draw["for"] | "boundary" };
interface MapChoices { shown: Shown; points: boolean; outlines: boolean }

const NO_LAYERS: LayerStatus = { layers: [], jobs: [], maxzoom: 15, version: 0 };
const LAYERS = "opensurvey.layers", VIEW = "opensurvey.view", MAP = "opensurvey.map", TABLE = "opensurvey.table";
/** Whether the window has room for a table beside the map. The same width is in survey.css. */
const ROOM = matchMedia("(min-width: 1000px)"), useRoomy = () => useSyncExternalStore((fn) => { ROOM.addEventListener("change", fn); return () => ROOM.removeEventListener("change", fn); }, () => ROOM.matches);
/**
 * Someone who has used the map in this browser is most likely still signed in, so everything it needs is asked for along with who they are.
 * Without a sign-in these fail, and are asked for again after one.
 */
const start = () => {
  const all = { style: loadStyle(), layers: api.layers(), opened: kept.open().catch((e: Error) => console.warn("The copy kept in this browser couldn't be opened", e)) };
  all.layers.catch(() => {});
  return all;
};
let early = PHONE || leaving || !localStorage.getItem(VIEW) ? null : start();
const pointText = (d: PointInfo["details"][0]) => (typeof d.value === "string" ? d.value : Number.isNaN(d.value) ? "" : d.kind === "date" ? new Date(d.value).toISOString().replace("T", " ").replace(/\.000Z$|Z$/, "") : d.kind === "clock" ? new Date(d.value).toISOString().slice(11).replace(/\.000Z$|Z$/, "") : String(+d.value.toPrecision(9)));

/** Everyone with a login works on the same records, so a link only has to say which one. */
function LinkDialog({ link, title, onClose }: { link: Link; title: string; onClose: () => void }) {
  const address = link.id > 0 ? api.link(hashOf(link)) : null, near = address && isLocal(new URL(address).hostname);
  return (
    <Dialog title={title} onClose={onClose}>
      {address ? <div className="form"><div className="field"><span>Link</span><LinkBox label="Link" link={address} /><small>Opens this {link.kind} after signing in to OpenSurvey.{near && " It only opens where this address does."}</small></div></div>
        : <p>There's no link yet, because this {link.kind} is only on this phone. Connect to the website first.</p>}
    </Dialog>
  );
}

function Workspace({ username, admin, canEdit, onSignedOut }: { username: string; admin: boolean; canEdit: boolean; onSignedOut: () => void }) {
  const library = useLibrary(), loads = useLoads();
  const [settings, change] = useSettings();
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState(NO_LAYERS);
  const [mapped, setMapped] = useState<MapChoices>(() => load(MAP, { shown: {}, points: true, outlines: true }));
  const show = (p: Partial<MapChoices>) => setMapped((old) => { const next = { ...old, ...p }; store(MAP, next); return next; });
  const [view3d, setView3d] = useState(false);
  const [filter, setFilter] = useState<Filter>(NO_FILTER);
  const [printed, setPrinted] = useState<Printed | null>(null);
  const [sort, setSort] = useState<Sort>(BY_NAME), [table, setTable] = useState(() => load(TABLE, { on: false }).on), roomy = useRoomy();
  const [view, setView] = useState<View>({ name: "targets" });
  const [open, setOpen] = useState<Open>(() => news() && { name: "account", ...news() });
  useEffect(oldNews, []);
  const [measure, setMeasure] = useState<LngLat[] | null>(null);
  const [picked, setPicked] = useState<Set<number> | null>(null);
  const [draw, setDraw] = useState<Drawing | null>(null);
  const [moving, setMoving] = useState(false);
  /** What was last done, for as long as it can be undone from here. */
  const [last, setLast] = useState<{ text: string; batches: number[]; made?: number[]; /** What puts it back, on a phone. */ back?: Change[] } | null>(null);
  const undoable = !!last && (last.batches.length > 0 || !!last.made || !!last.back?.length);
  const [moveProblem, setMoveProblem] = useState<string | null>(null);
  /** Possible targets on the map, and the one that was pressed. */
  const [finds, setFinds] = useState<{ at: LngLat; on: boolean }[]>([]), [found, setFound] = useState<number | null>(null);
  const [plan, setPlan] = useState<{ lines: LngLat[][]; edge: LngLat[] | null }>({ lines: [], edge: null });
  /** Whether the line being measured goes around an area. */
  const [closed, setClosed] = useState(false);
  const [popup, setPopup] = useState<Popup | null>(null);
  const pointer = useRef<Pointer>(() => {});
  const [layersOpen, setLayersOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const [sheet, setSheet] = useState<Sheet>("low");
  const [scale, setScale] = useState(() => depthScale(settings.palette, null));
  const [viewCount, setViewCount] = useState(0);
  const [chart, setChart] = useState<SurveyChart | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [basemap, setBasemap] = useState(true);
  const container = useRef<HTMLDivElement>(null), panel = useRef<HTMLElement>(null), drawn = useRef(0);
  const click = useRef<(p: LngLat, id: number | null, shift: boolean) => void>(() => {}), finish = useRef<(ring: LngLat[]) => void>(() => {}), boxed = useRef<(ring: LngLat[]) => void>(() => {}), drop = useRef<(id: number, to: LngLat) => void>(() => {});
  const padding = useCallback((): Padding => ({ top: 0, left: 0, right: 0, bottom: isPhone() ? Math.min(panel.current?.offsetHeight ?? 0, innerHeight * 0.6) : 0 }), []);
  const whereabouts = useLocation(chart, padding);
  chartHas.depth = status.layers.some((l) => l.kind === "depth");

  const [begun] = useState(() => { const all = early ?? start(); early = null; return all; });
  // Opens the copy kept here at once, then fetches what's new.
  useEffect(() => {
    let dead = false;
    library.user = username;
    void begun.opened.then(() => {
      if (dead) return;
      setReady(library.syncedAt > 0 || library.categories.size > 0);
      return library.sync().then(() => { if (!dead) setReady(true); });
    });
    const now = () => { if (document.visibilityState === "visible") void library.sync(); }, every = setInterval(now, 60_000);
    document.addEventListener("visibilitychange", now);
    addEventListener("online", now);
    return () => {
      dead = true;
      clearInterval(every);
      document.removeEventListener("visibilitychange", now);
      removeEventListener("online", now);
    };
  }, []);

  // On a phone, when something it copied has arrived or the website is back in reach.
  useEffect(() => api.watch(() => { void chart?.forget(); setStatus((s) => ({ ...s, version: Date.now() })); }), [chart]);

  const follows = useRef(false);
  follows.current = settings.colours === "view";
  useEffect(() => {
    let dead = false, made: SurveyChart | null = null;
    void (async () => {
      try {
        const layers = begun.layers.catch(() => api.layers()).then((s) => { store(LAYERS, s); if (!dead) setStatus(s); return s; });
        layers.catch(() => {});
        const known = load(LAYERS, NO_LAYERS), [{ style, basemap: ok }, found] = await Promise.all([begun.style, known.version ? known : layers.catch(() => NO_LAYERS)]);
        if (dead) return;
        setBasemap(ok);
        setStatus((s) => (s.version ? s : found));
        drawn.current = found.version;
        const at = load(VIEW, { lng: 151.35, lat: -33.75, zoom: 8 });
        made = new SurveyChart(container.current!, style, { center: [at.lng, at.lat], zoom: at.zoom }, found, {
          move: (p) => pointer.current(p), click: (p, id, shift) => click.current(p, id, shift), box: (ring) => boxed.current(ring),
          view: () => {
            const c = made!.map.getCenter();
            store(VIEW, { lng: c.lng, lat: c.lat, zoom: made!.map.getZoom() });
            if (follows.current) setViewCount((n) => n + 1);
          },
        });
        await made.ready;
        if (!dead) setChart(made);
      } catch (e) {
        if (!dead) setProblem((e as Error).message);
      }
    })();
    return () => { dead = true; made?.map.remove(); };
  }, []);

  const { targets, categories } = library;
  // So that typing stays ahead of looking through everything.
  const now = useDeferredValue(filter);
  const shown = useMemo(() => order(applyFilter(targets, now, categories), sort, library), [library.version, now, sort]);
  const hidden = useHidden(username, targets, "opensurvey"), visible = useMemo(() => (hidden.ids.size ? shown.filter((t) => !hidden.ids.has(t.id)) : shown), [shown, hidden.ids]);
  const chosen = useMemo(() => (picked ? shown.filter((t) => picked.has(t.id)) : []), [shown, picked]);
  const openTarget = view.name === "target" || (view.name === "form" && view.id !== null) ? library.get(view.id!) ?? null : null;
  const openSurvey = view.name === "survey" || view.name === "find" || (view.name === "survey-form" && view.id !== null) ? library.surveys.get(view.id!) ?? null : null;
  const draft = view.name === "form" ? view.position : null, ranged = settings.colours === "all" ? null : scale;
  const marks = useMemo(() => new WeakMap<Target, ReturnType<typeof chartMark>>(), [library.version, categories]);

  // Something open that has been deleted closes by itself.
  useEffect(() => {
    if (!ready) return;
    if (view.name === "target" && !openTarget) setView({ name: "targets" });
    if ((view.name === "survey" && !openSurvey) || (view.name === "find" && !library.datasets.has(view.data))) setView({ name: "surveys" });
  }, [ready, view, openTarget, openSurvey]);
  const first = useRef(true), alone = openTarget && !shown.includes(openTarget) && !hidden.ids.has(openTarget.id) ? openTarget : null;
  useEffect(() => {
    if (!chart) return;
    const draw = () => chart.setMarks((alone ? [...visible, alone] : visible).map((t) => { let m = marks.get(t); if (!m) marks.set(t, (m = chartMark(t, categories))); return m; }));
    // Tens of thousands wait for a pause in the typing.
    if (visible.length <= 5000 || first.current) { first.current = false; return draw(); }
    const wait = setTimeout(draw, 300);
    return () => clearTimeout(wait);
  }, [chart, visible, alone, marks]);
  useEffect(() => { chart?.setPicked(chosen.filter((t) => !hidden.ids.has(t.id)).slice(0, 5000).map(asMark)); }, [chart, chosen, hidden.ids]);
  useEffect(() => { chart?.setZones([...(filter.near ? [circle(filter.near.at, filter.near.km * 1000)] : []), ...(filter.area ? [filter.area] : []), ...(draw && draw.path.length > 2 ? [draw.path] : []), ...(measure && closed && measure.length > 2 ? [measure] : []), ...(view.name === "survey-form" && view.drawn ? [view.drawn] : []), ...(plan.edge ? [plan.edge] : [])]); }, [chart, plan, filter.near, filter.area, draw, view, measure, closed]);
  useEffect(() => { chart?.setPlan(plan.lines); }, [chart, plan]);
  useEffect(() => { chart?.setFinds(finds, found); }, [chart, finds, found]);
  useEffect(() => { if (!measure || measure.length < 3) setClosed(false); }, [measure]);
  useEffect(() => { chart?.setSelected(view.name === "target" && openTarget ? asMark(openTarget) : null); }, [chart, view.name, openTarget]);
  useEffect(() => { chart?.setDraft(draft ?? popup?.at ?? null); }, [chart, draft, popup?.at]);
  useEffect(() => { chart?.setMeasure(draw?.path ?? measure ?? []); }, [chart, measure, draw]);
  useEffect(() => (chart && draw?.shape === "box" ? chart.dragBox((ring) => finish.current(ring)) : undefined), [chart, draw]);
  useEffect(() => (chart && picked && moving && !draw ? chart.dragMarks(() => canEdit, (id, to) => drop.current(id, to)) : undefined), [chart, !picked, moving, draw]);
  useEffect(() => {
    if (!chart || drawn.current === status.version) return;
    drawn.current = status.version;
    chart.setSources(status);
  }, [chart, status]);
  useEffect(() => { chart?.setLayers({ ...settings, points: mapped.points, outlines: mapped.outlines }); }, [chart, settings, mapped.points, mapped.outlines, status.version]);
  useEffect(() => { chart?.set3d(view3d, settings.exaggeration); }, [chart, view3d, settings.exaggeration, status.version]);
  useEffect(() => { document.documentElement.dataset.theme = settings.night ? "night" : "day"; }, [settings.night]);
  const data = useMemo(() => [...library.datasets.values()].filter((d) => d.state === "ready" && library.surveys.has(d.surveyId)), [library.version]);
  useEffect(() => {
    const wait = setTimeout(() => {
      chart?.setScene({ relief: settings.relief ? settings.reliefStrength / 100 : 0, light: settings.light, sets: data.map((d) => ({
        id: d.id, kind: d.kind, minzoom: d.facts.minzoom, maxzoom: d.facts.maxzoom, bounds: d.facts.bounds, points: d.facts.points, columns: d.facts.columns, spacing: d.facts.spacing, opacity: (mapped.shown[d.id] ?? 100) / 100, top: d.surveyId === openSurvey?.id, ...drawnIn(d, ranged),
      })) }).catch((e: Error) => setProblem(e.message));
    }, 60);
    return () => clearTimeout(wait);
  }, [chart, data, openSurvey?.id, mapped.shown, settings.relief, settings.reliefStrength, settings.light, ranged, status.version]);
  useEffect(() => {
    chart?.setOutlines([...library.surveys.values()].map((s) => ({ id: s.id, name: s.name, color: colourOfSurvey(s), rings: ringsOf(library, s), drawn: data.some((d) => d.surveyId === s.id && (mapped.shown[d.id] ?? 100) > 0) })), view.name === "survey" ? view.id : null);
  }, [chart, library.version, view, data, mapped.shown]);

  useEffect(() => {
    if (!chart) return;
    if (settings.colours !== "view") {
      const from = Math.min(...settings.colourRange), to = Math.max(...settings.colourRange);
      return setScale(depthScale(settings.palette, settings.colours === "custom" ? [from, Math.max(to, from + 0.5)] : null));
    }
    const abort = new AbortController(), wait = setTimeout(() => {
      api.depth(chart.viewGrid(18, padding()), abort.signal).then((d) => {
        const depths = d.flatMap((s) => (s.elevation !== null && s.elevation < 0 ? [-s.elevation] : [])).sort((a, b) => a - b);
        if (depths.length < 5) return;
        const lo = Math.floor(depths[Math.floor(depths.length * 0.03)]! * 2) / 2, hi = Math.ceil(depths[Math.floor(depths.length * 0.97)]! * 2) / 2;
        setScale((old) => { const next = depthScale(settings.palette, [lo, Math.max(hi, lo + 2)]); return JSON.stringify(old) === JSON.stringify(next) ? old : next; });
      }, () => {});
    }, 200);
    return () => { clearTimeout(wait); abort.abort(); };
  }, [chart, settings.palette, settings.colours, settings.colourRange, settings.colours === "view" && viewCount, padding, status.version, data]);
  useEffect(() => { chart?.setScale(scale); }, [chart, scale, status.version]);

  const depths = useMemo(() => data.filter((d) => d.kind === "depth" && d.facts.maxzoom > 0 && (mapped.shown[d.id] ?? 100) > 0).sort((a, b) => a.facts.spacing - b.facts.spacing), [data, mapped.shown]);
  const reading = useRef(false), [below, setHere] = useState<{ at: LngLat; depth: DepthSample | null } | null>(null);
  useEffect(() => {
    const at = whereabouts.fix?.at ?? null;
    if (!at) return setHere(null);
    if (reading.current || !movedOn(below?.at ?? null, at)) return;
    reading.current = true;
    api.depth([at]).then(([d]) => setHere({ at, depth: d! }), () => {}).finally(() => { reading.current = false; });
  }, [whereabouts.fix]);
  useEffect(() => {
    if (basemap) return;
    const wait = setTimeout(() => setBasemap(true), 10_000);
    return () => clearTimeout(wait);
  }, [basemap]);
  useEffect(() => {
    if (!last) return;
    const wait = setTimeout(() => setLast(null), undoable ? 20_000 : 5000);
    return () => clearTimeout(wait);
  }, [last]);

  const stopSelecting = () => { setPicked(null); setDraw(null); setMoving(false); setMoveProblem(null); };
  const select = (p: Set<number> | null) => {
    if (!p) return stopSelecting();
    setPopup(null);
    setMeasure(null);
    if (!picked && view.name !== "targets") setView({ name: "targets" });
    setPicked(p);
  };
  const startDraw = (d: Omit<Drawing, "path">) => {
    setPopup(null);
    setMeasure(null);
    setOpen(null);
    if (isPhone()) setSheet("low");
    setDraw({ ...d, path: [] });
  };
  finish.current = (ring) => {
    if (draw?.for === "boundary") setView((v) => (v.name === "survey-form" ? { ...v, drawn: ring } : v)), isPhone() && setSheet("half");
    else if (draw?.for === "filter") setFilter({ ...filter, area: ring });
    else select(new Set([...(picked ?? []), ...visible.filter((t) => inside([t.lng, t.lat], ring)).map((t) => t.id)]));
    setDraw(null);
  };
  boxed.current = (ring) => { if (!draw && !measure && !view.name.endsWith("form")) finish.current(ring); };
  /** Changes targets, and offers to undo it. */
  const make = async (changes: Change[], text: string) => {
    const back = PHONE ? library.back(changes) : undefined, batches = await library.change(changes);
    setLast({ text, batches, back });
  };
  drop.current = (id, [lng, lat]) => {
    const t = library.get(id);
    setMoveProblem(null);
    if (t) make([{ id, set: { lng, lat } }], `Moved ${t.name}.`).catch((e: Error) => { setMoveProblem(e.message); chart?.setMarks(visible.map((t) => chartMark(t, categories))); });
  };
  /** Makes copies of targets, changed like this. */
  const copy = async (from: Target[], set: Change["set"], text: string) => {
    const { deleted: _, ...fields } = set;
    const made = await library.add(from.map((t) => {
      const { name, lat, lng, depth, categoryId, groupId, kindId, surveyId, source, ranking, outcome, notWreck, description, notes, links, extra } = t;
      return { name, lat, lng, depth, surveyId, source, ranking, outcome, notWreck, description, notes, links, extra, ...(fields.categoryId === undefined && { categoryId, groupId, kindId }), ...fields, from: t.first };
    }));
    setLast({ text, batches: [], made });
    if (from.length === 1 && library.get(made[0]!)) setView({ name: "target", id: made[0]! });
  };
  const undo = () => {
    if (!last) return;
    const { batches, made, back } = last;
    setLast(null);
    (made ? library.change(made.map((id) => ({ id, set: { deleted: true } }))) : back?.length ? library.change(back) : library.undo(batches)).then(() => setLast({ text: "Put back as it was.", batches: [] }), (e: Error) => setProblem(e.message));
  };

  const place = useMemo(() => { const at = openTarget ? shown.indexOf(openTarget) : -1; return at < 0 ? null : { at, of: shown.length }; }, [shown, openTarget]);
  const go = (t: Target, move = true) => {
    setPopup(null);
    setMeasure(null);
    stopSelecting();
    setView({ name: "target", id: t.id });
    setPanelOpen(true);
    if (isPhone()) setSheet("half");
    if (move) requestAnimationFrame(() => chart?.goTo([t.lng, t.lat], 14, padding()));
  };
  const goSurvey = (id: number, move = true) => {
    setPopup(null);
    stopSelecting();
    setView({ name: "survey", id });
    setPanelOpen(true);
    if (isPhone()) setSheet("half");
    if (move) fitSurvey(id);
  };
  const fitSurvey = (id: number, bounds?: [number, number, number, number]) => {
    const s = library.surveys.get(id), all = s ? ringsOf(library, s).flat() : [], boxes = dataOf(library, id).map((d) => d.facts.bounds), xs = [...all.map((p) => p[0]), ...boxes.flatMap((b) => [b[0], b[2]])], ys = [...all.map((p) => p[1]), ...boxes.flatMap((b) => [b[1], b[3]])];
    const box = bounds ?? (xs.length ? [xs, ys].flatMap((v) => [v.reduce((a, b) => Math.min(a, b))]).concat([xs, ys].flatMap((v) => [v.reduce((a, b) => Math.max(a, b))])) as [number, number, number, number] : null);
    if (box) requestAnimationFrame(() => chart?.fit([{ lng: box[0], lat: box[1] }, { lng: box[2], lat: box[3] }], padding(), 18));
  };
  // A survey's first data comes into view when it has been loaded.
  const had = useRef<{ id: number; sets: number } | null>(null);
  useEffect(() => {
    const now = view.name === "survey" && openSurvey ? { id: openSurvey.id, sets: data.filter((d) => d.surveyId === openSurvey.id).length } : null;
    if (now && had.current?.id === now.id && !had.current.sets && now.sets) fitSurvey(now.id);
    had.current = now;
  }, [view, data]);
  const showCategory = (id: number) => {
    setFilter({ ...NO_FILTER, category: id });
    stopSelecting();
    setView({ name: "targets" });
    setPanelOpen(true);
    if (isPhone()) setSheet("half");
    requestAnimationFrame(() => chart?.fit(library.targets.filter((t) => t.categoryId === id), padding()));
  };
  const follow = useRef<(l: Link) => void>(() => {});
  follow.current = ({ kind, id }) => {
    setOpen(null);
    const t = kind === "target" && library.get(id);
    if (t) go(t);
    else if (kind === "survey" && library.surveys.has(id)) goSurvey(id);
    else if (kind === "category" && library.categories.get(id)?.level === 1) showCategory(id);
    else setOpen({ name: "missing", kind });
  };
  // Opens what the address names, once what it names is here.
  useEffect(() => {
    if (!chart || !ready) return;
    const l = takeLink();
    if (l) follow.current(l);
    const changed = () => { const to = linkOf(location.hash); if (to) follow.current(to); };
    addEventListener("hashchange", changed);
    return () => removeEventListener("hashchange", changed);
  }, [chart, ready]);
  // And the address follows what's open, so that it can be copied, bookmarked or reloaded.
  const here: Link | null = view.name === "target" && view.id > 0 ? { kind: "target", id: view.id } : view.name === "survey" ? { kind: "survey", id: view.id } : view.name === "targets" && typeof filter.category === "number" ? { kind: "category", id: filter.category } : null, hash = here && hashOf(here);
  useEffect(() => { if (chart && ready && !PHONE) history.replaceState(null, "", hash ?? location.pathname); }, [chart, ready, hash]);
  const startForm = (position: LngLat, id: number | null = null, start: Partial<TargetFields> = {}) => {
    stopSelecting();
    setPopup(null);
    setMeasure(null);
    setView({ name: "form", id, position, start });
    setPanelOpen(true);
    if (isPhone()) setSheet("half");
  };
  const ask = (at: LngLat) => {
    setPopup({ at, depth: null, surveys: [], point: null });
    const add = (p: Partial<Popup>) => setPopup((old) => (old?.at === at ? { ...old, ...p } : old));
    api.depth([at]).then(([d]) => add({ depth: d! }), () => {});
    void chart?.whatIsAt(at).then((w) => add(w), () => {});
  };
  click.current = (p, id, shift) => {
    const t = id === null ? undefined : library.get(id);
    setLayersOpen(false);
    if (measure) return setMeasure([...measure, t ? [t.lng, t.lat] : p]);
    if (draw) return draw.shape === "area" ? setDraw({ ...draw, path: [...draw.path, p] }) : undefined;
    if (view.name === "form") return setView({ ...view, position: p });
    if (view.name === "survey-form" || view.name === "plan") return;
    const one = view.name === "find" ? chart?.findAt(p) ?? null : null;
    if (one !== null) return setFound(one);
    if (t && canEdit && (picked || shift)) {
      const next = new Set(picked);
      if (!next.delete(t.id)) next.add(t.id);
      return select(next);
    }
    if (picked) return;
    if (t) return go(t, false);
    if (popup) return setPopup(null);
    if (isPhone()) setSheet("low");
    ask(p);
  };
  const tab = (name: "targets" | "surveys" | "categories") => {
    setView({ name });
    if (name !== "targets") stopSelecting();
    if (isPhone() && sheet === "low") setSheet("half");
  };
  const startPlan = (title: string, ring: LngLat[] | null, at: LngLat | null, back: number | null = null) => {
    setMeasure(null);
    setPopup(null);
    stopSelecting();
    setView({ name: "plan", title: title.slice(0, 100), ring, at, back });
    setPanelOpen(true);
    if (isPhone()) setSheet("half");
  };
  const endPlan = () => view.name === "plan" && setView(view.back ? { name: "target", id: view.back } : { name: "targets" });
  const startMeasure = () => {
    if (measure) return setMeasure(null);
    setPopup(null);
    setLayersOpen(false);
    if (isPhone()) setSheet("low");
    stopSelecting();
    if (view.name.endsWith("form")) setView({ name: "targets" });
    setMeasure([]);
  };
  const depthName = (source: string | null) => {
    const d = source?.startsWith("survey-") ? library.datasets.get(Number(source.slice(7))) : undefined;
    return d ? library.surveys.get(d.surveyId)?.name : status.layers.find((l) => l.id === source)?.name;
  };
  const centre = (): LngLat => chart?.map.getCenter().toArray() ?? [151.35, -33.75];

  if (PHONE) window.openmarksBack = () => {
    const dialog = [...document.querySelectorAll("dialog[open]")].at(-1) as HTMLDialogElement | undefined;
    if (dialog) dialog.close();
    else if (layersOpen) setLayersOpen(false);
    else if (popup) setPopup(null);
    else if (draw) setDraw(null);
    else if (picked) stopSelecting();
    else if (measure) setMeasure(null);
    else if (view.name === "form" && view.id !== null) setView({ name: "target", id: view.id });
    else if (view.name === "plan") endPlan();
    else if (view.name === "find") setView({ name: "survey", id: view.id });
    else if (view.name === "survey" || view.name === "survey-form") setView({ name: "surveys" });
    else if (view.name !== "targets") setView({ name: "targets" });
    else if (sheet !== "low" && isPhone()) setSheet("low");
    else return false;
    return true;
  };

  const working = loads.filter((l) => l.state !== "failed"), current = working.find((l) => l.state === "working") ?? working[0], tabs = view.name === "targets" || view.name === "surveys" || view.name === "categories";
  const tabled = table && roomy && view.name === "targets";
  const pointSet = popup?.point ? library.datasets.get(popup.point.set) : undefined;
  const toast = last && !measure && !draw && <div className="toast" role="status"><p>{last.text}</p>{undoable && <button type="button" className="link" onClick={undo}>Undo</button>}<button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => setLast(null)}><Icon name="close" /></button></div>;
  return (
    <HiddenContext value={hidden}>
    <div className={`app ${panelOpen ? "" : "panel-shut"} sheet-${sheet} ${measure ? "measuring" : ""} ${tabled ? "tabled" : ""}`}>
      <main className="chart" aria-label="Chart">
        <div ref={container} className="map" />
        <div className="overlay">
          <button type="button" className="tool panel-toggle" aria-label={panelOpen ? "Hide the panel" : "Show the panel"} aria-expanded={panelOpen} onClick={() => { setPanelOpen(!panelOpen); setTimeout(() => chart?.map.resize(), 0); }}><Icon name="panel" /></button>
          <div className="tools-area"><div className="tools" role="toolbar" aria-label="Chart tools" aria-orientation="vertical">
            <button type="button" className="tool zoom" aria-label="Zoom in" onClick={() => chart?.map.zoomIn()}><Icon name="zoomIn" /></button>
            <button type="button" className="tool zoom" aria-label="Zoom out" onClick={() => chart?.map.zoomOut()}><Icon name="zoomOut" /></button>
            <LocationButton location={whereabouts} />
            <button type="button" className="tool extra" aria-label="Show all listed targets" title="Show all listed targets" onClick={() => chart?.fit(visible, padding())}><Icon name="fit" /></button>
            <button type="button" className="tool extra" aria-label="Go to position" title="Go to position" onClick={() => setOpen({ name: "goto" })}><Icon name="target" /></button>
            <button type="button" className="tool" aria-label="Measure distance" title="Measure distance" aria-pressed={!!measure} onClick={startMeasure}><Icon name="ruler" /></button>
            <button type="button" className="tool extra" aria-label="Select targets" title="Select targets" aria-pressed={!!picked} onClick={() => { setLayersOpen(false); select(picked ? null : new Set()); }}><Icon name="select" /></button>
            <button type="button" className="tool extra" aria-label="3D seabed" title="3D seabed" aria-pressed={view3d} onClick={() => setView3d(!view3d)}><Icon name="cube" /></button>
            <button type="button" className="tool" aria-label="Chart layers" title="Chart layers" aria-expanded={layersOpen} onClick={() => setLayersOpen(!layersOpen)}><Icon name="layers" /></button>
          </div></div>
          <div className="status">
            <Readout pointer={pointer} popup={popup} location={whereabouts} below={below?.depth ?? null} hasDepth coords={settings.coords} utm={settings.utm} />
            <FormatToggle coords={settings.coords} onChange={(coords) => change({ coords })} />
          </div>
          <div className="notices">
            {PHONE && <UpdateNotice onOpen={() => setOpen({ name: "phone" })} />}
            {!chart && !problem && <p className="notice">Loading the chart…</p>}
            {library.fetching && <div className="notice"><p>Copying the targets here, {library.fetching.done.toLocaleString("en-AU")} of {library.fetching.total.toLocaleString("en-AU")}</p><progress value={library.fetching.done} max={library.fetching.total} aria-label="Copying the targets" /></div>}
            {(problem || !basemap) && <div className="notice row"><Problem text={problem ?? "The land map couldn't load, so only depth and targets are shown."} />{problem && <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => setProblem(null)}><Icon name="close" /></button>}</div>}
            {(library.phase === "offline" || library.phase === "failed") && !PHONE && <p className="notice" role="status">{library.message}</p>}
            {library.notices.length > 0 && <div className="notice row"><p role="status">{library.notices.join(" ")}</p><button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => library.dismiss()}><Icon name="close" /></button></div>}
            {whereabouts.problem && <p className="notice" role="status">{whereabouts.problem}</p>}
          </div>
          <div className="dock">
            {!(sheet === "full" && isPhone()) && toast}
            {current && !popup && !picked && !measure && !draw && view.name !== "survey" && <button type="button" className="card working" onClick={() => goSurvey(current.survey, false)}><strong>Loading {current.name}</strong><progress value={current.fraction} max={1} aria-label={`Loading ${current.name}`} /><small>{current.step}, {Math.floor(current.fraction * 100)}%{working.length > 1 && `, ${working.length - 1} more waiting`}</small></button>}
            {popup && !measure && (
              <section className="card popup" aria-label="Position">
                <p className="depth-line"><strong>{popup.depth ? depthText(popup.depth.elevation) : "…"}</strong><small>{depthName(popup.depth?.source ?? null)}</small></p>
                <p className="mono with-format">{formatPosition(popup.at[1], popup.at[0], settings.coords)}<FormatToggle coords={settings.coords} onChange={(coords) => change({ coords })} /></p>
                {popup.point && pointSet && <div className="reading"><strong>{popup.point.value === null ? "Point" : measured(popup.point.value, pointSet)} <small>measured in {library.surveys.get(pointSet.surveyId)?.name}</small></strong>
                  {popup.point.details.length > 0 && <dl>{popup.point.details.map((d, i) => <div key={i} style={{ display: "contents" }}><dt>{d.name}</dt><dd>{pointText(d)}</dd></div>)}</dl>}</div>}
                {popup.surveys.length > 0 && <div className="places chips">{popup.surveys.map((id) => library.surveys.get(id)).filter((s) => !!s).map((s) => <button type="button" key={s.id} onClick={() => goSurvey(s.id, false)}>{s.name}</button>)}</div>}
                <div className="row">{canEdit && <button type="button" className="btn primary" onClick={() => { const p = popup.point; startForm(p ? [p.lng, p.lat] : popup.at, null, { ...((pointSet || popup.surveys.length > 0) && seenIn(library.categories)), surveyId: pointSet?.surveyId ?? popup.surveys[0] ?? null, ...(p && pointSet?.kind === "depth" && p.value !== null && { depth: +(-p.value).toFixed(2) }) }); }}><Icon name="plus" />Add target here</button>}<button type="button" className="btn" onClick={() => setPopup(null)}>Close</button></div>
              </section>
            )}
            {draw ? <DrawBar draw={draw as Draw} onPath={(path) => setDraw({ ...draw, path })} onFinish={() => finish.current(draw.path)} onCancel={() => setDraw(null)} />
              : picked && <SelectBar count={chosen.length} moving={moving} moved={null} problem={moveProblem} onDraw={(shape) => startDraw({ shape, for: "select" })} onMoving={setMoving} onUndo={undo}
                onActions={() => { setView({ name: "targets" }); setPanelOpen(true); if (isPhone()) setSheet("full"); }} onClear={() => setPicked(new Set())} onDone={stopSelecting} />}
            {measure && <Measure path={measure} hasDepth unit={settings.unit} onUnit={(unit) => change({ unit })} onPath={setMeasure} onHover={(p) => chart?.setMeasure(measure, p)} onClose={() => setMeasure(null)}><MeasureMore path={measure} data={depths} closed={closed} onClosed={setClosed} onPlan={() => startPlan("Search", measure, null)} /></Measure>}
          </div>
        </div>
        {layersOpen && (
          <ChartPanel admin={false} depths settings={settings} scale={scale} change={change} status={status} view3d={view3d} onClose={() => setLayersOpen(false)} onAdd={() => {}} onRemove={async () => {}} onZoomTo={(l) => chart?.fitBounds(l.bounds, padding())} names="Target names"
            top={<fieldset><p className="card-label">Surveys</p><Toggle label="Boundaries" checked={mapped.outlines} onChange={(outlines) => show({ outlines })} /><Toggle label="Measured points" hint="Shown when you zoom in" checked={mapped.points} onChange={(points) => show({ points })} />{canEdit && !PHONE && <div><button type="button" className="btn" onClick={() => { setLayersOpen(false); setView({ name: "survey-form", id: null, drawn: null }); setPanelOpen(true); }}><Icon name="plus" />Add a survey</button><small>A GeoTIFF, depths or sonar go on the map as a survey.</small></div>}</fieldset>}
            legend={<Glyphs list={[["unknown", "Not checked"], ["wreck", "Wreck"], ["reef", "Reef"], ["rock", "Rock"], ["nothing", "Nothing there"], ["cleared", "Not a wreck"]]} />} />
        )}
      </main>

      <aside className="panel" ref={panel} aria-label="Database panel">
        <SheetHandle sheet={sheet} onSheet={setSheet} />
        {tabs && (
          <header className="panel-head">
            <nav aria-label="Panel">{([["targets", "Targets"], ["surveys", "Surveys"], ["categories", "Categories"]] as const).map(([name, text]) => <button type="button" key={name} aria-current={view.name === name ? "page" : undefined} onClick={() => tab(name)}>{text}</button>)}</nav>
            {PHONE ? <SyncButton onOpen={() => setOpen({ name: "phone" })} /> : <button type="button" className="icon-btn" aria-label={`Account: ${username}`} onClick={() => setOpen({ name: "account" })}><Icon name="user" /></button>}
          </header>
        )}
        {view.name === "targets" && <TargetList sort={sort} onSort={setSort} table={tabled} onTable={(on) => { setTable(on); store(TABLE, { on }); }} onTidy={() => setOpen({ name: "tidy" })} library={library} shown={shown} loading={!ready} canEdit={canEdit} filter={filter} onFilter={setFilter} onFilters={() => setOpen({ name: "filters" })} coords={settings.coords} unit={settings.unit} picked={picked} onPicked={(p) => { if (p && !picked && isPhone()) setSheet("full"); select(p); }} chosen={chosen} onOpen={go}
          onAdd={() => startForm(whereabouts.following && whereabouts.fix ? whereabouts.fix.at : centre(), null, typeof filter.category === "number" ? { categoryId: filter.category, ...(filter.second?.startsWith("g") && { groupId: Number(filter.second.slice(1)) || null }), ...(filter.second?.startsWith("s") && { source: filter.second.slice(1) }) } : {})}
          onImport={() => setOpen({ name: "import" })} onExport={(t) => setOpen({ name: "export", targets: t, title: typeof filter.category === "number" ? categories.get(filter.category)?.name ?? "OpenSurvey" : "OpenSurvey" })} onPublish={(t) => setOpen({ name: "publish", targets: t })} onCopy={copy} onChange={make} />}
        {view.name === "target" && openTarget && <TargetDetail key={openTarget.id} target={openTarget} library={library} canEdit={canEdit} coords={settings.coords} onCoords={(coords) => change({ coords })} depthName={depthName} onBack={() => setView({ name: "targets" })} onEdit={() => startForm([openTarget.lng, openTarget.lat], openTarget.id)}
          onExport={() => setOpen({ name: "export", targets: [openTarget], title: openTarget.name })} onPublish={() => setOpen({ name: "publish", targets: [openTarget] })} onSurvey={(id) => goSurvey(id, false)} onLink={() => setOpen({ name: "link", link: { kind: "target", id: openTarget.id }, title: openTarget.name })} onCopy={copy} onChange={make}
          place={place} onPlan={() => startPlan(`Search around ${openTarget.name}`, null, [openTarget.lng, openTarget.lat], openTarget.id)} onStep={(by) => { const t = place && shown[place.at + by]; if (t) go(t); }} onTarget={go} />}
        {view.name === "form" && <TargetForm key={view.id ?? "new"} target={openTarget} library={library} start={view.start} coords={settings.coords} position={view.position} onPosition={(position) => setView((v) => (v.name === "form" ? { ...v, position } : v))}
          onSaved={(id, batches) => { if (batches.length) setLast({ text: "Saved.", batches }); setView({ name: "target", id }); }} onCancel={() => setView(view.id ? { name: "target", id: view.id } : { name: "targets" })} />}
        {view.name === "surveys" && <SurveyList library={library} canEdit={canEdit} shown={mapped.shown} onShown={(s) => show({ shown: s })} onOpen={(s) => goSurvey(s.id)} onAdd={() => { setView({ name: "survey-form", id: null, drawn: null }); if (isPhone()) setSheet("full"); }} />}
        {view.name === "survey" && openSurvey && <SurveyDetail key={openSurvey.id} survey={openSurvey} library={library} canEdit={canEdit} shown={mapped.shown} onShown={(s) => show({ shown: s })} chart={ranged} onBack={() => setView({ name: "surveys" })} onEdit={() => setView({ name: "survey-form", id: openSurvey.id, drawn: null })} onLoad={() => setOpen({ name: "load", survey: openSurvey.id })} onFit={(b) => fitSurvey(openSurvey.id, b)}
          onTargets={() => { setFilter({ ...NO_FILTER, survey: openSurvey.id }); setView({ name: "targets" }); }} onAddTarget={() => startForm(centre(), null, { ...seenIn(library.categories), surveyId: openSurvey.id, source: openSurvey.organisation || openSurvey.person || openSurvey.name })} onLink={() => setOpen({ name: "link", link: { kind: "survey", id: openSurvey.id }, title: openSurvey.name })} onRecording={(d, r) => setOpen({ name: "recording", data: d.id, of: r.id })} onFind={(d) => { stopSelecting(); setFound(null); setView({ name: "find", id: openSurvey.id, data: d.id }); fitSurvey(openSurvey.id, d.facts.bounds); }} onDeleted={() => setView({ name: "surveys" })} />}
        {view.name === "find" && openSurvey && library.datasets.has(view.data) && <FindTargets key={view.data} data={library.datasets.get(view.data)!} library={library} coords={settings.coords} at={found} onFinds={setFinds} onAt={(i, move) => { setFound(i); if (move && i !== null && finds[i]) chart?.goTo(finds[i].at, 17, padding()); }} onBack={() => setView({ name: "survey", id: openSurvey.id })}
          onAdd={async (list) => { const made = await library.add(list); setLast({ text: `Added ${list.length === 1 ? "1 target" : `${list.length.toLocaleString("en-AU")} targets`}.`, batches: [], made }); setFilter({ ...NO_FILTER, survey: openSurvey.id }); setView({ name: "targets" }); }} />}
        {view.name === "plan" && <PlanSearch title={view.title} ring={view.ring} at={view.at} unit={settings.unit} onPlan={(p) => { setPlan(p); if (!plan.edge && p.edge) requestAnimationFrame(() => chart?.fit(p.edge!.map(([lng, lat]) => ({ lng, lat })), padding(), 17)); }} onBack={endPlan} />}
        {view.name === "survey-form" && <SurveyForm key={view.id ?? "new"} survey={openSurvey} library={library} drawn={view.drawn} onDraw={() => startDraw({ shape: "area", for: "boundary" })} onSaved={(id) => goSurvey(id, false)} onCancel={() => setView(view.id ? { name: "survey", id: view.id } : { name: "surveys" })} />}
        {view.name === "categories" && <CategoryTree library={library} canEdit={canEdit} onShow={(f) => { setFilter({ ...NO_FILTER, ...f }); setView({ name: "targets" }); }} onLink={(c) => setOpen({ name: "link", link: { kind: "category", id: c.id }, title: c.name })} />}
        {sheet === "full" && isPhone() && toast}
      </aside>

      {open?.name === "link" && <LinkDialog {...open} onClose={() => setOpen(null)} />}
      {open?.name === "missing" && <Dialog title={`That ${open.kind} isn't here`} onClose={() => setOpen(null)}><p>It has been deleted, or the link is for another database. You're signed in as {username}.</p></Dialog>}
      {open?.name === "export" && <ExportDialog targets={open.targets} title={open.title} library={library} onClose={() => setOpen(null)} onPrint={async ({ title, map, photos }) => {
        const { targets } = open;
        setOpen(null);
        setPrinted({ title, targets, photos, map: map && chart ? { picture: await chart.snapshot(), credit: document.querySelector(".maplibregl-ctrl-attrib-inner")?.textContent ?? "" } : null });
      }} />}
      {printed && <Report {...printed} library={library} onDone={() => setPrinted(null)} />}
      {open?.name === "publish" && <PublishDialog targets={open.targets} library={library} admin={admin} onConnect={() => setOpen({ name: "account", connect: true })} onClose={() => setOpen(null)} />}
      {open?.name === "import" && <ImportDialog library={library} onDone={(added) => { setFilter(NO_FILTER); chart?.fit(added, padding()); }} onClose={() => setOpen(null)} />}
      {open?.name === "recording" && library.datasets.has(open.data) && library.datasets.has(open.of) && <WaterfallView data={library.datasets.get(open.data)!} recording={library.datasets.get(open.of)!} library={library} coords={settings.coords} canEdit={canEdit} onAdded={(made) => setLast({ text: "Added 1 target.", batches: [], made })} onClose={() => setOpen(null)} />}
      {open?.name === "tidy" && <TidyDialog library={library} canEdit={canEdit} onClose={() => setOpen(null)} onOpen={go} onFile={(file) => { setFilter({ ...NO_FILTER, file }); setView({ name: "targets" }); }} onChange={make}
        onShow={(list) => { setFilter(NO_FILTER); select(new Set(list.map((t) => t.id))); if (isPhone()) setSheet("low"); requestAnimationFrame(() => chart?.fit(list, padding(), 18)); }} />}
      {open?.name === "filters" && <FilterDialog sort={sort} onSort={(s) => setSort(s.by === "near" && !s.at ? { ...s, at: centre() } : s)} library={library} filter={filter} left={shown.length} coords={settings.coords} unit={settings.unit} centre={chart ? centre() : null} onFilter={setFilter} onDraw={(shape) => startDraw({ shape, for: "filter" })} onClose={() => setOpen(null)} />}
      {open?.name === "load" && library.surveys.has(open.survey) && <LoadDialog survey={library.surveys.get(open.survey)!} near={centre()} onClose={() => setOpen(null)} />}
      {open?.name === "goto" && <GoToDialog marks={targets as unknown as Mark[]} look={(m) => { const t = m as unknown as Target; return { icon: <Mark1 target={t} categories={categories} />, detail: pathOf(t, categories) }; }} coords={settings.coords} onCoords={(coords) => change({ coords })} centre={chart ? centre() : null} onMark={(m) => { const t = library.get(m.id); if (t) go(t); }} onClose={() => setOpen(null)} onGo={(p) => { if (isPhone()) setSheet("low"); chart?.goTo(p, 13, padding()); ask(p); }} />}
      {PHONE && open?.name === "phone" && <PhoneDialog status={status} view={() => chart?.bounds ?? null} onShow={(b) => { if (isPhone()) setSheet("low"); chart?.fitBounds(b, padding()); }} onClose={() => setOpen(null)} onSignedOut={onSignedOut}><p className="muted">To use a survey's depths, picture or points without a connection, open the survey and press <b>Keep on this phone</b>.</p></PhoneDialog>}
      {!PHONE && open?.name === "account" && <AccountDialog username={username} admin={admin} note={open.note} connect={open.connect} onClose={() => setOpen(null)} onSignedOut={() => { void library.clear().finally(() => { history.replaceState(null, "", location.pathname); onSignedOut(); }); }} />}
    </div>
    </HiddenContext>
  );
}
