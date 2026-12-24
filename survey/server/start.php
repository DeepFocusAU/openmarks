<?php
declare(strict_types=1);
namespace OpenSurvey;

// Signing in, the depth chart and the small helpers are shared with OpenMarks. Packaged copies keep them in a folder beside this file.
$shared = is_dir(__DIR__ . '/openmarks') ? __DIR__ . '/openmarks' : dirname(__DIR__, 2) . '/php';
require $shared . '/start.php';
foreach (['Fields', 'Records', 'Datasets', 'Publisher', 'App'] as $f) require_once __DIR__ . "/src/$f.php";
