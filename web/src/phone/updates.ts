import { load, store } from "../settings.ts";
import { native, onNative } from "./native.ts";

interface Next { version: string; size: number }
type State = "idle" | "checking" | "newest" | "asking" | "downloading" | "installing";

const KEY = "openmarks.update", AGAIN = 6 * 3600_000;
let next: Next | null = null, current = "", state: State = "idle", progress = 0, problem: string | null = null, checkedAt = 0;
let skipped = load(KEY, { version: "" }).version;
const watchers = new Set<() => void>();
const now = (s: State, trouble: string | null = null) => {
  state = s;
  problem = trouble;
  for (const w of watchers) w();
};

/** Newer versions of the app, which come from the website: see Updates.kt. */
export const updates = {
  get next() { return next; },
  get current() { return current; },
  get state() { return state; },
  get progress() { return progress; },
  get problem() { return problem; },
  get putOff() { return next?.version === skipped; },
  watch(fn: () => void) {
    watchers.add(fn);
    return () => void watchers.delete(fn);
  },
  /** Looks by itself now and then, and says nothing if it can't. */
  async check(asked = false) {
    if (state !== "idle" && state !== "newest") return;
    if (!asked && Date.now() - checkedAt < AGAIN) return;
    if (asked) now("checking");
    const r = await native<{ current: string; next: Next | null; problem: string | null }>("update.check");
    current = r.current;
    if (r.problem) return now("idle", asked ? r.problem : null);
    checkedAt = Date.now();
    next = r.next;
    now(asked && !next ? "newest" : "idle");
  },
  later() {
    store(KEY, { version: skipped = next!.version });
    now(state);
  },
  async install() {
    if (state === "downloading" || state === "installing") return;
    progress = 0;
    now("downloading");
    try {
      if (!(await native<boolean>("update.install", { page: JSON.stringify(localStorage) }))) now("asking");
    } catch (e) {
      now("idle", (e as Error).message);
    }
  },
  allow: () => void native("update.allow").catch((e: Error) => now("idle", e.message)),
  stopAsking: () => now("idle"),
};

onNative("update", (u: { progress?: number; installing?: boolean; problem?: string | null }) => {
  if (u.progress !== undefined) progress = u.progress;
  now(u.installing === undefined ? "downloading" : u.installing ? "installing" : "idle", u.problem ?? null);
});
/** For while someone is signed in, because the address comes from that. Returns a way to stop. */
export function watchForUpdates() {
  const look = () => void updates.check();
  const seen = () => {
    if (document.hidden) return;
    // Back from Android's settings, perhaps with the switch on.
    if (state === "asking") void updates.install();
    // Android's question may have been left unanswered, so the button comes back.
    else if (state === "installing") setTimeout(() => { if (state === "installing") now("idle"); }, 5000);
    else look();
  };
  checkedAt = 0;
  look();
  addEventListener("online", look);
  document.addEventListener("visibilitychange", seen);
  return () => { removeEventListener("online", look); document.removeEventListener("visibilitychange", seen); };
}
