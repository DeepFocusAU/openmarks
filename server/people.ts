import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Person, PendingInvite } from "../shared/types.ts";
import { hashPassword, hashToken, newToken, passwordProblem } from "./auth.ts";
import { HttpError, type Store } from "./db.ts";

/** Who may use this copy of OpenMarks. Nobody can sign up without an invite from the admin. */

export const INVITE_DAYS = 7;
const NO_INVITE = "This invite link has been used, cancelled or has expired. Ask for a new one.";

/** Chat apps can add to the end of a link, such as a full stop or their own tracking, so only a token's own 43 characters count. */
const ownToken = (given: string) => given.slice(0, 43);

export function inviteStore(store: Store) {
  const { db } = store;
  const open = (token: unknown) =>
    typeof token === "string" ? (db.prepare("SELECT id FROM invites WHERE token_hash = ? AND used_by IS NULL AND expires_at > ?").get(hashToken(ownToken(token)), Date.now()) as { id: number } | undefined) : undefined;
  const dropExpired = () => db.prepare("DELETE FROM invites WHERE used_by IS NULL AND expires_at <= ?").run(Date.now());
  dropExpired();
  return {
    open,
    create(note: string): { token: string; expiresAt: number } {
      const token = newToken(), now = Date.now(), expiresAt = now + INVITE_DAYS * 86400_000;
      dropExpired();
      db.prepare("INSERT INTO invites (token_hash, token, note, created_at, expires_at) VALUES (?, ?, ?, ?, ?)").run(hashToken(token), token, note, now, expiresAt);
      return { token, expiresAt };
    },
    /** Unused invites, with their links so that the admin can copy one again. */
    pending() {
      dropExpired();
      return db.prepare("SELECT id, note, expires_at AS expiresAt, token FROM invites WHERE used_by IS NULL ORDER BY id DESC").all() as PendingInvite[];
    },
    cancel: (id: number) => db.prepare("DELETE FROM invites WHERE id = ? AND used_by IS NULL").run(id).changes > 0,
    /** Makes the login and uses up the invite together, so one link can never let in two people. */
    accept: db.transaction((token: unknown, makeUser: () => number): number | null => {
      const invite = open(token);
      if (!invite) return null;
      const id = makeUser();
      db.prepare("UPDATE invites SET used_by = ?, token = NULL WHERE id = ?").run(id, invite.id);
      return id;
    }),
  };
}

interface Helpers {
  store: Store;
  invites: ReturnType<typeof inviteStore>;
  required: (v: unknown, max: number, label: string) => string;
  text: (v: unknown, max: number, label: string) => string;
  param: (req: FastifyRequest) => number;
  signIn: (reply: FastifyReply, userId: number) => void;
  keepInvite: (reply: FastifyReply, token: string) => void;
}

export function adminOnly(req: FastifyRequest) {
  if (!req.user.admin) throw new HttpError(403, "Only the admin can do that.");
}

export function addPeopleRoutes(app: FastifyInstance, h: Helpers) {
  const { store, invites } = h;

  app.post("/api/invite", async (req, reply) => {
    const token = (req.body as { token?: unknown } | null)?.token;
    if (typeof token !== "string" || !invites.open(token)) throw new HttpError(404, NO_INVITE);
    h.keepInvite(reply, ownToken(token));
    return { ok: true };
  });
  app.post("/api/join", async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    // Checked before the password is hashed, so a stranger can't make the server work.
    if (!invites.open(b.token)) throw new HttpError(404, NO_INVITE);
    const username = h.required(b.username, 100, "Username"), problem = passwordProblem(b.password);
    if (problem) throw new HttpError(400, problem);
    const hash = await hashPassword(b.password as string);
    if (store.findUser(username)) throw new HttpError(409, "That username is taken. Choose another.");
    const id = invites.accept(b.token, () => store.createUser(username, hash));
    if (id === null) throw new HttpError(404, NO_INVITE);
    h.signIn(reply, id);
    return { username };
  });

  app.get("/api/people", async (req) => {
    adminOnly(req);
    return { people: store.listPeople() satisfies Person[], invites: invites.pending() };
  });
  app.put("/api/people/:id", async (req) => {
    adminOnly(req);
    const id = h.param(req), { active } = (req.body ?? {}) as { active?: unknown };
    if (typeof active !== "boolean") throw new HttpError(400, "Say whether access is on or off.");
    if (id === req.user.id) throw new HttpError(400, "You can't turn off your own access.");
    if (!store.setActive(id, active)) throw new HttpError(404, "That person no longer exists.");
    return { ok: true };
  });
  app.post("/api/invites", async (req) => {
    adminOnly(req);
    return invites.create(h.text((req.body as { note?: unknown } | null)?.note, 100, "Name"));
  });
  app.delete("/api/invites/:id", async (req) => {
    adminOnly(req);
    if (!invites.cancel(h.param(req))) throw new HttpError(404, "That invite was already used or cancelled.");
    return { ok: true };
  });
}
