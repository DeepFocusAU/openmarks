import { useEffect, useReducer, useState, type FormEvent, type ReactNode } from "react";
import type { ChartLayer, LayerStatus } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { brand } from "../brand.ts";
import { Dialog, GoogleLogo, Icon, Problem } from "../ui.tsx";
import { browserSignIn, changeServer, currentAccount, signIn, syncing, watchBrowserSignIn } from "./api.ts";
import type { SyncStatus } from "./library.ts";
import { maps, megabytes, type Area, type AreaSize } from "./maps.ts";
import { updates, watchForUpdates } from "./updates.ts";

const useRedraw = (watch: (fn: () => void) => () => void) => {
  const [, again] = useReducer((n: number) => n + 1, 0);
  useEffect(() => watch(again), []);
};
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const when = (iso: string) => {
  const d = new Date(iso), today = d.toDateString() === new Date().toDateString();
  return d.toLocaleString("en-AU", today ? { timeStyle: "short" } : { dateStyle: "medium", timeStyle: "short" });
};

function describe(s: SyncStatus): { title: string; detail: string; tone: "ok" | "wait" | "bad" } {
  const waiting = s.pending ? `${count(s.pending, "change")} waiting to be sent.` : "Nothing is waiting to be sent.";
  const last = s.syncedAt ? `Last synced ${when(s.syncedAt)}.` : "Not synced yet.";
  switch (s.phase) {
    case "syncing": return { title: "Syncing…", detail: waiting, tone: "wait" };
    case "offline": return { title: "Working offline", detail: `${waiting} ${last}`, tone: "wait" };
    case "signedOut": return { title: "Sign in to sync again", detail: `Your ${brand.thing}s are still on this phone. ${waiting}`, tone: "bad" };
    case "different": return { title: `That's a different ${brand.name}`, detail: `The website at this address has another set of ${brand.thing}s, so nothing was synced. Change the address back, or sign out to start fresh.`, tone: "bad" };
    case "failed": return { title: "Syncing didn't finish", detail: `${s.message ?? "It will be tried again."} ${waiting}`, tone: "bad" };
    case "idle": return { title: s.pending ? "Changes to send" : "Up to date", detail: `${s.pending ? `${waiting} ` : ""}${last}`, tone: s.pending ? "wait" : "ok" };
  }
}

export function SyncButton({ onOpen }: { onOpen: () => void }) {
  useRedraw(syncing.watch);
  const s = syncing.status(), d = describe(s), tone = s.notices.length ? "bad" : d.tone;
  return (
    <button type="button" className={`icon-btn sync ${tone}`} aria-label={`This phone: ${s.notices.length ? `${count(s.notices.length, "message")} about syncing` : d.title}`} onClick={onOpen}>
      <Icon name="phone" /><i>{s.notices.length ? "!" : s.pending || ""}</i>
    </button>
  );
}

export function PhoneDialog({ status, view, onShow, onClose, onSignedOut, children }: {
  status: LayerStatus; view: () => ChartLayer["bounds"] | null; onShow: (b: ChartLayer["bounds"]) => void; onClose: () => void; onSignedOut: () => void; children?: ReactNode;
}) {
  useRedraw(syncing.watch);
  useRedraw(updates.watch);
  const s = syncing.status(), d = describe(s);
  return (
    <Dialog title="This phone" onClose={onClose}>
      <div className="phone">
        {updates.next && <Version />}
        <section className="form" aria-label="Syncing">
          <div className="row spread"><p className={`sync-state ${d.tone}`} role="status"><strong>{d.title}</strong><small>{d.detail}</small></p>
            <button type="button" className="btn" disabled={s.phase === "syncing"} onClick={() => syncing.sync()}>Sync now</button></div>
          {s.phase === "signedOut" && <SignInAgain />}
          {s.notices.map((n) => <div key={n.id} className="notice-row"><p>{n.text}</p><button type="button" className="link" onClick={() => syncing.dismiss(n.id)}>Dismiss</button></div>)}
        </section>
        {children}
        <Maps status={status} view={view} onShow={(b) => { onClose(); onShow(b); }} />
        <Account pending={s.pending} onSignedOut={onSignedOut} />
        {!updates.next && <Version />}
      </div>
    </Dialog>
  );
}

/** Offers a newer version over the chart, once for each version. */
export function UpdateNotice({ onOpen }: { onOpen: () => void }) {
  useRedraw(updates.watch);
  useEffect(watchForUpdates, []);
  if (!updates.next || updates.putOff) return null;
  return (
    <div className="notice update" role="status">
      <p>{IPHONE ? "A new version is" : `Version ${updates.next.version} is`} ready</p>
      <div className="row"><button type="button" className="btn primary" onClick={() => { onOpen(); updates.install(); }}>Update</button><button type="button" className="btn" onClick={updates.later}>Later</button></div>
    </div>
  );
}

