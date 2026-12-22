<?php
declare(strict_types=1);
namespace OpenMarks;

/** "St. Peter's" and "st peters" should find each other. */
function plain(string $s): string
{
    $s = preg_replace("/[\\x{0300}-\\x{036f}'’.]/u", '', \Normalizer::normalize($s, \Normalizer::FORM_D) ?: '') ?? '';
    return trim(preg_replace('/[^a-z0-9]+/', ' ', mb_strtolower($s)));
}

/** Finds places by name in the built-in list, so what people look for never leaves the server. */
final class Places
{
    public function __construct(private string $source, private string $cache) {}

    /** The list with its searchable names worked out ahead, because doing that on every search would be slow. */
    private function lines(): string
    {
        $file = "$this->cache/places-" . filemtime($this->source) . '.tsv';
        $text = @file_get_contents($file);
        if ($text !== false) return $text;
        $out = '';
        foreach (explode("\n", rtrim(gzdecode(file_get_contents($this->source)))) as $line) {
            $c = explode("\t", $line);
            $out .= "\n" . plain($c[0]) . "\t" . plain($c[2]) . "\t$line";
        }
        saveFile($file, $out);
        return $out;
    }

    /** Better matches come first, then those closest to `$from`. A nearby town can be added: "shark point clovelly". */
    public function find(string $text, ?array $from, int $limit = 8): array
    {
        $q = plain($text);
        if (strlen($q) < 2) return [];
        $words = explode(' ', $q);
        // Every match has its first word at the start of a word in the name, which narrows it down quickly.
        preg_match_all('/^(?:[^\t\n]* )?' . $words[0] . '.*$/m', $this->lines(), $found);
        $hits = [];
        foreach ($found[0] as $i => $line) {
            [$key, $town, $name, $kind, $near, $lat, $lng] = explode("\t", $line);
            if ($key === $q) $rank = 0;
            elseif (str_starts_with($key, $q)) $rank = 1;
            else {
                if (!str_contains(" $key", " $q")) foreach ($words as $w) if (!str_contains(" $key $town", " $w")) continue 2;
                $rank = 2;
            }
            $place = ['name' => $name, 'kind' => $kind, 'near' => $near, 'lat' => (float) $lat, 'lng' => (float) $lng];
            $far = $from ? distance($from, [$place['lng'], $place['lat']]) : 0;
            // Someone looking at Sydney wants the Long Reef there, so an exact name far away doesn't beat a good match close by.
            $hits[] = [$far < 100_000 ? 0 : 1, $rank, $far, $i, $place];
        }
        usort($hits, fn($a, $b) => array_slice($a, 0, 4) <=> array_slice($b, 0, 4));
        return array_column(array_slice($hits, 0, $limit), 4);
    }
}

/** Written under another name first, so that nobody ever reads half a file. */
function saveFile(string $path, string $bytes): void
{
    if (!is_dir(dirname($path))) @mkdir(dirname($path), 0700, true);
    $part = $path . '.' . bin2hex(random_bytes(4));
    if (@file_put_contents($part, $bytes) === strlen($bytes)) rename($part, $path);
    else @unlink($part);
}
