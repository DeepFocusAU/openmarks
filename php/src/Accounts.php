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

/** Everyone's logins, phones and invites. The tables are the same as in server/db.ts, so a library can move between the two. */
abstract class Accounts
{
    protected const ACCOUNTS = <<<'SQL'
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, created_at TEXT NOT NULL,
  google_id TEXT, google_email TEXT, admin INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, token_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL, created_at TEXT NOT NULL, seen_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_keys (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, key TEXT NOT NULL, id INTEGER NOT NULL, PRIMARY KEY (user_id, key));
CREATE TABLE IF NOT EXISTS invites (
  id INTEGER PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, note TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  used_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS last_ids (kind TEXT PRIMARY KEY, id INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS facts (name TEXT PRIMARY KEY, value TEXT NOT NULL);
SQL;
    public readonly \PDO $db;

    public function __construct(string $path)
    {
        $this->db = connect($path);
        if (!$this->current()) transaction($this->db, function () {
            $this->db->exec(self::ACCOUNTS);
            foreach (['google_id TEXT', 'google_email TEXT', 'admin INTEGER NOT NULL DEFAULT 0', 'active INTEGER NOT NULL DEFAULT 1'] as $column)
                if (!$this->hasColumn(strtok($column, ' '))) $this->db->exec("ALTER TABLE users ADD COLUMN $column");
            $this->db->exec('CREATE UNIQUE INDEX IF NOT EXISTS users_google ON users(google_id) WHERE google_id IS NOT NULL');
            // Invites made before their links could be shown again have no token here.
            if (!$this->hasColumn('token', 'invites')) $this->db->exec('ALTER TABLE invites ADD COLUMN token TEXT');
            // The first login made is the owner's.
            $this->db->exec('UPDATE users SET admin = 1 WHERE id = (SELECT min(id) FROM users) AND NOT EXISTS (SELECT 1 FROM users WHERE admin = 1)');
            $id = bin2hex(random_bytes(16));
            run($this->db, "INSERT OR IGNORE INTO facts VALUES ('library', ?)", [preg_replace('/^(.{8})(.{4})(.{4})(.{4})/', '$1-$2-$3-$4-', $id)]);
            $this->prepare();
        });
    }
    /** Whether the tables are all as this version needs them. */
    protected function current(): bool
    {
        return $this->hasTable('facts') && one($this->db, "SELECT 1 FROM facts WHERE name = 'library'") && $this->hasColumn('admin') && $this->hasColumn('token', 'invites');
    }
    /** Makes the other tables, or brings older ones up to date. */
    abstract protected function prepare(): void;
    /** Gives a new person whatever they start with. */
    protected function welcome(int $user): void {}
    protected function hasColumn(string $name, string $table = 'users'): bool
    {
        return (bool) one($this->db, "SELECT 1 FROM pragma_table_info(?) WHERE name = ?", [$table, $name]);
    }
    protected function hasTable(string $name): bool
    {
        return (bool) one($this->db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [$name]);
    }
    /** SQLite hands the number of a deleted last row to the next one. A phone that was away would take the two for the same thing. */
    protected function nextId(string $kind): int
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
            $this->welcome($id);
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
    protected static function inviteHash(mixed $token): string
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
    protected function dropExpiredInvites(): void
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
