import { useEffect, useState, type FormEvent } from "react";
import type { LngLat } from "../../shared/geo.ts";
import { MARK_TYPES, type Collection, type DepthUnit, type Device, type ExportFormat, type ImportResult, type LayerStatus, type Mark, type MarkType } from "../../shared/types.ts";
import { androidApp, api } from "./api.ts";
import { typeLabel } from "./symbols.ts";
import { People } from "./People.tsx";
import { Dialog, GoogleLogo, Problem, Segmented, Toggle } from "./ui.tsx";
import { brand } from "./brand.ts";

export function ExportDialog({ title, marks, onClose }: { title: string; marks: Mark[]; onClose: () => void }) {
  const [format, setFormat] = useState<ExportFormat>("gpx");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [noLinks, setNoLinks] = useState(false);
  const photos = noLinks ? 0 : marks.reduce((n, m) => n + m.photoIds.length, 0);
  const about: Record<ExportFormat, string> = {
    gpx: "For chart plotters, handheld GPS units and most mapping apps.",
    kml: "For Google Earth, with a folder and pin colour for each collection, but no photos.",
    kmz: photos ? `For Google Earth, with ${photos} ${photos === 1 ? "photo" : "photos"} packed inside.` : "For Google Earth, compressed.",
  };
  async function go(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api.export(format, title, marks.map((m) => m.id), noLinks);
      onClose();
    } catch (err) {
      setProblem((err as Error).message);
      setBusy(false);
    }
  }
  return (
    <Dialog title={`Export ${marks.length === 1 ? marks[0]!.name : `${marks.length} marks`}`} onClose={onClose}>
      <form className="form" onSubmit={go}>
        <Segmented label="Format" value={format} onChange={setFormat} options={[["gpx", "GPX"], ["kml", "KML"], ["kmz", "KMZ"]]} />
        <p>{about[format]}</p>
        <Toggle label="Leave out photos and web links" hint="Also takes web addresses out of descriptions and notes." checked={noLinks} onChange={setNoLinks} />
        {marks.some((m) => m.documents.length) && <p className="hint">Attached documents stay in OpenMarks and aren't exported.</p>}
        <Problem text={problem} />
        <button className="btn primary" disabled={busy}>{busy ? "Preparing…" : `Export ${format.toUpperCase()}`}</button>
      </form>
    </Dialog>
  );
}

/** Told apart on the chart, by day and night, and given out in turn. */
const COLOURS = ["#0a66c2", "#d1495b", "#2a9d8f", "#e08e00", "#7b4bb7", "#4f772d", "#b0127b", "#00838f"];
const stemOf = (f: File) => f.name.replace(/\.\w+$/, "").replace(/_/g, " ").slice(0, 100);

