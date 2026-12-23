<?php
// Serves the PHP server to the tests, which say in headers where each one keeps its data. Never uploaded.
declare(strict_types=1);
namespace OpenMarks;
require __DIR__ . '/../start.php';
// A test that moves its own clock forward has whatever is waiting here grow older by as much.
if ($ahead = (int) ($_SERVER['HTTP_X_TEST_AHEAD'] ?? 0)) connect($_SERVER['HTTP_X_TEST_DATA'] . '/cache/scratch.db')->exec("UPDATE pending SET expires = expires - $ahead");
(new App([...config($_SERVER['HTTP_X_TEST_DATA']), 'googleTokenUrl' => $_SERVER['HTTP_X_TEST_GOOGLE'] ?? null]))->run();
