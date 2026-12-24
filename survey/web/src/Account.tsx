import { useEffect, useState, type FormEvent } from "react";
import type { PendingInvite } from "../../../shared/types.ts";
import { androidApp, api } from "../../../web/src/api.ts";
import { GoogleAccount, Password, Phones } from "../../../web/src/Dialogs.tsx";
import { isLocal } from "../../../web/src/Share.tsx";
import { Dialog, Icon, LinkBox, Problem } from "../../../web/src/ui.tsx";
import { askJson } from "./net.ts";

interface Person { id: number; username: string; email: string | null; admin: boolean; active: boolean; role: "editor" | "viewer" }
const day = (t: number) => new Date(t).toLocaleDateString("en-AU", { day: "numeric", month: "short" });

/** Who can use the database, what they can do, and links that let more people in. */
function People() {
  const [all, setAll] = useState<{ people: Person[]; invites: PendingInvite[] } | null>(null);
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const attempt = async (fn: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await fn();
      setAll(await askJson("GET", "/api/people"));
    } catch (e) {
      setProblem((e as Error).message);
    }
  };
  useEffect(() => { void attempt(async () => {}); }, []);
  return (
    <section className="form people" aria-label="People">
      <h3>People</h3>
      <small>Everyone you invite shares this one database. Editors can change anything in it, and every change can be seen and undone. Viewers can only look and export.</small>
      <ul>
        {all?.people.filter((p) => !p.admin).map((p) => (
          <li key={p.id}><div className="row"><span>{p.username}<small>{p.active ? p.email ?? "" : "Access is off"}</small></span>
            <select className="role" aria-label={`What ${p.username} can do`} value={p.active ? p.role : "off"} onChange={(e) => { const v = e.target.value; void attempt(async () => { if ((v !== "off") !== p.active) await api.setActive(p.id, v !== "off"); if (v !== "off" && v !== p.role) await askJson("PUT", `/api/people/${p.id}`, { role: v }); }); }}>
              <option value="editor">Editor</option><option value="viewer">Viewer</option><option value="off">No access</option></select></div></li>
        ))}
        {all?.invites.map((i) => (
          <li key={`i${i.id}`}><div className="row"><span>{i.note || "Invite"}<small>Not used yet, ends {day(i.expiresAt)}</small></span><button type="button" className="link" onClick={() => attempt(() => api.cancelInvite(i.id))}>Cancel invite</button></div>
            {i.token && <LinkBox label={`Invite link${i.note && ` for ${i.note}`}`} link={`${location.origin}/#invite=${i.token}`} />}</li>
        ))}
      </ul>
      {all?.invites.some((i) => i.token) && isLocal(location.hostname) && <small>These links only open where this address does, so they won't work for people elsewhere until OpenSurvey is online.</small>}
      <form className="form" onSubmit={(e) => { e.preventDefault(); void attempt(async () => { await api.invite(note); setNote(""); }); }}>
        <label className="field"><span>Who is it for?</span><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={100} placeholder="Name, for your own reference" autoComplete="off" /></label>
        <button className="btn"><Icon name="plus" />Create invite link</button>
      </form>
      <Problem text={problem} />
    </section>
  );
}

function OpenMarks({ start }: { start: boolean }) {
  const [link, setLink] = useState<{ url: string | null; username: string | null } | null>(null);
  const [open, setOpen] = useState(start);
  const [f, setF] = useState({ url: "", username: "", password: "" });
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { askJson<typeof link>("GET", "/api/openmarks").then(setLink, () => {}); }, []);
  const attempt = async (work: () => Promise<typeof link>) => {
    setBusy(true);
    setProblem(null);
    try {
      setLink(await work());
      setOpen(false);
    } catch (e) {
      setProblem((e as Error).message);
    }
    setBusy(false);
  };
  if (!link) return null;
  return (
    <section className="form people" aria-label="OpenMarks">
      <h3>OpenMarks</h3>
      {link.url ? <div className="row"><span>Publishes to {link.username} at <small>{link.url.replace(/^https?:\/\//, "")}</small></span><button type="button" className="link" disabled={busy} onClick={() => attempt(() => askJson("DELETE", "/api/openmarks"))}>Disconnect</button></div>
        : !open ? <><small>Targets can be published to an OpenMarks website as marks, in collections.</small><button type="button" className="btn" onClick={() => setOpen(true)}>Connect OpenMarks</button></>
          : <form className="form" onSubmit={(e: FormEvent) => { e.preventDefault(); void attempt(() => askJson("POST", "/api/openmarks", { ...f, url: /^https?:\/\//i.test(f.url) ? f.url : `https://${f.url}` })); }}>
            <label className="field"><span>Address of OpenMarks</span><input value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} inputMode="url" autoCapitalize="none" spellCheck={false} placeholder="marks.example.com" required /></label>
            <label className="field"><span>OpenMarks username</span><input value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} autoCapitalize="none" autoComplete="off" required /></label>
            <label className="field"><span>OpenMarks password</span><input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="off" required /><small>Used once and not kept. It can be disconnected here, or from that OpenMarks account.</small></label>
            <Problem text={problem} />
            <button className="btn primary" disabled={busy}>{busy ? "Connecting…" : "Connect"}</button>
          </form>}
      {!open && <Problem text={problem} />}
    </section>
  );
}

/** One file with everything typed in, to keep on another disk. */
const Backup = () => (
  <section className="form people" aria-label="Backup"><h3>Backup</h3>
    <small>One file with every target, survey, photo, change and login, but not the depths and pictures loaded into surveys. Keep it private, on another disk.</small>
    <a className="btn" href="/api/backup" download><Icon name="download" />Download a backup</a></section>
);

function AndroidApp() {
  const [app, setApp] = useState<Awaited<ReturnType<typeof androidApp>>>(null);
  useEffect(() => { androidApp().then(setApp, () => {}); }, []);
  return app && (
    <section className="form people" aria-label="Android app"><h3>Android app</h3>
      <small>Keeps the whole database and the surveys you choose on the phone, so they work without a connection.</small>
      <a className="btn" href={`/android/${app.file}`} download={app.file}>Download for Android ({(app.size / 1e6).toFixed(1)} MB)</a></section>
  );
}

export function AccountDialog({ username, admin, note, connect, onClose, onSignedOut }: { username: string; admin: boolean; note?: string; connect?: boolean; onClose: () => void; onSignedOut: () => void }) {
  const [hasPassword, setHas] = useState(true);
  useEffect(() => { api.google().then((g) => setHas(g.password), () => {}); }, []);
  return (
    <Dialog title={username} onClose={onClose}>
      {admin && <OpenMarks start={!!connect} />}
      <GoogleAccount note={note} />
      <Phones />
      <AndroidApp />
      {admin && <People />}
      {admin && <Backup />}
      <Password username={username} hasPassword={hasPassword} onSet={() => setHas(true)} onSignedOut={onSignedOut} />
    </Dialog>
  );
}
