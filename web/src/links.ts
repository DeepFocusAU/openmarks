import type { ItemKind } from "../../shared/types.ts";
import { brand } from "./brand.ts";

/** The mark or collection that a web address opens, such as /#mark=12. */
export interface Target { kind: ItemKind; id: number }

// Chat apps can add to the end of a link, such as a full stop or their own tracking, so anything after the part that counts is ignored.
export const hashOf = (t: Target) => `#${t.kind}=${t.id}`;
export function targetOf(hash: string): Target | null {
  const m = /^#(mark|collection)=(\d{1,15})(?!\d)/.exec(hash);
  return m && { kind: m[1] as ItemKind, id: Number(m[2]) };
}

/** A public link, such as /#view=…, shows one mark to anyone. The token after the # is never sent to search engines or written in a web host's list of pages. */
export const publicHash = (token: string) => `#view=${token}`;
export const publicToken = (hash: string) => /^#view=([\w-]{43})/.exec(hash)?.[1] ?? null;

/** Set when the Android app opened this page to be signed in: the hash of the secret it's keeping. Kept for the tab, as Google loses it too. */
const APP_KEY = "openmarks.app";
export const appChallenge = (hash: string) => /^#app=([\w-]{43})(?![\w-])/.exec(hash)?.[1] ?? null;
const asked = appChallenge(location.hash);
if (asked) sessionStorage.setItem(APP_KEY, asked);
export const waitingApp = () => sessionStorage.getItem(APP_KEY);
export function forgetApp() {
  sessionStorage.removeItem(APP_KEY);
  if (appChallenge(location.hash)) history.replaceState(null, "", location.pathname);
}
/** Names the app itself, so that Android can't hand the code to another one. */
export const appLink = (code: string) => `intent://signed-in?code=${code}#Intent;scheme=${brand.scheme};package=${brand.package};end`;

/** Kept for the tab, because signing in with Google leaves the page and comes back without the address. */
const KEY = "openmarks.target";
const first = targetOf(location.hash);
if (first) sessionStorage.setItem(KEY, hashOf(first));
/** What the page was opened to show. It's only given once. */
export function takeTarget(): Target | null {
  const hash = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
  return hash === null ? null : targetOf(hash);
}
