<?php
declare(strict_types=1);
namespace OpenMarks;

function connect(string $path, bool $readOnly = false): \PDO
{
    $db = new \PDO("sqlite:$path", null, null, [
        \PDO::ATTR_ERRMODE => \PDO::ERRMODE_EXCEPTION, \PDO::ATTR_DEFAULT_FETCH_MODE => \PDO::FETCH_ASSOC, \PDO::ATTR_TIMEOUT => 10,
        \PDO::SQLITE_ATTR_OPEN_FLAGS => $readOnly ? \PDO::SQLITE_OPEN_READONLY : \PDO::SQLITE_OPEN_READWRITE | \PDO::SQLITE_OPEN_CREATE,
    ]);
    if (!$readOnly) $db->exec('PRAGMA foreign_keys = ON');
    return $db;
}
function run(\PDO $db, string $sql, array $args = []): \PDOStatement
{
    $s = $db->prepare($sql);
    foreach ($args as $i => $v)
        $s->bindValue(is_int($i) ? $i + 1 : $i, $v instanceof Blob ? $v->bytes : (is_bool($v) ? (int) $v : (is_float($v) ? sprintf('%.17g', $v) : $v)),
            $v instanceof Blob ? \PDO::PARAM_LOB : (is_int($v) || is_bool($v) ? \PDO::PARAM_INT : ($v === null ? \PDO::PARAM_NULL : \PDO::PARAM_STR)));
    $s->execute();
    return $s;
}
function one(\PDO $db, string $sql, array $args = []): ?array
{
    return run($db, $sql, $args)->fetch() ?: null;
}
function all(\PDO $db, string $sql, array $args = []): array
{
    return run($db, $sql, $args)->fetchAll();
}
/** Takes the write lock at the start, so what is read inside can't change before it's written. Can be nested. */
function transaction(\PDO $db, callable $fn): mixed
{
    static $open = null;
    $open ??= new \WeakMap();
    if ($open[$db] ?? false) return $fn();
    $db->exec('BEGIN IMMEDIATE');
    $open[$db] = true;
    try {
        $out = $fn();
        $db->exec('COMMIT');
        return $out;
    } catch (\Throwable $e) {
        $db->exec('ROLLBACK');
        throw $e;
    } finally {
        $open[$db] = false;
    }
}
final class Blob
{
    public function __construct(public readonly string $bytes) {}
}

