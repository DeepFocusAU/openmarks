import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyRequest } from "fastify";
import { existsSync } from "node:fs";
import { EXPORT_FORMATS, MARK_TYPES, type ExportFormat, type ImportResult, type Mark, type MarkInput } from "../shared/types.ts";
import { distance } from "../shared/geo.ts";
import { hashPassword, hashToken, LoginThrottle, newToken, passwordProblem, verifyPassword } from "./auth.ts";
import { HttpError, type Photo, type Store } from "./db.ts";
import { MAX_ZOOM, type Depth } from "./depth.ts";
import { parseImport, toGpx, toKml, toKmz, type ExportExtras } from "./exchange.ts";
import { preparePhoto } from "./photos.ts";

const SESSION_DAYS = 30;
const COOKIE = "openmarks_session";

declare module "fastify" {
  interface FastifyRequest {
    user: { id: number; username: string };
  }
}

const text = (v: unknown, max: number, label: string): string => {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") throw new HttpError(400, `${label} must be text.`);
  if (v.length > max) throw new HttpError(400, `${label} is too long. The limit is ${max} characters.`);
  return v.trim();
};
const required = (v: unknown, max: number, label: string) => {
  const s = text(v, max, label);
  if (!s) throw new HttpError(400, `${label} is required.`);
  return s;
};
const idList = (v: unknown): number[] => {
  if (!Array.isArray(v) || !v.every((n) => Number.isSafeInteger(n))) throw new HttpError(400, "That list isn't valid.");
  return v as number[];
};
function readMark(body: unknown): MarkInput {
  const b = (body ?? {}) as Record<string, unknown>;
  const { lat, lng, type } = b;
  if (typeof lat !== "number" || !(Math.abs(lat) <= 90)) throw new HttpError(400, "Latitude must be between 90° S and 90° N.");
  if (typeof lng !== "number" || !(Math.abs(lng) <= 180)) throw new HttpError(400, "Longitude must be between 180° W and 180° E.");
  if (!(MARK_TYPES as readonly unknown[]).includes(type)) throw new HttpError(400, "Choose a type for the mark.");
  return {
    name: required(b.name, 200, "Name"), type: type as MarkInput["type"], lat, lng,
    description: text(b.description, 10000, "Description"), origin: text(b.origin, 500, "Origin"),
    confirmed: b.confirmed === true, collectionIds: idList(b.collectionIds ?? []),
  };
}
const param = (req: FastifyRequest) => {
  const id = Number((req.params as { id: string }).id);
  if (!Number.isSafeInteger(id)) throw new HttpError(404, "Not found.");
  return id;
};

