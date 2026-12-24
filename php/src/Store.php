<?php
declare(strict_types=1);
namespace OpenMarks;

/** The marks and everyone's logins. The tables are the same as in server/db.ts, so a library can move between the two. */
final class Store extends Accounts
{
    private const SCHEMA = <<<'SQL'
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
SQL;

    protected function current(): bool
    {
        return parent::current() && $this->hasTable('documents') && $this->hasTable('public_links') && $this->hasColumn('depth', 'marks') && $this->hasColumn('color', 'collections');
    }
    protected function prepare(): void
    {
        $this->db->exec(self::SCHEMA);
        if (!$this->hasColumn('depth', 'marks')) $this->db->exec("ALTER TABLE marks ADD COLUMN depth REAL; ALTER TABLE marks ADD COLUMN notes TEXT NOT NULL DEFAULT '';
                ALTER TABLE marks ADD COLUMN links TEXT NOT NULL DEFAULT '[]'; ALTER TABLE marks ADD COLUMN extra TEXT NOT NULL DEFAULT '[]'");
        if (!$this->hasColumn('color', 'collections')) $this->db->exec('ALTER TABLE collections ADD COLUMN color TEXT; ALTER TABLE collections ADD COLUMN label_color TEXT');
    }
    /** Marks that belong nowhere else go in a collection of their own. */
    protected function welcome(int $user): void
    {
        run($this->db, "INSERT INTO collections (user_id, name, is_default) VALUES (?, 'Unsorted', 1)", [$user]);
    }

    public function listPeople(): array
    {
        return array_map(fn($p) => [...$p, 'admin' => (bool) $p['admin'], 'active' => (bool) $p['active']], all($this->db,
            'SELECT id, username, google_email AS email, admin, active, (SELECT count(*) FROM marks WHERE user_id = users.id) AS marks FROM users ORDER BY admin DESC, username'));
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
}
