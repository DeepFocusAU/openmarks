import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import type { Readable } from "node:stream";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { DEPTH_UNITS, EXPORT_FORMATS, MARK_TYPES, type CollectionInput, type DepthUnit, type Detail, type ExportFormat, type GoogleOutcome, type ImportResult, type LayerStatus, type Mark, type MarkInput } from "../shared/types.ts";
import { distance } from "../shared/geo.ts";
import { hashPassword, hashToken, LoginThrottle, newToken, passwordProblem, verifyPassword } from "./auth.ts";
import { HttpError, type Photo, type Store } from "./db.ts";
import { CALLBACK, GoogleError, type Google } from "./google.ts";
import { findPlaces } from "../shared/places.ts";
import { places } from "./places.ts";
import type { Layers } from "./layers.ts";
import type { Loader } from "./loader.ts";
import { parseImport, toGpx, toKml, toKmz, withoutLinks, type ExportExtras } from "../shared/exchange.ts";
import { addPeopleRoutes, adminOnly, INVITE_DAYS, inviteStore } from "./people.ts";
import { addShareRoutes, PUBLIC_ROUTES } from "./shares.ts";
import { addSyncRoutes, deviceStore, sendIfChanged } from "./sync.ts";
import { checkDocument, DOCUMENT_BYTES, documentHeaders } from "./documents.ts";
import { preparePhoto } from "./photos.ts";
import { projection } from "../shared/projections.ts";

const SESSION_DAYS = 30;
const COOKIE = "openmarks_session";

declare module "fastify" {
  interface FastifyRequest {
    user: { id: number; username: string; admin: boolean };
    /** Set when the request comes from the phone app, by the number of its sign-in. */
    device?: number;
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
    ...(b.depth !== undefined && { depth: readDepth(b.depth) }), ...(b.notes !== undefined && { notes: text(b.notes, 10000, "Notes") }),
    ...(b.links !== undefined && { links: readLinks(b.links) }), ...(b.extra !== undefined && { extra: readExtra(b.extra) }),
  };
}
function readDepth(v: unknown): number | null {
  if (v === null) return null;
  if (typeof v !== "number" || !(v >= -9000 && v <= 12000)) throw new HttpError(400, "Depth must be a number of metres, up to 12000.");
  return v;
}
function readLinks(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > 50) throw new HttpError(400, "A mark can have up to 50 web links.");
  return v.map((l) => {
    const link = required(l, 2000, "Web link");
    // Only pages: a link such as javascript: would run in the reader's browser.
    if (!/^https?:\/\/[^\s/]+/i.test(link) || !URL.canParse(link)) throw new HttpError(400, `“${link.slice(0, 80)}” isn't a web address. Start it with https://`);
    return link;
  });
}
function readExtra(v: unknown): Detail[] {
  if (!Array.isArray(v) || v.length > 100) throw new HttpError(400, "A mark can have up to 100 extra details.");
  return v.map((d) => ({ name: required((d as Detail | null)?.name, 100, "The name of an extra detail"), value: text((d as Detail).value, 2000, "An extra detail") }));
}
function readCollection(body: unknown): CollectionInput {
  const b = (body ?? {}) as Record<string, unknown>;
  const color = (v: unknown) => {
    if (v !== null && !(typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v))) throw new HttpError(400, "That colour isn't valid.");
    return v && v.toLowerCase();
  };
  return {
    name: required(b.name, 100, "Name"), description: text(b.description, 2000, "Description"),
    ...(b.color !== undefined && { color: color(b.color) }), ...(b.labelColor !== undefined && { labelColor: color(b.labelColor) }),
  };
}
const param = (req: FastifyRequest) => {
  const id = Number((req.params as { id: string }).id);
  if (!Number.isSafeInteger(id)) throw new HttpError(404, "Not found.");
  return id;
};

const OPEN = new Set(["/api/login", "/api/health", "/api/login-options", "/api/google/start", "/api/device-login", "/api/invite", "/api/join", CALLBACK, ...PUBLIC_ROUTES]);
/** A phone app stays signed in for good, so it can't change who gets in: that takes a sign-in on the website. */
const NOT_FOR_DEVICES = /^\/api\/(password|google|devices|device-code|logout|people|invites)(\/|$)/;

/** Where the land map and the background pictures come from. */
const MAP_HOSTS = ["tiles.openfreemap.org", "tiles.maps.eox.at", "maps.six.nsw.gov.au", "wms.gebco.net"].map((h) => `https://${h}`).join(" ");

