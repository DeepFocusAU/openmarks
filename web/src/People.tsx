import { useEffect, useState } from "react";
import type { PendingInvite, Person } from "../../shared/types.ts";
import { api } from "./api.ts";
import { Icon, Problem } from "./ui.tsx";

const day = (t: number) => new Date(t).toLocaleDateString("en-AU", { day: "numeric", month: "short" });
const LOCAL = /^(localhost|127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(location.hostname);

/** For the admin: who can use this copy of OpenMarks, and links that let more people in. */
export function People() {
  const [all, setAll] = useState<{ people: Person[]; invites: PendingInvite[] } | null>(null);
  const [note, setNote] = useState("");
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const read = () => api.people().then(setAll);
  const attempt = async (fn: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await fn();
      await read();
    } catch (e) {
      setProblem((e as Error).message);
    }
  };
  useEffect(() => { void attempt(async () => {}); }, []);
  const others = all?.people.filter((p) => !p.admin) ?? [];
  return (
    <section className="form people" aria-label="People">
      <h3>People</h3>
      <small>Only people you invite can use OpenMarks. They keep their own marks and can't see yours.</small>
      {(others.length > 0 || (all?.invites.length ?? 0) > 0) && (
        <ul>
          {others.map((p) => (
            <li key={p.id} className="row"><span>{p.username}<small>{p.active ? `${p.marks} ${p.marks === 1 ? "mark" : "marks"}${p.email ? `, ${p.email}` : ""}` : "Access is off"}</small></span>
              <button type="button" className="link" onClick={() => attempt(() => api.setActive(p.id, !p.active))}>{p.active ? "Turn off access" : "Turn on access"}</button></li>
          ))}
          {all?.invites.map((i) => (
            <li key={`i${i.id}`} className="row"><span>{i.note || "Invite"}<small>Not used yet, ends {day(i.expiresAt)}</small></span>
              <button type="button" className="link" onClick={() => attempt(async () => { await api.cancelInvite(i.id); setLink(null); })}>Cancel invite</button></li>
          ))}
        </ul>
      )}
      <form className="form" onSubmit={(e) => {
        e.preventDefault();
        void attempt(async () => {
          const { token } = await api.invite(note);
          setLink(`${location.origin}/#invite=${token}`);
          setCopied(false);
          setNote("");
        });
      }}>
        <label className="field"><span>Who is it for?</span><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={100} placeholder="Name, for your own reference" autoComplete="off" /></label>
        <button className="btn"><Icon name="plus" />Create invite link</button>
      </form>
      {link && (
        <div className="form">
          <label className="field"><span>Invite link</span><input readOnly value={link} onFocus={(e) => e.target.select()} /><small>Works once, for 7 days. It isn't shown again, so copy it now.{LOCAL && " It only opens where this address does, so it won't work for people elsewhere until OpenMarks is online."}</small></label>
          <button type="button" className="btn primary" onClick={() => navigator.clipboard?.writeText(link).then(() => setCopied(true), () => {})}>{copied ? "Copied" : "Copy link"}</button>
        </div>
      )}
      <Problem text={problem} />
    </section>
  );
}
