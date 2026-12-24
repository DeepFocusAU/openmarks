<?php
// Everything except this file and the web page itself is kept outside the public folder.
$home = getenv('OPENSURVEY_HOME') ?: dirname(__DIR__) . '/opensurvey';
require "$home/start.php";
(new OpenSurvey\App(OpenMarks\config(getenv('OPENSURVEY_DATA') ?: "$home/data")))->run();
