<?php
declare(strict_types=1);
namespace OpenMarks;

/** Answers the same addresses as server/app.ts, for hosting that runs PHP but not Node. */
final class App extends Server
{
    /** The only marks, pictures and documents anyone can get without signing in. */
    private const PUBLIC = ['/api/public/:token', '/api/public/:token/photos/:id', '/api/public/:token/documents/:id'];
    protected const OPEN = [...parent::OPEN, ...self::PUBLIC];

    private Shares $shares;
    protected function open(string $data): Store
    {
        $store = new Store("$data/openmarks.db");
        $this->shares = new Shares($store);
        return $store;
    }

    protected function routes(): array
    {
        return [
            'GET /api/collections' => fn() => $this->store->listCollections($this->id()), 'POST /api/collections' => $this->addCollection(...),
            'PUT /api/collections/:id' => $this->editCollection(...), 'DELETE /api/collections/:id' => $this->deleteCollection(...),
            'GET /api/marks' => fn() => $this->sendIfChanged($this->store->listMarks($this->id())), 'POST /api/marks' => $this->addMark(...), 'POST /api/marks/bulk' => $this->bulk(...), 'POST /api/marks/copy' => $this->copyMarks(...),
            'PUT /api/marks/:id' => $this->editMark(...), 'DELETE /api/marks/:id' => $this->deleteMark(...),
            'POST /api/marks/:id/photos' => $this->addPhoto(...), 'GET /api/photos/:id' => $this->photo(...), 'DELETE /api/photos/:id' => $this->deletePhoto(...),
            'POST /api/marks/:id/documents' => $this->addDocument(...), 'GET /api/documents/:id' => $this->document(...), 'DELETE /api/documents/:id' => $this->deleteDocument(...),
            'GET /api/shared' => fn() => $this->sendIfChanged($this->shares->shared($this->id())), 'GET /api/shares' => fn() => $this->shares->sharing($this->id()),
            'PUT /api/shares/:kind/:id' => $this->share(...), 'PUT /api/marks/:id/link' => $this->publicLink(...),
            'GET ' . self::PUBLIC[0] => $this->publicMark(...), 'GET ' . self::PUBLIC[1] => $this->publicPhoto(...), 'GET ' . self::PUBLIC[2] => $this->publicDocument(...),
            'POST /api/export' => $this->export(...), 'POST /api/import' => $this->import(...),
            'GET /api/sync' => $this->sync(...), 'POST /api/sync/collections' => $this->syncCollection(...), 'POST /api/sync/marks' => $this->syncMark(...),
            'PUT /api/sync/marks/:id' => $this->syncEdit(...), 'DELETE /api/sync/marks/:id' => $this->syncDelete(...),
            'POST /api/sync/marks/:id/photos' => $this->syncPhoto(...), 'POST /api/sync/marks/:id/documents' => $this->syncDocument(...),
        ];
    }

    // Marks and collections

    private function addCollection(): array
    {
        return ['id' => $this->store->createCollection($this->id(), readCollection($this->body()))];
    }
    private function editCollection(): array
    {
        $this->store->updateCollection($this->id(), $this->param(), readCollection($this->body()));
        return ['ok' => true];
    }
    private function deleteCollection(): array
    {
        $this->store->deleteCollection($this->id(), $this->param());
        return ['ok' => true];
    }
    private function addMark(): array
    {
        return $this->store->getMark($this->id(), $this->store->createMark($this->id(), readMark($this->body())));
    }
    private function editMark(): array
    {
        $this->store->updateMark($this->id(), $this->param(), readMark($this->body()));
        return $this->store->getMark($this->id(), $this->param());
    }
    private function deleteMark(): array
    {
        $this->store->deleteMark($this->id(), $this->param());
        return ['ok' => true];
    }
    /** Changes many marks at once. Anything left out of the request stays as it is. */
    private function bulk(): array
    {
        $b = $this->body();
        $ids = array_unique(idList($b['ids'] ?? null));
        [$add, $remove] = array_map(fn($v) => is_int($v) ? $v : null, [$b['addCollection'] ?? null, $b['removeCollection'] ?? null]);
        transaction($this->store->db, function () use ($b, $ids, $add, $remove) {
            $user = $this->id();
            $unsorted = array_values(array_filter($this->store->listCollections($user), fn($c) => $c['isDefault']))[0]['id'];
            foreach ($ids as $id) {
                if (($b['delete'] ?? null) === true) {
                    $this->store->deleteMark($user, $id);
                    continue;
                }
                $m = $this->store->getMark($user, $id);
                $cols = array_values(array_filter($m['collectionIds'], fn($c) => $c !== $remove));
                // Filing a mark somewhere takes it out of Unsorted.
                if ($add !== null) $cols = [...array_values(array_filter($cols, fn($c) => $c !== $unsorted || $add === $unsorted)), $add];
                if (array_key_exists('moveTo', $b)) $cols = idList([$b['moveTo']]);
                $this->store->updateMark($user, $id, readMark([...$m, 'collectionIds' => $cols, 'type' => $b['type'] ?? $m['type'], 'confirmed' => $b['confirmed'] ?? $m['confirmed']]));
            }
        });
        return ['ok' => true];
    }

