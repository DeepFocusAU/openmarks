import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ItemKind, PublicLink, PublicMark, Share, SharedItems, Sharing } from "../shared/types.ts";
import { newToken } from "./auth.ts";
import { HttpError, type Store } from "./db.ts";
import { documentHeaders } from "./documents.ts";
import type { Layers } from "./layers.ts";
import { sendIfChanged } from "./sync.ts";

/** Lets people show their marks and collections to others. Looking is all a share allows: every change still needs the owner. */
export function shareStore(store: Store) {
  const { db } = store;
  const COLUMN = { mark: "mark_id", collection: "collection_id" } as const;
  const people = (userId: number) =>
    db.prepare("SELECT id, username FROM users WHERE id != ? AND active = 1 ORDER BY username").all(userId) as Sharing["people"];
  return {
    shared: (userId: number): SharedItems => ({ marks: store.listSharedMarks(userId), collections: store.listSharedCollections(userId) }),
    sharing(userId: number): Sharing {
      const others = people(userId), known = new Set(others.map((p) => p.id)), shares = new Map<string, Share>();
      const rows = db.prepare("SELECT mark_id, collection_id, user_id FROM shares WHERE owner_id = ? ORDER BY id").all(userId) as
        { mark_id: number | null; collection_id: number | null; user_id: number | null }[];
      for (const r of rows) {
        if (r.user_id !== null && !known.has(r.user_id)) continue;
        const kind = r.mark_id !== null ? "mark" : "collection", id = (r.mark_id ?? r.collection_id)!, key = `${kind}${id}`;
        const share = shares.get(key) ?? { kind, id, everyone: false, users: [] };
        if (r.user_id === null) share.everyone = true;
        else share.users.push(r.user_id);
        shares.set(key, share);
      }
      return { people: others, shares: [...shares.values()],
        links: db.prepare("SELECT l.mark_id AS mark, l.token FROM public_links l JOIN marks m ON m.id = l.mark_id WHERE m.user_id = ? ORDER BY l.mark_id").all(userId) as PublicLink[] };
    },
    /** Replaces who can see one of the owner's own marks or collections. */
    set: db.transaction((userId: number, kind: ItemKind, id: number, everyone: boolean, users: number[]) => {
      if (kind === "mark") store.getMark(userId, id);
      else {
        const c = store.listCollections(userId).find((c) => c.id === id);
        if (!c) throw new HttpError(404, "That collection no longer exists.");
        if (c.isDefault) throw new HttpError(400, "Unsorted can't be shared. Share its marks, or put them in another collection.");
      }
      const known = new Set(people(userId).map((p) => p.id));
      if (users.some((u) => !known.has(u))) throw new HttpError(400, "One of those people can't use OpenMarks any more. Close this and try again.");
      db.prepare(`DELETE FROM shares WHERE ${COLUMN[kind]} = ?`).run(id);
      const add = db.prepare(`INSERT INTO shares (owner_id, ${COLUMN[kind]}, user_id, created_at) VALUES (?, ?, ?, ?)`);
      for (const who of everyone ? [null] : new Set(users)) add.run(userId, id, who, new Date().toISOString());
    }),
    /** Turning a link off and on again makes a new one, so the old address stays dead. */
    setPublic: db.transaction((userId: number, id: number, on: boolean): string | null => {
      store.getMark(userId, id);
      if (!on) db.prepare("DELETE FROM public_links WHERE mark_id = ?").run(id);
      else db.prepare("INSERT OR IGNORE INTO public_links VALUES (?, ?, ?)").run(id, newToken(), new Date().toISOString());
      return (db.prepare("SELECT token FROM public_links WHERE mark_id = ?").pluck().get(id) as string | undefined) ?? null;
    }),
    /** The mark a public link shows, with its owner's number. */
    open(token: string) {
      const found = db.prepare("SELECT m.id, m.user_id AS owner FROM public_links l JOIN marks m ON m.id = l.mark_id JOIN users u ON u.id = m.user_id WHERE l.token = ? AND u.active = 1")
        .get(token) as { id: number; owner: number } | undefined;
      if (!found) throw new HttpError(404, "This link has been turned off, or isn't complete.");
      return { owner: found.owner, mark: store.getMark(found.owner, found.id) };
    },
  };
}

/** The only marks, pictures and documents anyone can get without signing in. */
export const PUBLIC_ROUTES = ["/api/public/:token", "/api/public/:token/photos/:id", "/api/public/:token/documents/:id"] as const;

export function addShareRoutes(app: FastifyInstance, store: Store, layers: Layers, param: (req: FastifyRequest) => number) {
  const shares = shareStore(store);
  app.get("/api/shared", async (req, reply) => sendIfChanged(req, reply, shares.shared(req.user.id)));
  app.get("/api/shares", async (req) => shares.sharing(req.user.id));
  app.put("/api/shares/:kind/:id", async (req) => {
    const { kind } = req.params as { kind: string }, { everyone, users } = (req.body ?? {}) as { everyone?: unknown; users?: unknown };
    if (kind !== "mark" && kind !== "collection") throw new HttpError(404, "Not found.");
    if (typeof everyone !== "boolean" || !Array.isArray(users) || !users.every((u) => Number.isInteger(u))) throw new HttpError(400, "Say who to share it with.");
    shares.set(req.user.id, kind, param(req), everyone, users as number[]);
    return { ok: true };
  });

  app.put("/api/marks/:id/link", async (req) => {
    const { on } = (req.body ?? {}) as { on?: unknown };
    if (typeof on !== "boolean") throw new HttpError(400, "Say whether the link is on or off.");
    return { token: shares.setPublic(req.user.id, param(req), on) };
  });
  // Nothing here is kept by browsers or search engines, so turning a link off works at once.
  const PRIVATE = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" };
  const open = (req: FastifyRequest) => shares.open((req.params as { token: string }).token);
  const missing = (what: string) => new HttpError(404, `That ${what} no longer exists.`);
  const [view, photos, documents] = PUBLIC_ROUTES;
  app.get(view, async (req, reply): Promise<PublicMark> => {
    const { mark: m } = open(req);
    const [depth] = await layers.sample([[m.lng, m.lat]]);
    reply.headers(PRIVATE);
    return {
      name: m.name, type: m.type, lat: m.lat, lng: m.lng, description: m.description, confirmed: m.confirmed, photoIds: m.photoIds, documents: m.documents,
      depth: { elevation: depth!.elevation, source: layers.info.find((l) => l.id === depth!.source)?.name ?? null },
    };
  });
  app.get(photos, async (req, reply) => {
    const { owner, mark } = open(req), id = param(req);
    if (!mark.photoIds.includes(id)) throw missing("photo");
    const p = store.getPhoto(owner, id), thumb = (req.query as { size?: string }).size === "thumb";
    return reply.type(thumb ? "image/jpeg" : p.mime).headers(PRIVATE).send(thumb ? p.thumb : p.image);
  });
  app.get(documents, async (req, reply) => {
    const { owner, mark } = open(req), id = param(req);
    if (!mark.documents.some((d) => d.id === id)) throw missing("document");
    const d = store.getDocument(owner, id);
    return reply.headers({ ...documentHeaders(d), ...PRIVATE }).send(d.data);
  });
}
