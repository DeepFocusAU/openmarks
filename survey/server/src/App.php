<?php
declare(strict_types=1);
namespace OpenSurvey;

use OpenMarks\{Accounts, HttpError, Server};
use function OpenMarks\{checkDocument, documentHeaders, idList, iso, json, nowMs, parseDate, preparePhoto, readExtra, required, text, transaction};
use const OpenMarks\DOCUMENT_BYTES;

/** Answers what a browser or phone asks OpenSurvey for. Signing in, people and the depth chart are in OpenMarks' Server. */
final class App extends Server
{
    protected const NAME = 'OpenSurvey';
    // Browsers share cookies between the ports of one computer, so these can't have OpenMarks' names.
    protected const COOKIE = 'opensurvey_session';
    protected const GOOGLE_COOKIE = 'opensurvey_google';
    protected const INVITE_COOKIE = 'opensurvey_invite';
    /** Targets that can be sent or changed in one request. */
    private const MANY = 1000;
    private const MANY_BYTES = 8 << 20;
    private const TILE_BYTES = 6 << 20;
    private const PAGE = 5000;

    /** @var Records */
    protected Accounts $store;
    private Datasets $datasets;

    protected function open(string $data): Accounts
    {
        $this->datasets = new Datasets("$data/surveys");
        return new Records("$data/opensurvey.db");
    }
    protected function routes(): array
    {
        $edit = fn(callable $do) => function () use ($do) {
            if (!$this->store->canEdit($this->id())) throw new HttpError(403, 'You can look at everything here, but not change it. Ask the admin if you need to.');
            return $do();
        };
        return [
            'GET /api/health' => fn() => ['ok' => true, 'app' => self::NAME],
            'GET /api/me' => fn() => ['username' => $this->user['username'], 'admin' => $this->user['admin'], 'canEdit' => $this->store->canEdit($this->id())],
            'PUT /api/people/:id' => $this->personOrRole(...),
            'GET /api/changes' => $this->changes(...),
            'POST /api/targets' => $edit($this->addTargets(...)), 'PUT /api/targets' => $edit($this->changeTargets(...)), 'POST /api/undo' => $edit($this->undo(...)), 'GET /api/batches' => fn() => $this->store->batches($this->whole('before') ?? PHP_INT_MAX, 50), 'GET /api/backup' => $this->backup(...), 'GET /api/targets/:id/history' => fn() => $this->store->history($this->param()),
            'POST /api/categories' => $edit($this->addCategory(...)), 'PUT /api/categories/:id' => $edit($this->editCategory(...)), 'DELETE /api/categories/:id' => $edit($this->deleteCategory(...)),
            'POST /api/surveys' => $edit($this->addSurvey(...)), 'PUT /api/surveys/:id' => $edit($this->editSurvey(...)), 'DELETE /api/surveys/:id' => $edit($this->deleteSurvey(...)),
            'POST /api/surveys/:id/datasets' => $edit($this->addDataset(...)), 'POST /api/datasets/:id/tiles' => $edit($this->saveTiles(...)), 'POST /api/datasets/:id/original/:n' => $edit($this->saveOriginal(...)),
            'POST /api/datasets/:id/ready' => $edit($this->finishDataset(...)), 'PUT /api/datasets/:id' => $edit($this->editDataset(...)), 'DELETE /api/datasets/:id' => $edit($this->deleteDataset(...)),
            'GET /api/datasets/:id/original/:n' => $this->original(...), 'GET /api/datasets/:id/pack' => $this->datasetPack(...), 'GET /tiles/survey/:id/:layer/:z/:x/:y' => $this->surveyTile(...),
            'POST /api/(targets|surveys)/:id/photos' => $edit($this->addPhoto(...)), 'POST /api/(targets|surveys)/:id/documents' => $edit($this->addDocument(...)),
            'GET /api/photos/:id' => $this->photo(...), 'GET /api/documents/:id' => $this->document(...),
            'DELETE /api/photos/:id' => $edit(fn() => $this->deleteFile('photos')), 'DELETE /api/documents/:id' => $edit(fn() => $this->deleteFile('documents')),
            'GET /api/openmarks' => fn() => (new Publisher($this->store))->status(), 'POST /api/openmarks' => $this->connectOpenMarks(...), 'DELETE /api/openmarks' => $this->disconnectOpenMarks(...),
            'POST /api/publish' => $edit($this->publish(...)),
        ];
    }
    private function name(): string
    {
        return $this->user['username'];
    }
    private function personOrRole(): array
    {
        $this->adminOnly();
        $role = $this->body()['role'] ?? null;
        if ($role === null) return $this->person();
        if (!in_array($role, ['editor', 'viewer'], true)) throw new HttpError(400, 'Choose what they can do.');
        if (!$this->store->setRole($this->param(), $role)) throw new HttpError(404, 'That person no longer exists.');
        return ['ok' => true];
    }
    private function whole(string $name): ?int
    {
        $v = $this->query($name);
        return $v !== null && preg_match('/^\d{1,15}$/D', $v) ? (int) $v : null;
    }

