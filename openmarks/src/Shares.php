<?php
declare(strict_types=1);
namespace OpenMarks;

/** Lets people show their marks and collections to others. Looking is all a share allows: every change still needs the owner. */
final class Shares
{
    private const COLUMN = ['mark' => 'mark_id', 'collection' => 'collection_id'];

    public function __construct(private Store $store) {}

    public function shared(int $user): array
    {
        return ['marks' => $this->store->listSharedMarks($user), 'collections' => $this->store->listSharedCollections($user)];
    }
    private function people(int $user): array
    {
        return all($this->store->db, 'SELECT id, username FROM users WHERE id != ? AND active = 1 ORDER BY username', [$user]);
    }
    /** Who can see each of this person's own things. */
    public function sharing(int $user): array
    {
        $people = $this->people($user);
        $known = array_flip(array_column($people, 'id'));
        $shares = [];
        foreach (all($this->store->db, 'SELECT mark_id, collection_id, user_id FROM shares WHERE owner_id = ? ORDER BY id', [$user]) as $r) {
            if ($r['user_id'] !== null && !isset($known[$r['user_id']])) continue;
            $kind = $r['mark_id'] !== null ? 'mark' : 'collection';
            $id = $r['mark_id'] ?? $r['collection_id'];
            $shares["$kind$id"] ??= ['kind' => $kind, 'id' => $id, 'everyone' => false, 'users' => []];
            if ($r['user_id'] === null) $shares["$kind$id"]['everyone'] = true;
            else $shares["$kind$id"]['users'][] = $r['user_id'];
        }
        return ['people' => $people, 'shares' => array_values($shares),
            'links' => all($this->store->db, 'SELECT l.mark_id AS mark, l.token FROM public_links l JOIN marks m ON m.id = l.mark_id WHERE m.user_id = ? ORDER BY l.mark_id', [$user])];
    }
    /** Replaces who can see one of the owner's own marks or collections. */
    public function set(int $user, string $kind, int $id, bool $everyone, array $users): void
    {
        transaction($this->store->db, function () use ($user, $kind, $id, $everyone, $users) {
            if ($kind === 'mark') $this->store->getMark($user, $id);
            else {
                $c = array_column($this->store->listCollections($user), null, 'id')[$id] ?? throw new HttpError(404, 'That collection no longer exists.');
                if ($c['isDefault']) throw new HttpError(400, "Unsorted can't be shared. Share its marks, or put them in another collection.");
            }
            if (array_diff($users, array_column($this->people($user), 'id'))) throw new HttpError(400, "One of those people can't use OpenMarks any more. Close this and try again.");
            $column = self::COLUMN[$kind];
            run($this->store->db, "DELETE FROM shares WHERE $column = ?", [$id]);
            foreach ($everyone ? [null] : array_unique($users) as $who)
                run($this->store->db, "INSERT INTO shares (owner_id, $column, user_id, created_at) VALUES (?, ?, ?, ?)", [$user, $id, $who, iso()]);
        });
    }
    /** Turning a link off and on again makes a new one, so the old address stays dead. */
    public function setPublic(int $user, int $id, bool $on): ?string
    {
        return transaction($this->store->db, function () use ($user, $id, $on) {
            $this->store->getMark($user, $id);
            if (!$on) run($this->store->db, 'DELETE FROM public_links WHERE mark_id = ?', [$id]);
            else run($this->store->db, 'INSERT OR IGNORE INTO public_links VALUES (?, ?, ?)', [$id, newToken(), iso()]);
            return one($this->store->db, 'SELECT token FROM public_links WHERE mark_id = ?', [$id])['token'] ?? null;
        });
    }
    /** The mark a public link shows, with its owner's number. */
    public function open(string $token): array
    {
        $found = one($this->store->db, 'SELECT m.id, m.user_id AS owner FROM public_links l JOIN marks m ON m.id = l.mark_id JOIN users u ON u.id = m.user_id WHERE l.token = ? AND u.active = 1', [$token])
            ?? throw new HttpError(404, "This link has been turned off, or isn't complete.");
        return [$found['owner'], $this->store->getMark($found['owner'], $found['id'])];
    }
}
