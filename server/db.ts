import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { HttpError } from "../shared/errors.ts";
import type { Collection, Mark, MarkInput, MarkType } from "../shared/types.ts";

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
CREATE TABLE IF NOT EXISTS last_ids (kind TEXT PRIMARY KEY, id INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS facts (name TEXT PRIMARY KEY, value TEXT NOT NULL);
`;


interface MarkRow {
  id: number; name: string; type: MarkType; lat: number; lng: number; description: string;
  origin: string; confirmed: number; created_at: string; updated_at: string; cols: string | null; pics: string | null;
}
const ids = (list: string | null) => (list ?? "").split(",").filter(Boolean).map(Number);
const toMark = (r: MarkRow): Mark => ({
  id: r.id, name: r.name, type: r.type, lat: r.lat, lng: r.lng, description: r.description,
  origin: r.origin, confirmed: !!r.confirmed, createdAt: r.created_at, updatedAt: r.updated_at,
  collectionIds: ids(r.cols), photoIds: ids(r.pics).sort((a, b) => a - b),
});
const MARK_SELECT = `SELECT m.*, (SELECT group_concat(collection_id) FROM mark_collections WHERE mark_id = m.id) AS cols,
  (SELECT group_concat(id) FROM photos WHERE mark_id = m.id) AS pics FROM marks m`;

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
  const now = () => new Date().toISOString();
  db.prepare("INSERT OR IGNORE INTO facts VALUES ('library', ?)").run(randomUUID());

  /** SQLite hands the number of a deleted last row to the next one. A phone that was away would take the two for the same thing. */
  const nextId = (kind: "marks" | "photos" | "collections"): number =>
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
      const id = Number(db.prepare("INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)")
        .run(username, passwordHash, now()).lastInsertRowid);
      db.prepare("INSERT INTO collections (user_id, name, is_default) VALUES (?, 'Unsorted', 1)").run(id);
      return id;
    }),
    findUser: (username: string) =>
      db.prepare("SELECT id, username, password_hash AS passwordHash FROM users WHERE username = ?").get(username) as
        { id: number; username: string; passwordHash: string } | undefined,
    listUsers: () => db.prepare("SELECT username, created_at AS createdAt FROM users ORDER BY username").all() as
      { username: string; createdAt: string }[],
    /** Changing a password signs out every phone app, and every session except the one that made the change. */
    setPassword: db.transaction((userId: number, hash: string, keepSession?: string) => {
      db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, userId);
      db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").run(userId, keepSession ?? "");
      db.prepare("DELETE FROM devices WHERE user_id = ?").run(userId);
    }),
    findGoogleUser: (googleId: string) =>
      db.prepare("SELECT id, username FROM users WHERE google_id = ?").get(googleId) as { id: number; username: string } | undefined,
    googleEmail: (userId: number) =>
      (db.prepare("SELECT google_email AS email FROM users WHERE id = ? AND google_id IS NOT NULL").get(userId) as { email: string } | undefined)?.email ?? null,
    connectGoogle: (userId: number, googleId: string | null, email: string | null) =>
      void db.prepare("UPDATE users SET google_id = ?, google_email = ? WHERE id = ?").run(googleId, email, userId),
    addSession(tokenHash: string, userId: number, expiresAt: number) {
      db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(Date.now());
      db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(tokenHash, userId, expiresAt);
    },
    sessionUser: (tokenHash: string) =>
      db.prepare(`SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND s.expires_at > ?`).get(tokenHash, Date.now()) as { id: number; username: string } | undefined,
    dropSession: (tokenHash: string) => void db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash),

    listCollections: (userId: number): Collection[] =>
      (db.prepare("SELECT id, name, description, is_default FROM collections WHERE user_id = ? ORDER BY is_default, name")
        .all(userId) as { id: number; name: string; description: string; is_default: number }[])
        .map(({ is_default, ...c }) => ({ ...c, isDefault: !!is_default })),
    createCollection: (userId: number, name: string, description: string): number =>
      uniqueName(() => Number(db.prepare("INSERT INTO collections (id, user_id, name, description) VALUES (?, ?, ?, ?)")
        .run(nextId("collections"), userId, name, description).lastInsertRowid)),
    updateCollection(userId: number, id: number, name: string, description: string) {
      const r = uniqueName(() => db.prepare("UPDATE collections SET name = ?, description = ? WHERE id = ? AND user_id = ? AND is_default = 0")
        .run(name, description, id, userId));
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
    createMark: db.transaction((userId: number, m: MarkInput, times?: { createdAt?: string; updatedAt?: string }): number => {
      const t = now();
      const created = times?.createdAt ?? t;
      const id = Number(db.prepare(`INSERT INTO marks (id, user_id, name, type, lat, lng, description, origin, confirmed, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(nextId("marks"), userId, m.name, m.type, m.lat, m.lng, m.description, m.origin, +m.confirmed, created, times?.updatedAt ?? created).lastInsertRowid);
      setCollections(userId, id, m.collectionIds);
      return id;
    }),
    updateMark: db.transaction((userId: number, id: number, m: MarkInput) => {
      const r = db.prepare(`UPDATE marks SET name=?, type=?, lat=?, lng=?, description=?, origin=?, confirmed=?, updated_at=?
        WHERE id = ? AND user_id = ?`).run(m.name, m.type, m.lat, m.lng, m.description, m.origin, +m.confirmed, now(), id, userId);
      if (!r.changes) throw new HttpError(404, "That mark no longer exists.");
      setCollections(userId, id, m.collectionIds);
    }),
    deleteMark(userId: number, id: number) {
      if (!db.prepare("DELETE FROM marks WHERE id = ? AND user_id = ?").run(id, userId).changes)
        throw new HttpError(404, "That mark no longer exists.");
    },
    addPhoto: (markId: number, p: Photo): number =>
      Number(db.prepare("INSERT INTO photos (id, mark_id, mime, image, thumb) VALUES (?, ?, ?, ?, ?)").run(nextId("photos"), markId, p.mime, p.image, p.thumb).lastInsertRowid),
    getPhoto(userId: number, id: number): Photo {
      const p = db.prepare(`SELECT p.mime, p.image, p.thumb FROM photos p JOIN marks m ON m.id = p.mark_id
        WHERE p.id = ? AND m.user_id = ?`).get(id, userId) as Photo | undefined;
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
