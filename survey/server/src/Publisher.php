<?php
declare(strict_types=1);
namespace OpenSurvey;

use OpenMarks\HttpError;
use function OpenMarks\json;

/**
 * Sends targets to an OpenMarks website as marks, over the same addresses OpenMarks' own phone app uses (docs/sync.md). OpenSurvey signs in as a phone would,
 * so it can be turned off in OpenMarks under the account's devices, and the password is never kept.
 */
final class Publisher
{
    private const FACT = 'openmarks';
    private ?\CurlHandle $curl = null;
    private ?array $link;

    public function __construct(private readonly Records $records)
    {
        $this->link = json_decode($records->fact(self::FACT) ?? 'null', true);
    }
    public function status(): array
    {
        return ['url' => $this->link['url'] ?? null, 'username' => $this->link['username'] ?? null];
    }
    public function connect(mixed $url, mixed $username, mixed $password): array
    {
        $url = is_string($url) ? rtrim(trim($url), '/') : '';
        if (!preg_match('~^https?://[a-z0-9.-]+(:\d{1,5})?$~iD', $url)) throw new HttpError(400, 'Enter the address of the OpenMarks website, such as https://marks.example.com');
        $local = preg_match('~^http://(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)~i', $url);
        if (!$local && !str_starts_with(strtolower($url), 'https:')) throw new HttpError(400, 'That address has to start with https://, so that the password stays private.');
        [$status, $reply] = $this->ask('POST', "$url/api/device-login", ['username' => $username, 'password' => $password, 'device' => 'OpenSurvey']);
        if ($status !== 200 || !is_string($reply['token'] ?? null)) throw new HttpError(400, is_string($reply['error'] ?? null) ? $reply['error'] : "That address isn't an OpenMarks website.");
        // The same account as before still has the marks. Any other starts afresh.
        if (($this->link['url'] ?? $url) !== $url || ($this->link['username'] ?? $reply['username']) !== $reply['username']) $this->records->forgetPublished();
        $this->link = ['url' => $url, 'username' => $reply['username'], 'token' => $reply['token']];
        $this->records->setFact(self::FACT, json($this->link));
        return $this->status();
    }
    public function disconnect(): array
    {
        if ($this->link) {
            try {
                $this->ask('DELETE', $this->link['url'] . '/api/sync/device', null, $this->link['token']);
            } catch (HttpError) {
                // Gone or out of reach. It can still be removed from OpenMarks' side.
            }
        }
        // Keeps where it was, so that connecting the same account again carries on with the same marks.
        if ($this->link) $this->records->setFact(self::FACT, json([...$this->link, 'token' => null]));
        $this->link = null;
        return $this->status();
    }

    /** @return array{int, mixed} */
    private function ask(string $method, string $url, array|string|null $body, ?string $token = null): array
    {
        $c = $this->curl ??= curl_init();
        curl_reset($c);
        $raw = is_string($body);
        curl_setopt_array($c, [CURLOPT_URL => $url, CURLOPT_CUSTOMREQUEST => $method, CURLOPT_RETURNTRANSFER => true, CURLOPT_CONNECTTIMEOUT => 10, CURLOPT_TIMEOUT => 60,
            CURLOPT_HTTPHEADER => ['x-openmarks: 1', 'content-type: application/' . ($raw ? 'octet-stream' : 'json'), 'expect:', ...($token ? ["x-openmarks-device: $token"] : [])]]);
        if ($body !== null) curl_setopt($c, CURLOPT_POSTFIELDS, $raw ? $body : json($body));
        // Windows keeps its certificates where PHP doesn't look by itself.
        if (PHP_OS_FAMILY === 'Windows' && defined('CURLSSLOPT_NATIVE_CA')) curl_setopt($c, CURLOPT_SSL_OPTIONS, CURLSSLOPT_NATIVE_CA);
        $reply = curl_exec($c);
        if ($reply === false) throw new HttpError(502, "OpenMarks can't be reached at the moment. Try again later.");
        return [curl_getinfo($c, CURLINFO_RESPONSE_CODE), json_decode($reply, true)];
    }
    private function send(string $method, string $path, array|string|null $body): array
    {
        [$status, $reply] = $this->ask($method, $this->link['url'] . $path, $body, $this->link['token']);
        if ($status === 401) throw new HttpError(409, 'OpenMarks no longer accepts this connection. Connect it again.');
        if ($status === 403 || $status === 429 || $status >= 500 || !is_array($reply)) throw new HttpError(502, "OpenMarks can't be reached at the moment. Try again later.");
        return [$status, $reply];
    }

