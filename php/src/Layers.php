<?php
declare(strict_types=1);
namespace OpenMarks;

/**
 * Depth data lives in one MBTiles file per survey, holding 512 px "terrarium" tiles: metres = red x 256 + green + blue / 256 - 32768,
 * and pure black means no data. Here a height is kept as that whole colour number, N, so stored heights pass through untouched.
 */
const TILE = 512;
const SEA_LEVEL = 32768 * 256;

/** Pixel position on the whole map at a zoom. */
function project(float $lng, float $lat, int $z): array
{
    $size = TILE * 2 ** $z;
    $s = sin(deg2rad(max(-85.05, min(85.05, $lat))));
    return [(($lng + 180) / 360) * $size, (0.5 - log((1 + $s) / (1 - $s)) / (4 * M_PI)) * $size];
}
/** Finer steps than the surveys can measure would only make the tiles bigger. */
function rounded(float $n): int
{
    $depth = abs($n - SEA_LEVEL);
    $step = $depth < 51200 ? 8 : ($depth < 256000 ? 32 : 128);
    return max(1, min(0xffffff, (int) floor($n / $step + 0.5) * $step));
}
function picture(string $tile): ?\GdImage
{
    $im = @imagecreatefromstring($tile) ?: null;
    if ($im && !imageistruecolor($im)) imagepalettetotruecolor($im);
    return $im;
}

final class Source
{
    public readonly array $info;
    public readonly int $minzoom;
    private \PDO $db;
    private array $pictures = [];

    public function __construct(public readonly string $path)
    {
        $this->db = connect($path, readOnly: true);
        $meta = array_column(all($this->db, 'SELECT name, value FROM metadata'), 'value', 'name');
        $this->minzoom = (int) $meta['minzoom'];
        $id = basename($path, '.mbtiles');
        $this->info = [
            'id' => $id, 'name' => $meta['name'] ?? $id, 'attribution' => $meta['attribution'] ?? '', 'datum' => $meta['datum'] ?? '', 'kind' => ($meta['kind'] ?? '') === 'image' ? 'image' : 'depth',
            'added' => $meta['added'] ?? null, 'maxzoom' => (int) $meta['maxzoom'], 'bounds' => array_map('floatval', explode(',', $meta['bounds'] ?? '-180,-85,180,85')),
        ];
    }

    public function raw(int $z, int $x, int $y): ?string
    {
        return one($this->db, 'SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?', [$z, $x, 2 ** $z - 1 - $y])['tile_data'] ?? null;
    }
    public function picture(int $z, int $x, int $y): ?\GdImage
    {
        $key = "$z/$x/$y";
        if (!array_key_exists($key, $this->pictures)) {
            if (count($this->pictures) >= 24) array_shift($this->pictures);
            $raw = $this->raw($z, $x, $y);
            $this->pictures[$key] = $raw === null ? null : picture($raw);
        }
        return $this->pictures[$key];
    }

