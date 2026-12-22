<?php
$home = dirname(__DIR__) . '/openmarks';
require "$home/start.php";
(new OpenMarks\App(OpenMarks\config(require dirname(__DIR__) . '/openmarks-test/shim.php')))->run();
