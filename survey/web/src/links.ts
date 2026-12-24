/** The target, survey or category that a web address opens, such as /#target=12. */
export type LinkKind = "target" | "survey" | "category";
export interface Link { kind: LinkKind; id: number }

// Chat apps can add to the end of a link, so anything after the number is ignored.
export const hashOf = (l: Link) => `#${l.kind}=${l.id}`;
export function linkOf(hash: string): Link | null {
  const m = /^#(target|survey|category)=(\d{1,15})(?!\d)/.exec(hash);
  return m && { kind: m[1] as LinkKind, id: Number(m[2]) };
}

/** Kept for the tab, because signing in with Google leaves the page and comes back without the address. */
const KEY = "opensurvey.link";
const first = typeof location === "undefined" ? null : linkOf(location.hash);
if (first) sessionStorage.setItem(KEY, hashOf(first));
/** What the page was opened to show. It's only given once. */
export function takeLink(): Link | null {
  const hash = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
  return hash === null ? null : linkOf(hash);
}
