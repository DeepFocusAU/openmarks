<?php
/** Starts OpenSurvey on a Windows computer: asks for a login on the first run, starts the web server, then opens the browser. */
declare(strict_types=1);

use OpenSurvey\Records;
use function OpenMarks\{hashPassword, passwordProblem};

$app = dirname(__DIR__);
$home = dirname($app);
$data = "$home/data";
$lan = in_array('lan', $argv, true);
$port = getenv('OPENSURVEY_PORT') ?: '8090';
$url = "http://localhost:$port";
$windows = PHP_OS_FAMILY === 'Windows';

function fail(string $why): never
{
    echo "\n$why\n";
    exit(1);
}
function browse(string $url): void
{
    if (PHP_OS_FAMILY === 'Windows') pclose(popen("start \"\" \"$url\"", 'r'));
}
/** What answers at the address: OpenSurvey, something else, or nothing. */
function answers(string $url): ?bool
{
    // By number, because PHP on Windows can wait for an IPv6 "localhost" that nobody answers.
    $port = (int) parse_url($url, PHP_URL_PORT);
    $body = @file_get_contents("http://127.0.0.1:$port/", false, stream_context_create(['http' => ['timeout' => 2, 'ignore_errors' => true]]));
    if ($body !== false) return str_contains($body, 'OpenSurvey');
    $open = @fsockopen('127.0.0.1', $port, $code, $why, 1);
    return $open ? false : null;
}
/** Reads a line without showing it, where the console allows. */
function secret(string $ask): string
{
    echo $ask;
    $kernel = null;
    try {
        $kernel = FFI::cdef('void* GetStdHandle(int n); int GetConsoleMode(void* h, unsigned int* mode); int SetConsoleMode(void* h, unsigned int mode);', 'kernel32.dll');
        $in = $kernel->GetStdHandle(-10);
        $mode = $kernel->new('unsigned int');
        $kernel->GetConsoleMode($in, FFI::addr($mode));
        $kernel->SetConsoleMode($in, $mode->cdata & ~4);
    } catch (Throwable) {
        $kernel = null;
    }
    $line = fgets(STDIN);
    if ($kernel) {
        $kernel->SetConsoleMode($in, $mode->cdata);
        echo "\n";
    }
    if ($line === false) exit(1);
    return rtrim($line, "\r\n");
}

require "$app/opensurvey/start.php";
if (!is_dir($data) && !mkdir($data, 0700, true)) fail("The folder $data can't be made.");
$running = answers($url);
if ($running) {
    echo "OpenSurvey is already running, so it has been opened in your browser.\n";
    browse($url);
    exit;
}
if ($running === false) fail("Another program is using port $port. Close it and try again.");

$records = new Records("$data/opensurvey.db");
if (!$records->findAdmin()) {
    echo "\nChoose a login for OpenSurvey.\n\n";
    do {
        echo 'Username: ';
        $name = fgets(STDIN);
        if ($name === false) exit(1);
    } while (($name = trim($name)) === '');
    for (;;) {
        $password = secret('Choose a password, at least 10 characters (nothing shows as you type): ');
        if ($problem = passwordProblem($password)) echo "$problem\n";
        elseif (secret('Type it again: ') !== $password) echo "Those didn't match.\n";
        else break;
    }
    $records->createUser($name, hashPassword($password));
}
// One a day is enough, and it takes about a second.
$newest = array_reverse(glob("$data/backups/opensurvey-*.db"))[0] ?? null;
if (!$newest || filemtime($newest) < time() - 20 * 3600) {
    try {
        $records->backUp($data);
    } catch (Throwable $e) {
        echo "Today's backup couldn't be made: {$e->getMessage()}\n";
    }
}
unset($records);

$ips = $lan ? array_values(array_filter(gethostbynamel(gethostname()) ?: [], fn($ip) => !str_starts_with($ip, '127.') && !str_starts_with($ip, '169.254.'))) : [];
$file = "$data/settings.json";
$settings = is_file($file) ? json_decode((string) preg_replace('/^\xEF\xBB\xBF/', '', file_get_contents($file)), true) ?? [] : [];
// It isn't on the internet, so there's no certificate, and sign-in has to work without one.
$settings = ['insecureCookies' => true, ...$settings, 'publicUrl' => $ips ? "http://{$ips[0]}:$port" : $url];
// OpenMarks' depth chart is used from where it is, rather than keeping another copy.
$beside = dirname($home) . '/OpenMarks/data/depth';
if (!glob("$data/depth/*.mbtiles") && glob("$beside/*.mbtiles")) $settings['depthDir'] = $beside;
elseif (isset($settings['depthDir']) && !is_dir($settings['depthDir'])) unset($settings['depthDir']);
file_put_contents($file, json_encode($settings, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));

$env = ['OPENSURVEY_DATA' => $data, 'OPENSURVEY_HOME' => "$app/opensurvey", 'OPENSURVEY_SITE' => "$app/public", 'OPENSURVEY_PORT' => $port, 'OPENSURVEY_HOST' => $lan ? '0.0.0.0' : '127.0.0.1'];
$server = proc_open([getenv('FRANKENPHP') ?: "$app/php/frankenphp.exe", 'run', '--config', "$app/windows/Caddyfile", '--adapter', 'caddyfile'], [STDIN, STDOUT, STDERR], $pipes, "$app/php", [...getenv(), ...$env]);
if (!$server) fail("OpenSurvey couldn't be started.");
for ($i = 0; !answers($url); $i++) {
    if ($i > 60 || !proc_get_status($server)['running']) {
        proc_terminate($server);
        fail("OpenSurvey couldn't be started.");
    }
    usleep(250_000);
}
echo "\nOpen $url in your browser. Keep this window open while you use OpenSurvey, and close it to stop.\n";
if ($lan) echo $ips ? 'On a phone or tablet using the same Wi-Fi, open ' . implode(' or ', array_map(fn($ip) => "http://$ip:$port", $ips)) . "\n" : "This computer doesn't seem to be on a network.\n";
browse($url);
exit(proc_close($server) ? 1 : 0);
