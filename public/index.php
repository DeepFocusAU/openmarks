<?php
// Everything except this file and the web page itself is kept outside the public folder.
$home = getenv('OPENMARKS_HOME') ?: dirname(__DIR__) . '/openmarks';
require "$home/start.php";
(new OpenMarks\App(OpenMarks\config("$home/data")))->run();
