import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatPosition } from "../../shared/coords.ts";
import { circle, inside, type LngLat } from "../../shared/geo.ts";
import { type Collection, type DepthSample, type GoogleOutcome, type Me, type LayerStatus, type Mark } from "../../shared/types.ts";
import { api, ApiError, setSignedOutHandler } from "./api.ts";
import { leaving } from "./back.ts";
import { Chart, depthScale, loadStyle, type Padding } from "./chart.ts";
import { ChartPanel } from "./ChartPanel.tsx";
import { Collections } from "./Collections.tsx";
import { AccountDialog, ExportDialog, ImportDialog, LayerDialog } from "./Dialogs.tsx";
import { appChallenge, appLink, forgetApp, hashOf, publicToken, takeTarget, targetOf, type Target, waitingApp } from "./links.ts";
import { GoToDialog } from "./GoTo.tsx";
import { MarkDetail } from "./MarkDetail.tsx";
import { MarkForm } from "./MarkForm.tsx";
import { LocationButton, movedOn, useLocation } from "./Location.tsx";
import { CompassButton, GuidePanel, useTrip, type Trip } from "./Guide.tsx";
import { applyFilter, NO_FILTER, oneCollection, type Filter } from "./filter.ts";
import { FilterDialog } from "./Filters.tsx";
import { MarkList } from "./MarkList.tsx";
import { Measure } from "./Measure.tsx";
import { AidCard } from "./nav/AidCard.tsx";
import { titleOf, type Aid } from "./nav/aids.ts";
import { watchBrowserSignIn } from "./phone/api.ts";
import { PhoneDialog, SyncButton, UpdateNotice } from "./phone/Phone.tsx";
import { DrawBar, SelectBar, type Draw } from "./Select.tsx";
import { markSharedWith, NO_SHARING, ShareDialog } from "./Share.tsx";
import { PublicPage } from "./Public.tsx";
import { HiddenContext, useHidden } from "./Visibility.tsx";
import { Readout, type Pointer } from "./Readout.tsx";
import { depthText, load, store, useSettings } from "./settings.ts";
import { CollectionsContext, Dialog, FormatToggle, GoogleLogo, Icon, isPhone, lookOf, Problem } from "./ui.tsx";

const OUTCOMES: Record<GoogleOutcome, string> = {
  connected: "Google is connected. You can now sign in with it.",
  unconnected: "That Google account isn't connected to a login here. Sign in with your password and connect it from your account menu, or ask for an invite link.",
  uninvited: "That invite link has been used, cancelled or has expired. Ask for a new one.",
  off: "Your access has been turned off. Ask whoever invited you.",
  taken: "That Google account is already connected to a different login.",
  cancelled: "Google sign-in was cancelled.",
  expired: "That Google sign-in took too long. Try again.",
  offline: "Google couldn't be reached. Check the internet connection, or use your password.",
  secret: "Google didn't accept the secret in google.json. Create a new one and replace the file.",
  failed: "Google didn't complete the sign-in. Try again, or use your password.",
};
/** Set when the page was opened by coming back from Google, until the person has been told. */
let returned = (() => {
  const code = new URLSearchParams(location.search).get("google");
  if (code === null || leaving) return null;
  history.replaceState(null, "", location.pathname);
  return code in OUTCOMES ? (code as GoogleOutcome) : null;
})();

/** An invite travels after the # so that it's never sent to, or logged by, any server on the way. */
const inviteIn = (hash: string) => new URLSearchParams(hash.slice(1)).get("invite");
/** Kept for the tab, because reloading, going back or a failed trip to Google would otherwise lose it, and with it the only way in. */
const INVITE = "openmarks.invite";
const invited = inviteIn(location.hash) ?? sessionStorage.getItem(INVITE);
if (invited) sessionStorage.setItem(INVITE, invited);
/** Set when the invite this tab opened turned out to be used or ended, so that a refusal by Google sign-in can say so. */
const CLOSED = "openmarks.invite-closed";
if (invited) sessionStorage.removeItem(CLOSED);
function forgetInvite() {
  sessionStorage.removeItem(INVITE);
  if (inviteIn(location.hash)) history.replaceState(null, "", location.pathname);
}

/** A public link shows its one mark, whether or not the person has a login. */
const viewing = publicToken(location.hash);
addEventListener("hashchange", () => { if (viewing || publicToken(location.hash) || inviteIn(location.hash) || appChallenge(location.hash)) location.reload(); });

export function App() {
  return viewing ? <PublicPage token={viewing} /> : <Private />;
}

const getLibrary = () => Promise.all([api.marks(), api.collections(), api.shared(), api.shares()]);
const start = () => ({ style: loadStyle(), layers: api.layers(), library: getLibrary() });
/**
 * Someone who has used the map in this browser is most likely still signed in, so everything it needs is asked for along with who they are.
 * That matters with a server far away, where each question that waits for an earlier answer adds a trip there and back.
 The app has its marks on the phone, and opens them first.
 */
let early = (() => {
  if (PHONE || leaving || viewing || invited || !localStorage.getItem("openmarks.view")) return null;
  const all = start();
  // Without a sign-in these fail, and are asked for again after one.
  for (const p of [all.layers, all.library]) p.catch(() => {});
  return all;
})();

function Private() {
  const [user, setUser] = useState<Me | null | undefined>(undefined);
  const [invite, setInvite] = useState(invited);
  const [app, setApp] = useState(PHONE ? null : waitingApp);
  const load = () => api.me().then((me) => { forgetInvite(); sessionStorage.removeItem(CLOSED); setUser(me); }, () => { early = null; setUser(null); });
  useEffect(() => {
    setSignedOutHandler(() => setUser(null));
    void load();
  }, []);
  if (user === undefined) return null;
  if (user === null && invite) return <Join token={invite} onDone={load} onSignIn={() => setInvite(null)} />;
  if (user && app) return <SignInApp challenge={app} username={user.username} onOther={() => void api.logout().finally(() => setUser(null))} onClose={() => { forgetApp(); setApp(null); }} />;
  return user === null ? <SignIn onDone={load} forApp={!!app} /> : <Workspace key={user.username} username={user.username} admin={!!user.admin} onSignedOut={() => setUser(null)} />;
}