export function ImportDialog({ collections, onClose, onDone }: { collections: Collection[]; onClose: () => void; onDone: () => Promise<void> }) {
  const [files, setFiles] = useState<File[]>([]);
  const [where, setWhere] = useState("new");
  const [name, setName] = useState("");
  const [type, setType] = useState<MarkType>("other");
  const [origin, setOrigin] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [result, setResult] = useState<(ImportResult & { failed: string[] }) | null>(null);
  const many = files.length > 1;

  function choose(list: File[]) {
    if (!list.length) return;
    setFiles(list);
    setProblem(null);
    const stem = stemOf(list[0]!);
    setName(stem);
    setOrigin(list.length > 1 ? "" : stem);
    setWhere((w) => (list.length > 1 ? (w === "new" ? "each" : w) : w === "each" ? "new" : w));
    if (list.every((f) => /wreck/i.test(f.name))) setType("wreck");
  }
  async function go(e: FormEvent) {
    e.preventDefault();
    if (!files.length) return setProblem("Choose a file first.");
    setProblem(null);
    const total = { added: 0, skipped: 0, ignored: 0, photos: 0, failed: [] as string[] };
    for (const [i, file] of files.entries()) {
      setBusy(many ? `Importing ${i + 1} of ${files.length}…` : "Importing…");
      try {
        const r = await api.import(file, {
          type, confirmed, origin: origin || (many ? stemOf(file) : ""),
          ...(where === "new" ? { newCollection: name } : where === "each" ? { newCollection: stemOf(file) } : where === "file" ? {} : { collection: Number(where) }),
        });
        total.added += r.added, total.skipped += r.skipped, total.ignored += r.ignored, total.photos += r.photos;
      } catch (err) {
        if (!many) {
          setBusy(null);
          return setProblem((err as Error).message);
        }
        total.failed.push(`${file.name}: ${(err as Error).message}`);
      }
    }
    try {
      if (where === "each") {
        const had = new Set(collections.map((c) => c.id)), all = (await api.collections()).filter((c) => !c.owner);
        let next = all.filter((c) => had.has(c.id) && c.color).length;
        for (const c of all.filter((c) => !had.has(c.id) && !c.color)) await api.saveCollection({ name: c.name, description: c.description, color: COLOURS[next++ % COLOURS.length]! }, c.id);
      }
      await onDone();
    } catch (err) {
      total.failed.push((err as Error).message);
    }
    setBusy(null);
    setResult(total);
  }
  if (result)
    return (
      <Dialog title="Import finished" onClose={onClose}>
        <div className="form">
          <p>Added {result.added} {result.added === 1 ? "mark" : "marks"}{result.photos ? ` and ${result.photos} ${result.photos === 1 ? "photo" : "photos"}` : ""}.</p>
          {result.skipped > 0 && <p>{result.skipped} {result.skipped === 1 ? "was" : "were"} already here with the same name and position, so nothing was copied twice.{where !== "file" && " They are now in this collection too."}</p>}
          {result.ignored > 0 && <p>Left out {result.ignored} tracks, routes or shapes, because only points can be marks.</p>}
          {result.failed.map((f) => <Problem key={f} text={f} />)}
          <button type="button" className="btn primary" onClick={onClose}>Done</button>
        </div>
      </Dialog>
    );
  return (
    <Dialog title="Import marks" onClose={onClose}>
      <form className="form" onSubmit={go}>
        <label className="drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); choose([...e.dataTransfer.files]); }}>
          <input type="file" multiple accept=".gpx,.kml,.kmz" onChange={(e) => choose([...e.target.files!])} />
          {!files.length ? "Choose GPX, KML or KMZ files" : many ? <ul className="files">{files.map((f, i) => <li key={i}>{f.name}</li>)}</ul> : files[0]!.name}
        </label>
        <label className="field"><span>Put marks in</span>
          <select value={where} onChange={(e) => setWhere(e.target.value)}>
            {many && <option value="each">A collection for each file, named after it</option>}
            <option value="new">{many ? "One new collection" : "A new collection"}</option><option value="file">The collections named in the {many ? "files" : "file"}</option>
            {collections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        {where === "new" && <label className="field"><span>Collection name</span><input value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} /></label>}
        <p className="hint">Where {many ? "a" : "the"} file doesn't say, use:</p>
        <label className="field"><span>Type</span><select value={type} onChange={(e) => setType(e.target.value as MarkType)}>{MARK_TYPES.map((t) => <option key={t} value={t}>{typeLabel(t)}</option>)}</select></label>
        <label className="field"><span>Origin</span><input value={origin} onChange={(e) => setOrigin(e.target.value)} maxLength={500} placeholder={many ? "The name of each file" : undefined} /></label>
        <Toggle label="Confirmed" checked={confirmed} onChange={setConfirmed} />
        <Problem text={problem} />
        <button className="btn primary" disabled={!!busy}>{busy ?? "Import marks"}</button>
      </form>
    </Dialog>
  );
}

