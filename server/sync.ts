import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash } from "node:crypto";
import type { LayerStatus, MarkInput, SyncState } from "../shared/types.ts";
import { hashToken, newToken } from "./auth.ts";
import { HttpError, type Store } from "./db.ts";
import type { Layers, TileBox } from "./layers.ts";
import { checkDocument, DOCUMENT_BYTES } from "./documents.ts";
import { preparePhoto } from "./photos.ts";

/** Everything the phone app needs beyond the website's own routes: lasting sign-in, safe retries, and chart downloads. */

const PACK_BYTES = 4 << 20;

export function deviceStore(store: Store) {
  const { db } = store;
  return {
    add(userId: number, name: string): string {
      const token = newToken(), now = new Date().toISOString();
      db.prepare("INSERT INTO devices (user_id, token_hash, name, created_at, seen_at) VALUES (?, ?, ?, ?, ?)").run(userId, hashToken(token), name, now, now);
      return token;
    },
    /** Doesn't expire. It ends when the person removes the device, signs out on it or changes their password. */
    find(token: string) {
      const row = db.prepare("SELECT d.id AS device, d.seen_at AS seen, u.id, u.username, u.admin FROM devices d JOIN users u ON u.id = d.user_id WHERE d.token_hash = ? AND u.active = 1")
        .get(hashToken(token)) as { device: number; seen: string; id: number; username: string; admin: number } | undefined;
      if (row && Date.now() - Date.parse(row.seen) > 60_000) db.prepare("UPDATE devices SET seen_at = ? WHERE id = ?").run(new Date().toISOString(), row.device);
      return row;
    },
    list: (userId: number) => db.prepare("SELECT id, name, created_at AS createdAt, seen_at AS seenAt FROM devices WHERE user_id = ? ORDER BY seen_at DESC").all(userId),
    remove: (userId: number, id: number) => db.prepare("DELETE FROM devices WHERE id = ? AND user_id = ?").run(id, userId).changes > 0,
  };
}

interface Helpers {
  store: Store;
  layers: Layers;
  status: () => LayerStatus;
  devices: ReturnType<typeof deviceStore>;
  readMark: (body: unknown) => MarkInput;
  required: (v: unknown, max: number, label: string) => string;
  text: (v: unknown, max: number, label: string) => string;
  param: (req: FastifyRequest) => number;
}

/** Saves sending a phone what it already has. */
export function sendIfChanged(req: FastifyRequest, reply: FastifyReply, value: unknown) {
  const body = JSON.stringify(value), tag = `"${createHash("sha256").update(body).digest("base64url")}"`;
  reply.header("etag", tag).header("cache-control", "no-cache");
  if (req.headers["if-none-match"] === tag) return reply.code(304).send();
  return reply.type("application/json").send(body);
}

