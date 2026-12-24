<?php
declare(strict_types=1);
namespace OpenSurvey;

use OpenMarks\{Accounts, Blob, HttpError};
use function OpenMarks\{all, iso, json, one, run, transaction};

/**
 * The survey database: targets, categories, surveys and what is known about each. Everyone with a login works on the same records.
 *
 * Every change gets the next number, its revision. A browser or phone keeps its own copy, and asks only for what is newer.
 */
final class Records extends Accounts
{
    private const SCHEMA = <<<'SQL'
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  parent_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
  -- 1 is a main category. 2 (groups) and 3 (kinds) both belong to a main category, so every group can hold every kind.
  level INTEGER NOT NULL CHECK (level IN (1, 2, 3)),
  name TEXT NOT NULL COLLATE NOCASE, color TEXT, position INTEGER NOT NULL DEFAULT 0,
  -- A main category can take its second level from each target's source, and its third from its ranking, in place of its own lists.
  second TEXT NOT NULL DEFAULT 'own', third TEXT NOT NULL DEFAULT 'own',
  rev INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS category_names ON categories(coalesce(parent_id, 0), level, name);
CREATE TABLE IF NOT EXISTS surveys (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, area TEXT NOT NULL DEFAULT '', person TEXT NOT NULL DEFAULT '', organisation TEXT NOT NULL DEFAULT '', vessel TEXT NOT NULL DEFAULT '',
  technology TEXT NOT NULL DEFAULT 'other', surveyed_from TEXT, surveyed_to TEXT, description TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', color TEXT,
  details TEXT NOT NULL DEFAULT '[]', links TEXT NOT NULL DEFAULT '[]', boundary TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, created_by TEXT NOT NULL, updated_by TEXT NOT NULL, rev INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS surveys_rev ON surveys(rev);
CREATE TABLE IF NOT EXISTS datasets (
  id INTEGER PRIMARY KEY, survey_id INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE, name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('depth', 'value', 'image')), state TEXT NOT NULL DEFAULT 'loading',
  -- What the browser that loaded it worked out: extent, zooms, columns, numbers and the file it came from.
  facts TEXT NOT NULL DEFAULT '{}', boundary TEXT, bytes INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT NOT NULL, rev INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS datasets_rev ON datasets(rev);
CREATE INDEX IF NOT EXISTS datasets_survey ON datasets(survey_id);
CREATE TABLE IF NOT EXISTS targets (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, lat REAL NOT NULL CHECK (lat BETWEEN -90 AND 90), lng REAL NOT NULL CHECK (lng BETWEEN -180 AND 180), depth REAL,
  category_id INTEGER REFERENCES categories(id), group_id INTEGER REFERENCES categories(id), kind_id INTEGER REFERENCES categories(id),
  survey_id INTEGER REFERENCES surveys(id), source TEXT NOT NULL DEFAULT '', ranking INTEGER NOT NULL DEFAULT 0,
  outcome TEXT NOT NULL DEFAULT '' CHECK (outcome IN ('', 'wreck', 'reef', 'rock', 'nothing')), not_wreck INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', links TEXT NOT NULL DEFAULT '[]', extra TEXT NOT NULL DEFAULT '[]',
  -- How it was when it first arrived. Never changed.
  first TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, created_by TEXT NOT NULL, updated_by TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, rev INTEGER NOT NULL,
  CHECK (NOT (outcome = 'wreck' AND not_wreck = 1))
);
CREATE INDEX IF NOT EXISTS targets_rev ON targets(rev, id);
CREATE INDEX IF NOT EXISTS targets_survey ON targets(survey_id);
CREATE INDEX IF NOT EXISTS targets_category ON targets(category_id);
CREATE INDEX IF NOT EXISTS targets_group ON targets(group_id);
CREATE INDEX IF NOT EXISTS targets_kind ON targets(kind_id);
CREATE TABLE IF NOT EXISTS changes (
  id INTEGER PRIMARY KEY, target_id INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE, batch INTEGER NOT NULL, at TEXT NOT NULL, by TEXT NOT NULL, was TEXT NOT NULL, now TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS changes_target ON changes(target_id);
CREATE INDEX IF NOT EXISTS changes_batch ON changes(batch);
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY, target_id INTEGER REFERENCES targets(id) ON DELETE CASCADE, survey_id INTEGER REFERENCES surveys(id) ON DELETE CASCADE,
  mime TEXT NOT NULL, image BLOB NOT NULL, thumb BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_target ON photos(target_id);
CREATE INDEX IF NOT EXISTS photos_survey ON photos(survey_id);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY, target_id INTEGER REFERENCES targets(id) ON DELETE CASCADE, survey_id INTEGER REFERENCES surveys(id) ON DELETE CASCADE,
  name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS documents_target ON documents(target_id);
CREATE INDEX IF NOT EXISTS documents_survey ON documents(survey_id);
-- The mark in OpenMarks that a target was published as.
CREATE TABLE IF NOT EXISTS published (target_id INTEGER PRIMARY KEY REFERENCES targets(id) ON DELETE CASCADE, mark_id INTEGER NOT NULL, mark_updated TEXT NOT NULL, at TEXT NOT NULL,
  -- Photos already sent, and how many times the mark has been made, because someone may delete it there.
  photos TEXT NOT NULL DEFAULT '[]', times INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS gone (kind TEXT NOT NULL, id INTEGER NOT NULL, rev INTEGER NOT NULL, PRIMARY KEY (kind, id));
SQL;
    /** The field names a browser uses, with the column each is kept in. */
    private const TARGET = ['name' => 'name', 'lat' => 'lat', 'lng' => 'lng', 'depth' => 'depth', 'categoryId' => 'category_id', 'groupId' => 'group_id', 'kindId' => 'kind_id', 'surveyId' => 'survey_id',
        'source' => 'source', 'ranking' => 'ranking', 'outcome' => 'outcome', 'notWreck' => 'not_wreck', 'description' => 'description', 'notes' => 'notes', 'links' => 'links', 'extra' => 'extra', 'deleted' => 'deleted'];
    private const SURVEY = ['name' => 'name', 'area' => 'area', 'person' => 'person', 'organisation' => 'organisation', 'vessel' => 'vessel', 'technology' => 'technology', 'surveyedFrom' => 'surveyed_from',
        'surveyedTo' => 'surveyed_to', 'description' => 'description', 'notes' => 'notes', 'color' => 'color', 'details' => 'details', 'links' => 'links', 'boundary' => 'boundary'];

    protected function current(): bool
    {
        return parent::current() && $this->hasTable('gone') && $this->hasColumn('role');
    }
    protected function prepare(): void
    {
        $this->db->exec(self::SCHEMA);
        if (!$this->hasColumn('role')) $this->db->exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'editor'");
        if (!one($this->db, "SELECT 1 FROM facts WHERE name = 'rev'")) {
            run($this->db, "INSERT INTO facts VALUES ('rev', '0')");
            $this->startingCategories();
        }
    }
    /** What a new database starts with. All of it can be changed. */
    private function startingCategories(): void
    {
        $start = [
            ['Wrecks', '#26323d', 'own', 'own', [['Checked wrecks', '#1d9a4c'], ['To be checked', '#f2c200'], ['Lost generally in this area', '#7b3fb5']], ['Iron or steel', 'Steam driven equipment', 'Larger wooden']],
            ['Dive sites', '#c8281e', 'own', 'own', [['Named sites', null], ['Potential sites', '#e08a7f']], ['Walls', 'Reefs', 'Rocks or pinnacles']],
            ['Surveys or potential sites', '#0a66c2', 'source', 'ranking', [], []],
            ['Fishing and spearing', '#c25a00', 'source', 'own', [], []],
            ['Not wrecks or cleared', '#7a8894', 'source', 'ranking', [], []],
        ];
        foreach ($start as $i => [$name, $color, $second, $third, $groups, $kinds]) {
            $main = $this->addCategory(['name' => $name, 'color' => $color, 'second' => $second, 'third' => $third, 'position' => $i], null, 1);
            foreach ($groups as $n => [$group, $shade]) $this->addCategory(['name' => $group, 'color' => $shade, 'position' => $n], $main, 2);
            foreach ($kinds as $n => $kind) $this->addCategory(['name' => $kind, 'position' => $n], $main, 3);
        }
    }

    /** The number of the change being made. Only inside a transaction, so numbers are used in the order they're saved. */
    private function nextRev(): int
    {
        run($this->db, "UPDATE facts SET value = CAST(value AS INTEGER) + 1 WHERE name = 'rev'");
        return $this->rev();
    }
    private function rev(): int
    {
        return (int) one($this->db, "SELECT value FROM facts WHERE name = 'rev'")['value'];
    }
    private function forget(string $kind, int $id): void
    {
        run($this->db, 'INSERT OR REPLACE INTO gone VALUES (?, ?, ?)', [$kind, $id, $this->nextRev()]);
    }
    public function fact(string $name): ?string
    {
        return one($this->db, 'SELECT value FROM facts WHERE name = ?', [$name])['value'] ?? null;
    }
    public function setFact(string $name, ?string $value): void
    {
        if ($value === null) run($this->db, 'DELETE FROM facts WHERE name = ?', [$name]);
        else run($this->db, 'INSERT OR REPLACE INTO facts VALUES (?, ?)', [$name, $value]);
    }

    // People

    public function listPeople(): array
    {
        return array_map(fn($p) => [...$p, 'admin' => (bool) $p['admin'], 'active' => (bool) $p['active']],
            all($this->db, 'SELECT id, username, google_email AS email, admin, active, role, 0 AS marks FROM users ORDER BY admin DESC, username'));
    }
    /** Admins can always change things. */
    public function canEdit(int $user): bool
    {
        $u = one($this->db, 'SELECT admin, role FROM users WHERE id = ?', [$user]);
        return $u && ($u['admin'] || $u['role'] === 'editor');
    }
    public function setRole(int $user, string $role): bool
    {
        return run($this->db, 'UPDATE users SET role = ? WHERE id = ?', [$role, $user])->rowCount() > 0;
    }

    // What browsers and phones keep a copy of

    /**
     * Everything that changed after revision `$since`, up to `$to`. Targets come `$limit` at a time, continuing after `$after`, which is [revision, id].
     * Something that changes again while the pages are being read has a revision past `$to`, so it comes the next time.
     */
    public function changes(int $since, ?int $to, ?array $after, int $limit): array
    {
        $now = $this->rev();
        // A copy from the future belongs to a database that has since been put back from a backup. It has to start again.
        if ($since > $now) return ['library' => $this->library(), 'restart' => true];
        $to = min($to ?? $now, $now);
        [$rev, $id] = $after ?? [$since, PHP_INT_MAX];
        $rows = all($this->db, 'SELECT * FROM targets WHERE (rev, id) > (?, ?) AND rev <= ? ORDER BY rev, id LIMIT ?', [$rev, $id, $to, $limit]);
        $last = $rows ? end($rows) : null;
        $out = ['library' => $this->library(), 'rev' => $to, 'next' => count($rows) === $limit ? [$last['rev'], $last['id']] : null, 'targets' => $this->rows($rows, $since)];
        if ($after) return $out;
        $new = fn(string $table) => all($this->db, "SELECT * FROM $table WHERE rev > ? AND rev <= ?", [$since, $to]);
        return [...$out, 'total' => (int) one($this->db, 'SELECT count(*) AS n FROM targets WHERE rev > ? AND rev <= ?', [$since, $to])['n'],
            'categories' => array_map(self::category(...), $new('categories')), 'surveys' => array_map($this->survey(...), $new('surveys')), 'datasets' => array_map(self::dataset(...), $new('datasets')),
            'gone' => $since ? array_map(fn($g) => [$g['kind'], $g['id']], $new('gone')) : []];
    }
    /** Targets as short lists, because there can be a hundred thousand. The order is the one in web/src/library.ts. */
    private function rows(array $rows, int $since): array
    {
        if (!$rows) return [];
        $ids = implode(',', array_column($rows, 'id'));
        $photos = $documents = [];
        foreach (all($this->db, "SELECT target_id, id FROM photos WHERE target_id IN ($ids) ORDER BY id") as $p) $photos[$p['target_id']][] = $p['id'];
        foreach (all($this->db, "SELECT target_id, id, name, mime, size FROM documents WHERE target_id IN ($ids) ORDER BY id") as $d) $documents[$d['target_id']][] = array_slice($d, 1);
        $published = array_column(all($this->db, "SELECT target_id, at FROM published WHERE target_id IN ($ids)"), 'at', 'target_id');
        $out = [];
        foreach ($rows as $r) {
            if ($r['deleted']) {
                // Not worth mentioning to someone who never had it.
                if ($since) $out[] = [$r['id'], null];
                continue;
            }
            $out[] = [$r['id'], $r['name'], (float) $r['lat'], (float) $r['lng'], $r['depth'] === null ? null : (float) $r['depth'], $r['category_id'], $r['group_id'], $r['kind_id'], $r['survey_id'], $r['source'], $r['ranking'],
                $r['outcome'], $r['not_wreck'], $r['description'], $r['notes'], json_decode($r['links']), json_decode($r['extra']), json_decode($r['first']), $r['created_at'], $r['updated_at'], $r['created_by'], $r['updated_by'],
                $photos[$r['id']] ?? [], $documents[$r['id']] ?? [], $published[$r['id']] ?? null];
        }
        return $out;
    }
    private static function category(array $c): array
    {
        return ['id' => $c['id'], 'parentId' => $c['parent_id'], 'level' => $c['level'], 'name' => $c['name'], 'color' => $c['color'], 'position' => $c['position'], 'second' => $c['second'], 'third' => $c['third']];
    }
    private function survey(array $s): array
    {
        $out = ['id' => $s['id']];
        foreach (self::SURVEY as $field => $column) $out[$field] = in_array($field, ['details', 'links', 'boundary'], true) ? json_decode($s[$column] ?? 'null') : $s[$column];
        return [...$out, 'createdAt' => $s['created_at'], 'updatedAt' => $s['updated_at'], 'createdBy' => $s['created_by'], 'updatedBy' => $s['updated_by'],
            'photoIds' => array_column(all($this->db, 'SELECT id FROM photos WHERE survey_id = ? ORDER BY id', [$s['id']]), 'id'),
            'documents' => all($this->db, 'SELECT id, name, mime, size FROM documents WHERE survey_id = ? ORDER BY id', [$s['id']])];
    }
    private static function dataset(array $d): array
    {
        return ['id' => $d['id'], 'surveyId' => $d['survey_id'], 'name' => $d['name'], 'kind' => $d['kind'], 'state' => $d['state'], 'bytes' => $d['bytes'], 'createdAt' => $d['created_at'], 'createdBy' => $d['created_by'],
            'boundary' => json_decode($d['boundary'] ?? 'null'), 'facts' => json_decode($d['facts'])];
    }

    // Categories

    public function addCategory(array $c, ?int $parent, int $level): int
    {
        return transaction($this->db, function () use ($c, $parent, $level) {
            if (($parent === null) !== ($level === 1)) throw new HttpError(400, 'Choose the main category it goes in.');
            if ($parent !== null && (one($this->db, 'SELECT level FROM categories WHERE id = ?', [$parent])['level'] ?? null) !== 1) throw new HttpError(404, 'That category no longer exists.');
            $id = $this->nextId('categories');
            $position = $c['position'] ?? (int) one($this->db, 'SELECT coalesce(max(position), -1) + 1 AS n FROM categories WHERE parent_id IS ? AND level = ?', [$parent, $level])['n'];
            $this->uniqueName(fn() => run($this->db, 'INSERT INTO categories (id, parent_id, level, name, color, position, second, third, rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [$id, $parent, $level, $c['name'] ?? '', $c['color'] ?? null, $position, $c['second'] ?? 'own', $c['third'] ?? 'own', $this->nextRev()]));
            return $id;
        });
    }
    private function uniqueName(callable $fn): mixed
    {
        try {
            return $fn();
        } catch (\PDOException $e) {
            if (str_contains($e->getMessage(), 'UNIQUE constraint failed')) throw new HttpError(409, "There's already a category with that name there.");
            throw $e;
        }
    }
    public function updateCategory(int $id, array $c): void
    {
        transaction($this->db, function () use ($id, $c) {
            $set = implode(', ', array_map(fn($f) => "$f = ?", array_keys($c)));
            $n = $c ? $this->uniqueName(fn() => run($this->db, "UPDATE categories SET $set, rev = ? WHERE id = ?", [...array_values($c), $this->nextRev(), $id])->rowCount()) : 1;
            if (!$n) throw new HttpError(404, 'That category no longer exists.');
        });
    }
    /** Only an empty main category can go, so that nobody loses track of thousands of targets at once. Targets in a group or kind just leave it. */
    public function deleteCategory(int $id, string $by): void
    {
        transaction($this->db, function () use ($id, $by) {
            $c = one($this->db, 'SELECT level, name FROM categories WHERE id = ?', [$id]) ?? throw new HttpError(404, 'That category no longer exists.');
            $column = ['', 'category_id', 'group_id', 'kind_id'][$c['level']];
            $field = array_search($column, self::TARGET, true);
            $in = array_column(all($this->db, "SELECT id FROM targets WHERE $column = ? AND deleted = 0", [$id]), 'id');
            if ($c['level'] === 1 && $in) throw new HttpError(409, count($in) . (count($in) === 1 ? ' target is' : ' targets are') . " in {$c['name']}. Move them first.");
            if ($in) $this->change(array_map(fn($t) => ['id' => $t, 'set' => [$field => null]], $in), $by);
            // Deleted targets still point at it, and would stop it from going.
            foreach (['category_id', 'group_id', 'kind_id'] as $col) run($this->db, "UPDATE targets SET $col = NULL WHERE $col = ? OR $col IN (SELECT id FROM categories WHERE parent_id = ?)", [$id, $id]);
            foreach (all($this->db, 'SELECT id FROM categories WHERE id = ? OR parent_id = ?', [$id, $id]) as $k) $this->forget('category', $k['id']);
            run($this->db, 'DELETE FROM categories WHERE id = ?', [$id]);
        });
    }
    /** @var array<int, array>|null */
    private ?array $tree = null;
    private function tree(): array
    {
        return $this->tree ??= array_column(all($this->db, 'SELECT * FROM categories'), null, 'id');
    }
    /**
     * Keeps a target's three levels consistent. Moving to another main category carries the group and kind along where that category has ones of the
     * same name, and otherwise clears them. What they were stays in the target's history. The source and ranking belong to the target, so they always stay.
     */
    private function filed(array $now, array $set): array
    {
        if (!array_intersect_key($set, ['categoryId' => 1, 'groupId' => 1, 'kindId' => 1])) return $set;
        $tree = $this->tree();
        $next = [...$now, ...$set];
        $main = $next['categoryId'];
        if ($main !== null && ($tree[$main]['level'] ?? null) !== 1) throw new HttpError(400, 'That category no longer exists.');
        foreach (['groupId' => 2, 'kindId' => 3] as $field => $level) {
            $c = $next[$field];
            if ($c === null || ($tree[$c]['parent_id'] ?? null) === $main && $tree[$c]['level'] === $level) continue;
            if (array_key_exists($field, $set) && $set[$field] !== null) throw new HttpError(400, "That group isn't in that category.");
            $set[$field] = null;
            foreach ($tree as $k) if ($main !== null && $k['parent_id'] === $main && $k['level'] === $level && mb_strtolower($k['name']) === mb_strtolower($tree[$c]['name'] ?? '')) $set[$field] = $k['id'];
        }
        return $set;
    }
    private function path(array $t): string
    {
        $tree = $this->tree();
        return implode(' / ', array_filter(array_map(fn($f) => $tree[$t[$f] ?? 0]['name'] ?? null, ['categoryId', 'groupId', 'kindId'])));
    }

    // Targets

    private static function target(array $row): array
    {
        $out = [];
        foreach (self::TARGET as $field => $column) $out[$field] = match ($field) {
            'links', 'extra' => json_decode($row[$column], true), 'notWreck', 'deleted' => (bool) $row[$column],
            'lat', 'lng' => (float) $row[$column], 'depth' => $row[$column] === null ? null : (float) $row[$column], default => $row[$column],
        };
        return $out;
    }
    private static function same(mixed $a, mixed $b): bool
    {
        // Browsers write 5.0 as 5. Text is never compared as numbers.
        return (is_int($a) || is_float($a)) && (is_int($b) || is_float($b)) ? (float) $a === (float) $b : (is_array($a) ? $a == $b : $a === $b);
    }
    private static function plain(mixed $v): mixed
    {
        return is_array($v) ? json($v) : $v;
    }
    private function checkSurvey(?int $id): void
    {
        if ($id !== null && !one($this->db, 'SELECT 1 FROM surveys WHERE id = ?', [$id])) throw new HttpError(400, 'That survey no longer exists.');
    }

    /** Makes many targets at once. A list sent again with the same key, after a lost reply, gives the same numbers and makes nothing. @return int[] */
    public function addTargets(array $targets, string $by, int $user, string $key): array
    {
        return transaction($this->db, function () use ($targets, $by, $user, $key) {
            $first = $this->made($user, $key);
            if ($first !== null) return range($first, $first + count($targets) - 1);
            $id = $first = $this->nextId('targets');
            $rev = $this->nextRev();
            $now = iso();
            $columns = array_diff(array_values(self::TARGET), ['deleted']);
            $names = array_diff(array_keys(self::TARGET), ['deleted']);
            $insert = $this->db->prepare('INSERT INTO targets (id, ' . implode(', ', $columns) . ', first, created_at, updated_at, created_by, updated_by, rev) VALUES (' . implode(', ', array_fill(0, count($columns) + 7, '?')) . ')');
            $blank = ['depth' => null, 'categoryId' => null, 'groupId' => null, 'kindId' => null, 'surveyId' => null, 'source' => '', 'ranking' => 0, 'outcome' => '', 'notWreck' => false, 'description' => '', 'notes' => '', 'links' => [], 'extra' => []];
            $surveys = [];
            foreach ($targets as ['fields' => $f, 'createdAt' => $at, 'from' => $from]) {
                foreach (['name', 'lat', 'lng'] as $must) if (!array_key_exists($must, $f)) throw new HttpError(400, 'Every target needs a name and a position.');
                $t = [...$blank, ...$f];
                $t = [...$t, ...$this->filed([...$blank], $t)];
                self::noContradiction($t);
                if (!isset($surveys[$t['surveyId'] ?? 0])) $this->checkSurvey($t['surveyId']);
                $surveys[$t['surveyId'] ?? 0] = true;
                // Kept for good, so what a target was called and where it came from can always be looked up.
                $begin = json([...array_filter(['name' => $t['name'], 'lat' => $t['lat'], 'lng' => $t['lng'], 'category' => $this->path($t), 'source' => $t['source'], 'ranking' => $t['ranking'], 'depth' => $t['depth']], fn($v) => $v !== '' && $v !== null && $v !== 0), ...$from]);
                $row = [$id++, ...array_map(fn($n) => self::plain($t[$n]), $names), $begin, $at ?? $now, $now, $by, $by, $rev];
                foreach (array_values($row) as $i => $v) $insert->bindValue($i + 1, is_bool($v) ? (int) $v : (is_float($v) ? sprintf('%.17g', $v) : $v), is_int($v) || is_bool($v) ? \PDO::PARAM_INT : ($v === null ? \PDO::PARAM_NULL : \PDO::PARAM_STR));
                $insert->execute();
            }
            run($this->db, 'INSERT OR REPLACE INTO last_ids VALUES (?, ?)', ['targets', $id - 1]);
            run($this->db, 'INSERT INTO sync_keys VALUES (?, ?, ?)', [$user, $key, $first]);
            return range($first, $id - 1);
        });
    }
    private static function noContradiction(array $t): void
    {
        if ($t['outcome'] === 'wreck' && $t['notWreck']) throw new HttpError(400, "A target can't be a wreck and confirmed as not a wreck.");
    }

    /**
     * Changes many targets at once, each `['id' =>, 'set' => [...], 'was' => [...]]`. Where `was` gives the value someone was looking at, and it has been
     * changed since by someone else, that field is left alone and reported. Everything done together can be undone together, by its batch number.
     */
    public function change(array $changes, string $by, ?int $user = null, ?string $key = null): array
    {
        return transaction($this->db, function () use ($changes, $by, $user, $key) {
            // The first try may have worked and only its reply been lost. Trying again must not look like someone else's change.
            if ($key !== null && ($batch = $this->made($user, $key)) !== null) return ['batch' => $batch, 'changed' => 0, 'conflicts' => [], 'missing' => []];
            $rev = $this->nextRev();
            $now = iso();
            $batch = (int) one($this->db, 'SELECT coalesce(max(batch), 0) + 1 AS n FROM changes')['n'];
            $changed = 0;
            $conflicts = $missing = $surveys = [];
            $find = $this->db->prepare('SELECT * FROM targets WHERE id = ?');
            foreach ($changes as $c) {
                [$id, $set, $was] = [$c['id'], $c['set'], $c['was'] ?? []];
                $find->execute([$id]);
                $row = $find->fetch();
                $find->closeCursor();
                if (!$row || ($row['deleted'] && ($set['deleted'] ?? null) !== false)) {
                    $missing[] = $id;
                    continue;
                }
                $old = self::target($row);
                $clash = array_values(array_filter(array_keys($set), fn($f) => array_key_exists($f, $was) && !self::same($old[$f], $was[$f]) && !self::same($old[$f], $set[$f])));
                if ($clash) {
                    $conflicts[] = ['id' => $id, 'name' => $old['name'], 'fields' => $clash];
                    $set = array_diff_key($set, array_flip($clash));
                }
                $set = $this->filed($old, $set);
                // A wreck can't also be confirmed as not one, so whichever is set last decides.
                if (($set['outcome'] ?? '') === 'wreck' && !array_key_exists('notWreck', $set)) $set['notWreck'] = false;
                if (($set['notWreck'] ?? false) && !array_key_exists('outcome', $set) && $old['outcome'] === 'wreck') $set['outcome'] = '';
                $set = array_filter($set, fn($v, $f) => $v !== $old[$f], ARRAY_FILTER_USE_BOTH);
                if (!$set) continue;
                self::noContradiction([...$old, ...$set]);
                if (isset($set['surveyId']) && !isset($surveys[$set['surveyId']])) $this->checkSurvey($set['surveyId']);
                if (isset($set['surveyId'])) $surveys[$set['surveyId']] = true;
                $this->write($id, $set, array_intersect_key($old, $set), $batch, $rev, $now, $by);
                $changed++;
            }
            if ($key !== null) run($this->db, 'INSERT INTO sync_keys VALUES (?, ?, ?)', [$user, $key, $batch]);
            return ['batch' => $batch, 'changed' => $changed, 'conflicts' => $conflicts, 'missing' => $missing];
        });
    }
    private function write(int $id, array $set, array $was, int $batch, int $rev, string $now, string $by): void
    {
        $columns = implode(', ', array_map(fn($f) => self::TARGET[$f] . ' = ?', array_keys($set)));
        run($this->db, "UPDATE targets SET $columns, updated_at = ?, updated_by = ?, rev = ? WHERE id = ?", [...array_map(self::plain(...), array_values($set)), $now, $by, $rev, $id]);
        // The names are kept beside the numbers, because a category can be renamed or deleted later.
        $label = fn(array $v) => array_intersect_key($v, ['categoryId' => 1, 'groupId' => 1, 'kindId' => 1]) ? [...$v, 'names' => $this->names($v)] : $v;
        run($this->db, 'INSERT INTO changes (target_id, batch, at, by, was, now) VALUES (?, ?, ?, ?, ?, ?)', [$id, $batch, $now, $by, json($label($was)), json($label($set))]);
    }
    private function names(array $v): object
    {
        $out = [];
        foreach (['categoryId', 'groupId', 'kindId'] as $f) if (isset($v[$f])) $out[$f] = $this->tree()[$v[$f]]['name'] ?? '';
        return (object) $out;
    }
    /** Puts back everything a batch changed, except what has been changed again since. */
    public function undo(int $batch, string $by): array
    {
        return transaction($this->db, function () use ($batch, $by) {
            $rows = all($this->db, 'SELECT target_id, was, now FROM changes WHERE batch = ?', [$batch]);
            if (!$rows) throw new HttpError(404, "There's nothing to undo.");
            $strip = fn(string $j) => array_diff_key(json_decode($j, true), ['names' => 1]);
            $here = array_flip(array_column(all($this->db, 'SELECT id FROM surveys'), 'id'));
            // A category or survey that has been deleted since can't be gone back to.
            $possible = fn(array $set) => array_filter($set, fn($v, $f) => $v === null || match ($f) { 'categoryId', 'groupId', 'kindId' => isset($this->tree()[$v]), 'surveyId' => isset($here[$v]), default => true }, ARRAY_FILTER_USE_BOTH);
            return $this->change(array_map(fn($r) => ['id' => $r['target_id'], 'set' => $possible($strip($r['was'])), 'was' => $strip($r['now'])], $rows), $by);
        });
    }
    /** The latest things people did to targets, each with an example of what it was. Undoing one is another. */
    public function batches(int $before, int $limit): array
    {
        $list = all($this->db, 'SELECT batch, max(at) AS at, max(by) AS by, count(*) AS n, max(id) AS last, sum(now LIKE \'%"deleted":true%\') AS gone FROM changes WHERE batch < ? GROUP BY batch ORDER BY batch DESC LIMIT ?', [$before, $limit]);
        return array_map(function ($b) {
            $c = one($this->db, 'SELECT c.was, c.now, t.id, t.name FROM changes c JOIN targets t ON t.id = c.target_id WHERE c.id = ?', [$b['last']]);
            return ['batch' => $b['batch'], 'at' => $b['at'], 'by' => $b['by'], 'count' => $b['n'], 'gone' => $b['gone'], 'id' => $c['id'], 'name' => $c['name'], 'was' => json_decode($c['was']), 'now' => json_decode($c['now'])];
        }, $list);
    }
    /** Copies everything here to a new file, safely while it's in use. */
    public function copyTo(string $file): void
    {
        run($this->db, 'VACUUM INTO ?', [$file]);
        chmod($file, 0600);
    }
    /** Adds a copy to the folder of backups. The newest ten stay, and so does the last of each of the past fourteen days that had one. */
    public function backUp(string $data): string
    {
        $dir = "$data/backups";
        if (!is_dir($dir)) mkdir($dir, 0700, true);
        $this->copyTo($file = "$dir/opensurvey-" . gmdate('Y-m-d\THis') . '.db');
        $days = [];
        foreach (array_reverse(glob("$dir/opensurvey-*.db")) as $i => $old) {
            $day = substr(basename($old), 11, 10);
            if ($i >= 10 && (isset($days[$day]) || count($days) >= 14)) unlink($old);
            else $days[$day] = true;
        }
        return $file;
    }
    public function history(int $id): array
    {
        return array_map(fn($c) => ['at' => $c['at'], 'by' => $c['by'], 'was' => json_decode($c['was']), 'now' => json_decode($c['now'])], all($this->db, 'SELECT at, by, was, now FROM changes WHERE target_id = ? ORDER BY id DESC LIMIT 200', [$id]));
    }
    public function targets(array $ids): array
    {
        $in = implode(',', array_map('intval', $ids));
        $names = array_column(all($this->db, 'SELECT id, name FROM surveys'), 'name', 'id');
        $photos = [];
        foreach (all($this->db, "SELECT id, target_id FROM photos WHERE target_id IN ($in) ORDER BY id") as $p) $photos[$p['target_id']][] = $p['id'];
        $tree = $this->tree();
        return array_map(fn($r) => ['id' => $r['id'], ...self::target($r), 'main' => $tree[$r['category_id'] ?? 0] ?? null, 'group' => $tree[$r['group_id'] ?? 0] ?? null, 'kind' => $tree[$r['kind_id'] ?? 0] ?? null,
            'survey' => $names[$r['survey_id'] ?? 0] ?? '', 'photoIds' => $photos[$r['id']] ?? [], 'createdAt' => $r['created_at']], all($this->db, "SELECT * FROM targets WHERE id IN ($in) AND deleted = 0"));
    }
    /** Makes browsers and phones fetch something again. */
    public function touch(string $table, int $id): void
    {
        transaction($this->db, fn() => run($this->db, "UPDATE $table SET rev = ? WHERE id = ?", [$this->nextRev(), $id]));
    }

    // Surveys

    public function saveSurvey(?int $id, array $s, string $by, int $user = 0, ?string $key = null): int
    {
        return transaction($this->db, function () use ($id, $s, $by, $user, $key) {
            $now = iso();
            if ($id === null) {
                if (!isset($s['name'])) throw new HttpError(400, 'Name is required.');
                if ($key !== null && ($made = $this->made($user, $key)) !== null) return $made;
                $id = $this->nextId('surveys');
                run($this->db, "INSERT INTO surveys (id, name, created_at, updated_at, created_by, updated_by, rev) VALUES (?, '', ?, ?, ?, ?, 0)", [$id, $now, $now, $by, $by]);
                if ($key !== null) run($this->db, 'INSERT INTO sync_keys VALUES (?, ?, ?)', [$user, $key, $id]);
            }
            $set = implode('', array_map(fn($f) => self::SURVEY[$f] . ' = ?, ', array_keys($s)));
            $n = run($this->db, "UPDATE surveys SET $set updated_at = ?, updated_by = ?, rev = ? WHERE id = ?", [...array_map(self::plain(...), array_values($s)), $now, $by, $this->nextRev(), $id])->rowCount();
            if (!$n) throw new HttpError(404, 'That survey no longer exists.');
            return $id;
        });
    }
    /** Its targets stay, with their source. Returns the numbers of its data sets, whose files can then go. @return int[] */
    public function deleteSurvey(int $id, string $by): array
    {
        return transaction($this->db, function () use ($id, $by) {
            $this->checkSurvey($id);
            $files = array_column(all($this->db, 'SELECT id FROM datasets WHERE survey_id = ?', [$id]), 'id');
            $in = all($this->db, 'SELECT id FROM targets WHERE survey_id = ? AND deleted = 0', [$id]);
            if ($in) $this->change(array_map(fn($t) => ['id' => $t['id'], 'set' => ['surveyId' => null]], $in), $by);
            run($this->db, 'UPDATE targets SET survey_id = NULL WHERE survey_id = ?', [$id]);
            foreach ($files as $f) $this->forget('dataset', $f);
            $this->forget('survey', $id);
            run($this->db, 'DELETE FROM surveys WHERE id = ?', [$id]);
            return $files;
        });
    }
    public function addDataset(int $survey, string $name, string $kind, string $by): int
    {
        return transaction($this->db, function () use ($survey, $name, $kind, $by) {
            $this->checkSurvey($survey);
            $id = $this->nextId('datasets');
            run($this->db, 'INSERT INTO datasets (id, survey_id, name, kind, created_at, created_by, rev) VALUES (?, ?, ?, ?, ?, ?, ?)', [$id, $survey, $name, $kind, iso(), $by, $this->nextRev()]);
            return $id;
        });
    }
    /** Data sets someone began to load and never finished. @return int[] */
    public function abandoned(): array
    {
        return array_column(all($this->db, "SELECT id FROM datasets WHERE state = 'loading' AND created_at < ?", [iso(\OpenMarks\nowMs() - 2 * 86400_000)]), 'id');
    }
    public function getDataset(int $id): array
    {
        return self::dataset(one($this->db, 'SELECT * FROM datasets WHERE id = ?', [$id]) ?? throw new HttpError(404, 'That data no longer exists.'));
    }
    public function finishDataset(int $id, array $facts, ?array $boundary, int $bytes): void
    {
        transaction($this->db, fn() => run($this->db, "UPDATE datasets SET state = 'ready', facts = ?, boundary = ?, bytes = ?, rev = ? WHERE id = ?", [json($facts), $boundary === null ? null : json($boundary), $bytes, $this->nextRev(), $id]));
    }
    public function editDataset(int $id, string $name, array $facts): void
    {
        transaction($this->db, fn() => run($this->db, 'UPDATE datasets SET name = ?, facts = ?, rev = ? WHERE id = ?', [$name, json((object) $facts), $this->nextRev(), $id]));
    }
    public function deleteDataset(int $id): void
    {
        transaction($this->db, function () use ($id) {
            if (!run($this->db, 'DELETE FROM datasets WHERE id = ?', [$id])->rowCount()) throw new HttpError(404, 'That data no longer exists.');
            $this->forget('dataset', $id);
        });
    }

    // Photos and documents, on a target or a survey

    /** `$on` is targets or surveys. */
    public function owner(string $on, int $id): array
    {
        if (!one($this->db, "SELECT 1 FROM $on WHERE id = ?" . ($on === 'targets' ? ' AND deleted = 0' : ''), [$id])) throw new HttpError(404, $on === 'targets' ? 'That target no longer exists.' : 'That survey no longer exists.');
        $column = self::ownerColumn($on);
        $count = fn(string $table) => (int) one($this->db, "SELECT count(*) AS n FROM $table WHERE $column = ?", [$id])['n'];
        return ['photos' => $count('photos'), 'documents' => $count('documents')];
    }
    private static function ownerColumn(string $on): string
    {
        return $on === 'targets' ? 'target_id' : 'survey_id';
    }
    public function addPhoto(string $on, int $owner, array $p): int
    {
        return transaction($this->db, function () use ($on, $owner, $p) {
            $id = $this->nextId('photos');
            run($this->db, 'INSERT INTO photos (id, ' . self::ownerColumn($on) . ', mime, image, thumb) VALUES (?, ?, ?, ?, ?)', [$id, $owner, $p['mime'], new Blob($p['image']), new Blob($p['thumb'])]);
            $this->touch($on, $owner);
            return $id;
        });
    }
    public function getPhoto(int $id, bool $thumb): array
    {
        return one($this->db, 'SELECT mime, ' . ($thumb ? 'thumb' : 'image') . ' AS data FROM photos WHERE id = ?', [$id]) ?? throw new HttpError(404, 'That photo no longer exists.');
    }
    public function addDocument(string $on, int $owner, array $d): array
    {
        return transaction($this->db, function () use ($on, $owner, $d) {
            $id = $this->nextId('documents');
            $size = strlen($d['data']);
            run($this->db, 'INSERT INTO documents (id, ' . self::ownerColumn($on) . ', name, mime, size, data) VALUES (?, ?, ?, ?, ?, ?)', [$id, $owner, $d['name'], $d['mime'], $size, new Blob($d['data'])]);
            $this->touch($on, $owner);
            return ['id' => $id, 'name' => $d['name'], 'mime' => $d['mime'], 'size' => $size];
        });
    }
    public function getDocument(int $id): array
    {
        return one($this->db, 'SELECT id, name, mime, size, data FROM documents WHERE id = ?', [$id]) ?? throw new HttpError(404, 'That document no longer exists.');
    }
    /** `$table` is photos or documents. */
    public function deleteFile(string $table, int $id): void
    {
        transaction($this->db, function () use ($table, $id) {
            $f = one($this->db, "SELECT target_id, survey_id FROM $table WHERE id = ?", [$id]) ?? throw new HttpError(404, 'That file no longer exists.');
            run($this->db, "DELETE FROM $table WHERE id = ?", [$id]);
            $f['target_id'] !== null ? $this->touch('targets', $f['target_id']) : $this->touch('surveys', $f['survey_id']);
        });
    }

    // Marks in OpenMarks

    /** @return array<int, array> by target */
    public function published(array $ids): array
    {
        $in = implode(',', array_map('intval', $ids));
        return array_column(all($this->db, "SELECT * FROM published WHERE target_id IN ($in)"), null, 'target_id');
    }
    public function setPublished(int $target, int $mark, string $markUpdated, array $photos, int $times): void
    {
        transaction($this->db, function () use ($target, $mark, $markUpdated, $photos, $times) {
            run($this->db, 'INSERT OR REPLACE INTO published VALUES (?, ?, ?, ?, ?, ?)', [$target, $mark, $markUpdated, iso(), json($photos), $times]);
            $this->touch('targets', $target);
        });
    }
    /** The marks belong to one OpenMarks login, so another one starts afresh. */
    public function forgetPublished(): void
    {
        transaction($this->db, function () {
            $rev = $this->nextRev();
            run($this->db, 'UPDATE targets SET rev = ? WHERE id IN (SELECT target_id FROM published)', [$rev]);
            run($this->db, 'DELETE FROM published');
        });
    }
}
