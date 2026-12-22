import type { Collection, DepthSample, DepthSource, ExportFormat, ImportResult, Mark, MarkInput, MarkType } from "../../shared/types.ts";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
let onSignedOut = () => {};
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

export const api = {
  me: () => json<{ username: string }>("GET", "/api/me"),
  login: (username: string, password: string) => json<{ username: string }>("POST", "/api/login", { username, password }),
  logout: () => json("POST", "/api/logout", {}),
  changePassword: (current: string, next: string) => json("POST", "/api/password", { current, next }),
  marks: () => json<Mark[]>("GET", "/api/marks"),
  saveMark: (m: MarkInput, id?: number) => json<Mark>(id ? "PUT" : "POST", id ? `/api/marks/${id}` : "/api/marks", m),
  deleteMark: (id: number) => json("DELETE", `/api/marks/${id}`),
  bulk: (change: BulkChange) => json("POST", "/api/marks/bulk", change),
  collections: () => json<Collection[]>("GET", "/api/collections"),
  saveCollection: (name: string, description: string, id?: number) =>
    json<{ id?: number }>(id ? "PUT" : "POST", id ? `/api/collections/${id}` : "/api/collections", { name, description }),
  deleteCollection: (id: number) => json("DELETE", `/api/collections/${id}`),
  addPhoto: (markId: number, file: Blob) => json<{ id: number }>("POST", `/api/marks/${markId}/photos`, file),
  deletePhoto: (id: number) => json("DELETE", `/api/photos/${id}`),
  import: (file: Blob, o: ImportOptions) => {
    const q = new URLSearchParams({ type: o.type, origin: o.origin, confirmed: o.confirmed ? "1" : "0" });
    if (o.collection) q.set("collection", String(o.collection));
    if (o.newCollection) q.set("newCollection", o.newCollection);
    return json<ImportResult>("POST", `/api/import?${q}`, file);
  },
  depthSources: () => json<{ sources: DepthSource[]; maxzoom: number }>("GET", "/api/depth/sources"),
  depth: (points: [number, number][], signal?: AbortSignal) => json<DepthSample[]>("POST", "/api/depth", { points }, signal),
  async export(format: ExportFormat, title: string, markIds: number[]) {
    const blob = await (await send("POST", "/api/export", { format, title, markIds })).blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${title.replace(/[\\/:*?"<>|]+/g, " ").trim() || "OpenMarks"}.${format}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  },
};
