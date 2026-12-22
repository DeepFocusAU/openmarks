import type { ItemKind } from "../../shared/types.ts";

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
