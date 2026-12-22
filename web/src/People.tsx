import { useEffect, useState } from "react";
import type { PendingInvite, Person } from "../../shared/types.ts";
import { api } from "./api.ts";
import { isLocal } from "./Share.tsx";
import { Icon, LinkBox, Problem } from "./ui.tsx";

const day = (t: number) => new Date(t).toLocaleDateString("en-AU", { day: "numeric", month: "short" });

/** For the admin: who can use this copy of OpenMarks, and links that let more people in. */
export function People() {
  const [all, setAll] = useState<{ people: Person[]; invites: PendingInvite[] } | null>(null);
  const [note, setNote] = useState("");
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
      <small>Only people you invite can use OpenMarks. They keep their own marks and only see yours if you share them.</small>
      {(others.length > 0 || (all?.invites.length ?? 0) > 0) && (
        <ul>
          {others.map((p) => (
            <li key={p.id} className="row"><span>{p.username}<small>{p.active ? `${p.marks} ${p.marks === 1 ? "mark" : "marks"}${p.email ? `, ${p.email}` : ""}` : "Access is off"}</small></span>
              <button type="button" className="link" onClick={() => attempt(() => api.setActive(p.id, !p.active))}>{p.active ? "Turn off access" : "Turn on access"}</button></li>
          ))}
          {all?.invites.map((i) => (
            <li key={`i${i.id}`}><div className="row"><span>{i.note || "Invite"}<small>Not used yet, ends {day(i.expiresAt)}</small></span>
              <button type="button" className="link" onClick={() => attempt(() => api.cancelInvite(i.id))}>Cancel invite</button></div>
              {i.token ? <LinkBox label={`Invite link${i.note && ` for ${i.note}`}`} link={api.link(`#invite=${i.token}`)!} /> : <small>This link was made before links could be shown again. If you no longer have it, cancel it and create a new one.</small>}</li>
          ))}
        </ul>
      )}
      {all?.invites.some((i) => i.token) && <small>Each link lets in one person, and is deleted when it ends.{isLocal(location.hostname) && " It only opens where this address does, so it won't work for people elsewhere until OpenMarks is online."}</small>}
      <form className="form" onSubmit={(e) => {
        e.preventDefault();
        void attempt(async () => {
          await api.invite(note);
          setNote("");
        });
      }}>
        <label className="field"><span>Who is it for?</span><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={100} placeholder="Name, for your own reference" autoComplete="off" /></label>
        <button className="btn"><Icon name="plus" />Create invite link</button>
      </form>
      <Problem text={problem} />
    </section>
  );
}
