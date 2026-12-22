<?php
declare(strict_types=1);
namespace OpenMarks;

/**
 * Passwords are kept as Argon2id here. The Node server keeps them as scrypt, which PHP can't check, so a library
 * brought from there needs its passwords set again: see `php cli.php adopt`.
 */
function hashPassword(string $password): string
{
    return password_hash(\Normalizer::normalize($password, \Normalizer::FORM_KC) ?: $password, PASSWORD_ARGON2ID);
}
function verifyPassword(string $password, string $stored): bool
{
    return str_starts_with($stored, '$') && password_verify(\Normalizer::normalize($password, \Normalizer::FORM_KC) ?: $password, $stored);
}
function passwordProblem(mixed $password): ?string
{
    if (!is_string($password) || units($password) < 10) return 'Use a password of at least 10 characters.';
    if (units($password) > 200) return 'That password is too long.';
    return null;
}

/** Short-lived things that a single long-running server would keep in memory: failed sign-ins and trips to Google. */
final class Scratch
{
    private \PDO $db;
    public function __construct(string $path)
    {
        $this->db = connect($path);
        $this->db->exec('CREATE TABLE IF NOT EXISTS fails (key TEXT PRIMARY KEY, count INTEGER NOT NULL, until INTEGER NOT NULL, last INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS pending (state TEXT PRIMARY KEY, data TEXT NOT NULL, expires INTEGER NOT NULL)');
    }

    /** After a few failures, each further one doubles the wait, up to 15 minutes. */
    public function waitSeconds(array $keys): int
    {
        $wait = 0;
        foreach ($keys as $k) $wait = max($wait, (int) ceil(((int) (one($this->db, 'SELECT until FROM fails WHERE key = ?', [$k])['until'] ?? 0) - nowMs()) / 1000));
        return $wait;
    }
    public function fail(array $keys): void
    {
        transaction($this->db, function () use ($keys) {
            $now = nowMs();
            run($this->db, 'DELETE FROM fails WHERE last < ?', [$now - 3_600_000]);
            foreach ($keys as $k) {
                $count = (int) (one($this->db, 'SELECT count FROM fails WHERE key = ?', [$k])['count'] ?? 0) + 1;
                $wait = $count < 5 ? 0 : min(900, 2 ** min(20, $count - 4));
                run($this->db, 'INSERT OR REPLACE INTO fails VALUES (?, ?, ?, ?)', [$k, $count, $now + $wait * 1000, $now]);
            }
        });
    }
    public function clear(array $keys): void
    {
        foreach ($keys as $k) run($this->db, 'DELETE FROM fails WHERE key = ?', [$k]);
    }

    public function remember(string $state, array $data, int $lifetimeMs): void
    {
        run($this->db, 'DELETE FROM pending WHERE expires < ?', [nowMs()]);
        run($this->db, 'DELETE FROM pending WHERE state NOT IN (SELECT state FROM pending ORDER BY expires DESC LIMIT 500)');
        run($this->db, 'INSERT INTO pending VALUES (?, ?, ?)', [hashToken($state), json($data), nowMs() + $lifetimeMs]);
    }
    /** Each can be taken once. */
    public function take(string $state): ?array
    {
        return transaction($this->db, function () use ($state) {
            $row = one($this->db, 'SELECT data, expires FROM pending WHERE state = ?', [hashToken($state)]);
            run($this->db, 'DELETE FROM pending WHERE state = ?', [hashToken($state)]);
            return $row && $row['expires'] >= nowMs() ? json_decode($row['data'], true) : null;
        });
    }
}