export function GoogleAccount({ note }: { note?: string }) {
  const [state, setState] = useState<{ available: boolean; email: string | null; password: boolean } | null>(null);
  const [asking, setAsking] = useState(false);
  const [current, setCurrent] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { api.google().then(setState, () => {}); }, []);
  if (!state || (!state.available && state.email === null)) return note && <p role="status" className="note">{note}</p>;
  const attempt = (fn: () => Promise<unknown>) => { setProblem(null); fn().catch((e: Error) => setProblem(e.message)); };
  return (
    <section className="form google-account" aria-label="Google sign-in">
      {note && <p role="status" className="note">{note}</p>}
      {state.email !== null ? (
        <div className="row"><GoogleLogo /><span>Google: {state.email || "connected"}</span><button type="button" className="link" onClick={() => attempt(async () => { await api.googleDisconnect(); setState({ ...state, email: null }); })}>Disconnect</button></div>
      ) : asking ? (
        <form className="form" onSubmit={(e) => { e.preventDefault(); attempt(() => api.googleConnect(current)); }}>
          <label className="field"><span>Your {brand.name} password</span><input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" autoFocus required /></label>
          <button className="btn google"><GoogleLogo />Continue to Google</button>
        </form>
      ) : <button type="button" className="btn google" onClick={() => setAsking(true)}><GoogleLogo />Connect Google</button>}
      <Problem text={problem} />
    </section>
  );
}

/** Phones stay signed in, so a lost one has to be removable from here. */
export function Phones() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const read = () => api.devices().then(setDevices, () => {});
  useEffect(() => { void read(); }, []);
  if (!devices.length) return null;
  return (
    <section className="form" aria-label="Phones">
      {devices.map((d) => (
        <div className="row" key={d.id}><span>{d.name}<br /><small>Last synced {new Date(d.seenAt).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" })}</small></span>
          <button type="button" className="link" onClick={() => api.removeDevice(d.id).then(read, (e: Error) => setProblem(e.message))}>Sign out</button></div>
      ))}
      <Problem text={problem} />
    </section>
  );
}

function AndroidApp({ username, hasPassword }: { username: string; hasPassword: boolean }) {
  const [app, setApp] = useState<Awaited<ReturnType<typeof androidApp>>>(null);
  useEffect(() => { androidApp().then(setApp, () => {}); }, []);
  if (!app) return null;
  return (
    <section className="form people" aria-label="Android app">
      <h3>Android app</h3>
      <small>Keeps your marks and downloaded maps on your phone, so they work without a connection. Needs Android 8 or newer.</small>
      <a className="btn" href={`/android/${app.file}`} download={app.file}>Download for Android ({(app.size / 1e6).toFixed(1)} MB)</a>
      <small>Open the file on your phone, and allow the install if Android asks. Then sign in with Google{hasPassword && <>, or as <b>{username}</b> with your OpenMarks password</>}.</small>
    </section>
  );
}

/** Offered only where the website has it: see "The iPhone app" in the README. */
function IPhoneApp() {
  const [there, setThere] = useState(false);
  useEffect(() => { fetch("/app/manifest.webmanifest").then((r) => setThere(r.ok), () => {}); }, []);
  if (!there) return null;
  return (
    <section className="form people" aria-label="iPhone and iPad app">
      <h3>iPhone and iPad</h3>
      <small>Goes on the Home Screen from Safari, with no App Store. Keeps your marks and downloaded maps, so they work without a connection. Needs iOS 16.4 or newer.</small>
      <a className="btn" href="/app/">Set it up on an iPhone</a>
      <small>Open this page on the iPhone in Safari: {location.host}/app/</small>
    </section>
  );
}

