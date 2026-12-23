import * as iphone from "../iphone/host.ts";

/** The other side of this is Bridge.kt on Android, and iphone/host.ts on an iPhone. */
declare global {
  interface Window {
    OpenMarksNative?: { call(id: number, method: string, args: string): void; textScale?(): number; settingsBeforeUpdate?(): string | null };
    openmarksReply?: (id: number, error: string | null, value: unknown) => void;
    openmarksEvent?: (name: string, value: unknown) => void;
    /** Answers the phone's Back button: true if it closed something here. */
    openmarksBack?: () => boolean;
  }
}

const waiting = new Map<number, { ok: (v: never) => void; fail: (e: Error) => void }>();
let count = 0;
window.openmarksReply = (id, error, value) => {
  const w = waiting.get(id);
  waiting.delete(id);
  if (error !== null) w?.fail(new Error(error));
  else w?.ok(value as never);
};
const listeners = new Map<string, (value: never) => void>();
window.openmarksEvent = (name, value) => listeners.get(name)?.(value as never);
export const onNative = <T>(name: string, fn: (value: T) => void) => void listeners.set(name, fn as (v: never) => void);

export const native = <T = null>(method: string, args: object = {}) =>
  IPHONE ? iphone.call(method, args) as Promise<T> : new Promise<T>((ok, fail) => {
    const id = ++count;
    waiting.set(id, { ok, fail });
    window.OpenMarksNative!.call(id, method, JSON.stringify(args));
  });

/** Hands a file to the app in pieces, because the bridge only carries text. Returns the name it's kept under. */
export async function handOver(file: Blob, name: string): Promise<string> {
  if (IPHONE) {
    await iphone.keepFile(name, file);
    return name;
  }
  const step = 3 << 18;
  for (let at = 0; at === 0 || at < file.size; at += step) {
    const bytes = new Uint8Array(await file.slice(at, at + step).arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    await native("file.write", { name, first: at === 0, data: btoa(text) });
  }
  return name;
}

/** Put back before anything reads them. */
const before = window.OpenMarksNative?.settingsBeforeUpdate?.();
if (before) for (const [key, value] of Object.entries(JSON.parse(before) as Record<string, string>)) localStorage.setItem(key, value);

/** Follows the phone's text size. The page's sizes are in rem, so its boxes grow along with the words in them. */
const resize = () => { document.documentElement.style.fontSize = `${Math.min(1.5, Math.max(0.85, window.OpenMarksNative?.textScale?.() ?? 1)) * 100}%`; };
if (window.OpenMarksNative) resize();
onNative("textScale", resize);