/** The marks and everyone's logins. The tables are the same as in server/db.ts, so a library can move between the two. */
final class Store
{
    private const SCHEMA = <<<'SQL'
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, created_at TEXT NOT NULL,
  google_id TEXT, google_email TEXT, admin INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS collections (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '', is_default INTEGER NOT NULL DEFAULT 0, UNIQUE (user_id, name)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_default ON collections(user_id) WHERE is_default = 1;
CREATE TABLE IF NOT EXISTS marks (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('dive site','reef','wreck','spear','other')),
  lat REAL NOT NULL CHECK (lat BETWEEN -90 AND 90), lng REAL NOT NULL CHECK (lng BETWEEN -180 AND 180),
  description TEXT NOT NULL DEFAULT '', origin TEXT NOT NULL DEFAULT '', confirmed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS marks_user ON marks(user_id);
CREATE TABLE IF NOT EXISTS mark_collections (
  mark_id INTEGER NOT NULL REFERENCES marks(id) ON DELETE CASCADE, collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  PRIMARY KEY (mark_id, collection_id)
);
CREATE INDEX IF NOT EXISTS mc_collection ON mark_collections(collection_id);
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY, mark_id INTEGER NOT NULL REFERENCES marks(id) ON DELETE CASCADE, mime TEXT NOT NULL, image BLOB NOT NULL, thumb BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_mark ON photos(mark_id);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY, mark_id INTEGER NOT NULL REFERENCES marks(id) ON DELETE CASCADE, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS documents_mark ON documents(mark_id);
CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, token_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL, created_at TEXT NOT NULL, seen_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_keys (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, key TEXT NOT NULL, id INTEGER NOT NULL, PRIMARY KEY (user_id, key));
CREATE TABLE IF NOT EXISTS invites (
  id INTEGER PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, note TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  used_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS shares (
  id INTEGER PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mark_id INTEGER REFERENCES marks(id) ON DELETE CASCADE, collection_id INTEGER REFERENCES collections(id) ON DELETE CASCADE,
  -- Null shares it with everyone, including people who join later.
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  access TEXT NOT NULL DEFAULT 'view', created_at TEXT NOT NULL, CHECK ((mark_id IS NULL) != (collection_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS shares_mark ON shares(mark_id, coalesce(user_id, 0)) WHERE mark_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS shares_collection ON shares(collection_id, coalesce(user_id, 0)) WHERE collection_id IS NOT NULL;
-- Links that show one mark to anyone, without a login. Kept readable so that the owner can copy the link again.
CREATE TABLE IF NOT EXISTS public_links (mark_id INTEGER PRIMARY KEY REFERENCES marks(id) ON DELETE CASCADE, token TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS last_ids (kind TEXT PRIMARY KEY, id INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS facts (name TEXT PRIMARY KEY, value TEXT NOT NULL);
SQL;
    public readonly \PDO $db;

    public function __construct(string $path)
    {
        $this->db = connect($path);
        if (!one($this->db, "SELECT 1 FROM sqlite_master WHERE name = 'facts'") || !one($this->db, "SELECT 1 FROM facts WHERE name = 'library'") || !$this->hasColumn('admin') || !$this->hasTable('documents') || !$this->hasTable('public_links') || !$this->hasColumn('token', 'invites')
            || !$this->hasColumn('depth', 'marks') || !$this->hasColumn('color', 'collections')) $this->prepare();
    }
    private function hasColumn(string $name, string $table = 'users'): bool
    {
        return (bool) one($this->db, "SELECT 1 FROM pragma_table_info(?) WHERE name = ?", [$table, $name]);
    }
    private function hasTable(string $name): bool
    {
        return (bool) one($this->db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [$name]);
    }
    /** Makes a new library, or brings an older one up to date. */
    private function prepare(): void
    {
        transaction($this->db, function () {
            $this->db->exec(self::SCHEMA);
            foreach (['google_id TEXT', 'google_email TEXT', 'admin INTEGER NOT NULL DEFAULT 0', 'active INTEGER NOT NULL DEFAULT 1'] as $column)
                if (!$this->hasColumn(strtok($column, ' '))) $this->db->exec("ALTER TABLE users ADD COLUMN $column");
            $this->db->exec('CREATE UNIQUE INDEX IF NOT EXISTS users_google ON users(google_id) WHERE google_id IS NOT NULL');
            // Invites made before their links could be shown again have no token here.
            if (!$this->hasColumn('token', 'invites')) $this->db->exec('ALTER TABLE invites ADD COLUMN token TEXT');
            if (!$this->hasColumn('depth', 'marks')) $this->db->exec("ALTER TABLE marks ADD COLUMN depth REAL; ALTER TABLE marks ADD COLUMN notes TEXT NOT NULL DEFAULT '';
                ALTER TABLE marks ADD COLUMN links TEXT NOT NULL DEFAULT '[]'; ALTER TABLE marks ADD COLUMN extra TEXT NOT NULL DEFAULT '[]'");
            if (!$this->hasColumn('color', 'collections')) $this->db->exec('ALTER TABLE collections ADD COLUMN color TEXT; ALTER TABLE collections ADD COLUMN label_color TEXT');
            // The first login made is the owner's.
            $this->db->exec('UPDATE users SET admin = 1 WHERE id = (SELECT min(id) FROM users) AND NOT EXISTS (SELECT 1 FROM users WHERE admin = 1)');
            $id = bin2hex(random_bytes(16));
            run($this->db, "INSERT OR IGNORE INTO facts VALUES ('library', ?)", [preg_replace('/^(.{8})(.{4})(.{4})(.{4})/', '$1-$2-$3-$4-', $id)]);
        });
    }

    /** SQLite hands the number of a deleted last row to the next one. A phone that was away would take the two for the same thing. */
    private function nextId(string $kind): int
    {
        $last = (int) (one($this->db, 'SELECT id FROM last_ids WHERE kind = ?', [$kind])['id'] ?? 0);
        $top = (int) one($this->db, "SELECT coalesce(max(id), 0) AS id FROM $kind")['id'];
        $id = max($last, $top) + 1;
        run($this->db, 'INSERT OR REPLACE INTO last_ids VALUES (?, ?)', [$kind, $id]);
        return $id;
    }

    public function createUser(string $username, string $hash): int
    {
        return transaction($this->db, function () use ($username, $hash) {
            run($this->db, 'INSERT INTO users (username, password_hash, created_at, admin) VALUES (?, ?, ?, NOT EXISTS (SELECT 1 FROM users))', [$username, $hash, iso()]);
            $id = (int) $this->db->lastInsertId();
            run($this->db, "INSERT INTO collections (user_id, name, is_default) VALUES (?, 'Unsorted', 1)", [$id]);
            return $id;
        });
    }
    public function findUser(string $username): ?array
    {
        return one($this->db, 'SELECT id, username, password_hash AS passwordHash, active FROM users WHERE username = ?', [$username]);
    }
    /** The owner's login. */
    public function findAdmin(): ?array
    {
        return one($this->db, 'SELECT id, username, password_hash AS passwordHash, google_id AS googleId FROM users WHERE admin = 1 ORDER BY id LIMIT 1');
    }
    public function listPeople(): array
    {
        return array_map(fn($p) => [...$p, 'admin' => (bool) $p['admin'], 'active' => (bool) $p['active']], all($this->db,
            'SELECT id, username, google_email AS email, admin, active, (SELECT count(*) FROM marks WHERE user_id = users.id) AS marks FROM users ORDER BY admin DESC, username'));
    }
    /** Turning access off signs the person out everywhere at once. Their marks stay. */
    public function setActive(int $user, bool $active): bool
    {
        return transaction($this->db, function () use ($user, $active) {
            if (!$active) foreach (['sessions', 'devices'] as $t) run($this->db, "DELETE FROM $t WHERE user_id = ?", [$user]);
            return run($this->db, 'UPDATE users SET active = ? WHERE id = ?', [$active, $user])->rowCount() > 0;
        });
    }
    /** Changing a password signs out every phone app, and every session except the one that made the change. */
    public function setPassword(int $user, string $hash, string $keepSession = ''): void
    {
        transaction($this->db, function () use ($user, $hash, $keepSession) {
            run($this->db, 'UPDATE users SET password_hash = ? WHERE id = ?', [$hash, $user]);
            run($this->db, 'DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', [$user, $keepSession]);
            run($this->db, 'DELETE FROM devices WHERE user_id = ?', [$user]);
        });
    }
    public function findGoogleUser(string $googleId): ?array
    {
        return one($this->db, 'SELECT id, username, active FROM users WHERE google_id = ?', [$googleId]);
    }
    public function googleEmail(int $user): ?string
    {
        return one($this->db, 'SELECT google_email AS email FROM users WHERE id = ? AND google_id IS NOT NULL', [$user])['email'] ?? null;
    }
    public function connectGoogle(int $user, ?string $googleId, ?string $email): void
    {
        run($this->db, 'UPDATE users SET google_id = ?, google_email = ? WHERE id = ?', [$googleId, $email, $user]);
    }
    public function addSession(string $hash, int $user, int $expires): void
    {
        run($this->db, 'DELETE FROM sessions WHERE expires_at < ?', [nowMs()]);
        run($this->db, 'INSERT INTO sessions VALUES (?, ?, ?)', [$hash, $user, $expires]);
    }
    public function sessionUser(string $hash): ?array
    {
        return one($this->db, 'SELECT u.id, u.username, u.admin FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1', [$hash, nowMs()]);
    }
    public function dropSession(string $hash): void
    {
        run($this->db, 'DELETE FROM sessions WHERE token_hash = ?', [$hash]);
    }

    public function listCollections(int $user): array
    {
        return array_map(fn($c) => ['id' => $c['id'], 'name' => $c['name'], 'description' => $c['description'], 'color' => $c['color'], 'labelColor' => $c['label_color'], 'isDefault' => (bool) $c['is_default']],
            all($this->db, 'SELECT id, name, description, color, label_color, is_default FROM collections WHERE user_id = ? ORDER BY is_default, name', [$user]));
    }
    private function uniqueName(callable $fn): mixed
    {
        try {
            return $fn();
        } catch (\PDOException $e) {
            if (str_contains($e->getMessage(), 'UNIQUE constraint failed')) throw new HttpError(409, 'You already have a collection with that name.');
            throw $e;
        }
    }
    public function createCollection(int $user, array $c): int
    {
        return $this->uniqueName(fn() => transaction($this->db, function () use ($user, $c) {
            $id = $this->nextId('collections');
            run($this->db, 'INSERT INTO collections (id, user_id, name, description, color, label_color) VALUES (?, ?, ?, ?, ?, ?)', [$id, $user, $c['name'], $c['description'], $c['color'] ?? null, $c['labelColor'] ?? null]);
            return $id;
        }));
    }
    /** Colours left out stay as they are. */
    public function updateCollection(int $user, int $id, array $c): void
    {
        [$set, $values] = self::given($c, ['name' => 'name', 'description' => 'description', 'color' => 'color', 'labelColor' => 'label_color']);
        $n = $this->uniqueName(fn() => run($this->db, "UPDATE collections SET $set WHERE id = ? AND user_id = ? AND is_default = 0", [...$values, $id, $user])->rowCount());
        if (!$n) throw new HttpError(404, "That collection can't be changed.");
    }
    /** What a change sets, without the fields it leaves out. `$columns` gives the column for each field. */
    private static function given(array $change, array $columns): array
    {
        $there = array_filter($columns, fn($field) => array_key_exists($field, $change), ARRAY_FILTER_USE_KEY);
        return [implode(', ', array_map(fn($c) => "$c = ?", $there)), array_map(fn($field) => is_array($change[$field]) ? json($change[$field]) : $change[$field], array_keys($there))];
    }
    private function defaultCollection(int $user): int
    {
        return one($this->db, 'SELECT id FROM collections WHERE user_id = ? AND is_default = 1', [$user])['id'];
    }
    /** Marks are never deleted with a collection: any left without one move to Unsorted. */
    public function deleteCollection(int $user, int $id): void
    {
        transaction($this->db, function () use ($user, $id) {
            if (!run($this->db, 'DELETE FROM collections WHERE id = ? AND user_id = ? AND is_default = 0', [$id, $user])->rowCount()) throw new HttpError(404, "That collection can't be deleted.");
            run($this->db, 'INSERT INTO mark_collections SELECT m.id, ? FROM marks m WHERE m.user_id = ? AND NOT EXISTS (SELECT 1 FROM mark_collections WHERE mark_id = m.id)', [$this->defaultCollection($user), $user]);
        });
    }
    public function setCollections(int $user, int $mark, array $ids): void
    {
        $ids = array_values(array_unique($ids));
        foreach ($ids as $id)
            if (!one($this->db, 'SELECT 1 FROM collections WHERE id = ? AND user_id = ?', [$id, $user])) throw new HttpError(400, 'That collection no longer exists.');
        run($this->db, 'DELETE FROM mark_collections WHERE mark_id = ?', [$mark]);
        foreach ($ids ?: [$this->defaultCollection($user)] as $id) run($this->db, 'INSERT INTO mark_collections VALUES (?, ?)', [$mark, $id]);
    }

    /** What other people have shared with someone. Turning off a person's access also hides what they shared. */
    private static function sharedCollections(int $user): string
    {
        return self::shared('collection_id', $user);
    }
    private static function sharedMarks(int $user): string
    {
        return self::shared('mark_id', $user) . ' UNION SELECT mark_id FROM mark_collections WHERE collection_id IN (' . self::sharedCollections($user) . ')';
    }
    private static function shared(string $column, int $user): string
    {
        return "SELECT s.$column FROM shares s JOIN users o ON o.id = s.owner_id AND o.active = 1 WHERE s.owner_id != $user AND (s.user_id IS NULL OR s.user_id = $user) AND s.$column IS NOT NULL";
    }
    /** For the pictures and documents of a mark m, which anyone who can see the mark can open. */
    private static function canSee(int $user): string
    {
        return "(m.user_id = $user OR m.id IN (" . self::sharedMarks($user) . '))';
    }

    /** `$which` is a condition on the mark m. */
    private function marks(string $which): array
    {
        $group = function (string $sql) use ($which) {
            $out = [];
            foreach (all($this->db, "$sql WHERE $which ORDER BY 2") as $r) {
                $mark = array_shift($r);
                $out[$mark][] = count($r) === 1 ? reset($r) : $r;
            }
            return $out;
        };
        $cols = $group('SELECT x.mark_id, x.collection_id FROM mark_collections x JOIN marks m ON m.id = x.mark_id');
        $pics = $group('SELECT x.mark_id, x.id FROM photos x JOIN marks m ON m.id = x.mark_id');
        $docs = $group('SELECT x.mark_id, x.id, x.name, x.mime, x.size FROM documents x JOIN marks m ON m.id = x.mark_id');
        return array_map(fn($r) => [
            'id' => $r['id'], 'name' => $r['name'], 'type' => $r['type'], 'lat' => (float) $r['lat'], 'lng' => (float) $r['lng'], 'description' => $r['description'],
            'origin' => $r['origin'], 'confirmed' => (bool) $r['confirmed'], 'createdAt' => $r['created_at'], 'updatedAt' => $r['updated_at'],
            'depth' => $r['depth'] === null ? null : (float) $r['depth'], 'notes' => $r['notes'], 'links' => json_decode($r['links'], true), 'extra' => json_decode($r['extra'], true),
            'collectionIds' => $cols[$r['id']] ?? [], 'photoIds' => $pics[$r['id']] ?? [], 'documents' => $docs[$r['id']] ?? [],
        ], all($this->db, "SELECT m.* FROM marks m WHERE $which ORDER BY m.name COLLATE NOCASE"));
    }
    public function listMarks(int $user): array
    {
        return $this->marks("m.user_id = $user");
    }
    /** Only names the collections that are shared too, so that private ones stay private. */
    public function listSharedMarks(int $user): array
    {
        $seen = array_column(all($this->db, self::sharedCollections($user)), 'collection_id');
        $which = 'm.id IN (' . self::sharedMarks($user) . ')';
        $owners = array_column(all($this->db, "SELECT m.id, u.username FROM marks m JOIN users u ON u.id = m.user_id WHERE $which"), 'username', 'id');
        return array_map(fn($m) => [...$m, 'collectionIds' => array_values(array_intersect($m['collectionIds'], $seen)), 'owner' => $owners[$m['id']] ?? ''], $this->marks($which));
    }
    public function listSharedCollections(int $user): array
    {
        return array_map(fn($c) => [...$c, 'isDefault' => false], all($this->db,
            'SELECT c.id, c.name, c.description, c.color, c.label_color AS labelColor, u.username AS owner FROM collections c JOIN users u ON u.id = c.user_id WHERE c.id IN (' . self::sharedCollections($user) . ') ORDER BY c.name'));
    }
    public function getMark(int $user, int $id): array
    {
        return $this->marks("m.user_id = $user AND m.id = $id")[0] ?? throw new HttpError(404, 'That mark no longer exists.');
    }
    public function createMark(int $user, array $m, ?string $createdAt = null, ?string $updatedAt = null): int
    {
        return transaction($this->db, function () use ($user, $m, $createdAt, $updatedAt) {
            $created = $createdAt ?? iso();
            $id = $this->nextId('marks');
            run($this->db, 'INSERT INTO marks (id, user_id, name, type, lat, lng, description, origin, confirmed, created_at, updated_at, depth, notes, links, extra) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [$id, $user, $m['name'], $m['type'], $m['lat'], $m['lng'], $m['description'], $m['origin'], $m['confirmed'], $created, $updatedAt ?? $created,
                    $m['depth'] ?? null, $m['notes'] ?? '', json($m['links'] ?? []), json($m['extra'] ?? [])]);
            $this->setCollections($user, $id, $m['collectionIds']);
            return $id;
        });
    }
    /** Depth, notes, links and extra details left out stay as they are. */
    public function updateMark(int $user, int $id, array $m): void
    {
        transaction($this->db, function () use ($user, $id, $m) {
            $fields = ['name', 'type', 'lat', 'lng', 'description', 'origin', 'confirmed', 'depth', 'notes', 'links', 'extra'];
            [$set, $values] = self::given($m, array_combine($fields, $fields));
            $n = run($this->db, "UPDATE marks SET $set, updated_at = ? WHERE id = ? AND user_id = ?", [...$values, iso(), $id, $user])->rowCount();
            if (!$n) throw new HttpError(404, 'That mark no longer exists.');
            $this->setCollections($user, $id, $m['collectionIds']);
        });
    }
    /** A second mark like the first, with its own copies of the photos and documents. Without a collection, it joins the same ones. */
    public function copyMark(int $user, int $id, ?int $collection = null): int
    {
        return transaction($this->db, function () use ($user, $id, $collection) {
            $m = $this->getMark($user, $id);
            $made = $this->createMark($user, [...$m, 'name' => copyName($m['name']), 'collectionIds' => $collection === null ? $m['collectionIds'] : [$collection]]);
            foreach ($m['photoIds'] as $p) run($this->db, 'INSERT INTO photos (id, mark_id, mime, image, thumb) SELECT ?, ?, mime, image, thumb FROM photos WHERE id = ?', [$this->nextId('photos'), $made, $p]);
            foreach ($m['documents'] as $d) run($this->db, 'INSERT INTO documents (id, mark_id, name, mime, size, data) SELECT ?, ?, name, mime, size, data FROM documents WHERE id = ?', [$this->nextId('documents'), $made, $d['id']]);
            return $made;
        });
    }
    public function deleteMark(int $user, int $id): void
    {
        if (!run($this->db, 'DELETE FROM marks WHERE id = ? AND user_id = ?', [$id, $user])->rowCount()) throw new HttpError(404, 'That mark no longer exists.');
    }

    public function addPhoto(int $mark, array $p): int
    {
        return transaction($this->db, function () use ($mark, $p) {
            $id = $this->nextId('photos');
            run($this->db, 'INSERT INTO photos (id, mark_id, mime, image, thumb) VALUES (?, ?, ?, ?, ?)', [$id, $mark, $p['mime'], new Blob($p['image']), new Blob($p['thumb'])]);
            return $id;
        });
    }
    /** `$part` is image or thumb, so that a list of small pictures doesn't read every large one. */
    public function getPhoto(int $user, int $id, string $part = 'image'): array
    {
        $part = $part === 'thumb' ? 'thumb' : 'image';
        return one($this->db, "SELECT p.mime, p.$part AS data FROM photos p JOIN marks m ON m.id = p.mark_id WHERE p.id = ? AND " . self::canSee($user), [$id])
            ?? throw new HttpError(404, 'That photo no longer exists.');
    }
    public function photoMime(int $user, int $id): string
    {
        return one($this->db, 'SELECT p.mime FROM photos p JOIN marks m ON m.id = p.mark_id WHERE p.id = ? AND ' . self::canSee($user), [$id])['mime'] ?? throw new HttpError(404, 'That photo no longer exists.');
    }
    private function deleteOwned(string $table, string $label, int $user, int $id): void
    {
        if (!run($this->db, "DELETE FROM $table WHERE id = ? AND mark_id IN (SELECT id FROM marks WHERE user_id = ?)", [$id, $user])->rowCount()) throw new HttpError(404, "That $label no longer exists.");
    }
    public function deletePhoto(int $user, int $id): void
    {
        $this->deleteOwned('photos', 'photo', $user, $id);
    }
    public function addDocument(int $mark, array $d): array
    {
        return transaction($this->db, function () use ($mark, $d) {
            $id = $this->nextId('documents');
            $size = strlen($d['data']);
            run($this->db, 'INSERT INTO documents (id, mark_id, name, mime, size, data) VALUES (?, ?, ?, ?, ?, ?)', [$id, $mark, $d['name'], $d['mime'], $size, new Blob($d['data'])]);
            return ['id' => $id, 'name' => $d['name'], 'mime' => $d['mime'], 'size' => $size];
        });
    }
    public function getDocument(int $user, int $id): array
    {
        return one($this->db, 'SELECT d.name, d.mime, d.data FROM documents d JOIN marks m ON m.id = d.mark_id WHERE d.id = ? AND ' . self::canSee($user), [$id])
            ?? throw new HttpError(404, 'That document no longer exists.');
    }
    public function deleteDocument(int $user, int $id): void
    {
        $this->deleteOwned('documents', 'document', $user, $id);
    }

    public function addDevice(int $user, string $name): string
    {
        $token = newToken();
        run($this->db, 'INSERT INTO devices (user_id, token_hash, name, created_at, seen_at) VALUES (?, ?, ?, ?, ?)', [$user, hashToken($token), $name, iso(), iso()]);
        return $token;
    }
    /** Doesn't expire. It ends when the person removes the device, signs out on it or changes their password. */
    public function findDevice(string $token): ?array
    {
        $row = one($this->db, 'SELECT d.id AS device, d.seen_at AS seen, u.id, u.username, u.admin FROM devices d JOIN users u ON u.id = d.user_id WHERE d.token_hash = ? AND u.active = 1', [hashToken($token)]);
        if ($row && nowMs() - (parseDate($row['seen']) ?? 0) > 60_000) run($this->db, 'UPDATE devices SET seen_at = ? WHERE id = ?', [iso(), $row['device']]);
        return $row;
    }
    public function listDevices(int $user): array
    {
        return all($this->db, 'SELECT id, name, created_at AS createdAt, seen_at AS seenAt FROM devices WHERE user_id = ? ORDER BY seen_at DESC', [$user]);
    }
    public function removeDevice(int $user, int $id): bool
    {
        return run($this->db, 'DELETE FROM devices WHERE id = ? AND user_id = ?', [$id, $user])->rowCount() > 0;
    }

    /** Chat apps can add to the end of a link, such as a full stop or their own tracking, so only a token's own 43 characters count. */
    private static function inviteHash(mixed $token): string
    {
        return hashToken(is_string($token) ? substr($token, 0, 43) : '');
    }
    public function openInvite(mixed $token): ?int
    {
        return one($this->db, 'SELECT id FROM invites WHERE token_hash = ? AND used_by IS NULL AND expires_at > ?', [self::inviteHash($token), nowMs()])['id'] ?? null;
    }
    /** The number of an invite that's been used. Cancelled and expired ones are deleted, so they can't be told from a wrong link. */
    public function usedInvite(mixed $token): ?int
    {
        return one($this->db, 'SELECT id FROM invites WHERE token_hash = ? AND used_by IS NOT NULL', [self::inviteHash($token)])['id'] ?? null;
    }
    public function createInvite(string $note): array
    {
        $token = newToken();
        $now = nowMs();
        $expires = $now + 7 * 86400_000;
        $this->dropExpiredInvites();
        run($this->db, 'INSERT INTO invites (token_hash, token, note, created_at, expires_at) VALUES (?, ?, ?, ?, ?)', [hashToken($token), $token, $note, $now, $expires]);
        return ['token' => $token, 'expiresAt' => $expires];
    }
    private function dropExpiredInvites(): void
    {
        run($this->db, 'DELETE FROM invites WHERE used_by IS NULL AND expires_at <= ?', [nowMs()]);
    }
    /** Unused invites, with their links so that the admin can copy one again. */
    public function pendingInvites(): array
    {
        $this->dropExpiredInvites();
        return all($this->db, 'SELECT id, note, expires_at AS expiresAt, token FROM invites WHERE used_by IS NULL ORDER BY id DESC');
    }
    public function cancelInvite(int $id): bool
    {
        return run($this->db, 'DELETE FROM invites WHERE id = ? AND used_by IS NULL', [$id])->rowCount() > 0;
    }
    /** Makes the login and uses up the invite together, so one link can never let in two people. */
    public function acceptInvite(mixed $token, callable $makeUser): ?int
    {
        return transaction($this->db, function () use ($token, $makeUser) {
            $invite = $this->openInvite($token);
            if ($invite === null) return null;
            $id = $makeUser();
            run($this->db, 'UPDATE invites SET used_by = ?, token = NULL WHERE id = ?', [$id, $invite]);
            return $id;
        });
    }

    public function library(): string
    {
        return one($this->db, "SELECT value FROM facts WHERE name = 'library'")['value'];
    }
    public function made(int $user, string $key): ?int
    {
        return one($this->db, 'SELECT id FROM sync_keys WHERE user_id = ? AND key = ?', [$user, $key])['id'] ?? null;
    }
    /** Makes something once per key. A phone that lost the reply asks again with the same key and gets the one it already made. */
    public function once(int $user, string $key, callable $make): int
    {
        return transaction($this->db, function () use ($user, $key, $make) {
            $id = $this->made($user, $key);
            if ($id === null) {
                $id = $make();
                run($this->db, 'INSERT INTO sync_keys VALUES (?, ?, ?)', [$user, $key, $id]);
            }
            return $id;
        });
    }
}