export function AccountDialog({ username, admin, note, onClose, onSignedOut }: { username: string; admin: boolean; note?: string; onClose: () => void; onSignedOut: () => void }) {
  const [hasPassword, setHas] = useState(true);
  useEffect(() => { api.google().then((g) => setHas(g.password), () => {}); }, []);
  return (
    <Dialog title={username} onClose={onClose}>
      <GoogleAccount note={note} />
      <Phones />
      {!PHONE && <AndroidApp username={username} hasPassword={hasPassword} />}
      {!PHONE && <IPhoneApp />}
      {admin && <People />}
      <Password username={username} hasPassword={hasPassword} onSet={() => setHas(true)} onSignedOut={onSignedOut} />
    </Dialog>
  );
}
export function Password({ username, hasPassword, onSet, onSignedOut }: { username: string; hasPassword: boolean; onSet: () => void; onSignedOut: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  return (
    <form className="form" onSubmit={async (e) => {
      e.preventDefault();
      setProblem(null);
      try {
        await api.changePassword(current, next);
        setSaved(true);
        onSet();
        setCurrent("");
        setNext("");
      } catch (err) {
        setProblem((err as Error).message);
      }
    }}>
      <input type="text" name="username" value={username} autoComplete="username" readOnly hidden />
      {hasPassword && <label className="field"><span>Current password</span><input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required /></label>}
      <label className="field"><span>New password</span><input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" minLength={10} required /><small>At least 10 characters.</small></label>
      <Problem text={problem} />
      {saved && <p role="status">Password changed. Other devices, including phones with the app, have been signed out.</p>}
      <div className="row"><button className="btn primary">{hasPassword ? "Change password" : "Set a password"}</button><button type="button" className="btn" onClick={() => api.logout().finally(onSignedOut)}>Sign out</button></div>
    </form>
  );
}

const SYSTEMS: [number, string][] = [
  [4326, "Latitude and longitude"], [28356, "MGA94 zone 56 (east coast)"], [28355, "MGA94 zone 55"], [7856, "MGA2020 zone 56 (east coast)"], [7855, "MGA2020 zone 55"],
  [32756, "WGS 84 UTM zone 56 south"], [32755, "WGS 84 UTM zone 55 south"], [3308, "NSW Lambert"], [3577, "Australian Albers"], [3857, "Web Mercator"],
];
export function LayerDialog({ onClose, onDone }: { onClose: () => void; onDone: (s: LayerStatus) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [attribution, setAttribution] = useState("");
  const [epsg, setEpsg] = useState("");
  const [positiveDepths, setPositive] = useState(false);
  const [unit, setUnit] = useState<DepthUnit>("m");
  const [sent, setSent] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  function choose(f: File | undefined) {
    if (!f) return;
    setFile(f);
    setProblem(null);
    setName(f.name.replace(/\.\w+$/, "").replace(/_/g, " ").slice(0, 100));
  }
  async function go(e: FormEvent) {
    e.preventDefault();
    if (!file) return setProblem("Choose a file first.");
    setProblem(null);
    setSent(0);
    try {
      onDone(await api.addLayer(file, { name, attribution, epsg: epsg ? Number(epsg) : null, positiveDepths, unit }, setSent));
      onClose();
    } catch (err) {
      setProblem((err as Error).message);
      setSent(null);
    }
  }
  return (
    <Dialog title="Add a chart layer" onClose={onClose}>
      <form className="form" onSubmit={go}>
        <label className="drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); choose(e.dataTransfer.files[0]); }}>
          <input type="file" accept=".tif,.tiff,.zip" onChange={(e) => choose(e.target.files?.[0])} />
          {file ? file.name : "Choose a GeoTIFF, or a ZIP of them"}
        </label>
        <p className="hint">Depth grids join the depth chart, with the finest survey on top. Colour images, such as aerial photos or scanned charts, become their own layer.</p>
        <label className="field"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} /></label>
        <label className="field"><span>Credit</span><input value={attribution} onChange={(e) => setAttribution(e.target.value)} maxLength={300} placeholder="Who made it" /></label>
        <label className="field"><span>Depths are in</span><select value={unit} onChange={(e) => setUnit(e.target.value as DepthUnit)}><option value="m">Metres</option><option value="cm">Centimetres</option><option value="mm">Millimetres</option><option value="ft">Feet</option></select></label>
        <details>
          <summary>If it loads in the wrong place or upside down</summary>
          <div className="form">
            <label className="field"><span>Coordinate system, if the file doesn't say</span>
              <select value={epsg} onChange={(e) => setEpsg(e.target.value)}><option value="">Not sure</option>{SYSTEMS.map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select>
            </label>
            <Toggle label="Depths are positive numbers" hint="Most surveys store depth as negative height." checked={positiveDepths} onChange={setPositive} />
          </div>
        </details>
        <Problem text={problem} />
        {sent !== null && <progress value={sent} max={1} aria-label="Upload" />}
        <button className="btn primary" disabled={sent !== null}>{sent === null ? "Add layer" : sent < 1 ? `Copying… ${Math.floor(sent * 100)}%` : "Checking…"}</button>
      </form>
    </Dialog>
  );
}