    private function changes(): null
    {
        $after = preg_match('/^(\d{1,15})\.(\d{1,15})$/D', $this->query('after') ?? '', $m) ? [(int) $m[1], (int) $m[2]] : null;
        $body = json($this->store->changes($this->whole('since') ?? 0, $this->whole('to'), $after, max(1, min(self::PAGE, $this->whole('limit') ?? self::PAGE))));
        // These are big, and not every web server compresses what PHP sends.
        if (strlen($body) > 2000 && str_contains($_SERVER['HTTP_ACCEPT_ENCODING'] ?? '', 'gzip') && !ini_get('zlib.output_compression')) {
            header('content-encoding: gzip');
            header('vary: accept-encoding');
            $body = gzencode($body, 4);
        }
        $this->send('application/json; charset=utf-8', $body, 'no-store');
        return null;
    }

    // Targets

    private function many(array $b, string $field): array
    {
        $list = $b[$field] ?? null;
        if (!is_array($list) || !array_is_list($list) || !$list || array_filter($list, fn($t) => !is_array($t))) throw new HttpError(400, "That list isn't valid.");
        if (count($list) > self::MANY) throw new HttpError(400, 'Up to ' . self::MANY . ' targets can be sent at once.');
        return $list;
    }
    private function key(array $b): string
    {
        return required($b['key'] ?? null, 100, 'Key');
    }
    private function addTargets(): array
    {
        $b = $this->body(self::MANY_BYTES);
        $now = nowMs();
        $targets = array_map(function ($t) use ($now) {
            $at = is_string($t['createdAt'] ?? null) ? parseDate($t['createdAt']) : null;
            // Such as the folders it was in, in the file it came from.
            return ['fields' => array_diff_key(readTarget($t), ['deleted' => 1]), 'createdAt' => $at === null ? null : iso(min($at, $now)), 'from' => facts($t['from'] ?? null, 4000, 'Where it came from')];
        }, $this->many($b, 'targets'));
        return ['ids' => $this->store->addTargets($targets, $this->name(), $this->id(), $this->key($b))];
    }
    private function changeTargets(): array
    {
        $b = $this->body(self::MANY_BYTES);
        $changes = array_map(fn($c) => ['id' => idList([$c['id'] ?? null])[0], 'set' => readTarget(is_array($c['set'] ?? null) ? $c['set'] : []), 'was' => is_array($c['was'] ?? null) ? $c['was'] : []], $this->many($b, 'changes'));
        return $this->store->change($changes, $this->name(), $this->id(), $this->key($b));
    }
    /** The whole database as one file, for the admin to keep somewhere else. The survey files are too big to go with it. */
    private function backup(): null
    {
        $this->adminOnly();
        set_time_limit(280);
        $file = tempnam(sys_get_temp_dir(), 'opensurvey');
        unlink($file);
        try {
            $this->store->copyTo($file);
            header('content-type: application/vnd.sqlite3');
            header('content-length: ' . filesize($file));
            header('content-disposition: attachment; filename="opensurvey-' . gmdate('Y-m-d') . '.db"');
            header('cache-control: no-store');
            while (ob_get_level()) ob_end_clean();
            readfile($file);
        } finally {
            if (is_file($file)) unlink($file);
        }
        return null;
    }
    private function undo(): array
    {
        return $this->store->undo(idList([$this->body()['batch'] ?? null])[0], $this->name());
    }

    private function addCategory(): array
    {
        $b = $this->body();
        $level = $b['level'] ?? 1;
        if (!in_array($level, [1, 2, 3], true)) throw new HttpError(400, "That level isn't valid.");
        return ['id' => $this->store->addCategory([...['name' => required($b['name'] ?? null, 100, 'Name')], ...readCategory($b)], idOrNull($b['parentId'] ?? null, 'category'), $level)];
    }
    private function editCategory(): array
    {
        $this->store->updateCategory($this->param(), readCategory($this->body()));
        return ['ok' => true];
    }
    private function deleteCategory(): array
    {
        set_time_limit(120);
        $this->store->deleteCategory($this->param(), $this->name());
        return ['ok' => true];
    }

