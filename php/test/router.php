<?php
// Serves the PHP server to the tests, which say in headers where each one keeps its data. Never uploaded.
declare(strict_types=1);
namespace OpenMarks;
require __DIR__ . '/../start.php';
(new App([...config($_SERVER['HTTP_X_TEST_DATA']), 'googleTokenUrl' => $_SERVER['HTTP_X_TEST_GOOGLE'] ?? null]))->run();