    /** The tiles that touch an area, zoom by zoom in a fixed order, optionally from a place reached earlier. */
    public function within(array $box, ?array $after = null): \Generator
    {
        [[$w, $s, $e, $n], $maxzoom] = [$box['bounds'], $box['maxzoom']];
        [$bw, $bs, $be, $bn] = $this->info['bounds'];
        if ($bw > $e || $be < $w || $bs > $n || $bn < $s) return;
        for ($z = max(0, $after[0] ?? 0); $z <= min($maxzoom, $this->info['maxzoom']); $z++) {
            $top = 2 ** $z - 1;
            $at = fn(float $v) => (int) max(0, min($top, floor($v / TILE)));
            [$x0, $y0] = array_map($at, project($w, $n, $z));
            [$x1, $y1] = array_map($at, project($e, $s, $z));
            $resume = $after && $after[0] === $z;
            [$from, $row] = $resume ? [$after[1], $top - $after[2]] : [-1, -1];
            $found = all($this->db, 'SELECT tile_column AS x, tile_row AS r, length(tile_data) AS bytes FROM tiles WHERE zoom_level = ? AND tile_column BETWEEN ? AND ?
                AND tile_row BETWEEN ? AND ? AND (tile_column > ? OR (tile_column = ? AND tile_row > ?)) ORDER BY tile_column, tile_row', [$z, $x0, $x1, $top - $y1, $top - $y0, $from, $from, $row]);
            foreach ($found as $t) yield ['z' => $z, 'x' => $t['x'], 'y' => $top - $t['r'], 'bytes' => $t['bytes']];
        }
    }

    /** N at a cell of the whole map at this survey's deepest zoom, or NAN where it's empty. */
    private function cell(int $cx, int $cy): float
    {
        $z = $this->info['maxzoom'];
        $side = TILE * 2 ** $z;
        if ($cx < 0 || $cy < 0 || $cx >= $side || $cy >= $side) return NAN;
        $im = $this->picture($z, $cx >> 9, $cy >> 9);
        return $im && ($n = imagecolorat($im, $cx & 511, $cy & 511) & 0xffffff) ? (float) $n : NAN;
    }

    /**
     * N at a pixel position of the deepest zoom, on a smooth curve through the survey's own values (Catmull-Rom),
     * or a straight line beside gaps. NAN where the nearest cell is empty.
     */
    public function sample(float $x, float $y): float
    {
        [$x, $y] = [$x - 0.5, $y - 0.5];
        [$x0, $y0] = [(int) floor($x), (int) floor($y)];
        [$wx, $wy] = [curve($x - $x0), curve($y - $y0)];
        $sum = 0.0;
        for ($r = 0; $r < 4; $r++) for ($c = 0; $c < 4; $c++) $sum += $this->cell($x0 - 1 + $c, $y0 - 1 + $r) * $wx[$c] * $wy[$r];
        return is_nan($sum) ? besideGap($x, $y, $this->cell(...)) : $sum;
    }

    /**
     * One tile of this survey as a list of N, with 0 where it's empty, or null when it has nothing there.
     * It's enlarged from the deepest zoom when asked for more.
     */
    public function grid(int $z, int $x, int $y): ?array
    {
        $deepest = $this->info['maxzoom'];
        if ($z < $this->minzoom) return null;
        if ($z <= $deepest) {
            $im = $this->picture($z, $x, $y);
            if (!$im) return null;
            $out = [];
            for ($r = 0; $r < TILE; $r++) for ($c = 0; $c < TILE; $c++) $out[] = imagecolorat($im, $c, $r) & 0xffffff;
            return $out;
        }
        $k = 2 ** ($z - $deepest);
        if (!$this->picture($deepest, intdiv($x, $k), intdiv($y, $k))) return null;

        // Along each row of cells first, then down the columns. That needs far fewer steps than sixteen cells for every pixel.
        $places = function (int $tile) use ($k) {
            $at = $w = [];
            for ($i = 0; $i < TILE; $i++) {
                $p = ($tile * TILE + $i + 0.5) / $k - 0.5;
                $at[] = (int) floor($p);
                $w[] = curve($p - floor($p));
            }
            return [$at, $w];
        };
        [$ax, $wx] = $places($x);
        [$ay, $wy] = $places($y);
        $cells = $rows = [];
        for ($cy = $ay[0] - 1; $cy <= $ay[TILE - 1] + 2; $cy++) {
            for ($cx = $ax[0] - 1, $line = []; $cx <= $ax[TILE - 1] + 2; $cx++) $line[$cx] = $this->cell($cx, $cy);
            $cells[$cy] = $line;
            $row = [];
            foreach ($ax as $i => $c) {
                $w = $wx[$i];
                $row[] = $line[$c - 1] * $w[0] + $line[$c] * $w[1] + $line[$c + 1] * $w[2] + $line[$c + 2] * $w[3];
            }
            $rows[$cy] = $row;
        }
        $near = fn(int $cx, int $cy) => $cells[$cy][$cx] ?? NAN;
        $out = [];
        foreach ($ay as $j => $r) {
            [$a, $b, $c, $d] = [$rows[$r - 1], $rows[$r], $rows[$r + 1], $rows[$r + 2]];
            [$p, $q, $s, $t] = $wy[$j];
            for ($i = 0; $i < TILE; $i++) {
                $n = $a[$i] * $p + $b[$i] * $q + $c[$i] * $s + $d[$i] * $t;
                if ($n !== $n) $n = besideGap(($x * TILE + $i + 0.5) / $k - 0.5, ($y * TILE + $j + 0.5) / $k - 0.5, $near);
                if ($n !== $n) {
                    $out[] = 0;
                    continue;
                }
                $depth = $n - SEA_LEVEL;
                $step = $depth > -51200 && $depth < 51200 ? 8 : ($depth > -256000 && $depth < 256000 ? 32 : 128);
                $out[] = (int) ($n / $step + 0.5) * $step;
            }
        }
        return $out;
    }
}

/** The Catmull-Rom weights of the four cells around a point. */
function curve(float $t): array
{
    return [$t * (-0.5 + $t * (1 - 0.5 * $t)), 1 + $t * $t * (-2.5 + 1.5 * $t), $t * (0.5 + $t * (2 - 1.5 * $t)), $t * $t * (-0.5 + 0.5 * $t)];
}
function besideGap(float $x, float $y, callable $cell): float
{
    if (is_nan($cell((int) floor($x + 0.5), (int) floor($y + 0.5)))) return NAN;
    [$x0, $y0] = [(int) floor($x), (int) floor($y)];
    $sum = $weight = 0.0;
    for ($r = 0; $r < 2; $r++) for ($c = 0; $c < 2; $c++) {
        $v = $cell($x0 + $c, $y0 + $r);
        $w = ($c ? $x - $x0 : 1 - $x + $x0) * ($r ? $y - $y0 : 1 - $y + $y0);
        if (!is_nan($v)) {
            $sum += $v * $w;
            $weight += $w;
        }
    }
    return $weight > 0 ? $sum / $weight : NAN;
}

/** Every chart layer in a folder: depth surveys, which are combined into one, and images. */
final class Layers
{
    /** Smooth curves between coarse samples are drawn by the server up to at least this zoom. */
    private const MIN_TOP_ZOOM = 15;
    /** Drawn tiles are kept, up to about this many bytes. */
    private const CACHE_BYTES = 600 << 20;
    /** Tiles drawn at once. The hosting account's processes are shared with its other sites. */
    private const DRAWING = 4;
    /** @var Source[] */
    private array $sources = [];
    /** Changes whenever the layers do, so that browsers know to fetch new tiles. */
    public readonly int $version;