function Version() {
  useRedraw(updates.watch);
  const { next, state, progress, problem, current } = updates;
  if (!next) return (
    <section className="form" aria-label="App version">
      <h3>App</h3>
      <p role="status">Version {current}{state === "newest" && ". This is the newest."}</p>
      <div className="row"><button type="button" className="btn" disabled={state === "checking"} onClick={() => updates.check(true)}>{state === "checking" ? "Checking…" : "Check for updates"}</button></div>
      <Problem text={problem} />
    </section>
  );
  const busy = state === "downloading" || state === "installing";
  return (
    <section className="form" aria-label="App version">
      <h3>{IPHONE ? "A new version is" : `Version ${next.version} is`} ready</h3>
      {state === "asking" ? (
        <>
          <p>Android needs your permission first. Turn on “Allow from this source”, then come back here. You only do this once.</p>
          <div className="row"><button type="button" className="btn primary" onClick={updates.allow}>Open the setting</button><button type="button" className="btn" onClick={updates.stopAsking}>Not now</button></div>
        </>
      ) : (
        <>
          <p>{IPHONE ? "It takes a second." : `You have version ${current}. ${brand.name} closes to update, so open it again after a moment.`} Everything on this phone stays, including changes that haven't been sent.</p>
          {state === "downloading" && <progress value={progress} max={1} aria-label="Downloading the new version" />}
          <div className="row"><button type="button" className="btn primary" disabled={busy} onClick={updates.install}>{state === "downloading" ? "Downloading…" : state === "installing" ? "Installing…" : IPHONE ? "Update now" : `Update now (${(next.size / 1e6).toFixed(1)} MB)`}</button></div>
        </>
      )}
      <Problem text={problem} />
    </section>
  );
}

function SignInAgain() {
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const a = currentAccount();
  useEffect(() => watchBrowserSignIn({ start: () => setProblem(null), done: () => {}, fail: setProblem }), []);
  if (!a) return null;
  return (
    <form className="form" onSubmit={(e: FormEvent) => { e.preventDefault(); setProblem(null); signIn(a.server, a.username, password).catch((x: Error) => setProblem(x.message)); }}>
      <label className="field"><span>Password for {a.username}</span><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></label>
      <Problem text={problem} />
      <div className="row"><button className="btn primary">Sign in</button>
        <button type="button" className="btn google" onClick={() => { setProblem(null); browserSignIn(a.server).catch((x: Error) => setProblem(x.message)); }}><GoogleLogo />Sign in with Google</button></div>
    </form>
  );
}

function Maps({ status, view, onShow }: { status: LayerStatus; view: () => ChartLayer["bounds"] | null; onShow: (b: ChartLayer["bounds"]) => void }) {
  useRedraw(maps.watch);
  const [adding, setAdding] = useState(false);
  return (
    <section className="form" aria-label="Offline maps">
      <h3>Offline maps</h3>
      <p className="hint">Your {brand.thing}s, photos and documents are always on this phone. Download the chart for the places you go, and it works there without a connection.{IPHONE && ` Keep ${brand.name} on the screen while it downloads. If you leave, it carries on when you come back.`}</p>
      {maps.areas.length > 0 && <ul className="sources">{maps.areas.map((a) => <AreaRow key={a.id} area={a} onShow={() => onShow(a.bounds)} />)}</ul>}
      {adding ? <AddArea status={status} view={view} onDone={() => setAdding(false)} /> : <button type="button" className="btn" onClick={() => setAdding(true)}><Icon name="download" />Download an area</button>}
    </section>
  );
}