    /** All or nothing, and only the person's own marks. */
    private function copyMarks(): array
    {
        $b = $this->body();
        $ids = array_values(array_unique(idList($b['ids'] ?? null)));
        $into = array_key_exists('collection', $b) ? idList([$b['collection']])[0] : null;
        set_time_limit(300);
        return ['ids' => transaction($this->store->db, fn() => array_map(fn($id) => $this->store->copyMark($this->id(), $id, $into), $ids))];
    }

    /** Checks the mark before the photo, and again after, because preparing one takes a moment. */
    private function newPhoto(callable $save): int
    {
        $mark = $this->store->getMark($this->id(), $this->param());
        if (count($mark['photoIds']) >= 50) throw new HttpError(400, 'A mark can have up to 50 photos.');
        $photo = preparePhoto($this->file(40 << 20, 'No photo was sent.'));
        return $save(fn() => $this->store->addPhoto($this->store->getMark($this->id(), $mark['id'])['id'], $photo));
    }
    private function addPhoto(): array
    {
        return ['id' => $this->newPhoto(fn($make) => $make())];
    }
    private function photo(): null
    {
        return $this->sendPhoto($this->id(), $this->param());
    }
    private function sendPhoto(int $user, int $id, string $cache = self::KEEP): null
    {
        $thumb = $this->query('size') === 'thumb';
        $p = $this->store->getPhoto($user, $id, $thumb ? 'thumb' : 'image');
        $this->send($thumb ? 'image/jpeg' : $p['mime'], $p['data'], $cache);
        return null;
    }
    private function deletePhoto(): array
    {
        $this->store->deletePhoto($this->id(), $this->param());
        return ['ok' => true];
    }
    private function newDocument(): array
    {
        $mark = $this->store->getMark($this->id(), $this->param());
        return $this->store->addDocument($mark['id'], checkDocument($this->query('name'), $this->file(DOCUMENT_BYTES, 'That file is empty.'), count($mark['documents'])));
    }
    private function addDocument(): array
    {
        return $this->newDocument();
    }
    private function document(): null
    {
        return $this->sendDocument($this->id(), $this->param());
    }
    private function sendDocument(int $user, int $id, array $headers = []): null
    {
        $d = $this->store->getDocument($user, $id);
        foreach ([...documentHeaders($d), ...$headers] as $k => $v) header("$k: $v");
        header('content-length: ' . strlen($d['data']));
        echo $d['data'];
        return null;
    }
    private function deleteDocument(): array
    {
        $this->store->deleteDocument($this->id(), $this->param());
        return ['ok' => true];
    }

    // Sharing

    private function share(): array
    {
        [$kind, $b] = [$this->args[0], $this->body()];
        [$everyone, $users] = [$b['everyone'] ?? null, $b['users'] ?? null];
        if ($kind !== 'mark' && $kind !== 'collection') throw new HttpError(404, 'Not found.');
        if (!is_bool($everyone) || !is_array($users) || !array_is_list($users) || array_filter($users, fn($u) => !is_int($u))) throw new HttpError(400, 'Say who to share it with.');
        $this->shares->set($this->id(), $kind, $this->param(1), $everyone, $users);
        return ['ok' => true];
    }
    private function publicLink(): array
    {
        $on = $this->body()['on'] ?? null;
        if (!is_bool($on)) throw new HttpError(400, 'Say whether the link is on or off.');
        return ['token' => $this->shares->setPublic($this->id(), $this->param(), $on)];
    }
    /** Nothing here is kept by browsers or search engines, so turning a link off works at once. */
    private function openLink(): array
    {
        header('x-robots-tag: noindex, nofollow');
        return $this->shares->open($this->args[0]);
    }
    private function publicMark(): array
    {
        [, $m] = $this->openLink();
        [$depth] = $this->layers()->sample([[$m['lng'], $m['lat']]]);
        $names = array_column($this->layers()->info(), 'name', 'id');
        return [...array_intersect_key($m, array_flip(['name', 'type', 'lat', 'lng', 'description', 'confirmed', 'photoIds', 'documents'])),
            'depth' => ['elevation' => $depth['elevation'], 'source' => $names[$depth['source'] ?? ''] ?? null]];
    }
    private function publicPhoto(): null
    {
        [$owner, $m] = $this->openLink();
        $id = $this->param(1);
        if (!in_array($id, $m['photoIds'], true)) throw new HttpError(404, 'That photo no longer exists.');
        return $this->sendPhoto($owner, $id, 'no-store');
    }
    private function publicDocument(): null
    {
        [$owner, $m] = $this->openLink();
        $id = $this->param(1);
        if (!in_array($id, array_column($m['documents'], 'id'), true)) throw new HttpError(404, 'That document no longer exists.');
        return $this->sendDocument($owner, $id, ['cache-control' => 'no-store']);
    }