/** Shown in the phone's browser, when the Android app sent the person here to sign in. */
function SignInApp({ challenge, username, onOther, onClose }: { challenge: string; username: string; onOther: () => void; onClose: () => void }) {
  const [link, setLink] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <main className="sign-in">
      <form className="form" onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setProblem(null);
        try {
          const to = appLink((await api.deviceCode(challenge)).code);
          forgetApp();
          setLink(to);
          location.href = to;
        } catch (err) {
          setProblem((err as Error).message);
        }
        setBusy(false);
      }}>
        <h1><img src="/icon.svg" alt="" width={44} height={44} />OpenMarks</h1>
        {link ? <><p>You can go back to the app now.</p><a className="btn primary" href={link}>Open the app</a></> : (
          <>
            <p>Sign the Android app on this phone in as <b>{username}</b>? It stays signed in until you sign it out.</p>
            <Problem text={problem} />
            <button className="btn primary" disabled={busy}>Sign in the app</button>
            <button type="button" className="btn" onClick={onOther}>Use a different login</button>
          </>
        )}
        <button type="button" className="link" onClick={onClose}>Stay on the website</button>
      </form>
    </main>
  );
}

function SignIn({ onDone, forApp = false }: { onDone: () => void; forApp?: boolean }) {
  const [server, setServer] = useState(IPHONE ? location.origin : import.meta.env.VITE_SITE ?? "");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState<string | null>(!returned ? null : returned === "unconnected" && sessionStorage.getItem(CLOSED)
    ? "The invite link you opened has already been used, or is no longer valid, so this Google account can't join with it. Ask for a new invite link." : OUTCOMES[returned]);
  const [busy, setBusy] = useState(false);
  const [google, setGoogle] = useState(false);
  useEffect(() => { api.loginOptions().then((o) => setGoogle(o.google), () => {}); }, []);
  useEffect(() => (PHONE ? watchBrowserSignIn({ start: () => { setProblem(null); setBusy(true); }, done: onDone, fail: (text) => { setProblem(text); setBusy(false); } }) : undefined), []);
  return (
    <main className="sign-in">
      <form className="form" onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setProblem(null);
        try {
          await api.login(username, password, server);
          // Someone who came to connect Google is taken straight to where they can. Other news is old by now.
          if (returned !== "unconnected") returned = null;
          onDone();
        } catch (err) {
          setProblem((err as Error).message);
          setBusy(false);
        }
      }}>
        <h1><img src="/icon.svg" alt="" width={44} height={44} />OpenMarks</h1>
        {forApp && <p>Sign in to OpenMarks here, and the app will be signed in too.</p>}
        {PHONE && !IPHONE && <label className="field"><span>Website address</span><input value={server} onChange={(e) => setServer(e.target.value)} inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="marks.example.com" required /><small>If OpenMarks runs on your own computer, this is what <b>Start for phone and tablet</b> shows, such as 192.168.1.20:8080. You only sign in once.</small></label>}
        <label className="field"><span>Username</span><input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} required autoFocus={!PHONE} /></label>
        <label className="field"><span>Password</span><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></label>
        <Problem text={problem} />
        <button className="btn primary" disabled={busy}>{!busy ? "Sign in" : PHONE ? "Copying your marks…" : "Signing in…"}</button>
        {google && <button type="button" className="btn google" disabled={busy} onClick={() => { setProblem(null); api.googleSignIn(undefined, server).catch((e: Error) => setProblem(e.message)); }}><GoogleLogo />Sign in with Google</button>}
      </form>
    </main>
  );
}

function Join({ token, onDone, onSignIn }: { token: string; onDone: () => void; onSignIn: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [state, setState] = useState<"checking" | "open" | "closed">("checking");
  // Back from Google without a login. Whether the invite still works is checked again below.
  const [problem, setProblem] = useState<string | null>(!returned || returned === "uninvited" ? null
    : returned === "unconnected" ? "That Google account doesn't have a login here yet. Choose Join with Google to make one." : OUTCOMES[returned]);
  const [busy, setBusy] = useState(false);
  const [google, setGoogle] = useState(false);
  useEffect(() => {
    api.checkInvite(token).then(() => setState("open"), (e: Error) => {
      if (e instanceof ApiError && e.status === 404) {
        forgetInvite();
        sessionStorage.setItem(CLOSED, "1");
      }
      setProblem(e.message);
      setState("closed");
    });
    returned = null;
    api.loginOptions().then((o) => setGoogle(o.google), () => {});
  }, [token]);
  return (
    <main className="sign-in">
      <form className="form" onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setProblem(null);
        try {
          await api.join(token, username, password);
          onDone();
        } catch (err) {
          setProblem((err as Error).message);
          setBusy(false);
        }
      }}>
        <h1><img src="/icon.svg" alt="" width={44} height={44} />OpenMarks</h1>
        {state === "open" && (
          <>
            <p>You've been invited to OpenMarks, a chart for your own marine GPS marks. Choose how you'll sign in.</p>
            {google && <button type="button" className="btn google" disabled={busy} onClick={() => api.googleSignIn(token).catch((e: Error) => setProblem(e.message))}><GoogleLogo />Join with Google</button>}
            <label className="field"><span>Username</span><input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={100} /></label>
            <label className="field"><span>Password</span><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={10} required /><small>At least 10 characters.</small></label>
          </>
        )}
        <Problem text={problem} />
        {state === "open" && <button className="btn primary" disabled={busy}>{busy ? "Joining…" : "Join"}</button>}
        <button type="button" className="link" onClick={onSignIn}>I already have a login</button>
      </form>
    </main>
  );
}