function AreaRow({ area: a, onShow }: { area: Area; onShow: () => void }) {
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = (fn: () => Promise<void>) => { setProblem(null); fn().catch((e: Error) => setProblem(e.message)); };
  const percent = Math.floor(a.progress * 100);
  const about = { waiting: "Waiting for its turn", downloading: `Downloading, ${percent}%`, stopped: `Stopped at ${percent}%`, done: a.stale ? "Ready. New depth data is on the website" : "Ready to use offline" }[a.state];
  return (
    <li>
      <div className="row">
        <button type="button" className="name" onClick={onShow}>{a.name}<small>{about}, {megabytes(a.bytes)}</small></button>
        {(a.state === "stopped" || (a.state === "done" && a.stale)) && <button type="button" className="btn" onClick={() => run(() => maps.resume(a.id))}>{a.state === "stopped" ? "Resume" : "Update"}</button>}
        {(a.state === "downloading" || a.state === "waiting") && <button type="button" className="btn" onClick={() => run(() => maps.stop(a.id))}>Stop</button>}
        <button type="button" className="icon-btn" aria-label={`Remove ${a.name}`} onClick={() => setAsking(!asking)}><Icon name="trash" /></button>
      </div>
      {a.state === "downloading" && <progress value={a.progress} max={1} aria-label={`Downloading ${a.name}`} />}
      <Problem text={problem ?? a.error} />
      {asking && <div className="row"><button type="button" className="btn" onClick={() => setAsking(false)}>Keep it</button><button type="button" className="btn danger" onClick={() => run(() => maps.remove(a.id))}>Remove from phone</button></div>}
    </li>
  );
}

function AddArea({ status, view, onDone }: { status: LayerStatus; view: () => ChartLayer["bounds"] | null; onDone: () => void }) {
  const [where, setWhere] = useState("view");
  const [name, setName] = useState("");
  const [size, setSize] = useState<AreaSize | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [bounds] = useState(view);
  const chosen = where === "view" ? bounds : status.layers.find((l) => l.id === where)?.bounds ?? null;
  useEffect(() => {
    let stale = false;
    setSize(null);
    setProblem(null);
    if (chosen) maps.size(chosen).then((s) => { if (!stale) setSize(s); }, (e: Error) => { if (!stale) setProblem(e.message); });
    return () => { stale = true; };
  }, [where]);
  const title = name.trim() || (where === "view" ? `Area ${maps.areas.length + 1}` : status.layers.find((l) => l.id === where)!.name);
  return (
    <form className="form boxed" onSubmit={(e) => { e.preventDefault(); if (chosen) maps.add(title, chosen).then(onDone, (x: Error) => setProblem(x.message)); }}>
      <label className="field"><span>Area</span>
        <select value={where} onChange={(e) => setWhere(e.target.value)}>
          <option value="view">What the chart shows now</option>
          {status.layers.map((l) => <option key={l.id} value={l.id}>All of {l.name}</option>)}
        </select>
      </label>
      <label className="field"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder={title} /></label>
      {size && <p>About {megabytes(size.depthBytes + size.landBytes)}, with depths in full detail.{size.landZoom < 14 && <small className="block">The land map will have less detail, because this area is large. For streets and small bays, zoom in and download a smaller area as well.</small>}</p>}
      {!size && !problem && <p className="hint">Working out the size…</p>}
      <Problem text={problem} />
      <div className="row"><button className="btn primary" disabled={!size}>Download</button><button type="button" className="btn" onClick={onDone}>Cancel</button></div>
    </form>
  );
}

function Account({ pending, onSignedOut }: { pending: number; onSignedOut: () => void }) {
  const a = currentAccount();
  const [moving, setMoving] = useState(false);
  const [asking, setAsking] = useState(false);
  const [server, setServer] = useState(a?.server ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  if (!a) return null;
  return (
    <section className="form" aria-label="Account">
      <h3>Website</h3>
      <p>Signed in as {a.username} at <span className="address">{a.server}</span></p>
      {moving && (
        <form className="form boxed" onSubmit={(e) => { e.preventDefault(); setProblem(null); changeServer(server).then(() => setMoving(false), (x: Error) => setProblem(x.message)); }}>
          <label className="field"><span>New address of the same website</span><input value={server} onChange={(e) => setServer(e.target.value)} inputMode="url" autoCapitalize="none" spellCheck={false} required /></label>
          <div className="row"><button className="btn primary">Save address</button><button type="button" className="btn" onClick={() => setMoving(false)}>Cancel</button></div>
        </form>
      )}
      <Problem text={problem} />
      {asking ? (
        <>
          <p className="ask">This removes your {brand.thing}s and offline maps from this phone. They stay on the website.{pending > 0 && ` ${count(pending, "change")} made here ${pending === 1 ? "hasn't" : "haven't"} been sent yet and will be lost.`}</p>
          <div className="row"><button type="button" className="btn" onClick={() => setAsking(false)}>Stay signed in</button><button type="button" className="btn danger" onClick={() => api.logout().then(onSignedOut, (e: Error) => setProblem(e.message))}>Sign out</button></div>
        </>
      ) : !moving && <div className="row">{!IPHONE && <button type="button" className="btn" onClick={() => setMoving(true)}>Change address</button>}<button type="button" className="btn" onClick={() => setAsking(true)}>Sign out</button></div>}
    </section>
  );
}