export function buildApp(opts: { store: Store; layers: Layers; loader: Loader; webDir: string; secureCookies: boolean; google?: Google | null; adminEmail?: string; trustProxy?: boolean }) {
  const { store, layers, loader, google = null, adminEmail = "" } = opts;
  const app = Fastify({ bodyLimit: 1 << 20, trustProxy: opts.trustProxy ?? false });
  const devices = deviceStore(store);
  const invites = inviteStore(store);
  const throttle = new LoginThrottle();
  // Checked when a username doesn't exist, so that both failures take the same time.
  const decoy = hashPassword(newToken());
  const cookieOpts = { path: "/", httpOnly: true, sameSite: "strict", secure: opts.secureCookies, maxAge: SESSION_DAYS * 86400 } as const;

  app.register(cookie);
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer" }, (_req, body, done) => done(null, body));

  // Chart files can be gigabytes, so they go straight to disk instead of through memory.
  app.addContentTypeParser("application/x-chart-layer", (_req, payload, done) => done(null, payload));

  app.addHook("onSend", async (_req, reply) => {
    reply.headers({
      "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "strict-origin-when-cross-origin",
      "content-security-policy":
        `default-src 'self'; img-src 'self' data: blob: ${MAP_HOSTS}; connect-src 'self' blob: ${MAP_HOSTS}; ` +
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
    if (OPEN.has(path)) return;
    // Its own header, because some web hosts remove the standard Authorization one on the way in.
    const phone = req.headers["x-openmarks-device"];
    if (typeof phone === "string") {
      const found = devices.find(phone);
      if (!found) throw new HttpError(401, "Sign in to continue.");
      if (NOT_FOR_DEVICES.test(path)) throw new HttpError(403, "Do this on the OpenMarks website.");
      req.user = { id: found.id, username: found.username, admin: !!found.admin };
      req.device = found.device;
      return;
    }
    const token = req.cookies[COOKIE];
    const user = token && store.sessionUser(hashToken(token));
    if (!user) throw new HttpError(401, "Sign in to continue.");
    req.user = { ...user, admin: !!user.admin };
  });

  const signIn = (reply: FastifyReply, userId: number) => {
    const token = newToken();
    store.addSession(hashToken(token), userId, Date.now() + SESSION_DAYS * 86400_000);
    reply.setCookie(COOKIE, token, cookieOpts);
  };
  const checkPassword = async (userId: number, username: string, given: unknown) => {
    const keys = [`password:${userId}`];
    if (throttle.waitSeconds(keys)) throw new HttpError(429, "Too many attempts. Wait a few minutes and try again.");
    if (typeof given !== "string" || !(await verifyPassword(given.slice(0, 200), store.findUser(username)!.passwordHash))) {
      throttle.fail(keys);
      throw new HttpError(400, "Your current password isn't right.");
    }
  };

  app.get("/api/health", async () => ({ ok: true }));
  const checkLogin = async (req: FastifyRequest) => {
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
    if (!user.active) throw new HttpError(403, "Your access has been turned off. Ask whoever invited you.");
    return user;
  };
  app.post("/api/login", async (req, reply) => {
    const user = await checkLogin(req);
    signIn(reply, user.id);
    return { username: user.username };
  });
  // The app can also sign in through the phone's browser, where every way of signing in to the website works, Google included.
  // It keeps a secret and opens the website with that secret's hash. The code the website hands back is no use without the secret.
  const appCodes = new Map<string, { user: string; challenge: string; expires: number }>();
  app.post("/api/device-code", async (req) => {
    const challenge = (req.body as { challenge?: unknown } | null)?.challenge, now = Date.now();
    if (typeof challenge !== "string" || !/^[\w-]{43}$/.test(challenge)) throw new HttpError(400, "Start again from the app.");
    for (const [k, c] of appCodes) if (c.expires < now || appCodes.size > 500) appCodes.delete(k);
    const code = newToken();
    appCodes.set(hashToken(code), { user: req.user.username, challenge, expires: now + 5 * 60_000 });
    return { code };
  });
  const checkCode = (code: unknown, secret: unknown) => {
    const key = hashToken(String(code)), found = appCodes.get(key);
    appCodes.delete(key);
    const user = found && store.findUser(found.user);
    if (!user || found.expires < Date.now() || createHash("sha256").update(String(secret)).digest("base64url") !== found.challenge)
      throw new HttpError(401, "That sign-in took too long. Try again.");
    if (!user.active) throw new HttpError(403, "Your access has been turned off. Ask whoever invited you.");
    return user;
  };
  app.post("/api/device-login", async (req) => {
    const b = (req.body ?? {}) as { code?: unknown; secret?: unknown; device?: unknown };
    const user = b.code !== undefined ? checkCode(b.code, b.secret) : await checkLogin(req);
    const name = text(b.device, 100, "Device name") || "Phone";
    return { username: user.username, token: devices.add(user.id, name) };
  });
  app.post("/api/logout", async (req, reply) => {
    store.dropSession(hashToken(req.cookies[COOKIE]!));
    reply.clearCookie(COOKIE, { ...cookieOpts, maxAge: undefined });
    return { ok: true };
  });
  app.get("/api/me", async (req) => ({ username: req.user.username, admin: req.user.admin }));
  app.post("/api/password", async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (hasPassword(req)) await checkPassword(req.user.id, req.user.username, b.current);
    const problem = passwordProblem(b.next);
    if (problem) throw new HttpError(400, problem);
    store.setPassword(req.user.id, await hashPassword(b.next as string), hashToken(req.cookies[COOKIE]!));
    return { ok: true };
  });

  // Google only returns people to the one address it was given, so elsewhere, such as a home-network address, it isn't offered.
  const googleHere = (req: FastifyRequest) => (google && google.config.origin === `${req.protocol}://${req.headers.host}` ? google : null);
  const needGoogle = (req: FastifyRequest) => {
    const g = googleHere(req);
    if (!g) throw new HttpError(404, "Google sign-in isn't available at this address.");
    return g;
  };
  /** People who joined with Google have no password until they set one. */
  const hasPassword = (req: FastifyRequest) => !!store.findUser(req.user.username)!.passwordHash;
  const freeName = (email: string) => {
    const base = email.split("@")[0]!.slice(0, 80) || "friend";
    for (let n = 1; ; n++) {
      const name = n === 1 ? base : `${base}${n}`;
      if (!store.findUser(name)) return name;
    }
  };
  const GOOGLE_COOKIE = "openmarks_google";
  // Lax, because the browser has to send it when Google hands the person back.
  const googleCookie = { path: CALLBACK, httpOnly: true, sameSite: "lax", secure: opts.secureCookies } as const;
  // Remembers the invite someone opened, so that signing in with Google finds it from any page or tab of that browser.
  const INVITE_COOKIE = "openmarks_invite";
  const inviteCookie = { ...googleCookie, path: "/api/google" };
  const toGoogle = (reply: FastifyReply, g: Google, linkTo: number | null, invite: string | null = null) => {
    const { url, browser } = g.start(linkTo, invite);
    reply.setCookie(GOOGLE_COOKIE, browser, { ...googleCookie, maxAge: 600 });
    return { url };
  };
  app.get("/api/login-options", async (req) => ({ google: !!googleHere(req), app: true }));
  app.post("/api/google/start", async (req, reply) => {
    const g = needGoogle(req), body = (req.body as { invite?: unknown } | null)?.invite;
    const sent = typeof body === "string" ? body.slice(0, 200) : null, kept = req.cookies[INVITE_COOKIE];
    return toGoogle(reply, g, null, !invites.open(sent) && kept && invites.open(kept) ? kept : sent);
  });
  // Connecting an account gives lasting access, so like changing the password it needs the current one.
  app.post("/api/google/connect", async (req, reply) => {
    const g = needGoogle(req);
    await checkPassword(req.user.id, req.user.username, (req.body as { current?: unknown } | null)?.current);
    return toGoogle(reply, g, req.user.id);
  });
  app.get("/api/google", async (req) => ({ available: !!googleHere(req), email: store.googleEmail(req.user.id), password: hasPassword(req) }));
  app.delete("/api/google", async (req) => {
    if (!hasPassword(req)) throw new HttpError(400, "Set a password first, or you couldn't sign in again.");
    store.connectGoogle(req.user.id, null, null);
    return { ok: true };
  });
  app.get(CALLBACK, async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const done = (outcome?: GoogleOutcome) => {
      reply.clearCookie(GOOGLE_COOKIE, googleCookie);
      if (!outcome) reply.clearCookie(INVITE_COOKIE, inviteCookie);
      return reply.redirect(outcome ? `/?google=${outcome}` : "/");
    };
    if (!google) return done("failed");
    if (q.error || !q.code || !q.state) return done(q.error === "access_denied" ? "cancelled" : "failed");
    try {
      const who = await google.finish(String(q.state), String(q.code), req.cookies[GOOGLE_COOKIE]);
      const owner = store.findGoogleUser(who.sub);
      if (who.linkTo !== null) {
        if (owner && owner.id !== who.linkTo) return done("taken");
        store.connectGoogle(who.linkTo, who.sub, who.email);
        return done("connected");
      }
      if (owner) {
        if (!owner.active) return done("off");
        signIn(reply, owner.id);
        return done();
      }
      // The owner named in the settings gets the admin's login, once. After that it's tied to that Google account, not the address.
      const admin = store.findAdmin();
      if (adminEmail && who.verified && who.email.toLowerCase() === adminEmail && !admin?.googleId) {
        const id = admin?.id ?? store.createUser(freeName(who.email), "");
        store.connectGoogle(id, who.sub, who.email);
        signIn(reply, id);
        return done();
      }
      // Nobody else gets a login without an invite.
      if (who.invite === null) return done("unconnected");
      const id = invites.accept(who.invite, () => {
        const made = store.createUser(freeName(who.email), "");
        store.connectGoogle(made, who.sub, who.email);
        return made;
      });
      if (id === null) return done("uninvited");
      signIn(reply, id);
      return done();
    } catch (e) {
      if (!(e instanceof GoogleError)) throw e;
      return done(e.code);
    }
  });

  addPeopleRoutes(app, { store, invites, required, text, param, signIn, keepInvite: (reply, token) => void reply.setCookie(INVITE_COOKIE, token, { ...inviteCookie, maxAge: INVITE_DAYS * 86400 }) });
  addShareRoutes(app, store, layers, param);

  app.get("/api/places", async (req) => {
    const q = req.query as Record<string, unknown>;
    const lat = Number(q.lat), lng = Number(q.lng);
    return findPlaces(places(), String(q.q ?? "").slice(0, 100), q.lat !== undefined && Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null);
  });

  app.get("/api/collections", async (req) => store.listCollections(req.user.id));
  app.post("/api/collections", async (req) => {
    return { id: store.createCollection(req.user.id, readCollection(req.body)) };
  });
  app.put("/api/collections/:id", async (req) => {
    store.updateCollection(req.user.id, param(req), readCollection(req.body));
    return { ok: true };
  });
  app.delete("/api/collections/:id", async (req) => {
    store.deleteCollection(req.user.id, param(req));
    return { ok: true };
  });

  // The longest answer the map waits for, so a browser that has it already isn't sent it again.
  app.get("/api/marks", async (req, reply) => sendIfChanged(req, reply, store.listMarks(req.user.id)));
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
    const add = b.addCollection, remove = b.removeCollection, move = b.moveTo;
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
        if (move !== undefined) cols = idList([move]);
        store.updateMark(user, id, readMark({ ...m, collectionIds: cols, type: b.type ?? m.type, confirmed: b.confirmed ?? m.confirmed }));
      }
    })();
    return { ok: true };
  });

  app.post("/api/marks/copy", async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>, [into] = b.collection === undefined ? [] : idList([b.collection]);
    return store.db.transaction(() => ({ ids: [...new Set(idList(b.ids))].map((id) => store.copyMark(req.user.id, id, into)) }))();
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
  app.post("/api/marks/:id/documents", { bodyLimit: DOCUMENT_BYTES }, async (req) => {
    const mark = store.getMark(req.user.id, param(req));
    return store.addDocument(mark.id, checkDocument((req.query as { name?: string }).name, req.body, mark.documents.length));
  });
  app.get("/api/documents/:id", async (req, reply) => {
    const d = store.getDocument(req.user.id, param(req));
    return reply.headers(documentHeaders(d)).send(d.data);
  });
  app.delete("/api/documents/:id", async (req) => {
    store.deleteDocument(req.user.id, param(req));
    return { ok: true };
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
    let marks = [...store.listMarks(req.user.id), ...store.listSharedMarks(req.user.id)].filter((m) => wanted.has(m.id));
    if (!marks.length) throw new HttpError(400, "There are no marks to export.");
    const title = text(b.title, 200, "Title") || "OpenMarks";
    if (b.withoutLinks === true) marks = marks.map(withoutLinks);
    const names = new Map([...store.listCollections(req.user.id), ...store.listSharedCollections(req.user.id)].map((c) => [c.id, c]));
    const extras: ExportExtras = {
      collections: (m: Mark) => m.collectionIds.flatMap((id) => { const c = names.get(id); return c && !c.isDefault ? [c] : []; }),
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
    const mine = store.listMarks(user);
    const isNew = (m: { name: string; lat: number; lng: number }) => {
      const key = m.name.toLowerCase(), at: [number, number] = [m.lng, m.lat], known = seen.get(key) ?? [];
      if (known.some((p) => distance(p, at) < 1)) return false;
      seen.set(key, [...known, at]);
      return true;
    };
    mine.forEach(isNew);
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
        const id = byName.get(name.toLowerCase()) ?? store.createCollection(user, { name, description: "" });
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
      // Marks that were already here still join the collection they arrived in.
      const join = target ?? (newCollection ? collection(newCollection) : null);
      if (join !== null)
        for (const m of marks) {
          const old = mine.find((o) => o.name.toLowerCase() === m.name.toLowerCase() && distance([o.lng, o.lat], [m.lng, m.lat]) < 1);
          if (old && !old.collectionIds.includes(join)) {
            store.setCollections(user, old.id, [...old.collectionIds, join]);
            old.collectionIds.push(join);
          }
        }
    })();
    return { added: fresh.length, skipped: marks.length - fresh.length, ignored, photos };
  });

  const status = (): LayerStatus => ({ layers: layers.info, jobs: loader.jobs, maxzoom: layers.maxzoom, version: layers.version });
  addSyncRoutes(app, { readCollection, store, layers, status, devices, readMark, required, text, param });
  app.get("/api/layers", async () => status());
  app.post("/api/layers", async (req) => {
    adminOnly(req);
    const q = req.query as Record<string, string | undefined>;
    if (req.headers["content-type"] !== "application/x-chart-layer") throw new HttpError(400, "No file was sent.");
    const epsg = q.epsg ? Number(q.epsg) : undefined;
    if (epsg !== undefined && !projection(epsg)) throw new HttpError(400, "That coordinate system isn't supported.");
    await loader.receive(req.body as Readable, {
      name: required(q.name, 100, "Name"), attribution: text(q.attribution, 300, "Credit").replace(/[<>&]/g, " "), epsg, positiveDepths: q.positive === "1", unit: Object.hasOwn(DEPTH_UNITS, q.unit ?? "") ? (q.unit as DepthUnit) : "m",
    });
    return status();
  });
  app.delete("/api/layers/:id", async (req) => {
    adminOnly(req);
    const { id } = req.params as { id: string };
    if (loader.jobs.some((j) => j.id === id)) loader.dismiss(id);
    else if (!layers.remove(id)) throw new HttpError(404, "That layer no longer exists.");
    return status();
  });
  app.post("/api/depth", async (req) => {
    const points = (req.body as { points?: unknown } | null)?.points;
    if (!Array.isArray(points) || points.length > 1000 ||
      !points.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number" && Number.isFinite(n)) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90))
      throw new HttpError(400, "Those positions aren't valid.");
    return layers.sample(points as [number, number][]);
  });
  const tileAt = (p: { z: string; x: string; y: string }, max: number) => {
    const [z, x, y] = [p.z, p.x, p.y.replace(/\.webp$/, "")].map(Number) as [number, number, number];
    if (![z, x, y].every(Number.isInteger) || z < 0 || z > max || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) throw new HttpError(404, "Not found.");
    return [z, x, y] as const;
  };
  // Tile addresses carry the layer version, so they can be kept for good.
  const KEEP = "private, max-age=31536000, immutable";
  app.get("/tiles/depth/:z/:x/:y", async (req, reply) =>
    reply.type("image/webp").header("cache-control", KEEP).send(await layers.depthTile(...tileAt(req.params as { z: string; x: string; y: string }, layers.maxzoom))));
  app.get("/tiles/image/:id/:z/:x/:y", async (req, reply) => {
    const p = req.params as { id: string; z: string; x: string; y: string };
    const tile = layers.image(p.id, ...tileAt(p, 24));
    return reply.header("cache-control", KEEP).type("image/webp").code(tile ? 200 : 204).send(tile);
  });

  if (existsSync(opts.webDir)) {
    app.register(fastifyStatic, {
      root: opts.webDir, preCompressed: true,
      setHeaders: (res, path) => res.header("cache-control", /[\\/]assets[\\/]/.test(path) ? "public, max-age=31536000, immutable" : "no-cache"),
    });
  }
  return app;
}