type View = { name: "marks" } | { name: "collections" } | { name: "mark"; id: number } | { name: "form"; id: number | null; position: LngLat };
type Popup = { at: LngLat; depth: DepthSample | null; aid?: Aid };
type Open = { name: "export"; title: string; marks: Mark[] } | { name: "import" } | { name: "filters" } | { name: "goto" } | { name: "account"; note?: string } | { name: "layer" } | { name: "phone" } | { name: "share"; target: Target } | { name: "missing"; kind: Target["kind"] } | null;
type Sheet = "low" | "half" | "full";

const byName = (a: Mark, b: Mark) => a.name.localeCompare(b.name);
/** Where this browser keeps which depth layers there were last time. */
const LAYERS = "openmarks.layers";
const NO_LAYERS: LayerStatus = { layers: [], jobs: [], maxzoom: 15, version: 0 };

function Workspace({ username, admin, onSignedOut }: { username: string; admin: boolean; onSignedOut: () => void }) {
  const [settings, change] = useSettings();
  const [marks, setMarks] = useState<Mark[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [sharing, setSharing] = useState(NO_SHARING);
  const [status, setStatus] = useState(NO_LAYERS);
  const sources = useMemo(() => status.layers.filter((l) => l.kind === "depth"), [status.version]);
  const [view3d, setView3d] = useState(false);
  const [filter, setFilter] = useState<Filter>(NO_FILTER);
  const [view, setView] = useState<View>({ name: "marks" });
  const [open, setOpen] = useState<Open>(returned && { name: "account", note: returned === "unconnected" ? undefined : OUTCOMES[returned] });
  useEffect(() => { returned = null; }, []);
  const [measure, setMeasure] = useState<LngLat[] | null>(null);
  const [picked, setPicked] = useState<Set<number> | null>(null);
  const [draw, setDraw] = useState<Draw | null>(null);
  const [moving, setMoving] = useState(false);
  const [moved, setMoved] = useState<Mark | null>(null);
  const [moveProblem, setMoveProblem] = useState<string | null>(null);
  const [popup, setPopup] = useState<Popup | null>(null);
  /** Told where the mouse is. Kept out of the state here, because it changes many times a second. */
  const pointer = useRef<Pointer>(() => {});
  const [layersOpen, setLayersOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const [sheet, setSheet] = useState<Sheet>("low");
  const [scale, setScale] = useState(() => depthScale(settings.palette, null));
  /** Goes up after each move of the map, while the colours follow the depths on screen. */
  const [viewCount, setViewCount] = useState(0);
  const [chart, setChart] = useState<Chart | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [basemap, setBasemap] = useState(true);
  const finish = useRef<(ring: LngLat[]) => void>(() => {});
  const boxed = useRef<(ring: LngLat[]) => void>(() => {});
  const can = useRef<(id: number) => boolean>(() => false);
  const drop = useRef<(id: number, to: LngLat) => void>(() => {});
  const container = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const drawn = useRef(0);
  const follow = useRef<(t: Target, all: { marks: Mark[]; collections: Collection[] }) => void>(() => {});
  const click = useRef<(p: LngLat, id: number | null, shift: boolean, aid?: Aid) => void>(() => {});

  const refresh = useCallback(async (from = getLibrary()) => {
    const [m, c, theirs, s] = await from;
    const all = [...m, ...theirs.marks].sort(byName);
    setMarks(all);
    setCollections([...c, ...theirs.collections]);
    setSharing(s);
    setLoaded(true);
    return { marks: all, collections: [...c, ...theirs.collections] };
  }, []);
  const guideBox = useRef<HTMLElement>(null);
  const [guideMore, setGuideMore] = useState(false);
  const padding = useCallback((): Padding => {
    const sheet = isPhone() ? Math.min(panel.current?.offsetHeight ?? 0, innerHeight * 0.6) : 0, steering = guideBox.current, map = container.current;
    const free = { top: 0, left: 0, right: 0, bottom: sheet };
    if (!steering?.offsetHeight || !map) return free;
    // On a phone on its side the numbers are at the left, and otherwise along the bottom.
    if (map.clientHeight <= 420 && steering.offsetWidth < map.clientWidth / 2) return { ...free, left: steering.offsetWidth + 16 };
    return { ...free, bottom: Math.min(sheet + steering.offsetHeight + 34, map.clientHeight * 0.75) };
  }, []);

  const guide = useTrip(username, marks), { trip } = guide;
  const whereabouts = useLocation(chart, padding, trip && guide.options);

  const follows = useRef(false);
  follows.current = settings.colours === "view";
  // Start the map once. It doesn't wait for the marks, or for the depth layers if it knows which there were last time.
  useEffect(() => {
    let dead = false, made: Chart | null = null;
    void (async () => {
      try {
        const first = early ?? start();
        early = null;
        const failed = (e: Error) => { if (!dead) setProblem(e.message); };
        refresh(first.library).catch(failed);
        const layers = first.layers.then((s) => {
          store(LAYERS, s);
          if (!dead) setStatus(s);
          return s;
        });
        layers.catch(failed);
        // The app always knows them, and numbers them afresh each time it opens.
        const known = PHONE ? NO_LAYERS : load(LAYERS, NO_LAYERS), [{ style, basemap: ok }, found] = await Promise.all([first.style, known.version ? known : layers]);
        if (dead) return;
        setBasemap(ok);
        setStatus((s) => (s.version ? s : found));
        drawn.current = found.version;
        const saved = load("openmarks.view", { lng: 151.35, lat: -33.75, zoom: 9 });
        made = new Chart(container.current!, style, { center: [saved.lng, saved.lat], zoom: saved.zoom }, found, {
          move: (p) => pointer.current(p),
          click: (p, id, shift, aid) => click.current(p, id, shift, aid),
          box: (ring) => boxed.current(ring),
          view: () => {
            const c = made!.map.getCenter();
            store("openmarks.view", { lng: c.lng, lat: c.lat, zoom: made!.map.getZoom() });
            if (follows.current) setViewCount((n) => n + 1);
          },
        });
        await made.ready;
        if (!dead) setChart(made);
      } catch (e) {
        if (!dead) setProblem((e as Error).message);
      }
    })();
    return () => {
      dead = true;
      made?.map.remove();
    };
  }, [refresh]);

  useEffect(() => api.watch(() => {
    void refresh();
    void api.layers().then(setStatus);
  }), [refresh]);

  const shown = useMemo(() => applyFilter(marks, filter), [marks, filter]);
  const hidden = useHidden(username, marks);
  /** The listed marks that are on the map. */
  const visible = useMemo(() => shown.filter((m) => !hidden.ids.has(m.id)), [shown, hidden.ids]);
  const chosen = useMemo(() => (picked ? shown.filter((m) => picked.has(m.id)) : []), [shown, picked]);
  const only = oneCollection(filter);
  const own = useMemo(() => collections.filter((c) => !c.owner), [collections]);
  const openMark = view.name === "mark" || view.name === "form" ? marks.find((m) => m.id === view.id) ?? null : null;
  const draft = view.name === "form" ? view.position : null;
  const origins = useMemo(() => [...new Set(marks.filter((m) => !m.owner).map((m) => m.origin).filter(Boolean))].sort(), [marks]);

  // The address always names the open mark or collection, so it can be copied or bookmarked.
  useEffect(() => {
    if (!chart || !loaded) return;
    const target = takeTarget();
    if (target) follow.current(target, { marks, collections });
    const changed = () => {
      const t = targetOf(location.hash);
      if (t) refresh().then((all) => follow.current(t, all), (e: Error) => setProblem(e.message));
    };
    addEventListener("hashchange", changed);
    return () => removeEventListener("hashchange", changed);
  }, [chart, loaded, refresh]);
  // Picks up what others have shared or withdrawn since the page was last looked at.
  useEffect(() => {
    const back = () => { if (document.visibilityState === "visible") refresh().catch(() => {}); };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [refresh]);
  useEffect(() => { if (view.name === "mark" && !openMark) setView({ name: "marks" }); }, [view, openMark]);
  const here: Target | null = view.name === "mark" ? { kind: "mark", id: view.id } : view.name === "marks" && only !== null ? { kind: "collection", id: only } : null;
  const hash = here && hashOf(here);
  useEffect(() => { if (chart && loaded) history.replaceState(null, "", hash ?? location.pathname); }, [chart, loaded, hash]);

  useEffect(() => { chart?.setMarks((openMark && !shown.includes(openMark) && !hidden.ids.has(openMark.id) ? [...visible, openMark] : visible).map((m) => ({ ...m, ...lookOf(m, collections) }))); }, [chart, shown, visible, hidden.ids, openMark, collections]);
  useEffect(() => { chart?.setPicked(chosen.filter((m) => !hidden.ids.has(m.id))); }, [chart, chosen, hidden.ids]);
  useEffect(() => {
    chart?.setZones([...(filter.near ? [circle(filter.near.at, filter.near.km * 1000)] : []), ...(filter.area ? [filter.area] : []), ...(draw && draw.path.length > 2 ? [draw.path] : [])]);
  }, [chart, filter.near, filter.area, draw]);
  useEffect(() => { chart?.setSelected(view.name === "mark" ? openMark : null); }, [chart, view.name, openMark]);
  useEffect(() => { chart?.setDraft(draft ?? popup?.at ?? null); }, [chart, draft, popup]);
  useEffect(() => { chart?.setMeasure(draw?.path ?? measure ?? []); }, [chart, measure, draw]);
  useEffect(() => (chart && draw?.shape === "box" ? chart.dragBox((ring) => finish.current(ring)) : undefined), [chart, draw]);
  useEffect(() => (chart && picked && moving && !draw ? chart.dragMarks((id) => can.current(id), (id, to) => drop.current(id, to)) : undefined), [chart, !picked, moving, draw]);
  // New or removed layers are redrawn before any settings are applied to them.
  useEffect(() => {
    if (!chart || drawn.current === status.version) return;
    drawn.current = status.version;
    chart.setSources(status);
  }, [chart, status]);
  useEffect(() => { chart?.setLayers(settings); }, [chart, settings, status.version]);
  useEffect(() => { chart?.set3d(view3d, settings.exaggeration); }, [chart, view3d, settings.exaggeration, status.version]);
  useEffect(() => { document.documentElement.dataset.theme = settings.night ? "night" : "day"; }, [settings.night]);
  // Follow a conversion until it finishes.
  useEffect(() => {
    if (!status.jobs.some((j) => !j.error)) return;
    const wait = setTimeout(() => api.layers().then(setStatus, () => setStatus((s) => ({ ...s }))), 1500);
    return () => clearTimeout(wait);
  }, [status]);

  // Fit the colours to the depths on screen, leaving out the extremes.
  useEffect(() => {
    if (!chart) return;
    if (settings.colours !== "view") {
      const from = Math.min(...settings.colourRange), to = Math.max(...settings.colourRange);
      return setScale(depthScale(settings.palette, settings.colours === "custom" ? [from, Math.max(to, from + 0.5)] : null));
    }
    const abort = new AbortController();
    const wait = setTimeout(() => {
      api.depth(chart.viewGrid(18, padding()), abort.signal).then((d) => {
        const depths = d.flatMap((s) => (s.elevation !== null && s.elevation < 0 ? [-s.elevation] : [])).sort((a, b) => a - b);
        if (depths.length < 5) return;
        const lo = Math.floor(depths[Math.floor(depths.length * 0.03)]!), hi = Math.ceil(depths[Math.floor(depths.length * 0.97)]!);
        setScale(depthScale(settings.palette, [lo, Math.max(hi, lo + 4)]));
      }, () => {});
    }, 200);
    return () => {
      clearTimeout(wait);
      abort.abort();
    };
  }, [chart, settings.palette, settings.colours, settings.colourRange, settings.colours === "view" && viewCount, padding, status.version]);
  useEffect(() => { chart?.setScale(scale); }, [chart, scale, status.version]);

  // Depth under the person, read again only once they've moved a little.
  const reading = useRef(false);
  const [below, setHere] = useState<{ at: LngLat; depth: DepthSample | null } | null>(null);
  useEffect(() => {
    const at = whereabouts.fix?.at ?? null;
    if (!at) return setHere(null);
    // One question at a time, so that on a fast boat a slow answer still gets shown.
    if (reading.current || !sources.length || !movedOn(below?.at ?? null, at)) return;
    reading.current = true;
    api.depth([at]).then(([d]) => setHere({ at, depth: d! }), () => {}).finally(() => { reading.current = false; });
  }, [whereabouts.fix, sources]);
  useEffect(() => {
    if (basemap) return;
    const wait = setTimeout(() => setBasemap(true), 10_000);
    return () => clearTimeout(wait);
  }, [basemap]);
  const stopSelecting = () => {
    setPicked(null);
    setDraw(null);
    setMoving(false);
    setMoved(null);
    setMoveProblem(null);
  };
  const select = (p: Set<number> | null) => {
    if (!p) return stopSelecting();
    setPopup(null);
    setMeasure(null);
    if (!picked && view.name !== "marks") setView({ name: "marks" });
    setPicked(p);
  };
  const toggle = (id: number) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    select(next);
  };
  const startDraw = (d: Omit<Draw, "path">) => {
    setPopup(null);
    setMeasure(null);
    setOpen(null);
    if (isPhone()) setSheet("low");
    setDraw({ ...d, path: [] });
  };
  finish.current = (ring) => {
    if (draw?.for === "filter") setFilter({ ...filter, area: ring });
    else select(new Set([...(picked ?? []), ...visible.filter((m) => inside([m.lng, m.lat], ring)).map((m) => m.id)]));
    setDraw(null);
  };
  boxed.current = (ring) => { if (!draw && !measure && view.name !== "form") finish.current(ring); };
  can.current = (id) => marks.some((m) => m.id === id && !m.owner);
  /** Shows the mark in its new place at once, and puts it back if it can't be saved. */
  const place = async (m: Mark, [lng, lat]: LngLat) => {
    const swap = (to: Mark) => setMarks((old) => old.map((o) => (o.id === m.id ? to : o)));
    setMoveProblem(null);
    swap({ ...m, lng, lat });
    try {
      swap(await api.saveMark({ ...m, lng, lat }, m.id));
      return true;
    } catch (e) {
      swap({ ...m });
      setMoveProblem((e as Error).message);
      return false;
    }
  };
  drop.current = (id, to) => {
    const m = marks.find((m) => m.id === id);
    if (m) void place(m, to).then((ok) => ok && setMoved(m));
  };
  const undoMove = () => {
    const now = moved && marks.find((m) => m.id === moved.id);
    setMoved(null);
    if (now) void place(now, [moved.lng, moved.lat]);
  };

  const show = (m: Mark, move = true) => {
    setPopup(null);
    stopSelecting();
    setView({ name: "mark", id: m.id });
    setPanelOpen(true);
    if (isPhone()) setSheet("half");
    if (move) requestAnimationFrame(() => chart?.goTo([m.lng, m.lat], 14, padding()));
  };
  const showCollection = (c: Collection, all = marks) => {
    setPopup(null);
    setFilter({ ...NO_FILTER, collections: [c.id] });
    setView({ name: "marks" });
    chart?.fit(all.filter((m) => m.collectionIds.includes(c.id)), padding());
  };
  follow.current = (t, all) => {
    setMeasure(null);
    setOpen(null);
    const mark = t.kind === "mark" && all.marks.find((m) => m.id === t.id), collection = t.kind === "collection" && all.collections.find((c) => c.id === t.id);
    if (mark) return show(mark);
    if (!collection) return setOpen({ name: "missing", kind: t.kind });
    setPanelOpen(true);
    if (isPhone()) setSheet("half");
    requestAnimationFrame(() => showCollection(collection, all.marks));
  };
  const startForm = (position: LngLat, id: number | null = null) => {
    stopSelecting();
    setPopup(null);
    setMeasure(null);
    setView({ name: "form", id, position });
    setPanelOpen(true);
    if (isPhone()) setSheet("half");
  };
  click.current = (p, id, shift, aid) => {
    const mark = marks.find((m) => m.id === id);
    setLayersOpen(false);
    if (measure) return setMeasure([...measure, mark ? [mark.lng, mark.lat] : p]);
    if (draw) return draw.shape === "area" ? setDraw({ ...draw, path: [...draw.path, p] }) : undefined;
    if (view.name === "form") return setView({ ...view, position: p });
    if (mark && (picked || shift)) return toggle(mark.id);
    if (picked) return;
    if (mark) return show(mark, false);
    if (popup && (!aid || popup.aid === aid)) return setPopup(null);
    if (isPhone()) setSheet("low");
    const at = aid?.at ?? p;
    setPopup({ at, depth: null, aid });
    if (sources.length) api.depth([at]).then(([d]) => setPopup((old) => (old && old.at === at ? { ...old, depth: d! } : old)), () => {});
  };
  const list = (name: "marks" | "collections") => {
    setView(name === "marks" ? { name } : { name });
    if (isPhone() && sheet === "low") setSheet("half");
  };
  /** Set until the map has shown the whole way to a new destination, which needs a position. */
  const overview = useRef(false);
  const showWay = () => {
    if (!trip || !whereabouts.fix) return;
    whereabouts.follow(false);
    const a = whereabouts.fix.at, b = trip.at, p = padding();
    chart?.fit([{ lng: a[0], lat: a[1] }, { lng: b[0], lat: b[1] }], { ...p, top: p.top + 30, right: p.right + 50 }, 16);
  };
  const navigate = (to: Pick<Trip, "mark" | "name" | "at">) => {
    setPopup(null);
    setMeasure(null);
    stopSelecting();
    setLayersOpen(false);
    setGuideMore(false);
    if (isPhone()) {
      setSheet("low");
      if (view.name !== "form") setView({ name: "marks" });
    }
    // On its side, a phone has no room for the panel as well.
    else if (innerHeight <= 480 && panelOpen) { setPanelOpen(false); setTimeout(() => chart?.map.resize(), 0); }
    overview.current = true;
    whereabouts.begin();
    guide.start(to);
  };
  useEffect(() => {
    if (!overview.current || !chart || !trip || !whereabouts.fix || whereabouts.stale) return;
    overview.current = false;
    // After the panel has finished sliding out of the way.
    setTimeout(showWay, 300);
  }, [chart, trip, whereabouts.fix]);
  // A trip that was under way when the page closed carries on.
  useEffect(() => { if (trip && !whereabouts.on) whereabouts.begin(); }, []);
  const startMeasure = () => {
    stopSelecting();
    setPopup(null);
    setLayersOpen(false);
    if (view.name === "form") setView({ name: "marks" });
    if (isPhone()) setSheet("low");
    setMeasure(measure ? null : []);
  };

  // The phone's Back button closes whatever is on top, one thing at a time.
  if (PHONE) window.openmarksBack = () => {
    const dialog = [...document.querySelectorAll("dialog[open]")].at(-1) as HTMLDialogElement | undefined;
    if (dialog) dialog.close();
    else if (layersOpen) setLayersOpen(false);
    else if (popup) setPopup(null);
    else if (trip && guideMore) setGuideMore(false);
    else if (draw) setDraw(null);
    else if (picked) stopSelecting();
    else if (measure) setMeasure(null);
    else if (view.name === "form" && view.id !== null) setView({ name: "mark", id: view.id });
    else if (view.name !== "marks") setView({ name: "marks" });
    else if (sheet !== "low" && isPhone()) setSheet("low");
    else return false;
    return true;
  };
  const zones = useMemo(() => (chart && popup ? chart.zonesAt(popup.at).filter((z) => !popup.aid || !z.name.startsWith(titleOf(popup.aid))) : []), [chart, popup?.at, settings]);
  const sharedItem = (() => {
    if (open?.name !== "share") return null;
    const { target } = open, mark = target.kind === "mark" ? marks.find((m) => m.id === target.id) : undefined;
    const item = mark ?? (target.kind === "collection" ? collections.find((c) => c.id === target.id) : undefined);
    return item ? { target, mark, item } : null;
  })();

  return (
    <CollectionsContext value={collections}>
    <HiddenContext value={hidden}>
    <div className={`app ${panelOpen ? "" : "panel-shut"} sheet-${sheet} ${measure ? "measuring" : ""} ${trip ? "guiding" : ""}`}>
      <main className="chart" aria-label="Chart">
        <div ref={container} className="map" />
        {/* One grid holds everything over the map, so that no part can cover another at any size. */}
        <div className="overlay">
          <button type="button" className="tool panel-toggle" aria-label={panelOpen ? "Hide the panel" : "Show the panel"} aria-expanded={panelOpen} onClick={() => { setPanelOpen(!panelOpen); setTimeout(() => chart?.map.resize(), 0); }}><Icon name="panel" /></button>
          <div className="tools-area"><div className="tools" role="toolbar" aria-label="Chart tools" aria-orientation="vertical">
            <button type="button" className="tool zoom" aria-label="Zoom in" onClick={() => chart?.map.zoomIn()}><Icon name="zoomIn" /></button>
            <button type="button" className="tool zoom" aria-label="Zoom out" onClick={() => chart?.map.zoomOut()}><Icon name="zoomOut" /></button>
            <LocationButton location={whereabouts} steering={!!trip} />
            {trip && <CompassButton chart={chart} courseUp={guide.options.courseUp} onPress={() => { const courseUp = !guide.options.courseUp; guide.change({ courseUp }); if (courseUp) whereabouts.follow(true); }} />}
            <button type="button" className="tool extra" aria-label="Show all listed marks" title="Show all listed marks" onClick={() => chart?.fit(visible, padding())}><Icon name="fit" /></button>
            <button type="button" className="tool extra" aria-label="Go to position" title="Go to position" onClick={() => setOpen({ name: "goto" })}><Icon name="target" /></button>
            <button type="button" className="tool" aria-label="Measure distance" title="Measure distance" aria-pressed={!!measure} onClick={startMeasure}><Icon name="ruler" /></button>
            <button type="button" className="tool extra" aria-label="Select marks" title="Select marks" aria-pressed={!!picked} onClick={() => { setLayersOpen(false); select(picked ? null : new Set()); }}><Icon name="select" /></button>
            {sources.length > 0 && <button type="button" className="tool extra" aria-label="3D seabed" title="3D seabed" aria-pressed={view3d} onClick={() => setView3d(!view3d)}><Icon name="cube" /></button>}
            <button type="button" className="tool" aria-label="Navigation marks" title="Navigation marks" aria-pressed={settings.nav} onClick={() => change({ nav: !settings.nav })}><Icon name="buoy" /></button>
            <button type="button" className="tool" aria-label="Chart layers" title="Chart layers" aria-expanded={layersOpen} onClick={() => setLayersOpen(!layersOpen)}><Icon name="layers" /></button>
          </div></div>
          <div className="status">
            <Readout pointer={pointer} popup={popup} location={whereabouts} below={below?.depth ?? null} hasDepth={sources.length > 0} coords={settings.coords} utm={settings.utm} />
            <FormatToggle coords={settings.coords} onChange={(coords) => change({ coords })} />
          </div>
          <div className="notices">
            {PHONE && <UpdateNotice onOpen={() => setOpen({ name: "phone" })} />}
            {!chart && !problem && <p className="notice">Loading the chart…</p>}
            {(problem || !basemap) && <div className="notice"><Problem text={problem ?? "The land map couldn't load, so only depth and marks are shown."} /></div>}
            {whereabouts.problem && <p className="notice" role="status">{whereabouts.problem}</p>}
          </div>
          <div className="dock">
            {popup && !measure && (
              <section className="card popup" aria-label={popup.aid ? "Navigation mark" : "Position"}>
                {popup.aid && <AidCard aid={popup.aid} />}
                <p className="depth-line"><strong>{sources.length ? (popup.depth ? depthText(popup.depth.elevation) : "…") : "No depth data"}</strong><small>{sources.find((s) => s.id === popup.depth?.source)?.name}</small></p>
                <p className="mono with-format">{formatPosition(popup.at[1], popup.at[0], settings.coords)}<FormatToggle coords={settings.coords} onChange={(coords) => change({ coords })} /></p>
                {zones.length > 0 && <ul className="zones-here">{zones.map((z) => <li key={z.name}><b>{z.name}</b>{z.note && <small>{z.note}</small>}</li>)}</ul>}
                <div className="row"><button type="button" className="btn primary" onClick={() => startForm(popup.at)}><Icon name="plus" />Add mark here</button>{whereabouts.offered && <button type="button" className="btn" onClick={() => navigate({ mark: null, name: popup.aid ? titleOf(popup.aid) : formatPosition(popup.at[1], popup.at[0], settings.coords), at: popup.at })}><Icon name="locate" />Navigate here</button>}<button type="button" className="btn" onClick={() => setPopup(null)}>Close</button></div>
              </section>
            )}
            {trip && <GuidePanel key={trip.since} guide={guide} trip={trip} chart={chart} location={whereabouts} below={below?.depth ?? null} hasDepth={sources.length > 0} unit={settings.unit} onUnit={(unit) => change({ unit })}
              small={!!(popup || measure || draw || picked) || (isPhone() && sheet !== "low")} more={guideMore} onMore={setGuideMore} onOverview={showWay} box={guideBox} />}
            {draw ? <DrawBar draw={draw} onPath={(path) => setDraw({ ...draw, path })} onFinish={() => finish.current(draw.path)} onCancel={() => setDraw(null)} />
              : picked && <SelectBar count={chosen.length} moving={moving} moved={moved?.name ?? null} problem={moveProblem} onDraw={(shape) => startDraw({ shape, for: "select" })} onMoving={setMoving} onUndo={undoMove}
                onActions={() => { setView({ name: "marks" }); setPanelOpen(true); if (isPhone()) setSheet("full"); }} onClear={() => setPicked(new Set())} onDone={stopSelecting} />}
            {measure && <Measure path={measure} hasDepth={sources.length > 0} unit={settings.unit} onUnit={(unit) => change({ unit })} onPath={setMeasure} onHover={(p) => chart?.setMeasure(measure, p)} onClose={() => setMeasure(null)} />}
          </div>
        </div>
        {layersOpen && (
          <ChartPanel admin={admin} settings={settings} scale={scale} change={change} status={status} view3d={view3d} onClose={() => setLayersOpen(false)} onAdd={() => setOpen({ name: "layer" })}
            onRemove={(id) => api.removeLayer(id).then(setStatus, (e: Error) => setProblem(e.message))} onZoomTo={(l) => chart?.fitBounds(l.bounds, padding())} />
        )}
      </main>

      <aside className="panel" ref={panel} aria-label="Marks panel">
        <SheetHandle sheet={sheet} onSheet={setSheet} />
        {(view.name === "marks" || view.name === "collections") && (
          <header className="panel-head">
            <nav aria-label="Panel">
              <button type="button" aria-current={view.name === "marks" ? "page" : undefined} onClick={() => list("marks")}>Marks</button>
              <button type="button" aria-current={view.name === "collections" ? "page" : undefined} onClick={() => list("collections")}>Collections</button>
            </nav>
            {PHONE ? <SyncButton onOpen={() => setOpen({ name: "phone" })} />
              : <button type="button" className="icon-btn" aria-label={`Account: ${username}`} onClick={() => setOpen({ name: "account" })}><Icon name="user" /></button>}
          </header>
        )}
        {view.name === "marks" && (
          <MarkList loading={!loaded && !problem} marks={marks} shown={shown} collections={collections} filter={filter} onFilter={setFilter} onFilters={() => setOpen({ name: "filters" })} coords={settings.coords} unit={settings.unit} picked={picked} onPicked={(p) => { if (p && !picked && isPhone()) setSheet("full"); select(p); }} chosen={chosen} onOpen={show} onChanged={async () => { await refresh(); }}
            onAdd={() => { const c = chart?.map.getCenter(), me = whereabouts.following && whereabouts.fix; startForm(me ? me.at : c ? [c.lng, c.lat] : [151.3, -33.8]); }}
            onImport={() => setOpen({ name: "import" })}
            onExport={(m) => setOpen({ name: "export", marks: m, title: m.length === shown.length ? collections.find((c) => c.id === only)?.name ?? "OpenMarks" : "OpenMarks selection" })} />
        )}
        {view.name === "collections" && (
          <Collections collections={collections} marks={marks} onChanged={async () => { await refresh(); setFilter((f) => ({ ...f, collections: null })); }}
            onShow={showCollection} sharing={sharing} onShare={(c) => setOpen({ name: "share", target: { kind: "collection", id: c.id } })}
            onExport={(c, m) => setOpen({ name: "export", title: c.name, marks: m })} />
        )}
        {view.name === "mark" && openMark && (
          <MarkDetail key={openMark.id} mark={openMark} unit={settings.unit} me={whereabouts.fix?.at ?? null} navigating={trip?.mark === openMark.id ? true : whereabouts.offered ? false : null}
            onNavigate={() => (trip?.mark === openMark.id ? guide.stop() : navigate({ mark: openMark.id, name: openMark.name, at: [openMark.lng, openMark.lat] }))} collections={collections} sources={sources} coords={settings.coords} onCoords={(coords) => change({ coords })} onChanged={async () => { await refresh(); }}
            sharedWith={openMark.owner ? [] : markSharedWith(openMark, collections, sharing)} onShare={() => setOpen({ name: "share", target: { kind: "mark", id: openMark.id } })}
            onCopied={async (id) => { const made = (await refresh()).marks.find((m) => m.id === id); if (made) show(made, false); }}
            onBack={() => setView({ name: "marks" })} onEdit={() => startForm([openMark.lng, openMark.lat], openMark.id)}
            onExport={() => setOpen({ name: "export", title: openMark.name, marks: [openMark] })}
            onDeleted={() => { setView({ name: "marks" }); void refresh(); }} />
        )}
        {view.name === "form" && (
          <MarkForm key={view.id ?? "new"} mark={openMark} collections={own} origins={origins} coords={settings.coords} position={view.position}
            startIn={only !== null && own.some((c) => c.id === only && !c.isDefault) ? [only] : []}
            onPosition={(position) => setView((v) => (v.name === "form" ? { ...v, position } : v))}
            onNewCollection={async (name) => { const { id } = await api.saveCollection({ name, description: "" }); await refresh(); return id!; }}
            onSaved={(m) => { setMarks((old) => [...old.filter((o) => o.id !== m.id), m].sort(byName)); show(m, false); }}
            onCancel={() => setView(view.id ? { name: "mark", id: view.id } : { name: "marks" })} />
        )}
      </aside>

      {open?.name === "export" && <ExportDialog title={open.title} marks={open.marks} onClose={() => setOpen(null)} />}
      {open?.name === "import" && <ImportDialog collections={own} onClose={() => setOpen(null)} onDone={async () => { await refresh(); }} />}
      {open?.name === "filters" && <FilterDialog filter={filter} marks={marks} left={shown.length} collections={collections} coords={settings.coords} unit={settings.unit} onUnit={(unit) => change({ unit })} centre={chart ? chart.map.getCenter().toArray() : null}
        onFilter={setFilter} onDraw={(shape) => startDraw({ shape, for: "filter" })} onClose={() => setOpen(null)} />}
      {open?.name === "layer" && <LayerDialog onClose={() => setOpen(null)} onDone={setStatus} />}
      {open?.name === "goto" && <GoToDialog marks={marks} coords={settings.coords} onCoords={(coords) => change({ coords })} centre={chart ? chart.map.getCenter().toArray() : null} onMark={(m) => show(m)} onClose={() => setOpen(null)} onGo={(p) => { if (isPhone()) setSheet("low"); chart?.goTo(p, 13, padding()); setPopup({ at: p, depth: null }); if (sources.length) api.depth([p]).then(([d]) => setPopup((old) => (old?.at === p ? { at: p, depth: d! } : old)), () => {}); }} />}
      {PHONE && open?.name === "phone" && <PhoneDialog status={status} view={() => chart?.bounds ?? null} onShow={(b) => { if (isPhone()) setSheet("low"); chart?.fitBounds(b, padding()); }} onClose={() => setOpen(null)} onSignedOut={onSignedOut} />}
      {open?.name === "account" && <AccountDialog username={username} admin={admin} note={open.note} onClose={() => setOpen(null)} onSignedOut={() => { history.replaceState(null, "", location.pathname); onSignedOut(); }} />}
      {sharedItem && <ShareDialog target={sharedItem.target} name={sharedItem.item.name} canShare={!sharedItem.item.owner && !("isDefault" in sharedItem.item && sharedItem.item.isDefault)} sharing={sharing}
        through={sharedItem.mark ? markSharedWith({ ...sharedItem.mark, id: 0 }, collections, sharing) : []} onClose={() => setOpen(null)} onChanged={refresh} />}
      {open?.name === "missing" && <Dialog title={`That ${open.kind} isn't available`} onClose={() => setOpen(null)}><p>It was deleted, or it hasn't been shared with you. You're signed in as {username}.</p></Dialog>}
    </div>
    </HiddenContext>
    </CollectionsContext>
  );
}

/** On a phone, the panel is a sheet that can be dragged or tapped between three heights. */
function SheetHandle({ sheet, onSheet }: { sheet: Sheet; onSheet: (s: Sheet) => void }) {
  const start = useRef<number | null>(null);
  const order: Sheet[] = ["low", "half", "full"];
  return (
    <button type="button" className="sheet-handle" aria-label={sheet === "full" ? "Shrink the panel" : "Enlarge the panel"}
      onPointerDown={(e) => { start.current = e.clientY; e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerUp={(e) => {
        const dy = start.current === null ? 0 : e.clientY - start.current;
        start.current = null;
        if (Math.abs(dy) < 12) return;
        const next = order.indexOf(sheet) + (dy < 0 ? 1 : -1) * (Math.abs(dy) > innerHeight * 0.4 ? 2 : 1);
        onSheet(order[Math.max(0, Math.min(2, next))]!);
        e.currentTarget.dataset.dragged = "1";
      }}
      onClick={(e) => {
        if (e.currentTarget.dataset.dragged) return void delete e.currentTarget.dataset.dragged;
        onSheet(sheet === "low" ? "half" : sheet === "half" ? "full" : "low");
      }}><span /></button>
  );
}
