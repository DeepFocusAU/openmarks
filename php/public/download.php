<?php
// The page at /download, open to anyone. It reads android/latest.json each time, so a new version shows as soon as it's put there.
declare(strict_types=1);

header('content-type: text/html; charset=utf-8');
header('cache-control: no-cache');
header('strict-transport-security: max-age=31536000');
header('x-content-type-options: nosniff');
header('x-frame-options: DENY');
header('referrer-policy: strict-origin-when-cross-origin');
header("content-security-policy: default-src 'none'; img-src 'self'; font-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");

$app = json_decode((string) @file_get_contents(__DIR__ . '/android/latest.json'), true);
$file = is_string($app['file'] ?? null) ? basename($app['file']) : '';
$path = __DIR__ . "/android/$file";
$ready = str_ends_with($file, '.apk') && is_file($path);
if (!$ready) http_response_code(503);
$esc = fn(string $s) => htmlspecialchars($s, ENT_QUOTES | ENT_SUBSTITUTE);
// The website's own lettering. Its file names change with each build.
$fonts = '';
foreach ([400, 600] as $weight)
    foreach (array_slice(glob(__DIR__ . "/assets/barlow-latin-$weight-normal-*.woff2") ?: [], 0, 1) as $font)
        $fonts .= "@font-face { font-family: Barlow; font-weight: $weight; font-display: swap; src: url(/assets/" . basename($font) . ") format('woff2'); }\n";
?>
<!doctype html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0e2a3f">
<meta name="robots" content="noindex">
<title>Download OpenMarks for Android</title>
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<style>
<?= $fonts ?>
:root { --ink: #0b2233; --muted: #506576; --line: #d5dfe5; --surface: #fff; --sunk: #eef4f6; --deep: #0e2a3f; --hover: #1a4260; --on-deep: #fff; --link: #b0127b; color-scheme: light dark; }
@media (prefers-color-scheme: dark) { :root { --ink: #d3dde4; --muted: #8fa1ae; --line: #283946; --surface: #111c25; --sunk: #0a131a; --deep: #2b6a91; --hover: #347ba7; --link: #ff7ac9; } }
* { box-sizing: border-box; margin: 0; }
body { min-height: 100vh; min-height: 100dvh; display: grid; place-items: center; padding: max(16px, env(safe-area-inset-top)) 16px max(16px, env(safe-area-inset-bottom)); background: var(--sunk); color: var(--ink); font: 400 1rem/1.5 Barlow, system-ui, sans-serif; }
main { width: 100%; max-width: 30rem; display: grid; gap: 20px; padding: clamp(20px, 6vw, 36px); background: var(--surface); border: 1px solid var(--line); border-radius: 14px; }
h1 { display: flex; align-items: center; gap: 12px; font-size: 1.75rem; font-weight: 600; line-height: 1.15; }
h2 { font-size: 1.063rem; font-weight: 600; margin-bottom: 6px; }
.get { display: grid; gap: 8px; }
.get a { display: block; padding: 14px 18px; border-radius: 8px; background: var(--deep); color: var(--on-deep); font-size: 1.125rem; font-weight: 600; text-align: center; text-decoration: none; }
.get a:hover { background: var(--hover); }
.get p, .foot { color: var(--muted); font-size: .938rem; }
.get p { text-align: center; }
ol { padding-left: 1.3em; display: grid; gap: 6px; }
.foot { display: grid; gap: 8px; padding-top: 18px; border-top: 1px solid var(--line); }
.foot a { color: var(--link); }
:focus-visible { outline: 3px solid var(--link); outline-offset: 2px; }
</style>
</head>
<body>
<main>
<h1><img src="/icon.svg" alt="" width="44" height="44">OpenMarks for Android</h1>
<p>Your marine GPS marks on a depth chart. Marks and the charts you download stay on your phone, so they work without a connection.</p>
<?php if ($ready): ?>
<div class="get">
<a href="/android/<?= $esc(rawurlencode($file)) ?>" download="<?= $esc($file) ?>">Download version <?= $esc((string) ($app['version'] ?? '')) ?></a>
<p><?= number_format(filesize($path) / 1e6, 1) ?> MB, for Android 8 or newer</p>
</div>
<section>
<h2>To install it</h2>
<ol>
<li>Open this page on your phone and download the app.</li>
<li>Open the downloaded file. If Android asks, allow your browser to install apps.</li>
<li>Open OpenMarks and sign in with the account you use on the website.</li>
</ol>
</section>
<div class="foot">
<p>Already have the app? Install the new version over it. Your marks stay.</p>
<p>New here? You need an invite link before you can sign in.</p>
<p>On an iPhone or iPad, you can <a href="/app/">put OpenMarks on your Home Screen</a>. On a computer, <a href="/">use it in your browser</a>.</p>
</div>
<?php else: ?>
<p>The app isn't available to download right now. You can still <a href="/">use OpenMarks in your browser</a>.</p>
<?php endif ?>
</main>
</body>
</html>
