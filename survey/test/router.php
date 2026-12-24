<?php
// Serves OpenSurvey to the tests, and to anyone working on its web page. Never uploaded.
declare(strict_types=1);
require __DIR__ . '/../server/start.php';
(new OpenSurvey\App([...OpenMarks\config(getenv('OPENSURVEY_DATA')), 'secureCookies' => false]))->run();
