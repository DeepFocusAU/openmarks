import { useEffect, useState, type ReactNode } from "react";
import type { GoogleOutcome, Me } from "../../shared/types.ts";
import { api, ApiError, setSignedOutHandler } from "./api.ts";
import { leaving } from "./back.ts";
import { brand } from "./brand.ts";
import { appLink, forgetApp, waitingApp } from "./links.ts";
import { watchBrowserSignIn } from "./phone/api.ts";
import { GoogleLogo, Problem } from "./ui.tsx";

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
export const inviteIn = (hash: string) => new URLSearchParams(hash.slice(1)).get("invite");
/** Kept for the tab, because reloading, going back or a failed trip to Google would otherwise lose it, and with it the only way in. */
const INVITE = "openmarks.invite";
export const invited = inviteIn(location.hash) ?? sessionStorage.getItem(INVITE);
if (invited) sessionStorage.setItem(INVITE, invited);
/** Set when the invite this tab opened turned out to be used or ended, so that a refusal by Google sign-in can say so. */
const CLOSED = "openmarks.invite-closed";
if (invited) sessionStorage.removeItem(CLOSED);
function forgetInvite() {
  sessionStorage.removeItem(INVITE);
  if (inviteIn(location.hash)) history.replaceState(null, "", location.pathname);
}

/** What the person should be told after coming back from Google, until they have been. */
export const news = () => returned && { note: returned === "unconnected" ? undefined : OUTCOMES[returned] };
export const oldNews = () => { returned = null; };

/** Shows its contents to someone who is signed in, and a way to sign in to anyone else. */
export function Gate({ onSignedOut, children }: { onSignedOut?: () => void; children: (user: Me, signedOut: () => void) => ReactNode }) {
  const [user, setUser] = useState<Me | null | undefined>(undefined);
  const [invite, setInvite] = useState(invited);
  const [app, setApp] = useState(PHONE ? null : waitingApp);
  const load = () => api.me().then((me) => { forgetInvite(); sessionStorage.removeItem(CLOSED); setUser(me); }, () => { onSignedOut?.(); setUser(null); });
  useEffect(() => {
    setSignedOutHandler(() => setUser(null));
    void load();
  }, []);
  if (user === undefined) return null;
  if (user === null && invite) return <Join token={invite} onDone={load} onSignIn={() => setInvite(null)} />;
  if (user && app) return <SignInApp challenge={app} username={user.username} onOther={() => void api.logout().finally(() => setUser(null))} onClose={() => { forgetApp(); setApp(null); }} />;
  return user === null ? <SignIn onDone={load} forApp={!!app} /> : children(user, () => setUser(null));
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
        <h1><img src="/icon.svg" alt="" width={44} height={44} />{brand.name}</h1>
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
        <h1><img src="/icon.svg" alt="" width={44} height={44} />{brand.name}</h1>
        {forApp && <p>Sign in to {brand.name} here, and the app will be signed in too.</p>}
        {PHONE && !IPHONE && <label className="field"><span>Website address</span><input value={server} onChange={(e) => setServer(e.target.value)} inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder={brand.example} required /><small>If {brand.name} runs on your own computer, this is what <b>Start for phone and tablet</b> shows, such as 192.168.1.20:8080. You only sign in once.</small></label>}
        <label className="field"><span>Username</span><input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} required autoFocus={!PHONE} /></label>
        <label className="field"><span>Password</span><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></label>
        <Problem text={problem} />
        <button className="btn primary" disabled={busy}>{!busy ? "Sign in" : PHONE ? brand.copying : "Signing in…"}</button>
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
        <h1><img src="/icon.svg" alt="" width={44} height={44} />{brand.name}</h1>
        {state === "open" && (
          <>
            <p>You've been invited to {brand.invite}. Choose how you'll sign in.</p>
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
