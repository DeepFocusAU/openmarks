<?php
declare(strict_types=1);
namespace OpenMarks;

// A warning printed into a reply would break it, so they only go to the log.
ini_set('display_errors', '0');
error_reporting(E_ALL);
foreach (['Util', 'Accounts', 'Store', 'Shares', 'Auth', 'Google', 'Files', 'Places', 'Positions', 'Exchange', 'Layers', 'Server', 'App'] as $f) require_once __DIR__ . "/src/$f.php";

/** Settings come from settings.json in the data folder: publicUrl, and adminEmail for the owner's Google address. */
function config(string $dataDir): array
{
    $file = "$dataDir/settings.json";
    $s = is_file($file) ? json_decode(preg_replace('/^\xEF\xBB\xBF/', '', file_get_contents($file)), true) : [];
    if (!is_array($s)) throw new \RuntimeException("$file isn't valid JSON.");
    $places = is_file(__DIR__ . '/places/au.tsv.gz') ? __DIR__ . '/places/au.tsv.gz' : __DIR__ . '/../server/places/au.tsv.gz';
    return [
        'dataDir' => $dataDir, 'publicUrl' => rtrim($s['publicUrl'] ?? 'http://localhost:8080', '/'), 'adminEmail' => mb_strtolower(trimmed($s['adminEmail'] ?? '')),
        'secureCookies' => ($s['insecureCookies'] ?? false) !== true, 'places' => $places, 'depthDir' => $s['depthDir'] ?? null,
    ];
}