    public function __construct(private string $dir, private string $cache)
    {
        $version = 1;
        foreach (glob("$dir/*.mbtiles") ?: [] as $path) {
            try {
                $this->sources[] = new Source($path);
                $version = ($version * 31 + crc32(basename($path) . filemtime($path) . filesize($path))) % 2 ** 40;
            } catch (\Throwable $e) {
                error_log('OpenMarks: skipped ' . basename($path) . ", which can't be read: {$e->getMessage()}");
            }
        }
        $this->version = $version;
        // Finest first, and the newest first where two are equally fine.
        usort($this->sources, fn($a, $b) => $b->info['maxzoom'] <=> $a->info['maxzoom'] ?: strcmp($b->info['added'] ?? '', $a->info['added'] ?? ''));
    }
    public function info(): array
    {
        return array_map(fn($s) => $s->info, $this->sources);
    }
    /** @return Source[] */
    private function depths(): array
    {
        return array_values(array_filter($this->sources, fn($s) => $s->info['kind'] === 'depth'));
    }
    public function maxzoom(): int
    {
        return max([self::MIN_TOP_ZOOM, ...array_map(fn($s) => $s->info['maxzoom'], $this->depths())]);
    }
    public function status(): array
    {
        return ['layers' => $this->info(), 'jobs' => [], 'maxzoom' => $this->maxzoom(), 'version' => $this->version];
    }
    private function find(string $id): ?Source
    {
        foreach ($this->sources as $s) if ($s->info['id'] === $id) return $s;
        return null;
    }
    public function remove(string $id): bool
    {
        $s = $this->find($id);
        return $s && unlink($s->path);
    }
    public function raw(string $id, int $z, int $x, int $y): ?string
    {
        return $this->find($id)?->raw($z, $x, $y);
    }
    public function image(string $id, int $z, int $x, int $y): ?string
    {
        $s = $this->find($id);
        return $s && $s->info['kind'] === 'image' ? $s->raw($z, $x, $y) : null;
    }
    public function size(array $box): array
    {
        $out = [];
        foreach ($this->sources as $s) {
            $tiles = $bytes = 0;
            foreach ($s->within($box) as $t) [$tiles, $bytes] = [$tiles + 1, $bytes + $t['bytes']];
            $out[] = ['id' => $s->info['id'], 'tiles' => $tiles, 'bytes' => $bytes];
        }
        return ['layers' => $out];
    }
    /** As many tiles as fit in `$limit` bytes, and always at least one. */
    public function pack(string $id, array $box, ?array $after, int $limit): ?array
    {
        $s = $this->find($id);
        if (!$s) return null;
        $tiles = [];
        $total = 0;
        foreach ($s->within($box, $after) as $t) {
            if ($tiles && $total + $t['bytes'] > $limit) return ['tiles' => $tiles, 'more' => true];
            $tiles[] = [...$t, 'data' => $s->raw($t['z'], $t['x'], $t['y'])];
            $total += $t['bytes'];
        }
        return ['tiles' => $tiles, 'more' => false];
    }

