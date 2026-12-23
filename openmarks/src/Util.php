<?php
declare(strict_types=1);
namespace OpenMarks;

/** Carries a message for the person, with the status to send it under. */
final class HttpError extends \Exception
{
    public function __construct(public readonly int $status, string $message)
    {
        parent::__construct($message);
    }
}

const MARK_TYPES = ['dive site', 'reef', 'wreck', 'spear', 'other'];

/** Lengths are counted as the browser counts them, in UTF-16 units. */
function units(string $s): int
{
    return intdiv(strlen(mb_convert_encoding($s, 'UTF-16LE', 'UTF-8')), 2);
}
function trimmed(string $s): string
{
    return preg_replace('/^[\s\x{FEFF}\p{Z}]+|[\s\x{FEFF}\p{Z}]+$/u', '', $s) ?? trim($s);
}
function text(mixed $v, int $max, string $label): string
{
    if ($v === null) return '';
    if (!is_string($v) || !mb_check_encoding($v, 'UTF-8')) throw new HttpError(400, "$label must be text.");
    if (units($v) > $max) throw new HttpError(400, "$label is too long. The limit is $max characters.");
    return trimmed($v);
}
function required(mixed $v, int $max, string $label): string
{
    $s = text($v, $max, $label);
    if ($s === '') throw new HttpError(400, "$label is required.");
    return $s;
}
/** @return int[] */
function idList(mixed $v): array
{
    if (!is_array($v) || !array_is_list($v)) throw new HttpError(400, "That list isn't valid.");
    return array_map(function ($n) {
        if (is_float($n) && floor($n) === $n && abs($n) < 2 ** 53) $n = (int) $n;
        if (!is_int($n)) throw new HttpError(400, "That list isn't valid.");
        return $n;
    }, $v);
}
/** @return array<string, mixed> */
function readMark(array $b): array
{
    $number = fn(mixed $v, int $limit) => (is_int($v) || is_float($v)) && abs($v) <= $limit;
    if (!$number($b['lat'] ?? null, 90)) throw new HttpError(400, 'Latitude must be between 90° S and 90° N.');
    if (!$number($b['lng'] ?? null, 180)) throw new HttpError(400, 'Longitude must be between 180° W and 180° E.');
    if (!in_array($b['type'] ?? null, MARK_TYPES, true)) throw new HttpError(400, 'Choose a type for the mark.');
    return [
        'name' => required($b['name'] ?? null, 200, 'Name'), 'type' => $b['type'], 'lat' => (float) $b['lat'], 'lng' => (float) $b['lng'],
        'description' => text($b['description'] ?? null, 10000, 'Description'), 'origin' => text($b['origin'] ?? null, 500, 'Origin'),
        'confirmed' => ($b['confirmed'] ?? null) === true, 'collectionIds' => idList($b['collectionIds'] ?? []),
        // Left out when the request does, because older versions of the app don't know about them.
        ...(array_key_exists('depth', $b) ? ['depth' => readDepth($b['depth'])] : []), ...(array_key_exists('notes', $b) ? ['notes' => text($b['notes'], 10000, 'Notes')] : []),
        ...(array_key_exists('links', $b) ? ['links' => readLinks($b['links'])] : []), ...(array_key_exists('extra', $b) ? ['extra' => readExtra($b['extra'])] : []),
    ];
}
function readDepth(mixed $v): ?float
{
    if ($v === null) return null;
    if (!(is_int($v) || is_float($v)) || !($v >= -9000 && $v <= 12000)) throw new HttpError(400, 'Depth must be a number of metres, up to 12000.');
    return (float) $v;
}
/** Only pages: a link such as javascript: would run in the reader's browser. */
function isWebLink(string $link): bool
{
    if (!preg_match('~^https?://[^\s/]+~i', $link)) return false;
    $host = parse_url($link, PHP_URL_HOST);
    return is_string($host) && $host !== '' && !preg_match('/[\x00-\x20#%<>?@\\\\^|]/', $host) && parse_url($link, PHP_URL_PORT) !== false;
}
/** @return string[] */
function readLinks(mixed $v): array
{
    if (!is_array($v) || !array_is_list($v) || count($v) > 50) throw new HttpError(400, 'A mark can have up to 50 web links.');
    return array_map(function ($l) {
        $link = required($l, 2000, 'Web link');
        if (!isWebLink($link)) throw new HttpError(400, '“' . mb_substr($link, 0, 80) . "” isn't a web address. Start it with https://");
        return $link;
    }, $v);
}
/** @return array{name: string, value: string}[] */
function readExtra(mixed $v): array
{
    if (!is_array($v) || !array_is_list($v) || count($v) > 100) throw new HttpError(400, 'A mark can have up to 100 extra details.');
    return array_map(fn($d) => [
        'name' => required(is_array($d) ? $d['name'] ?? null : null, 100, 'The name of an extra detail'), 'value' => text(is_array($d) ? $d['value'] ?? null : null, 2000, 'An extra detail'),
    ], $v);
}
/** @return array<string, ?string> */
function readCollection(array $b): array
{
    $color = function (mixed $v): ?string {
        if ($v !== null && !(is_string($v) && preg_match('/^#[0-9a-f]{6}$/iD', $v))) throw new HttpError(400, "That colour isn't valid.");
        return $v === null ? null : strtolower($v);
    };
    return [
        'name' => required($b['name'] ?? null, 100, 'Name'), 'description' => text($b['description'] ?? null, 2000, 'Description'),
        ...(array_key_exists('color', $b) ? ['color' => $color($b['color'])] : []), ...(array_key_exists('labelColor', $b) ? ['labelColor' => $color($b['labelColor'])] : []),
    ];
}
function copyName(string $name): string
{
    return mb_convert_encoding(mb_strcut(mb_convert_encoding($name, 'UTF-16LE', 'UTF-8'), 0, 390, 'UTF-16LE'), 'UTF-8', 'UTF-16LE') . '-copy';
}

function nowMs(): int
{
    return (int) floor(microtime(true) * 1000);
}
/** The same form as JavaScript's toISOString. */
function iso(?float $ms = null): string
{
    $ms = (int) floor($ms ?? microtime(true) * 1000);
    return gmdate('Y-m-d\TH:i:s', (int) floor($ms / 1000)) . sprintf('.%03dZ', (($ms % 1000) + 1000) % 1000);
}
/** Milliseconds since 1970, or null when it isn't a date. */
function parseDate(string $s): ?float
{
    if (!preg_match('/\d{4}/', $s)) return null;
    try {
        return (float) (new \DateTimeImmutable($s, new \DateTimeZone('UTC')))->format('Uv');
    } catch (\Exception) {
        return null;
    }
}

function base64url(string $bytes): string
{
    return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
}
function newToken(): string
{
    return base64url(random_bytes(32));
}
/** Only a hash of a token is stored, so a leaked database can't be used to sign in. */
function hashToken(string $token): string
{
    return hash('sha256', $token);
}
function json(mixed $v): string
{
    return json_encode($v, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_LINE_TERMINATORS | JSON_THROW_ON_ERROR | JSON_INVALID_UTF8_SUBSTITUTE);
}

/** Metres between two [longitude, latitude] pairs. */
function distance(array $a, array $b): float
{
    $dLat = deg2rad($b[1] - $a[1]);
    $dLng = deg2rad($b[0] - $a[0]);
    $h = sin($dLat / 2) ** 2 + cos(deg2rad($a[1])) * cos(deg2rad($b[1])) * sin($dLng / 2) ** 2;
    return 2 * 6371008.8 * asin(min(1, sqrt($h)));
}