    private function export(): null
    {
        $b = $this->body();
        $format = $b['format'] ?? null;
        if (!in_array($format, ['gpx', 'kml', 'kmz'], true)) throw new HttpError(400, 'Choose GPX, KML or KMZ.');
        $wanted = array_flip(idList($b['markIds'] ?? null));
        $marks = array_values(array_filter([...$this->store->listMarks($this->id()), ...$this->store->listSharedMarks($this->id())], fn($m) => isset($wanted[$m['id']])));
        if (!$marks) throw new HttpError(400, 'There are no marks to export.');
        $title = text($b['title'] ?? null, 200, 'Title') ?: 'OpenMarks';
        if (($b['withoutLinks'] ?? null) === true) $marks = array_map(Exchange::withoutLinks(...), $marks);
        $named = array_column(array_filter([...$this->store->listCollections($this->id()), ...$this->store->listSharedCollections($this->id())], fn($c) => !$c['isDefault']), null, 'id');
        $collections = fn(array $m) => array_values(array_filter(array_map(fn($id) => $named[$id] ?? null, $m['collectionIds'])));
        if ($format === 'gpx') $this->send('application/gpx+xml', Exchange::gpx($title, $marks), 'no-store');
        elseif ($format === 'kml') $this->send('application/vnd.google-earth.kml+xml', Exchange::kml($title, $marks, $collections), 'no-store');
        else {
            $file = Exchange::kmz($title, $marks, $collections, fn($id) => $this->store->photoMime($this->id(), $id), fn($id) => $this->store->getPhoto($this->id(), $id)['data']);
            header('content-type: application/vnd.google-earth.kmz');
            header('content-length: ' . filesize($file));
            readfile($file);
            unlink($file);
        }
        return null;
    }

    private function import(): array
    {
        if (strtok($_SERVER['CONTENT_TYPE'] ?? '', ';') !== 'application/octet-stream') throw new HttpError(400, 'No file was sent.');
        if ((int) ($_SERVER['CONTENT_LENGTH'] ?? 0) > 250 << 20) throw new HttpError(413, 'That file is too large.');
        set_time_limit(300);
        $path = tempnam(sys_get_temp_dir(), 'om');
        try {
            // Straight to disk, because these can be large.
            $in = fopen('php://input', 'rb');
            $out = fopen($path, 'wb');
            $size = stream_copy_to_stream($in, $out, (250 << 20) + 1);
            fclose($out);
            if ($size > 250 << 20) throw new HttpError(413, 'That file is too large.');
            return $this->importFile($path);
        } finally {
            unlink($path);
        }
    }
    private function importFile(string $path): array
    {
        $user = $this->id();
        $target = (int) ($this->query('collection') ?? 0) ?: null;
        $newCollection = text($this->query('newCollection'), 100, 'Collection name');
        $defaultType = in_array($this->query('type'), MARK_TYPES, true) ? $this->query('type') : 'other';
        $defaultOrigin = text($this->query('origin'), 500, 'Origin');
        ['marks' => $marks, 'ignored' => $ignored] = Exchange::parse($path);
        if (!$marks) throw new HttpError(400, 'That file has no waypoints or placemarks in it.');
        if ($target && !in_array($target, array_column($this->store->listCollections($user), 'id'), true)) throw new HttpError(400, 'That collection no longer exists.');

        $seen = [];
        $isNew = function (array $m) use (&$seen) {
            $key = mb_strtolower($m['name']);
            foreach ($seen[$key] ?? [] as $p) if (distance($p, [$m['lng'], $m['lat']]) < 1) return false;
            $seen[$key][] = [$m['lng'], $m['lat']];
            return true;
        };
        $mine = $this->store->listMarks($user);
        foreach ($mine as $m) $isNew($m);
        $fresh = array_values(array_filter($marks, $isNew));
        // Photos are prepared before the transaction, so that nobody else has to wait for them.
        $photos = 0;
        foreach ($fresh as &$m) {
            foreach ($m['photos'] as $i => $read) {
                try {
                    $m['photos'][$i] = preparePhoto($read());
                    $photos++;
                } catch (HttpError) {
                    unset($m['photos'][$i]);
                }
            }
        }
        unset($m);
        transaction($this->store->db, function () use ($user, $target, $newCollection, $defaultType, $defaultOrigin, $marks, $mine, $fresh) {
            $byName = [];
            foreach ($this->store->listCollections($user) as $c) $byName[mb_strtolower($c['name'])] = $c['id'];
            $collection = function (string $name) use (&$byName, $user) {
                return $byName[mb_strtolower($name)] ??= $this->store->createCollection($user, ['name' => $name, 'description' => '']);
            };
            foreach ($fresh as $m) {
                $ids = $target ? [$target] : ($newCollection !== '' ? [$collection($newCollection)] : array_map($collection, $m['collections']));
                $id = $this->store->createMark($user, [
                    ...$m, 'collectionIds' => $ids, 'type' => $m['type'] ?? $defaultType, 'origin' => $m['origin'] ?: $defaultOrigin, 'confirmed' => $m['confirmed'] ?? $this->query('confirmed') === '1',
                ], $m['createdAt'], $m['updatedAt']);
                foreach ($m['photos'] as $photo) $this->store->addPhoto($id, $photo);
            }
            // Marks that were already here still join the collection they arrived in.
            $join = $target ?? ($newCollection !== '' ? $collection($newCollection) : null);
            if ($join !== null) foreach ($marks as $m) foreach ($mine as &$old) {
                if (mb_strtolower($old['name']) !== mb_strtolower($m['name']) || distance([$old['lng'], $old['lat']], [$m['lng'], $m['lat']]) >= 1) continue;
                if (!in_array($join, $old['collectionIds'], true)) {
                    $old['collectionIds'][] = $join;
                    $this->store->setCollections($user, $old['id'], $old['collectionIds']);
                }
                break;
            }
        });
        return ['added' => count($fresh), 'skipped' => count($marks) - count($fresh), 'ignored' => $ignored, 'photos' => $photos];
    }