export function addSyncRoutes(app: FastifyInstance, h: Helpers) {
  const { store, layers, devices } = h;
  const { db } = store;

  app.get("/api/devices", async (req) => devices.list(req.user.id));
  app.delete("/api/devices/:id", async (req) => {
    if (!devices.remove(req.user.id, h.param(req))) throw new HttpError(404, "That device was already removed.");
    return { ok: true };
  });
  app.delete("/api/sync/device", async (req) => {
    if (req.device !== undefined) devices.remove(req.user.id, req.device);
    return { ok: true };
  });

  app.get("/api/sync", async (req, reply) => {
    const state: SyncState = {
      library: (db.prepare("SELECT value FROM facts WHERE name = 'library'").get() as { value: string }).value,
      marks: store.listMarks(req.user.id), collections: store.listCollections(req.user.id), layers: h.status().layers,
    };
    return sendIfChanged(req, reply, state);
  });

  /**
   * Makes something once per key. A phone that lost the reply asks again with the same key and gets the
   * one it already made. `make` can't wait on anything, so both happen together or not at all.
   */
  const once = (req: FastifyRequest, key: unknown, make: () => number): number => {
    const k = h.required(key, 100, "Key"), user = req.user.id;
    return db.transaction(() => {
      const old = made(user, k);
      if (old !== undefined) return old;
      const id = make();
      db.prepare("INSERT INTO sync_keys VALUES (?, ?, ?)").run(user, k, id);
      return id;
    })();
  };
  const made = (user: number, key: string) => (db.prepare("SELECT id FROM sync_keys WHERE user_id = ? AND key = ?").get(user, key) as { id: number } | undefined)?.id;

  app.post("/api/sync/collections", async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const name = h.required(b.name, 100, "Name"), description = h.text(b.description, 2000, "Description");
    // One with that name may have been made on the website in the meantime. They become the same collection.
    return { id: once(req, b.key, () => store.listCollections(req.user.id).find((c) => c.name.toLowerCase() === name.toLowerCase())?.id ?? store.createCollection(req.user.id, name, description)) };
  });
  app.post("/api/sync/marks", async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const mark = h.readMark(b);
    // Made offline, so the time is the phone's. A phone with a fast clock can't date a mark in the future.
    const at = typeof b.createdAt === "string" ? Date.parse(b.createdAt) : NaN;
    const createdAt = new Date(Number.isNaN(at) ? Date.now() : Math.min(at, Date.now())).toISOString();
    return store.getMark(req.user.id, once(req, b.key, () => store.createMark(req.user.id, mark, { createdAt })));
  });
  const unchanged = (req: FastifyRequest, since: unknown) => {
    const mark = store.getMark(req.user.id, h.param(req));
    if (since !== mark.updatedAt) throw new HttpError(409, "That mark has changed on the website.");
    return mark;
  };
  app.put("/api/sync/marks/:id", async (req) => {
    const mark = h.readMark(req.body);
    return db.transaction(() => {
      const { id } = unchanged(req, (req.body as { unchangedSince?: unknown }).unchangedSince);
      store.updateMark(req.user.id, id, mark);
      return store.getMark(req.user.id, id);
    })();
  });
  app.delete("/api/sync/marks/:id", async (req) => {
    store.deleteMark(req.user.id, unchanged(req, (req.query as { unchangedSince?: string }).unchangedSince).id);
    return { ok: true };
  });
  app.post("/api/sync/marks/:id/photos", { bodyLimit: 40 << 20 }, async (req) => {
    const user = req.user.id, key = h.required((req.query as { key?: string }).key, 100, "Key");
    const mark = store.getMark(user, h.param(req));
    const old = made(user, key);
    if (old !== undefined) return { id: old };
    if (!Buffer.isBuffer(req.body)) throw new HttpError(400, "No photo was sent.");
    if (mark.photoIds.length >= 50) throw new HttpError(400, "A mark can have up to 50 photos.");
    const photo = await preparePhoto(req.body);
    return { id: once(req, key, () => store.addPhoto(store.getMark(user, mark.id).id, photo)) };
  });

  app.post("/api/sync/marks/:id/documents", { bodyLimit: DOCUMENT_BYTES }, async (req) => {
    const user = req.user.id, { key, name } = req.query as { key?: string; name?: string };
    const mark = store.getMark(user, h.param(req)), k = h.required(key, 100, "Key");
    // Checked first, but only counted against the limit if it isn't one that's already here.
    const id = once(req, k, () => store.addDocument(mark.id, checkDocument(name, req.body, mark.documents.length)).id);
    const found = store.getMark(user, mark.id).documents.find((d) => d.id === id);
    if (!found) throw new HttpError(404, "That document was deleted.");
    return found;
  });

  const box = (req: FastifyRequest): TileBox => {
    const q = req.query as { bounds?: string; maxzoom?: string };
    const bounds = (q.bounds ?? "").split(",").map(Number);
    const [w, s, e, n] = bounds as [number, number, number, number];
    if (bounds.length !== 4 || !bounds.every(Number.isFinite) || w < -180 || e > 180 || s < -90 || n > 90 || w >= e || s >= n) throw new HttpError(400, "That area isn't valid.");
    return { bounds: [w, s, e, n], maxzoom: q.maxzoom === undefined ? 24 : Number(q.maxzoom) };
  };
  app.get("/api/sync/size", async (req) => layers.size(box(req)));
  /** Many tiles in one reply: a length, that much JSON listing them as [zoom, column, row, bytes], then the tiles themselves. */
  app.get("/api/sync/pack/:id", async (req, reply) => {
    const { after } = req.query as { after?: string };
    const from = after ? after.split("/").map(Number) : null;
    if (from && (from.length !== 3 || !from.every(Number.isSafeInteger))) throw new HttpError(400, "That place to resume from isn't valid.");
    const pack = layers.pack((req.params as { id: string }).id, box(req), from as [number, number, number] | null, PACK_BYTES);
    if (!pack) throw new HttpError(404, "That layer no longer exists.");
    const head = Buffer.from(JSON.stringify({ more: pack.more, tiles: pack.tiles.map((t) => [t.z, t.x, t.y, t.data.length]) }));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(head.length);
    return reply.type("application/octet-stream").send(Buffer.concat([length, head, ...pack.tiles.map((t) => t.data)]));
  });
  /** One tile as stored, before surveys are combined. The phone combines them itself, so that it can offline. */
  app.get("/api/sync/tile/:id/:z/:x/:y", async (req, reply) => {
    const p = req.params as Record<"id" | "z" | "x" | "y", string>;
    const tile = layers.raw(p.id, Number(p.z), Number(p.x), Number(p.y));
    return tile ? reply.type("image/webp").send(tile) : reply.code(204).send();
  });
}
