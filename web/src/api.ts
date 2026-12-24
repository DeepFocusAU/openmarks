import type { Collection, CollectionInput, DepthSample, DepthUnit, Device, ExportFormat, ImportResult, ItemKind, LayerStatus, Mark, MarkDocument, MarkInput, MarkType, Me, PendingInvite, Person, Place, SharedItems, Sharing } from "../../shared/types.ts";

import { phoneApi } from "./phone/api.ts";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
let onSignedOut = () => {};
export const signedOut = () => onSignedOut();
export const setSignedOutHandler = (fn: () => void) => void (onSignedOut = fn);

async function send(method: string, url: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
  const raw = body instanceof Blob;
  let res: Response;
  try {
    res = await fetch(url, {
      method, signal,
      headers: { "x-openmarks": "1", ...(body !== undefined && { "content-type": raw ? "application/octet-stream" : "application/json" }) },
      body: raw ? body : body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(0, "Can't reach the server. Check your connection and try again.");
  }
  if (res.ok) return res;
  const message = await res.json().then((j: { error?: string }) => j.error, () => undefined);
  if (res.status === 401 && url !== "/api/login") onSignedOut();
  throw new ApiError(res.status, message ?? "Something went wrong. Try again.");
}
const json = async <T>(method: string, url: string, body?: unknown, signal?: AbortSignal) => (await send(method, url, body, signal)).json() as Promise<T>;

export interface BulkChange {
  ids: number[];
  addCollection?: number;
  removeCollection?: number;
  /** Takes the marks out of every other collection. */
  moveTo?: number;
  type?: MarkType;
  confirmed?: boolean;
  delete?: boolean;
}
export interface ImportOptions {
  collection?: number;
  newCollection?: string;
  type: MarkType;
  origin: string;
  confirmed: boolean;
}

export interface LayerOptions {
  name: string;
  attribution: string;
  epsg: number | null;
  positiveDepths: boolean;
  unit: DepthUnit;
}

export const importQuery = (o: ImportOptions) => {
  const q = new URLSearchParams({ type: o.type, origin: o.origin, confirmed: o.confirmed ? "1" : "0" });
  if (o.collection) q.set("collection", String(o.collection));
  if (o.newCollection) q.set("newCollection", o.newCollection);
  return q;
};
export const fileName = (title: string, format: ExportFormat) => `${title.replace(/[\\/:*?"<>|]+/g, " ").trim() || "OpenMarks"}.${format}`;

/** The Android app this website offers, if someone has put one there: see "Offer the Android app" in the README. */
export async function androidApp(): Promise<{ version: string; file: string; size: number } | null> {
  const r = await fetch("/android/latest.json");
  return r.ok ? r.json() : null;
}

export type Api = typeof webApi;
const webApi = {
  /** Calls back when the marks or layers change by themselves, which only happens on a phone. */
  watch: (_changed: () => void): (() => void) => () => {},
  me: () => json<Me>("GET", "/api/me"),
  /** The address is only asked for on a phone. */
  login: (username: string, password: string, _server?: string) => json<{ username: string }>("POST", "/api/login", { username, password }),
  places: (q: string, near: [number, number] | null, signal: AbortSignal) =>
    json<Place[]>("GET", `/api/places?${new URLSearchParams({ q, ...(near && { lng: String(near[0]), lat: String(near[1]) }) })}`, undefined, signal),
  /** A code that signs the Android app in as this person. */
  deviceCode: (challenge: string) => json<{ code: string }>("POST", "/api/device-code", { challenge }),
  loginOptions: () => json<{ google: boolean }>("GET", "/api/login-options"),
  /** Leaves the page for Google. */
  googleSignIn: async (invite?: string, _server?: string) => location.assign((await json<{ url: string }>("POST", "/api/google/start", { invite })).url),
  checkInvite: (token: string) => json("POST", "/api/invite", { token }),
  join: (token: string, username: string, password: string) => json<{ username: string }>("POST", "/api/join", { token, username, password }),
  people: () => json<{ people: Person[]; invites: PendingInvite[] }>("GET", "/api/people"),
  setActive: (id: number, active: boolean) => json("PUT", `/api/people/${id}`, { active }),
  invite: (note: string) => json<{ token: string; expiresAt: number }>("POST", "/api/invites", { note }),
  cancelInvite: (id: number) => json("DELETE", `/api/invites/${id}`),
  googleConnect: async (current: string) => location.assign((await json<{ url: string }>("POST", "/api/google/connect", { current })).url),
  google: () => json<{ available: boolean; email: string | null; password: boolean }>("GET", "/api/google"),
  devices: () => json<Device[]>("GET", "/api/devices"),
  removeDevice: (id: number) => json("DELETE", `/api/devices/${id}`),
  googleDisconnect: () => json("DELETE", "/api/google"),
  logout: () => json("POST", "/api/logout", {}),
  changePassword: (current: string, next: string) => json("POST", "/api/password", { current, next }),
  marks: () => json<Mark[]>("GET", "/api/marks"),
  saveMark: (m: MarkInput, id?: number) => json<Mark>(id ? "PUT" : "POST", id ? `/api/marks/${id}` : "/api/marks", m),
  deleteMark: (id: number) => json("DELETE", `/api/marks/${id}`),
  bulk: (change: BulkChange) => json("POST", "/api/marks/bulk", change),
  /** Makes a second mark like each one, with its photos and documents. Without a collection, each joins the ones the first is in. */
  copyMarks: (ids: number[], collection?: number) => json<{ ids: number[] }>("POST", "/api/marks/copy", { ids, collection }),
  collections: () => json<Collection[]>("GET", "/api/collections"),
  saveCollection: (c: CollectionInput, id?: number) => json<{ id?: number }>(id ? "PUT" : "POST", id ? `/api/collections/${id}` : "/api/collections", c),
  deleteCollection: (id: number) => json("DELETE", `/api/collections/${id}`),
  shared: () => json<SharedItems>("GET", "/api/shared"),
  shares: () => json<Sharing>("GET", "/api/shares"),
  setShare: (kind: ItemKind, id: number, who: { everyone: boolean; users: number[] }) => json("PUT", `/api/shares/${kind}/${id}`, who),
  /** The full web address of something in OpenMarks. Null if it's only on this phone so far. */
  link: (hash: string): string | null => `${location.origin}/${hash}`,
  /** Makes or turns off the link that shows a mark to anyone, without a login. */
  setPublic: (mark: number, on: boolean) => json<{ token: string | null }>("PUT", `/api/marks/${mark}/link`, { on }),
  addPhoto: (markId: number, file: Blob) => json<{ id: number }>("POST", `/api/marks/${markId}/photos`, file),
  addDocument: (markId: number, file: File) => json<MarkDocument>("POST", `/api/marks/${markId}/documents?name=${encodeURIComponent(file.name)}`, file),
  deleteDocument: (id: number) => json("DELETE", `/api/documents/${id}`),
  /** Shows a PDF, picture or text file in a new tab, and saves anything else. */
  openDocument: async (d: MarkDocument) => void window.open(`/api/documents/${d.id}`, "_blank", "noopener"),
  deletePhoto: (id: number) => json("DELETE", `/api/photos/${id}`),
  import: (file: Blob, o: ImportOptions) => json<ImportResult>("POST", `/api/import?${importQuery(o)}`, file),
  layers: () => json<LayerStatus>("GET", "/api/layers"),
  removeLayer: (id: string) => json<LayerStatus>("DELETE", `/api/layers/${id}`),
  /** Uses XMLHttpRequest because fetch can't report how much of a large upload has been sent. */
  addLayer: (file: Blob, o: LayerOptions, onProgress: (fraction: number) => void) =>
    new Promise<LayerStatus>((ok, fail) => {
      const q = new URLSearchParams({ name: o.name, attribution: o.attribution, positive: o.positiveDepths ? "1" : "0", unit: o.unit });
      if (o.epsg) q.set("epsg", String(o.epsg));
      const x = new XMLHttpRequest();
      x.open("POST", `/api/layers?${q}`);
      x.setRequestHeader("x-openmarks", "1");
      x.setRequestHeader("content-type", "application/x-chart-layer");
      x.responseType = "json";
      x.upload.onprogress = (e) => onProgress(e.loaded / e.total);
      x.onload = () => {
        if (x.status === 200) return ok(x.response as LayerStatus);
        if (x.status === 401) onSignedOut();
        fail(new ApiError(x.status, (x.response as { error?: string } | null)?.error ?? "Something went wrong. Try again."));
      };
      x.onerror = () => fail(new ApiError(0, "The upload was cut off. Check that the server is running and has enough disk space."));
      x.send(file);
    }),
  depth: (points: [number, number][], signal?: AbortSignal) => json<DepthSample[]>("POST", "/api/depth", { points }, signal),
  async export(format: ExportFormat, title: string, markIds: number[], withoutLinks = false) {
    const blob = await (await send("POST", "/api/export", { format, title, markIds, withoutLinks })).blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = fileName(title, format);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  },
};

export const api: Api = PHONE ? phoneApi : webApi;