    // Surveys and their data

    private function addSurvey(): array
    {
        $b = $this->body(self::MANY_BYTES);
        return ['id' => $this->store->saveSurvey(null, readSurvey($b), $this->name(), $this->id(), $this->key($b))];
    }
    private function editSurvey(): array
    {
        return ['id' => $this->store->saveSurvey($this->param(), readSurvey($this->body(self::MANY_BYTES)), $this->name())];
    }
    private function deleteSurvey(): array
    {
        set_time_limit(120);
        foreach ($this->store->deleteSurvey($this->param(), $this->name()) as $id) $this->datasets->delete($id);
        return ['ok' => true];
    }
    private function addDataset(): array
    {
        foreach ($this->store->abandoned() as $old) $this->removeDataset($old);
        $b = $this->body();
        $kind = $b['kind'] ?? null;
        if (!in_array($kind, ['depth', 'value', 'image'], true)) throw new HttpError(400, 'Say what the data is.');
        $id = $this->store->addDataset($this->param(), required($b['name'] ?? null, 200, 'Name'), $kind, $this->name());
        $this->datasets->create($id);
        return ['id' => $id];
    }
    private function loading(): int
    {
        $id = $this->param();
        if ($this->store->getDataset($id)['state'] !== 'loading') throw new HttpError(409, 'That data has already been loaded.');
        return $id;
    }
    /** Many tiles in one request: a length, that much JSON listing them as [layer, zoom, column, row, bytes], then the tiles themselves. */
    private function saveTiles(): array
    {
        $id = $this->loading();
        $raw = $this->file(self::TILE_BYTES, 'No tiles were sent.');
        $bad = new HttpError(400, "Those tiles aren't valid.");
        $size = strlen($raw) >= 4 ? unpack('N', $raw)[1] : throw $bad;
        $list = json_decode(substr($raw, 4, $size), true);
        if (!is_array($list) || !array_is_list($list)) throw $bad;
        $at = 4 + $size;
        $tiles = [];
        foreach ($list as $t) {
            if (!is_array($t) || !array_is_list($t) || count($t) !== 5 || !in_array($t[0], Datasets::LAYERS, true) || array_filter(array_slice($t, 1), fn($n) => !is_int($n) || $n < 0) || $t[1] > 24 || $t[2] >= 2 ** $t[1] || $t[3] >= 2 ** $t[1] || $at + $t[4] > strlen($raw)) throw $bad;
            $tiles[] = [$t[0], $t[1], $t[2], $t[3], substr($raw, $at, $t[4])];
            $at += $t[4];
        }
        if ($at !== strlen($raw)) throw $bad;
        // Shown to other people as a picture, so it has to be one.
        foreach ($tiles as $t) if ($t[0] === 'picture' && !(str_starts_with($t[4], 'RIFF') && substr($t[4], 8, 4) === 'WEBP') && !str_starts_with($t[4], "\x89PNG")) throw $bad;
        $this->datasets->save($id, $tiles);
        return ['ok' => true];
    }
    private function saveOriginal(): array
    {
        $id = $this->loading();
        if ($this->param(1) > 99) throw new HttpError(400, 'Up to 100 files can be loaded together.');
        $this->datasets->keep($id, $this->param(1), $this->whole('at') ?? 0, $this->file(self::MANY_BYTES, 'That file is empty.'));
        return ['ok' => true];
    }
    private function finishDataset(): array
    {
        $id = $this->loading();
        $b = $this->body(self::MANY_BYTES);
        $this->store->finishDataset($id, facts($b['facts'] ?? null, 200_000, 'What was worked out'), outline($b['boundary'] ?? null), $this->datasets->bytes($id));
        return ['ok' => true];
    }
    private function editDataset(): array
    {
        $b = $this->body();
        $d = $this->store->getDataset($this->param());
        // How it's drawn can be changed. What was measured can't.
        $look = facts($b['look'] ?? (array) ($d['facts']->look ?? []), 4000, 'How it looks');
        $this->store->editDataset($d['id'], required($b['name'] ?? $d['name'], 200, 'Name'), [...(array) $d['facts'], 'look' => (object) $look]);
        return ['ok' => true];
    }
    private function removeDataset(int $id): void
    {
        $this->store->deleteDataset($id);
        $this->datasets->delete($id);
    }
    private function deleteDataset(): array
    {
        $this->removeDataset($this->param());
        return ['ok' => true];
    }
    private function original(): null
    {
        $names = $this->store->getDataset($this->param())['facts']->files ?? [];
        $n = $this->param(1);
        $this->datasets->sendOriginal($this->param(), $n, is_string($names[$n]->name ?? null) ? $names[$n]->name : 'survey');
        return null;
    }
    private function datasetPack(): null
    {
        $after = preg_match('~^(' . implode('|', Datasets::LAYERS) . ')/(\d{1,2})/(\d{1,9})/(\d{1,9})$~D', $this->query('after') ?? '', $m) ? [$m[1], (int) $m[2], (int) $m[3], (int) $m[4]] : null;
        $pack = $this->datasets->pack($this->param(), $after);
        $head = json(['more' => $pack['more'], 'tiles' => array_map(fn($t) => [$t['layer'], $t['z'], $t['x'], $t['y'], strlen($t['data'])], $pack['tiles'])]);
        $this->send('application/octet-stream', pack('N', strlen($head)) . $head . implode('', array_column($pack['tiles'], 'data')), 'no-store');
        return null;
    }
    private function surveyTile(): null
    {
        if (!in_array($this->args[1], Datasets::LAYERS, true)) throw new HttpError(404, 'Not found.');
        $tile = $this->datasets->tile($this->param(), $this->args[1], ...$this->tileAt(2, 24));
        // A data set never changes once it's loaded, so its tiles can be kept for good.
        if ($tile === null) {
            http_response_code(204);
            header('cache-control: ' . self::KEEP);
        } else $this->send($this->args[1] === 'picture' ? (str_starts_with($tile, 'RIFF') ? 'image/webp' : 'image/png') : 'application/octet-stream', $tile);
        return null;
    }

