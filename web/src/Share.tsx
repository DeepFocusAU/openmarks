import { useRef, useState } from "react";
import type { Collection, Mark, Share, Sharing } from "../../shared/types.ts";
import { api } from "./api.ts";
import { hashOf, publicHash, type Target } from "./links.ts";
import { Dialog, Icon, Problem } from "./ui.tsx";

export const NO_SHARING: Sharing = { people: [], shares: [], links: [] };
/** Whether an address only works on this computer or home network. */
export const isLocal = (host: string) => /^(localhost|127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);

const find = (sharing: Sharing, kind: Target["kind"], id: number) => sharing.shares.find((s) => s.kind === kind && s.id === id);
const names = (s: Share, { people }: Sharing) => (s.everyone ? "Everyone" : people.filter((p) => s.users.includes(p.id)).map((p) => p.username).join(", "));

/** Who can see one of my collections, or null when it's private. */
export function collectionSharedWith(id: number, sharing: Sharing): string | null {
  const s = find(sharing, "collection", id);
  return s ? names(s, sharing) : null;
}
/** Everyone who can see one of my marks: directly, or because a collection it's in is shared. */
export function markSharedWith(mark: Mark, collections: Collection[], sharing: Sharing): string[] {
  const own = find(sharing, "mark", mark.id);
  const open = sharing.links.some((l) => l.mark === mark.id);
  return [...(open ? ["Anyone with the public link"] : []), ...(own ? [names(own, sharing)] : []), ...collections.flatMap((c) => {
    const who = mark.collectionIds.includes(c.id) && collectionSharedWith(c.id, sharing);
    return who ? [`${who} (through ${c.name})`] : [];
  })];
}

/** The box is selected first, which the older way of copying needs. Browsers only offer the newer one on https. */
const copy = async (link: string) => {
  try {
    await navigator.clipboard.writeText(link);
    return true;
  } catch {
    return document.execCommand("copy");
  }
};
function LinkBox({ label, link }: { label: string; link: string }) {
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  return (
    <div className="row">
      <input ref={box} readOnly aria-label={label} value={link} onFocus={(e) => e.target.select()} />
      <button type="button" className="btn" aria-label={`Copy ${label.toLowerCase()}`} onClick={() => { box.current!.select(); copy(link).then(setCopied, () => {}); }}>{copied ? "Copied" : "Copy"}</button>
    </div>
  );
}

interface Props {
  target: Target;
  name: string;
  /** Someone else's item, or Unsorted, only has a link to copy. */
  canShare: boolean;
  /** Who can already see a mark because of its collections. */
  through: string[];
  sharing: Sharing;
  onClose: () => void;
  onChanged: () => Promise<unknown>;
}
export function ShareDialog({ target, name, canShare, through, sharing, onClose, onChanged }: Props) {
  const now = find(sharing, target.kind, target.id);
  const [everyone, setEveryone] = useState(now?.everyone ?? false);
  const [users, setUsers] = useState(new Set(now?.users));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const link = api.link(hashOf(target)), open = target.kind === "mark" && sharing.links.find((l) => l.mark === target.id);
  const near = link && isLocal(new URL(link).hostname) ? " It only opens where this address does." : "";
  const attempt = async (fn: () => Promise<unknown>, done?: () => void) => {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
      await onChanged();
      done?.();
    } catch (err) {
      setProblem((err as Error).message);
    }
    setBusy(false);
  };
  return (
    <Dialog title={canShare ? `Share ${name}` : name} onClose={onClose}>
      <form className="form" onSubmit={(e) => {
        e.preventDefault();
        void attempt(() => api.setShare(target.kind, target.id, { everyone, users: everyone ? [] : [...users] }), onClose);
      }}>
        <div className="field"><span>{canShare ? "Link for people with a login" : "Link"}</span>
          {link
            ? <><LinkBox label="Link" link={link} /><small>Opens this {target.kind} after signing in, for people who can see it.{near}</small></>
            : <small>There's no link yet, because this {target.kind} is only on this phone. Connect to your OpenMarks website first.</small>}
        </div>
        {canShare && (
          <>
            <fieldset className="field"><legend>Who can see it</legend><div className="checks">
              <label><input type="checkbox" checked={everyone} onChange={(e) => setEveryone(e.target.checked)} /><span>Everyone<small>All people with a login, now and later</small></span></label>
              {sharing.people.map((p) => (
                <label key={p.id}><input type="checkbox" disabled={everyone} checked={everyone || users.has(p.id)} onChange={() => setUsers((old) => { const next = new Set(old); if (!next.delete(p.id)) next.add(p.id); return next; })} />{p.username}</label>
              ))}
            </div></fieldset>
            {!sharing.people.length && <p className="hint">Nobody else has a login yet.</p>}
            {through.length > 0 && <p className="hint">Already seen by {through.join(", ")}.</p>}
            <p className="hint">{target.kind === "collection" ? "They see every mark in it, including ones you add later, with photos and documents." : "They see its photos and documents too."} They can export but not change anything.</p>
            <button className="btn primary" disabled={busy}>{busy ? "Saving…" : "Save sharing"}</button>
            {target.kind === "mark" && (
              <section className="field public-link" aria-label="Public link"><span>Public link</span>
                {open ? (
                  <>
                    <LinkBox key={open.token} label="Public link" link={api.link(publicHash(open.token))!} />
                    <small>Anyone with this link can see this mark's position, description, photos and documents, without a login. They can't see your other marks.{near}</small>
                    <button type="button" className="btn danger-text" disabled={busy} onClick={() => attempt(() => api.setPublic(target.id, false))}>Turn off public link</button>
                  </>
                ) : (
                  <>
                    <small>Shows this mark, with its photos and documents, to anyone who has the link. No login needed.</small>
                    <button type="button" className="btn" disabled={busy} onClick={() => attempt(() => api.setPublic(target.id, true))}><Icon name="plus" />Create public link</button>
                  </>
                )}
              </section>
            )}
            <Problem text={problem} />
          </>
        )}
      </form>
    </Dialog>
  );
}