    // What the phone app needs beyond the website's own routes: lasting sign-in, safe retries, and chart downloads. See docs/sync.md.

    private function sync(): null
    {
        return $this->sendIfChanged(['library' => $this->store->library(), 'marks' => $this->store->listMarks($this->id()), 'collections' => $this->store->listCollections($this->id()), 'layers' => $this->layers()->info()]);
    }
    private function syncCollection(): array
    {
        $b = $this->body();
        $input = readCollection($b);
        // One with that name may have been made on the website in the meantime. They become the same collection.
        return ['id' => $this->store->once($this->id(), required($b['key'] ?? null, 100, 'Key'), function () use ($input) {
            foreach ($this->store->listCollections($this->id()) as $c) if (mb_strtolower($c['name']) === mb_strtolower($input['name'])) return $c['id'];
            return $this->store->createCollection($this->id(), $input);
        })];
    }
    private function syncMark(): array
    {
        $b = $this->body();
        $mark = readMark($b);
        // Made offline, so the time is the phone's. A phone with a fast clock can't date a mark in the future.
        $at = is_string($b['createdAt'] ?? null) ? parseDate($b['createdAt']) : null;
        $created = iso(min($at ?? INF, nowMs()));
        $id = $this->store->once($this->id(), required($b['key'] ?? null, 100, 'Key'), fn() => $this->store->createMark($this->id(), $mark, $created));
        return $this->store->getMark($this->id(), $id);
    }
    private function unchanged(mixed $since): array
    {
        $mark = $this->store->getMark($this->id(), $this->param());
        if ($since !== $mark['updatedAt']) throw new HttpError(409, 'That mark has changed on the website.');
        return $mark;
    }
    private function syncEdit(): array
    {
        $b = $this->body();
        $mark = readMark($b);
        return transaction($this->store->db, function () use ($b, $mark) {
            ['id' => $id] = $this->unchanged($b['unchangedSince'] ?? null);
            $this->store->updateMark($this->id(), $id, $mark);
            return $this->store->getMark($this->id(), $id);
        });
    }
    private function syncDelete(): array
    {
        transaction($this->store->db, fn() => $this->store->deleteMark($this->id(), $this->unchanged($this->query('unchangedSince'))['id']));
        return ['ok' => true];
    }
    private function syncPhoto(): array
    {
        $key = required($this->query('key'), 100, 'Key');
        $this->store->getMark($this->id(), $this->param());
        return ['id' => $this->store->made($this->id(), $key) ?? $this->newPhoto(fn($make) => $this->store->once($this->id(), $key, $make))];
    }
    private function syncDocument(): array
    {
        $key = required($this->query('key'), 100, 'Key');
        $this->store->getMark($this->id(), $this->param());
        // Only counted against the limit if it isn't one that's already here.
        $id = $this->store->once($this->id(), $key, fn() => $this->newDocument()['id']);
        foreach ($this->store->getMark($this->id(), $this->param())['documents'] as $d) if ($d['id'] === $id) return $d;
        throw new HttpError(404, 'That document was deleted.');
    }
}
