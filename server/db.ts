import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { HttpError } from "../shared/errors.ts";
import type { Collection, CollectionInput, Mark, MarkInput, MarkDocument, MarkType, Person } from "../shared/types.ts";

import { copyName } from "../shared/types.ts";

export { HttpError };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS collections (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  is_default INTEGER NOT NULL DEFAULT 0,
  UNIQUE (user_id, name)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_default ON collections(user_id) WHERE is_default = 1;
CREATE TABLE IF NOT EXISTS marks (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('dive site','reef','wreck','spear','other')),
  lat REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng REAL NOT NULL CHECK (lng BETWEEN -180 AND 180),
  description TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL DEFAULT '',
  confirmed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS marks_user ON marks(user_id);
CREATE TABLE IF NOT EXISTS mark_collections (
  mark_id INTEGER NOT NULL REFERENCES marks(id) ON DELETE CASCADE,
  collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  PRIMARY KEY (mark_id, collection_id)
);
CREATE INDEX IF NOT EXISTS mc_collection ON mark_collections(collection_id);
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY,
  mark_id INTEGER NOT NULL REFERENCES marks(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  image BLOB NOT NULL,
  thumb BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_mark ON photos(mark_id);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY,
  mark_id INTEGER NOT NULL REFERENCES marks(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS documents_mark ON documents(mark_id);
CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  seen_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_keys (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  id INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);
CREATE TABLE IF NOT EXISTS invites (
  id INTEGER PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  note TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS shares (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mark_id INTEGER REFERENCES marks(id) ON DELETE CASCADE,
  collection_id INTEGER REFERENCES collections(id) ON DELETE CASCADE,
  -- Null shares it with everyone, including people who join later.
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  access TEXT NOT NULL DEFAULT 'view',
  created_at TEXT NOT NULL,
  CHECK ((mark_id IS NULL) != (collection_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS shares_mark ON shares(mark_id, coalesce(user_id, 0)) WHERE mark_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS shares_collection ON shares(collection_id, coalesce(user_id, 0)) WHERE collection_id IS NOT NULL;
-- Links that show one mark to anyone, without a login. Kept readable so that the owner can copy the link again.
CREATE TABLE IF NOT EXISTS public_links (
  mark_id INTEGER PRIMARY KEY REFERENCES marks(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS last_ids (kind TEXT PRIMARY KEY, id INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS facts (name TEXT PRIMARY KEY, value TEXT NOT NULL);
`;


interface MarkRow {
  id: number; name: string; type: MarkType; lat: number; lng: number; description: string;
  origin: string; confirmed: number; created_at: string; updated_at: string; cols: string | null; depth: number | null; notes: string; links: string; extra: string; pics: string | null; docs: string;
}
const ids = (list: string | null) => (list ?? "").split(",").filter(Boolean).map(Number);
const toMark = (r: MarkRow): Mark => ({
  id: r.id, name: r.name, type: r.type, lat: r.lat, lng: r.lng, description: r.description,
  origin: r.origin, confirmed: !!r.confirmed, createdAt: r.created_at, updatedAt: r.updated_at,
  depth: r.depth, notes: r.notes, links: JSON.parse(r.links) as string[], extra: JSON.parse(r.extra) as Mark["extra"],
  collectionIds: ids(r.cols), photoIds: ids(r.pics).sort((a, b) => a - b), documents: JSON.parse(r.docs) as MarkDocument[],
});
const MARK_SELECT = `SELECT m.*, (SELECT group_concat(collection_id) FROM mark_collections WHERE mark_id = m.id) AS cols,
  (SELECT group_concat(id) FROM photos WHERE mark_id = m.id) AS pics,
  (SELECT json_group_array(json_object('id', id, 'name', name, 'mime', mime, 'size', size) ORDER BY id) FROM documents WHERE mark_id = m.id) AS docs FROM marks m`;

/** What other people have shared with @user. Turning off someone's access also hides what they shared. */
const SHARED = `FROM shares s JOIN users o ON o.id = s.owner_id AND o.active = 1
  WHERE s.owner_id != @user AND (s.user_id IS NULL OR s.user_id = @user)`;
const SHARED_COLLECTIONS = `SELECT s.collection_id ${SHARED} AND s.collection_id IS NOT NULL`;
const SHARED_MARKS = `SELECT s.mark_id ${SHARED} AND s.mark_id IS NOT NULL
  UNION SELECT mark_id FROM mark_collections WHERE collection_id IN (${SHARED_COLLECTIONS})`;
/** For the pictures and documents of a mark m, which anyone who can see the mark can open. */
const CAN_SEE = `(m.user_id = @user OR m.id IN (${SHARED_MARKS}))`;

/** What a change says, without what it leaves out. */
const given = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

export interface Photo { mime: string; image: Buffer; thumb: Buffer }

export type Store = ReturnType<typeof openStore>;

export function openStore(path: string) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  // Libraries made before Google sign-in existed don't have these columns yet.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = 'google_id'").get())
    db.exec("ALTER TABLE users ADD COLUMN google_id TEXT; ALTER TABLE users ADD COLUMN google_email TEXT");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS users_google ON users(google_id) WHERE google_id IS NOT NULL");
  if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = 'admin'").get())
    db.exec("ALTER TABLE users ADD COLUMN admin INTEGER NOT NULL DEFAULT 0; ALTER TABLE users ADD COLUMN active INTEGER NOT NULL DEFAULT 1");
  // Invites made before their links could be shown again have no token here.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('invites') WHERE name = 'token'").get()) db.exec("ALTER TABLE invites ADD COLUMN token TEXT");
  const upgrade = (table: string, column: string, sql: string) => {
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(column)) db.exec(sql);
  };
  upgrade("marks", "depth", `ALTER TABLE marks ADD COLUMN depth REAL; ALTER TABLE marks ADD COLUMN notes TEXT NOT NULL DEFAULT '';
    ALTER TABLE marks ADD COLUMN links TEXT NOT NULL DEFAULT '[]'; ALTER TABLE marks ADD COLUMN extra TEXT NOT NULL DEFAULT '[]'`);
  upgrade("collections", "color", "ALTER TABLE collections ADD COLUMN color TEXT; ALTER TABLE collections ADD COLUMN label_color TEXT");
  // The first login made is the owner's.
  db.exec("UPDATE users SET admin = 1 WHERE id = (SELECT min(id) FROM users) AND NOT EXISTS (SELECT 1 FROM users WHERE admin = 1)");
  const now = () => new Date().toISOString();
  db.prepare("INSERT OR IGNORE INTO facts VALUES ('library', ?)").run(randomUUID());

  /** SQLite hands the number of a deleted last row to the next one. A phone that was away would take the two for the same thing. */
  const nextId = (kind: "marks" | "photos" | "documents" | "collections"): number =>
    (db.prepare(`INSERT INTO last_ids VALUES ('${kind}', (SELECT coalesce(max(id), 0) + 1 FROM ${kind}))
      ON CONFLICT (kind) DO UPDATE SET id = max(id + 1, excluded.id) RETURNING id`).get() as { id: number }).id;

  const defaultCollection = (userId: number) =>
    (db.prepare("SELECT id FROM collections WHERE user_id = ? AND is_default = 1").get(userId) as { id: number }).id;

  function setCollections(userId: number, markId: number, ids: number[]) {
    const unique = [...new Set(ids)];
    for (const id of unique) {
      if (!db.prepare("SELECT 1 FROM collections WHERE id = ? AND user_id = ?").get(id, userId))
        throw new HttpError(400, "That collection no longer exists.");
    }
    db.prepare("DELETE FROM mark_collections WHERE mark_id = ?").run(markId);
    const ins = db.prepare("INSERT INTO mark_collections VALUES (?, ?)");
    for (const id of unique.length ? unique : [defaultCollection(userId)]) ins.run(markId, id);
  }

  const uniqueName = <T>(fn: () => T): T => {
    try {
      return fn();
    } catch (e) {
      if ((e as { code?: string }).code === "SQLITE_CONSTRAINT_UNIQUE")
        throw new HttpError(409, "You already have a collection with that name.");
      throw e;
    }
  };

  const store = {
    db,
    createUser: db.transaction((username: string, passwordHash: string): number => {
      const id = Number(db.prepare("INSERT INTO users (username, password_hash, created_at, admin) VALUES (?, ?, ?, NOT EXISTS (SELECT 1 FROM users))")
        .run(username, passwordHash, now()).lastInsertRowid);
      db.prepare("INSERT INTO collections (user_id, name, is_default) VALUES (?, 'Unsorted', 1)").run(id);
      return id;
    }),
    findUser: (username: string) =>
      db.prepare("SELECT id, username, password_hash AS passwordHash, active FROM users WHERE username = ?").get(username) as
        { id: number; username: string; passwordHash: string; active: number } | undefined,
    listUsers: () => db.prepare("SELECT username, created_at AS createdAt FROM users ORDER BY username").all() as
      { username: string; createdAt: string }[],
    /** The owner's login. */
    findAdmin: () =>
      db.prepare("SELECT id, username, password_hash AS passwordHash, google_id AS googleId FROM users WHERE admin = 1 ORDER BY id LIMIT 1").get() as
        { id: number; username: string; passwordHash: string; googleId: string | null } | undefined,
    listPeople: (): Person[] =>
      (db.prepare(`SELECT id, username, google_email AS email, admin, active, (SELECT count(*) FROM marks WHERE user_id = users.id) AS marks FROM users ORDER BY admin DESC, username`)
        .all() as (Omit<Person, "admin" | "active"> & { admin: number; active: number })[]).map((p) => ({ ...p, admin: !!p.admin, active: !!p.active })),
    /** Turning access off signs the person out everywhere at once. Their marks stay. */
    setActive: db.transaction((userId: number, active: boolean): boolean => {
      if (!active) {
        db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
        db.prepare("DELETE FROM devices WHERE user_id = ?").run(userId);
      }
      return db.prepare("UPDATE users SET active = ? WHERE id = ?").run(+active, userId).changes > 0;
    }),
    /** Changing a password signs out every phone app, and every session except the one that made the change. */
    setPassword: db.transaction((userId: number, hash: string, keepSession?: string) => {
      db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, userId);
      db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").run(userId, keepSession ?? "");
      db.prepare("DELETE FROM devices WHERE user_id = ?").run(userId);
    }),
    findGoogleUser: (googleId: string) =>
      db.prepare("SELECT id, username, active FROM users WHERE google_id = ?").get(googleId) as { id: number; username: string; active: number } | undefined,
    googleEmail: (userId: number) =>
      (db.prepare("SELECT google_email AS email FROM users WHERE id = ? AND google_id IS NOT NULL").get(userId) as { email: string } | undefined)?.email ?? null,
    connectGoogle: (userId: number, googleId: string | null, email: string | null) =>
      void db.prepare("UPDATE users SET google_id = ?, google_email = ? WHERE id = ?").run(googleId, email, userId),
    addSession(tokenHash: string, userId: number, expiresAt: number) {
      db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(Date.now());
      db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(tokenHash, userId, expiresAt);
    },
    sessionUser: (tokenHash: string) =>
      db.prepare(`SELECT u.id, u.username, u.admin FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`).get(tokenHash, Date.now()) as { id: number; username: string; admin: number } | undefined,
    dropSession: (tokenHash: string) => void db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash),

    listCollections: (userId: number): Collection[] =>
      (db.prepare("SELECT id, name, description, color, label_color AS labelColor, is_default FROM collections WHERE user_id = ? ORDER BY is_default, name")
        .all(userId) as (Omit<Collection, "isDefault"> & { is_default: number })[])
        .map(({ is_default, ...c }) => ({ ...c, isDefault: !!is_default })),
    createCollection: (userId: number, c: CollectionInput): number =>
      uniqueName(() => Number(db.prepare("INSERT INTO collections (id, user_id, name, description, color, label_color) VALUES (?, ?, ?, ?, ?, ?)")
        .run(nextId("collections"), userId, c.name, c.description, c.color ?? null, c.labelColor ?? null).lastInsertRowid)),
    updateCollection(userId: number, id: number, c: CollectionInput) {
      const old = store.listCollections(userId).find((x) => x.id === id), next = { ...old, ...given(c) };
      const r = uniqueName(() => db.prepare("UPDATE collections SET name = ?, description = ?, color = ?, label_color = ? WHERE id = ? AND user_id = ? AND is_default = 0")
        .run(next.name, next.description, next.color, next.labelColor, id, userId));
      if (!r.changes) throw new HttpError(404, "That collection can't be changed.");
    },
    /** Marks are never deleted with a collection: any left without one move to Unsorted. */
    deleteCollection: db.transaction((userId: number, id: number) => {
      const r = db.prepare("DELETE FROM collections WHERE id = ? AND user_id = ? AND is_default = 0").run(id, userId);
      if (!r.changes) throw new HttpError(404, "That collection can't be deleted.");
      db.prepare(`INSERT INTO mark_collections SELECT m.id, ? FROM marks m WHERE m.user_id = ?
        AND NOT EXISTS (SELECT 1 FROM mark_collections WHERE mark_id = m.id)`).run(defaultCollection(userId), userId);
    }),

    setCollections,
    listMarks: (userId: number): Mark[] =>
      (db.prepare(`${MARK_SELECT} WHERE m.user_id = ? ORDER BY m.name COLLATE NOCASE`).all(userId) as MarkRow[]).map(toMark),
    getMark(userId: number, id: number): Mark {
      const row = db.prepare(`${MARK_SELECT} WHERE m.user_id = ? AND m.id = ?`).get(userId, id) as MarkRow | undefined;
      if (!row) throw new HttpError(404, "That mark no longer exists.");
      return toMark(row);
    },
    /** Only names the collections that are shared too, so that private ones stay private. */
    listSharedMarks: db.transaction((user: number): Mark[] => {
      const seen = new Set((db.prepare(SHARED_COLLECTIONS).pluck().all({ user })) as number[]);
      return (db.prepare(`${MARK_SELECT.replace("m.*", "m.*, (SELECT username FROM users WHERE id = m.user_id) AS owner")}
        WHERE m.id IN (${SHARED_MARKS}) ORDER BY m.name COLLATE NOCASE`).all({ user }) as (MarkRow & { owner: string })[])
        .map((r) => { const m = toMark(r); return { ...m, collectionIds: m.collectionIds.filter((c) => seen.has(c)), owner: r.owner }; });
    }),
    listSharedCollections: (user: number): Collection[] =>
      (db.prepare(`SELECT c.id, c.name, c.description, c.color, c.label_color AS labelColor, u.username AS owner FROM collections c JOIN users u ON u.id = c.user_id
        WHERE c.id IN (${SHARED_COLLECTIONS}) ORDER BY c.name`).all({ user }) as Omit<Collection, "isDefault">[]).map((c) => ({ ...c, isDefault: false })),
    createMark: db.transaction((userId: number, m: MarkInput, times?: { createdAt?: string; updatedAt?: string }): number => {
      const t = now();
      const created = times?.createdAt ?? t;
      const id = Number(db.prepare(`INSERT INTO marks (id, user_id, name, type, lat, lng, description, origin, confirmed, created_at, updated_at, depth, notes, links, extra)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(nextId("marks"), userId, m.name, m.type, m.lat, m.lng, m.description, m.origin, +m.confirmed, created, times?.updatedAt ?? created, m.depth ?? null, m.notes ?? "", JSON.stringify(m.links ?? []), JSON.stringify(m.extra ?? [])).lastInsertRowid);
      setCollections(userId, id, m.collectionIds);
      return id;
    }),
    updateMark: db.transaction((userId: number, id: number, m: MarkInput) => {
      const next = { ...store.getMark(userId, id), ...given(m) };
      db.prepare(`UPDATE marks SET name=?, type=?, lat=?, lng=?, description=?, origin=?, confirmed=?, updated_at=?, depth=?, notes=?, links=?, extra=?
        WHERE id = ? AND user_id = ?`).run(next.name, next.type, next.lat, next.lng, next.description, next.origin, +next.confirmed, now(),
        next.depth, next.notes, JSON.stringify(next.links), JSON.stringify(next.extra), id, userId);
      setCollections(userId, id, m.collectionIds);
    }),
    /** A second mark like the first, with its own copies of the photos and documents. Without a collection, it joins the same ones. */
    copyMark: db.transaction((userId: number, id: number, collection?: number): number => {
      const m = store.getMark(userId, id);
      const made = store.createMark(userId, { ...m, name: copyName(m.name), collectionIds: collection === undefined ? m.collectionIds : [collection] });
      for (const p of m.photoIds) db.prepare("INSERT INTO photos (id, mark_id, mime, image, thumb) SELECT ?, ?, mime, image, thumb FROM photos WHERE id = ?").run(nextId("photos"), made, p);
      for (const d of m.documents) db.prepare("INSERT INTO documents (id, mark_id, name, mime, size, data) SELECT ?, ?, name, mime, size, data FROM documents WHERE id = ?").run(nextId("documents"), made, d.id);
      return made;
    }),
    deleteMark(userId: number, id: number) {
      if (!db.prepare("DELETE FROM marks WHERE id = ? AND user_id = ?").run(id, userId).changes)
        throw new HttpError(404, "That mark no longer exists.");
    },
    addDocument(markId: number, d: { name: string; mime: string; data: Buffer }): MarkDocument {
      const id = nextId("documents"), size = d.data.length;
      db.prepare("INSERT INTO documents (id, mark_id, name, mime, size, data) VALUES (?, ?, ?, ?, ?, ?)").run(id, markId, d.name, d.mime, size, d.data);
      return { id, name: d.name, mime: d.mime, size };
    },
    getDocument(userId: number, id: number) {
      const d = db.prepare(`SELECT d.name, d.mime, d.data FROM documents d JOIN marks m ON m.id = d.mark_id
        WHERE d.id = @id AND ${CAN_SEE}`).get({ id, user: userId }) as { name: string; mime: string; data: Buffer } | undefined;
      if (!d) throw new HttpError(404, "That document no longer exists.");
      return d;
    },
    deleteDocument(userId: number, id: number) {
      if (!db.prepare("DELETE FROM documents WHERE id = ? AND mark_id IN (SELECT id FROM marks WHERE user_id = ?)").run(id, userId).changes)
        throw new HttpError(404, "That document no longer exists.");
    },
    addPhoto: (markId: number, p: Photo): number =>
      Number(db.prepare("INSERT INTO photos (id, mark_id, mime, image, thumb) VALUES (?, ?, ?, ?, ?)").run(nextId("photos"), markId, p.mime, p.image, p.thumb).lastInsertRowid),
    getPhoto(userId: number, id: number): Photo {
      const p = db.prepare(`SELECT p.mime, p.image, p.thumb FROM photos p JOIN marks m ON m.id = p.mark_id
        WHERE p.id = @id AND ${CAN_SEE}`).get({ id, user: userId }) as Photo | undefined;
      if (!p) throw new HttpError(404, "That photo no longer exists.");
      return p;
    },
    deletePhoto(userId: number, id: number) {
      if (!db.prepare("DELETE FROM photos WHERE id = ? AND mark_id IN (SELECT id FROM marks WHERE user_id = ?)").run(id, userId).changes)
        throw new HttpError(404, "That photo no longer exists.");
    },
  };
  return store;
}