    /** One tile of every depth survey combined, as [type, bytes]. */
    public function depthTile(int $z, int $x, int $y): array
    {
        $file = "$this->cache/depth/$this->version/$z/$x/$y";
        $kept = @file_get_contents($file);
        if ($kept === false) {
            $lock = $this->turn();
            $kept = @file_get_contents($file);
            if ($kept === false) {
                $kept = $this->draw($z, $x, $y);
                saveFile($file, $kept);
                if (random_int(0, 199) === 0) $this->tidy();
            }
            if ($lock) fclose($lock);
        }
        return [str_starts_with($kept, 'RIFF') ? 'image/webp' : 'image/png', $kept];
    }
    /** Waits until fewer than DRAWING tiles are being drawn. @return resource|null */
    private function turn()
    {
        if (!is_dir($this->cache)) @mkdir($this->cache, 0700, true);
        $n = random_int(0, self::DRAWING - 1);
        $lock = @fopen("$this->cache/drawing-$n", 'c');
        for ($i = 1; $lock && $i < self::DRAWING; $i++) {
            if (flock($lock, LOCK_EX | LOCK_NB)) return $lock;
            fclose($lock);
            $lock = @fopen("$this->cache/drawing-" . ($n + $i) % self::DRAWING, 'c');
        }
        if ($lock) flock($lock, LOCK_EX);
        return $lock ?: null;
    }
    /** Clears out tiles drawn for an earlier set of layers, and the oldest ones when there are too many. */
    private function tidy(): void
    {
        $files = [];
        $total = 0;
        foreach (new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator("$this->cache/depth", \FilesystemIterator::SKIP_DOTS), \RecursiveIteratorIterator::LEAVES_ONLY, \RecursiveIteratorIterator::CATCH_GET_CHILD) as $f) {
            if (!str_contains($f->getPathname(), "/depth/$this->version/")) @unlink($f->getPathname());
            else {
                $files[$f->getPathname()] = [$f->getMTime(), $f->getSize()];
                $total += $f->getSize();
            }
        }
        if ($total < self::CACHE_BYTES) return;
        asort($files);
        foreach ($files as $path => [, $size]) {
            if ($total < self::CACHE_BYTES * 0.8) break;
            @unlink($path);
            $total -= $size;
        }
    }
    /**
     * Draws the tiles that people wait for most, which are those where a fine survey meets a coarser one, down to `$deepest`.
     * Every drawn tile is also kept as lossless WebP, half the size of the PNG it's first sent as. Stops after about `$seconds`,
     * and carries on from there the next time. HostGator restricts an account, with all its sites, that uses more than 25% of the
     * processor for 90 seconds, so this rests for nine times as long as it works. It also ended every run after about five
     * minutes, however little the run used, so keep runs shorter than that and don't start them in a loop.
     * @return array{drawn: int, packed: int, done: bool}
     */
    public function prepare(int $deepest, int $seconds): array
    {
        $until = microtime(true) + $seconds;
        $rest = function (float $since) { usleep((int) ((microtime(true) - $since) * 9e6)); };
        $over = function () use ($until): bool {
            $u = getrusage();
            return microtime(true) > $until || $u['ru_utime.tv_sec'] + $u['ru_stime.tv_sec'] >= 90;
        };
        $count = ['drawn' => 0, 'packed' => 0, 'done' => false];
        $root = "$this->cache/depth/$this->version";
        // Nearly all marks are where a survey is finer than the one for the whole sea.
        foreach (array_slice($this->depths(), 0, -1) as $s) {
            foreach ($s->within(['bounds' => [-180, -85, 180, 85], 'maxzoom' => $deepest]) as ['z' => $z, 'x' => $x, 'y' => $y]) {
                if ($over()) return $count;
                if (is_file("$root/$z/$x/$y")) continue;
                $since = microtime(true);
                $this->depthTile($z, $x, $y);
                $rest($since);
                $count['drawn']++;
            }
        }
        if (!is_dir($root)) return ['done' => true] + $count;
        foreach (new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($root, \FilesystemIterator::SKIP_DOTS), \RecursiveIteratorIterator::LEAVES_ONLY, \RecursiveIteratorIterator::CATCH_GET_CHILD) as $f) {
            if ($over()) return $count;
            $file = $f->getPathname();
            $since = microtime(true);
            if (!preg_match('~/\d+$~D', $file) || !$this->repack($file)) continue;
            $count['packed']++;
            $rest($since);
        }
        return ['done' => true] + $count;
    }
    /** Repacks a tile that has just been sent as PNG, for the next time it's asked for. Skipped while another one is being repacked. */
    public function shrink(int $z, int $x, int $y): void
    {
        $lock = @fopen("$this->cache/shrinking", 'c');
        if ($lock && flock($lock, LOCK_EX | LOCK_NB)) $this->repack("$this->cache/depth/$this->version/$z/$x/$y");
    }
    /** Replaces a kept PNG tile with lossless WebP. False when it isn't a PNG, or can't be repacked. */
    private function repack(string $file): bool
    {
        if (@file_get_contents($file, false, null, 0, 4) !== "\x89PNG") return false;
        $im = picture((string) @file_get_contents($file));
        if (!$im) return false;
        ob_start();
        $made = imagewebp($im, null, IMG_WEBP_LOSSLESS);
        $small = ob_get_clean();
        if (!$made || !str_starts_with($small, 'RIFF')) return false;
        $when = filemtime($file);
        saveFile($file, $small);
        // Kept at its own age, so that the oldest are still the first to go.
        if ($when) @touch($file, $when);
        return true;
    }
    private function draw(int $z, int $x, int $y): string
    {
        $out = null;
        foreach ($this->depths() as $s) {
            $g = $s->grid($z, $x, $y);
            if ($g === null) continue;
            if ($out === null) {
                $out = $g;
                $full = !in_array(0, $out, true);
                // Nothing to add, so the survey's own tile is sent as it is.
                if ($full && $z <= $s->info['maxzoom']) return $s->raw($z, $x, $y);
            } else {
                foreach ($out as $i => $n) if ($n === 0) $out[$i] = $g[$i];
                $full = !in_array(0, $out, true);
            }
            if ($full) break;
        }
        // The map draws sea level and above as see-through, so unknown areas show the plain base map.
        if ($out === null) $out = array_fill(0, TILE * TILE, SEA_LEVEL);
        else foreach ($out as $i => $n) if ($n === 0) $out[$i] = SEA_LEVEL;
        // A 32-bit bitmap is the quickest way to hand GD the pixels, and PNG takes a fraction of the time lossless WebP does.
        $pixels = '';
        foreach (array_chunk($out, TILE) as $row) $pixels .= pack('V*', ...$row);
        $im = imagecreatefromstring('BM' . pack('VvvV', 54 + strlen($pixels), 0, 0, 54) . pack('VVVvvVVVVVV', 40, TILE, -TILE & 0xffffffff, 1, 32, 0, strlen($pixels), 2835, 2835, 0, 0) . $pixels);
        imagesavealpha($im, false);
        ob_start();
        imagepng($im, null, 1);
        return ob_get_clean();
    }

    /** @param array<array{float, float}> $points */
    public function sample(array $points): array
    {
        $out = array_fill(0, count($points), ['elevation' => null, 'source' => null]);
        foreach ($this->depths() as $s) {
            [$w, $south, $e, $n] = $s->info['bounds'];
            foreach ($points as $i => [$lng, $lat]) {
                if ($out[$i]['elevation'] !== null || $lng < $w || $lng > $e || $lat < $south || $lat > $n) continue;
                $v = $s->sample(...project((float) $lng, (float) $lat, $s->info['maxzoom']));
                if (!is_nan($v)) $out[$i] = ['elevation' => floor(($v / 256 - 32768) * 100 + 0.5) / 100, 'source' => $s->info['id']];
            }
        }
        return $out;
    }
}
