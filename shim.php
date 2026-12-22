<?php
$key = trim(file_get_contents(__DIR__ . '/key'));
$set = fn(string $n, string $v, string $s, int $for = 3600) => setcookie($n, $v, ['expires' => $v === '' ? 1 : time() + $for, 'path' => '/', 'httponly' => true, 'samesite' => $s, 'secure' => true]);
$path = strtok($_SERVER['REQUEST_URI'], '?');
$lib = __DIR__ . '/data';
if ($path === '/api/test' && hash_equals($key, (string) ($_GET['k'] ?? ''))) {
    header('cache-control: no-store');
    $do = $_GET['do'] ?? '';
    if ($do === 'leave') {
        $set('openmarks_lib', '', 'Lax');
        if (isset($_COOKIE['openmarks_kept'])) $set('openmarks_session', $_COOKIE['openmarks_kept'], 'Strict', 31536000);
        else $set('openmarks_session', '', 'Strict');
        $set('openmarks_kept', '', 'Strict');
        header('location: /');
        exit;
    }
    array_map('unlink', glob("$lib/openmarks.db*"));
    $s = new OpenMarks\Store("$lib/openmarks.db");
    $s->createUser('test-host', '');
    $t = $s->createInvite('test')['token'];
    if ($do === 'used') $s->acceptInvite($t, fn() => $s->createUser('someone', ''));
    $set('openmarks_lib', $key, 'Lax');
    if (isset($_COOKIE['openmarks_session']) && !isset($_COOKIE['openmarks_lib'])) $set('openmarks_kept', $_COOKIE['openmarks_session'], 'Strict');
    $set('openmarks_session', '', 'Strict');
    header("location: /?t=" . time() . "#invite=$t" . ($do === 'junk' ? '.?fbclid=abc' : ''));
    exit;
}
return hash_equals($key, (string) ($_COOKIE['openmarks_lib'] ?? '')) ? $lib : "$home/data";
