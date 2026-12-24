<?php
declare(strict_types=1);
namespace OpenSurvey;

use OpenMarks\HttpError;
use function OpenMarks\{readDepth, readExtra, readLinks, required, text, units};

const OUTCOMES = ['', 'wreck', 'reef', 'rock', 'nothing'];
const TECHNOLOGIES = ['multibeam', 'side scan', 'magnetometer', 'single beam', 'lidar', 'satellite', 'sub-bottom', 'diver', 'other'];
/** From none to very high. */
const RANKINGS = 4;

function number(mixed $v, float $limit, string $problem): float
{
    if (!(is_int($v) || is_float($v)) || abs($v) > $limit) throw new HttpError(400, $problem);
    return (float) $v;
}
function idOrNull(mixed $v, string $label): ?int
{
    if ($v !== null && !(is_int($v) && $v > 0)) throw new HttpError(400, "That $label isn't valid.");
    return $v;
}
function truth(mixed $v, string $label): bool
{
    if (!is_bool($v)) throw new HttpError(400, "$label must be yes or no.");
    return $v;
}
function color(mixed $v): ?string
{
    if ($v !== null && !(is_string($v) && preg_match('/^#[0-9a-f]{6}$/iD', $v))) throw new HttpError(400, "That colour isn't valid.");
    return $v === null ? null : strtolower($v);
}
function dateOrNull(mixed $v, string $label): ?string
{
    if ($v === null || $v === '') return null;
    if (!is_string($v) || !preg_match('/^(\d{4})(?:-(\d\d)(?:-(\d\d))?)?$/D', $v, $m) || !checkdate((int) ($m[2] ?? 1), (int) ($m[3] ?? 1), (int) $m[1]))
        throw new HttpError(400, "$label should be a year, a month or a day, such as 2019, 2019-06 or 2019-06-30.");
    return $v;
}
/** The outline of a survey: polygons of rings of [longitude, latitude]. Only outer rings are kept. */
function outline(mixed $v): ?array
{
    if ($v === null) return null;
    $bad = new HttpError(400, "That boundary isn't valid.");
    if (!is_array($v) || !array_is_list($v) || count($v) > 2000) throw $bad;
    $total = 0;
    foreach ($v as $ring) {
        if (!is_array($ring) || !array_is_list($ring) || count($ring) < 3 || ($total += count($ring)) > 20000) throw $bad;
        foreach ($ring as $p) if (!is_array($p) || count($p) !== 2 || !is_numeric($p[0] ?? null) || !is_numeric($p[1] ?? null) || abs($p[0]) > 180 || abs($p[1]) > 90) throw $bad;
    }
    return $v ?: null;
}
/** Free-form facts, checked only for size. */
function facts(mixed $v, int $max, string $label): array
{
    if ($v === null) return [];
    if (!is_array($v) || units(json_encode($v) ?: '') > $max) throw new HttpError(400, "$label isn't valid.");
    return $v;
}

/** Everything that can be set on a target, with how each is checked. */
function readTarget(array $b): array
{
    $read = [
        'name' => fn($v) => required($v, 200, 'Name'),
        'lat' => fn($v) => number($v, 90, 'Latitude must be between 90° S and 90° N.'),
        'lng' => fn($v) => number($v, 180, 'Longitude must be between 180° W and 180° E.'),
        'depth' => readDepth(...),
        'categoryId' => fn($v) => idOrNull($v, 'category'), 'groupId' => fn($v) => idOrNull($v, 'category'), 'kindId' => fn($v) => idOrNull($v, 'category'),
        'surveyId' => fn($v) => idOrNull($v, 'survey'),
        'source' => fn($v) => text($v, 500, 'Source'),
        'ranking' => fn($v) => is_int($v) && $v >= 0 && $v <= RANKINGS ? $v : throw new HttpError(400, "That ranking isn't valid."),
        'outcome' => fn($v) => in_array($v, OUTCOMES, true) ? $v : throw new HttpError(400, "That result isn't valid."),
        'notWreck' => fn($v) => truth($v, 'Not a wreck'),
        'description' => fn($v) => text($v, 10000, 'Description'), 'notes' => fn($v) => text($v, 10000, 'Notes'),
        'links' => readLinks(...), 'extra' => readExtra(...),
        'deleted' => fn($v) => truth($v, 'Deleted'),
    ];
    $out = [];
    foreach ($read as $field => $check) if (array_key_exists($field, $b)) $out[$field] = $check($b[$field]);
    return $out;
}
function readSurvey(array $b): array
{
    $words = fn(string $label, int $max = 200) => fn($v) => text($v, $max, $label);
    $read = [
        'name' => fn($v) => required($v, 200, 'Name'), 'area' => $words('Area'), 'person' => $words('Person'), 'organisation' => $words('Organisation'), 'vessel' => $words('Vessel'),
        'technology' => fn($v) => in_array($v, TECHNOLOGIES, true) ? $v : throw new HttpError(400, 'Choose how the survey was made.'),
        'surveyedFrom' => fn($v) => dateOrNull($v, 'The first day'), 'surveyedTo' => fn($v) => dateOrNull($v, 'The last day'),
        'description' => $words('Description', 10000), 'notes' => $words('Notes', 10000), 'color' => color(...),
        'details' => readExtra(...), 'links' => readLinks(...), 'boundary' => outline(...),
    ];
    $out = [];
    foreach ($read as $field => $check) if (array_key_exists($field, $b)) $out[$field] = $check($b[$field]);
    if (($out['surveyedFrom'] ?? null) && ($out['surveyedTo'] ?? null) && $out['surveyedTo'] < substr($out['surveyedFrom'], 0, strlen($out['surveyedTo']))) throw new HttpError(400, 'The last day is before the first.');
    return $out;
}
function readCategory(array $b): array
{
    $read = [
        'name' => fn($v) => required($v, 100, 'Name'), 'color' => color(...), 'position' => fn($v) => (int) number($v, 1e6, "That place in the list isn't valid."),
        'second' => fn($v) => in_array($v, ['own', 'source'], true) ? $v : throw new HttpError(400, "That way of grouping isn't valid."),
        'third' => fn($v) => in_array($v, ['own', 'ranking'], true) ? $v : throw new HttpError(400, "That way of grouping isn't valid."),
    ];
    $out = [];
    foreach ($read as $field => $check) if (array_key_exists($field, $b)) $out[$field] = $check($b[$field]);
    return $out;
}