    /** `$by` is what the collections are made from: category, group, survey, or a name for all of them. Marks someone has changed in OpenMarks are left alone unless `$over`. */
    public function publish(array $ids, string $by, string $name, bool $over): array
    {
        if (!($this->link['token'] ?? null)) throw new HttpError(409, 'Connect OpenMarks first.');
        set_time_limit(300);
        $published = $this->records->published($ids);
        $made = [];
        $out = ['done' => [], 'changed' => [], 'failed' => []];
        foreach ($this->records->targets($ids) as $t) {
            [$title, $color] = $this->collection($t, $by, $name);
            $made[$title] ??= $this->send('POST', '/api/sync/collections', ['key' => bin2hex(random_bytes(8)), 'name' => $title, 'description' => 'From OpenSurvey', ...($color ? ['color' => $color] : [])])[1]['id']
                ?? throw new HttpError(502, "OpenMarks didn't accept the collection “{$title}”.");
            $before = $published[$t['id']] ?? null;
            $mark = $this->mark($t, $made[$title]);
            $times = $before['times'] ?? 1;
            $status = 404;
            if ($before) {
                [$status, $reply] = $over ? $this->send('PUT', "/api/marks/{$before['mark_id']}", $mark) : $this->send('PUT', "/api/sync/marks/{$before['mark_id']}", [...$mark, 'unchangedSince' => $before['mark_updated']]);
                if ($status === 409) {
                    $out['changed'][] = $t['id'];
                    continue;
                }
                // It was deleted in OpenMarks, and is wanted there again.
                if ($status === 404) $times++;
            }
            for ($try = 0; $status === 404 && $try < 5; $try++) {
                [$status, $reply] = $this->send('POST', '/api/sync/marks', [...$mark, 'key' => "survey-{$this->records->library()}-{$t['id']}-$times", 'createdAt' => $t['createdAt']]);
                if ($status === 404) $times++;
            }
            if ($status !== 200) {
                $out['failed'][] = ['id' => $t['id'], 'name' => $t['name'], 'error' => is_string($reply['error'] ?? null) ? $reply['error'] : 'OpenMarks refused it.'];
                continue;
            }
            $sent = $before && $before['mark_id'] === $reply['id'] ? json_decode($before['photos'], true) : [];
            $this->records->setPublished($t['id'], $reply['id'], $reply['updatedAt'], $sent, $times);
            $new = array_diff($t['photoIds'], $sent);
            foreach ($new as $p) {
                $photo = $this->records->getPhoto($p, false)['data'];
                if ($this->send('POST', "/api/sync/marks/{$reply['id']}/photos?key=survey-$p-$times", $photo)[0] === 200) $sent[] = $p;
            }
            // Adding a photo changes the mark, which must not look like someone's edit the next time.
            if ($new) $this->records->setPublished($t['id'], $reply['id'], $this->send('PUT', "/api/marks/{$reply['id']}", $mark)[1]['updatedAt'] ?? $reply['updatedAt'], array_values($sent), $times);
            $out['done'][] = $t['id'];
        }
        return $out;
    }
    private function collection(array $t, string $by, string $name): array
    {
        $main = $t['main']['name'] ?? 'Survey targets';
        $color = $t['main']['color'] ?? null;
        [$title, $color] = match ($by) {
            'name' => [$name, null], 'survey' => [$t['survey'] !== '' ? $t['survey'] : $main, null], 'category' => [$main, $color],
            'group' => match (true) {
                isset($t['group']) => ["$main: {$t['group']['name']}", $t['group']['color'] ?? $color],
                ($t['main']['second'] ?? '') === 'source' && $t['source'] !== '' => ["$main: {$t['source']}", $color],
                default => [$main, $color],
            },
        };
        return [mb_substr($title, 0, 100), $color];
    }
    private function mark(array $t, int $collection): array
    {
        $category = strtolower($t['main']['name'] ?? '');
        $type = match (true) {
            $t['outcome'] === 'wreck' => 'wreck', $t['outcome'] === 'reef', $t['outcome'] === 'rock' => 'reef', $t['notWreck'], $t['outcome'] === 'nothing', str_contains($category, 'not ') => 'other',
            str_contains($category, 'wreck') => 'wreck', str_contains($category, 'dive') => 'dive site', str_contains($category, 'fish'), str_contains($category, 'spear') => 'spear', default => 'other',
        };
        $result = ['wreck' => 'Wreck', 'reef' => 'Reef', 'rock' => 'Rock', 'nothing' => 'Nothing there', '' => ''][$t['outcome']];
        if ($t['notWreck']) $result = $result === '' ? 'Not a wreck' : "$result, not a wreck";
        $facts = array_filter(['Category' => implode(' / ', array_filter([$t['main']['name'] ?? '', $t['group']['name'] ?? '', $t['kind']['name'] ?? ''])), 'Survey' => $t['survey'],
            'Target ranking' => ['', 'Low', 'Medium', 'High', 'Very high'][$t['ranking']], 'Result' => $result]);
        $own = array_filter($t['extra'], fn($e) => !isset($facts[$e['name']]));
        return ['name' => $t['name'], 'type' => $type, 'lat' => $t['lat'], 'lng' => $t['lng'], 'depth' => $t['depth'], 'description' => $t['description'], 'notes' => $t['notes'], 'origin' => $t['source'],
            'confirmed' => $t['outcome'] === 'wreck' || $t['outcome'] === 'reef' || $t['outcome'] === 'rock', 'links' => $t['links'], 'collectionIds' => [$collection],
            'extra' => array_slice([...array_map(fn($k, $v) => ['name' => $k, 'value' => $v], array_keys($facts), $facts), ...$own], 0, 100)];
    }
}
