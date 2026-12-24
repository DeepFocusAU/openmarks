<?php
declare(strict_types=1);
namespace OpenSurvey;

use OpenMarks\{Blob, HttpError};
use function OpenMarks\{all, connect, json, one, run, transaction};

/**
 * The points, depths and pictures of surveys. Each data set has a folder of its own, with its map tiles and the files it was made from, so that
 * a big one never slows down the records, and can be removed at once. The browser that loads a file makes the tiles. Here they're only kept and sent.
 */
final class Datasets
{
    /** What a tile can hold: heights or other measured values, points with everything measured at them, or a picture. */
    public const LAYERS = ['grid', 'points', 'picture'];
    private const PACK_BYTES = 4 << 20;
    /** @var array<int, \PDO> */
    private array $open = [];

    public function __construct(private readonly string $dir) {}

    private function folder(int $id): string
    {
        return "$this->dir/$id";
    }
    public function create(int $id): void
    {
        if (!is_dir($this->folder($id))) mkdir($this->folder($id), 0700, true);
        $this->db($id, true)->exec('CREATE TABLE IF NOT EXISTS tiles (layer TEXT NOT NULL, z INTEGER NOT NULL, x INTEGER NOT NULL, y INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (layer, z, x, y))');
    }
    private function db(int $id, bool $write = false): \PDO
    {
        $file = $this->folder($id) . '/tiles.db';
        if (!$write && !is_file($file)) throw new HttpError(404, 'That data no longer exists.');
        return $this->open[$id] ??= connect($file, !$write);
    }
    /** @param array<int, array{string, int, int, int, string}> $tiles layer, zoom, column, row, bytes */
    public function save(int $id, array $tiles): void
    {
        $db = $this->db($id, true);
        transaction($db, function () use ($db, $tiles) {
            foreach ($tiles as [$layer, $z, $x, $y, $data]) run($db, 'INSERT OR REPLACE INTO tiles VALUES (?, ?, ?, ?, ?)', [$layer, $z, $x, $y, new Blob($data)]);
        });
    }
    public function tile(int $id, string $layer, int $z, int $x, int $y): ?string
    {
        return one($this->db($id), 'SELECT data FROM tiles WHERE layer = ? AND z = ? AND x = ? AND y = ?', [$layer, $z, $x, $y])['data'] ?? null;
    }
    /** Up to about 4 MB of tiles, for a phone that keeps the whole data set. */
    public function pack(int $id, ?array $after): array
    {
        $db = $this->db($id);
        $rows = run($db, 'SELECT layer, z, x, y, data FROM tiles WHERE (layer, z, x, y) > (?, ?, ?, ?) ORDER BY layer, z, x, y', $after ?? ['', 0, 0, 0]);
        $tiles = [];
        $bytes = 0;
        $more = false;
        while ($t = $rows->fetch()) {
            if ($tiles && $bytes + strlen($t['data']) > self::PACK_BYTES) {
                $more = true;
                break;
            }
            $bytes += strlen($t['data']);
            $tiles[] = $t;
        }
        return ['more' => $more, 'tiles' => $tiles];
    }
    public function bytes(int $id): int
    {
        return (int) one($this->db($id), 'SELECT coalesce(sum(length(data)), 0) AS n FROM tiles')['n'];
    }

    // The files it was made from

    private function original(int $id, int $n): string
    {
        return $this->folder($id) . "/original-$n";
    }
    /** Files arrive in pieces, because web hosts limit the size of a request. A piece sent twice does no harm. */
    public function keep(int $id, int $n, int $at, string $data): void
    {
        if (!is_dir($this->folder($id))) throw new HttpError(404, 'That data no longer exists.');
        $f = fopen($this->original($id, $n), 'c+b');
        fseek($f, 0, SEEK_END);
        if (ftell($f) < $at) throw new HttpError(409, 'Part of that file is missing. Load it again.');
        fseek($f, $at);
        if (fwrite($f, $data) !== strlen($data)) throw new HttpError(507, 'The server has no room left for that file.');
        fclose($f);
    }
    public function sendOriginal(int $id, int $n, string $name): void
    {
        $file = $this->original($id, $n);
        if (!is_file($file)) throw new HttpError(404, 'The original file was not kept.');
        header('content-type: application/octet-stream');
        header("content-disposition: attachment; filename*=UTF-8''" . rawurlencode($name));
        header('cache-control: no-store');
        header('content-length: ' . filesize($file));
        set_time_limit(0);
        while (ob_get_level()) ob_end_clean();
        readfile($file);
    }
    public function delete(int $id): void
    {
        unset($this->open[$id]);
        foreach (glob($this->folder($id) . '/*') ?: [] as $f) @unlink($f);
        @rmdir($this->folder($id));
    }
}