export function buildApp(opts: { store: Store; depth: Depth; webDir: string; secureCookies: boolean; trustProxy?: boolean }) {
  const { store, depth } = opts;
  const app = Fastify({ bodyLimit: 1 << 20, trustProxy: opts.trustProxy ?? false });
  const throttle = new LoginThrottle();
  // Checked when a username doesn't exist, so that both failures take the same time.
  const decoy = hashPassword(newToken());
  const cookieOpts = { path: "/", httpOnly: true, sameSite: "strict", secure: opts.secureCookies, maxAge: SESSION_DAYS * 86400 } as const;

  app.register(cookie);
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer" }, (_req, body, done) => done(null, body));

  app.addHook("onSend", async (_req, reply) => {
    reply.headers({
      "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "strict-origin-when-cross-origin",
      "content-security-policy":
        "default-src 'self'; img-src 'self' data: blob: https://tiles.openfreemap.org; connect-src 'self' blob: https://tiles.openfreemap.org; " +
        "worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    });
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    const code = err.statusCode ?? 500;
    if (code >= 500) {
      console.error(`${req.method} ${req.url.split("?")[0]}`, err);
      return reply.code(500).send({ error: "Something went wrong on the server. Try again." });
    }
    return reply.code(code).send({ error: code === 413 ? "That file is too large." : err.message });
  });

  app.addHook("onRequest", async (req) => {
    // The matched route, not the raw address, which could be percent-encoded to slip past this check.
    const path = req.routeOptions.url ?? "";
    if (!path.startsWith("/api/") && !path.startsWith("/tiles/")) return;
    // A cross-site form can't add a header, which with the strict cookie rules out forged requests.
    if (req.method !== "GET" && req.headers["x-openmarks"] !== "1") throw new HttpError(403, "That request was blocked.");
    if (path === "/api/login" || path === "/api/health") return;
    const token = req.cookies[COOKIE];
    const user = token && store.sessionUser(hashToken(token));
    if (!user) throw new HttpError(401, "Sign in to continue.");
    req.user = user;
  });

  app.get("/api/health", async () => ({ ok: true }));
  app.post("/api/login", async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const username = text(b.username, 100, "Username");
    const password = typeof b.password === "string" ? b.password.slice(0, 200) : "";
    const keys = [`ip:${req.ip}`, `user:${username.toLowerCase()}`];
    const wait = throttle.waitSeconds(keys);
    if (wait) throw new HttpError(429, `Too many failed sign-ins. Try again in ${wait < 60 ? `${wait} seconds` : `${Math.ceil(wait / 60)} minutes`}.`);
    const user = store.findUser(username);
    const ok = await verifyPassword(password, user?.passwordHash ?? (await decoy));
    if (!user || !ok) {
      throttle.fail(keys);
      throw new HttpError(401, "That username and password don't match.");
    }
    throttle.clear(keys);
    const token = newToken();
    store.addSession(hashToken(token), user.id, Date.now() + SESSION_DAYS * 86400_000);
    reply.setCookie(COOKIE, token, cookieOpts);
    return { username: user.username };
  });
  app.post("/api/logout", async (req, reply) => {
    store.dropSession(hashToken(req.cookies[COOKIE]!));
    reply.clearCookie(COOKIE, { ...cookieOpts, maxAge: undefined });
    return { ok: true };
  });
  app.get("/api/me", async (req) => ({ username: req.user.username }));
  app.post("/api/password", async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const user = store.findUser(req.user.username)!;
    const keys = [`password:${user.id}`];
    if (throttle.waitSeconds(keys)) throw new HttpError(429, "Too many attempts. Wait a few minutes and try again.");
    if (typeof b.current !== "string" || !(await verifyPassword(b.current.slice(0, 200), user.passwordHash))) {
      throttle.fail(keys);
      throw new HttpError(400, "Your current password isn't right.");
    }
    const problem = passwordProblem(b.next);
    if (problem) throw new HttpError(400, problem);
    store.setPassword(user.id, await hashPassword(b.next as string), hashToken(req.cookies[COOKIE]!));
    return { ok: true };
  });

  app.get("/api/collections", async (req) => store.listCollections(req.user.id));
  app.post("/api/collections", async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    return { id: store.createCollection(req.user.id, required(b.name, 100, "Name"), text(b.description, 2000, "Description")) };
  });
  app.put("/api/collections/:id", async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    store.updateCollection(req.user.id, param(req), required(b.name, 100, "Name"), text(b.description, 2000, "Description"));
    return { ok: true };
  });
  app.delete("/api/collections/:id", async (req) => {
    store.deleteCollection(req.user.id, param(req));
    return { ok: true };
  });

  app.get("/api/marks", async (req) => store.listMarks(req.user.id));
  app.post("/api/marks", async (req) => store.getMark(req.user.id, store.createMark(req.user.id, readMark(req.body))));
  app.put("/api/marks/:id", async (req) => {
    store.updateMark(req.user.id, param(req), readMark(req.body));
    return store.getMark(req.user.id, param(req));
  });
  app.delete("/api/marks/:id", async (req) => {
    store.deleteMark(req.user.id, param(req));
    return { ok: true };
  });

  /** Changes many marks at once. Anything left out of the request stays as it is. */
  app.post("/api/marks/bulk", async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const user = req.user.id;
    const add = b.addCollection, remove = b.removeCollection;
    store.db.transaction(() => {
      for (const id of new Set(idList(b.ids))) {
        if (b.delete === true) {
          store.deleteMark(user, id);
          continue;
        }
        const m = store.getMark(user, id);
        const unsorted = store.listCollections(user).find((c) => c.isDefault)!.id;
        let cols = m.collectionIds.filter((c) => c !== remove);
        // Filing a mark somewhere takes it out of Unsorted.
        if (typeof add === "number") cols = [...cols.filter((c) => c !== unsorted || add === unsorted), add];
        store.updateMark(user, id, readMark({ ...m, collectionIds: cols, type: b.type ?? m.type, confirmed: b.confirmed ?? m.confirmed }));
      }
    })();
    return { ok: true };
  });

  app.post("/api/marks/:id/photos", { bodyLimit: 40 << 20 }, async (req) => {
    const mark = store.getMark(req.user.id, param(req));
    if (!Buffer.isBuffer(req.body)) throw new HttpError(400, "No photo was sent.");
    if (mark.photoIds.length >= 50) throw new HttpError(400, "A mark can have up to 50 photos.");
    const photo = await preparePhoto(req.body);
    return { id: store.addPhoto(store.getMark(req.user.id, mark.id).id, photo) };
  });
  app.get("/api/photos/:id", async (req, reply) => {
    const p = store.getPhoto(req.user.id, param(req));
    const thumb = (req.query as { size?: string }).size === "thumb";
    return reply.type(thumb ? "image/jpeg" : p.mime).header("cache-control", "private, max-age=31536000, immutable").send(thumb ? p.thumb : p.image);
  });
  app.delete("/api/photos/:id", async (req) => {
    store.deletePhoto(req.user.id, param(req));
    return { ok: true };
  });

  app.post("/api/export", async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const format = b.format as ExportFormat;
    if (!EXPORT_FORMATS.includes(format)) throw new HttpError(400, "Choose GPX, KML or KMZ.");
    const wanted = new Set(idList(b.markIds));
    const marks = store.listMarks(req.user.id).filter((m) => wanted.has(m.id));
    if (!marks.length) throw new HttpError(400, "There are no marks to export.");
    const title = text(b.title, 200, "Title") || "OpenMarks";
    const names = new Map(store.listCollections(req.user.id).map((c) => [c.id, c]));
    const extras: ExportExtras = {
      collections: (m: Mark) => m.collectionIds.flatMap((id) => { const c = names.get(id); return c && !c.isDefault ? [c.name] : []; }),
      photo: (id) => store.getPhoto(req.user.id, id),
    };
    const type = { gpx: "application/gpx+xml", kml: "application/vnd.google-earth.kml+xml", kmz: "application/vnd.google-earth.kmz" }[format];
    const file = format === "gpx" ? toGpx(title, marks) : format === "kml" ? toKml(title, marks, extras) : Buffer.from(toKmz(title, marks, extras));
    return reply.type(type).send(file);
  });

  app.post("/api/import", { bodyLimit: 250 << 20 }, async (req): Promise<ImportResult> => {
    if (!Buffer.isBuffer(req.body)) throw new HttpError(400, "No file was sent.");
    const user = req.user.id;
    const q = req.query as Record<string, string | undefined>;
    const target = Number(q.collection) || null;
    const newCollection = text(q.newCollection, 100, "Collection name");
    const defaultType = (MARK_TYPES as readonly string[]).includes(q.type ?? "") ? (q.type as MarkInput["type"]) : "other";
    const defaultOrigin = text(q.origin, 500, "Origin");
    const { marks, ignored } = parseImport(req.body);
    if (!marks.length) throw new HttpError(400, "That file has no waypoints or placemarks in it.");
    if (target && !store.listCollections(user).some((c) => c.id === target)) throw new HttpError(400, "That collection no longer exists.");

    // Photos are prepared before the transaction, because it can't wait on anything.
    const seen = new Map<string, [number, number][]>();
    const isNew = (m: { name: string; lat: number; lng: number }) => {
      const key = m.name.toLowerCase(), at: [number, number] = [m.lng, m.lat], known = seen.get(key) ?? [];
      if (known.some((p) => distance(p, at) < 1)) return false;
      seen.set(key, [...known, at]);
      return true;
    };
    store.listMarks(user).forEach(isNew);
    const fresh = marks.filter(isNew);
    const prepared: { m: (typeof marks)[number]; photos: Photo[] }[] = [];
    for (const m of fresh) {
      const photos: (Photo | null)[] = [];
      for (const p of m.photos) photos.push(await preparePhoto(p).catch(() => null));
      prepared.push({ m, photos: photos.filter((p) => p !== null) });
    }
    let photos = 0;
    store.db.transaction(() => {
      const byName = new Map(store.listCollections(user).map((c) => [c.name.toLowerCase(), c.id]));
      const collection = (name: string) => {
        const id = byName.get(name.toLowerCase()) ?? store.createCollection(user, name, "");
        byName.set(name.toLowerCase(), id);
        return id;
      };
      for (const { m, photos: pics } of prepared) {
        const collectionIds = target ? [target] : newCollection ? [collection(newCollection)] : m.collections.map(collection);
        const id = store.createMark(user, {
          ...m, collectionIds, type: m.type ?? defaultType, origin: m.origin || defaultOrigin, confirmed: m.confirmed ?? q.confirmed === "1",
        }, m);
        for (const p of pics) store.addPhoto(id, p);
        photos += pics.length;
      }
    })();
    return { added: fresh.length, skipped: marks.length - fresh.length, ignored, photos };
  });

  app.get("/api/depth/sources", async () => ({ sources: depth.info, maxzoom: MAX_ZOOM }));
  app.post("/api/depth", async (req) => {
    const points = (req.body as { points?: unknown } | null)?.points;
    if (!Array.isArray(points) || points.length > 1000 ||
      !points.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number" && Number.isFinite(n)) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90))
      throw new HttpError(400, "Those positions aren't valid.");
    return depth.sample(points as [number, number][]);
  });
  app.get("/tiles/depth/:z/:x/:y", async (req, reply) => {
    const p = req.params as { z: string; x: string; y: string };
    const [z, x, y] = [p.z, p.x, p.y.replace(/\.png$/, "")].map(Number) as [number, number, number];
    if (![z, x, y].every(Number.isInteger) || z < 0 || z > MAX_ZOOM || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) throw new HttpError(404, "Not found.");
    return reply.type("image/png").header("cache-control", "private, max-age=86400").send(await depth.tile(z, x, y));
  });

  if (existsSync(opts.webDir)) {
    app.register(fastifyStatic, {
      root: opts.webDir,
      setHeaders: (res, path) => res.header("cache-control", path.includes("/assets/") ? "public, max-age=31536000, immutable" : "no-cache"),
    });
  }
  return app;
}
