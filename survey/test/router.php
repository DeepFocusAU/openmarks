<?php
// Serves OpenSurvey to the tests, and to anyone working on its web page. Never uploaded.
declare(strict_types=1);
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$file = realpath(__DIR__ . '/../dist' . ($path === '/' ? '/index.html' : $path));
if ($file !== false && is_file($file) && str_starts_with($file, dirname(__DIR__) . DIRECTORY_SEPARATOR . 'dist')) {
    $types = ['html' => 'text/html; charset=utf-8', 'js' => 'text/javascript', 'mjs' => 'text/javascript', 'css' => 'text/css', 'svg' => 'image/svg+xml', 'woff2' => 'font/woff2'];
    header('content-type: ' . ($types[pathinfo($file, PATHINFO_EXTENSION)] ?? 'application/octet-stream'));
    readfile($file);
    return;
}
require __DIR__ . '/../server/start.php';
(new OpenSurvey\App([...OpenMarks\config(getenv('OPENSURVEY_DATA')), 'secureCookies' => false]))->run();