    // Photos and documents

    private function addPhoto(): array
    {
        [$on, $id] = [$this->args[0], $this->param(1)];
        $key = $this->query('key');
        if ($this->store->owner($on, $id)['photos'] >= 50) throw new HttpError(400, 'Up to 50 photos can be added.');
        $made = $key === null ? null : $this->store->made($this->id(), required($key, 100, 'Key'));
        if ($made !== null) return ['id' => $made];
        $photo = preparePhoto($this->file(40 << 20, 'No photo was sent.'));
        // Preparing a photo takes a moment, so the target may have gone by now.
        $add = function () use ($on, $id, $photo) {
            $this->store->owner($on, $id);
            return $this->store->addPhoto($on, $id, $photo);
        };
        return ['id' => $key === null ? $add() : $this->store->once($this->id(), $key, $add)];
    }
    private function photo(): null
    {
        $thumb = $this->query('size') === 'thumb';
        $p = $this->store->getPhoto($this->param(), $thumb);
        $this->send($thumb ? 'image/jpeg' : $p['mime'], $p['data']);
        return null;
    }
    private function addDocument(): array
    {
        [$on, $id] = [$this->args[0], $this->param(1)];
        $doc = checkDocument($this->query('name'), $this->file(DOCUMENT_BYTES, 'That file is empty.'), $this->store->owner($on, $id)['documents']);
        $key = $this->query('key');
        if ($key === null) return $this->store->addDocument($on, $id, $doc);
        $n = $this->store->once($this->id(), required($key, 100, 'Key'), fn() => $this->store->addDocument($on, $id, $doc)['id']);
        return array_diff_key($this->store->getDocument($n), ['data' => 1]);
    }
    private function document(): null
    {
        $d = $this->store->getDocument($this->param());
        foreach (documentHeaders($d) as $k => $v) header("$k: $v");
        header('content-length: ' . strlen($d['data']));
        echo $d['data'];
        return null;
    }
    private function deleteFile(string $table): array
    {
        $this->store->deleteFile($table, $this->param());
        return ['ok' => true];
    }

    // OpenMarks

    private function connectOpenMarks(): array
    {
        $this->adminOnly();
        $b = $this->body();
        return (new Publisher($this->store))->connect($b['url'] ?? null, $b['username'] ?? null, $b['password'] ?? null);
    }
    private function disconnectOpenMarks(): array
    {
        $this->adminOnly();
        return (new Publisher($this->store))->disconnect();
    }
    private function publish(): array
    {
        $b = $this->body();
        $ids = array_values(array_unique(idList($b['ids'] ?? null)));
        if (count($ids) > 25) throw new HttpError(400, 'Up to 25 targets can be published at once.');
        $by = $b['by'] ?? null;
        if (!in_array($by, ['category', 'group', 'survey', 'name'], true)) throw new HttpError(400, 'Choose which collections to make.');
        return (new Publisher($this->store))->publish($ids, $by, $by === 'name' ? required($b['name'] ?? null, 100, 'Collection name') : '', ($b['over'] ?? null) === true);
    }
}
