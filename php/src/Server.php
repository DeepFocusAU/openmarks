<?php
declare(strict_types=1);
namespace OpenMarks;

/**
 * What OpenMarks and OpenSurvey have in common: answering requests, signing in, inviting people, the depth chart and phones.
 * Each adds its own routes, and keeps its records in a kind of Accounts.
 */
abstract class Server
{
    /** What people know this website as. */
    protected const NAME = 'OpenMarks';
    protected const COOKIE = 'openmarks_session';
    protected const GOOGLE_COOKIE = 'openmarks_google';
    /** Remembers the invite someone opened, so that signing in with Google finds it from any page or tab of that browser. */
    protected const INVITE_COOKIE = 'openmarks_invite';
    protected const SESSION_SECONDS = 30 * 86400;
    protected const OPEN = ['/api/login', '/api/health', '/api/login-options', '/api/google/start', '/api/device-login', '/api/invite', '/api/join', Google::CALLBACK];
    /** A phone app stays signed in for good, so it can't change who gets in: that takes a sign-in on the website. */
    protected const NOT_FOR_DEVICES = '~^/api/(password|google|devices|device-code|logout|people|invites)(/|$)~';
    protected const KEEP = 'private, max-age=31536000, immutable';
    protected const PACK_BYTES = 4 << 20;

    protected Accounts $store;
    protected Scratch $scratch;
    protected ?Google $google;
    private ?Layers $layers = null;
    protected array $user = [];
    protected ?int $device = null;
    protected string $method;
    /** @var string[] */
    protected array $args = [];

    /** `$config`: dataDir, publicUrl, adminEmail, secureCookies, places, depthDir if the depth files are kept elsewhere, and for tests googleTokenUrl. */
    public function __construct(protected array $config)
    {
        $data = $config['dataDir'];
        if (!is_dir("$data/cache")) mkdir("$data/cache", 0700, true);
        $this->store = $this->open($data);
        $this->scratch = new Scratch("$data/cache/scratch.db");
        $this->google = Google::read("$data/google.json", $config['publicUrl'], $this->scratch, $config['googleTokenUrl'] ?? null);
    }
    /** Opens the records kept in the data folder. */
    abstract protected function open(string $data): Accounts;
    /** The routes this website has besides the ones here, each as 'GET /api/thing/:id' => what answers it. */
    abstract protected function routes(): array;

    public function run(): void
    {
        $this->method = $_SERVER['REQUEST_METHOD'] === 'HEAD' ? 'GET' : $_SERVER['REQUEST_METHOD'];
        header('x-content-type-options: nosniff');
        header('x-frame-options: DENY');
        header('referrer-policy: strict-origin-when-cross-origin');
        header("content-security-policy: default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'");
        header('cache-control: no-store');
        try {
            $out = $this->answer(rawurldecode(explode('?', $_SERVER['REQUEST_URI'], 2)[0]));
            if ($out !== null) $this->reply($out);
        } catch (HttpError $e) {
            $this->reply(['error' => $e->getMessage()], $e->status);
        } catch (\Throwable $e) {
            error_log(static::NAME . ": $this->method " . explode('?', $_SERVER['REQUEST_URI'])[0] . " $e");
            $this->reply(['error' => 'Something went wrong on the server. Try again.'], 500);
        }
    }
    protected function reply(array $body, int $status = 200): void
    {
        http_response_code($status);
        header('content-type: application/json; charset=utf-8');
        echo json($body);
    }
    protected function send(string $type, string $bytes, string $cache = self::KEEP): void
    {
        header("content-type: $type");
        header("cache-control: $cache");
        header('content-length: ' . strlen($bytes));
        echo $bytes;
    }

    private function answer(string $path): ?array
    {
        $routes = [
            'GET /api/health' => fn() => ['ok' => true],
            'POST /api/login' => $this->login(...), 'POST /api/device-login' => $this->deviceLogin(...), 'POST /api/device-code' => $this->deviceCode(...), 'POST /api/logout' => $this->logout(...),
            'GET /api/me' => fn() => ['username' => $this->user['username'], 'admin' => $this->user['admin']], 'POST /api/password' => $this->password(...),
            'GET /api/login-options' => fn() => ['google' => $this->googleHere() !== null, 'app' => true],
            'POST /api/google/start' => $this->googleStart(...), 'POST /api/google/connect' => $this->googleConnect(...), 'GET ' . Google::CALLBACK => $this->googleBack(...),
            'GET /api/google' => fn() => ['available' => $this->googleHere() !== null, 'email' => $this->store->googleEmail($this->id()), 'password' => $this->hasPassword()],
            'DELETE /api/google' => $this->googleDisconnect(...),
            'POST /api/invite' => $this->checkInvite(...), 'POST /api/join' => $this->join(...), 'GET /api/people' => $this->people(...), 'PUT /api/people/:id' => $this->person(...),
            'POST /api/invites' => $this->invite(...), 'DELETE /api/invites/:id' => $this->cancelInvite(...),
            'GET /api/places' => $this->places(...),
            'GET /api/layers' => fn() => $this->layers()->status(), 'POST /api/layers' => $this->addLayer(...), 'DELETE /api/layers/:id' => $this->deleteLayer(...),
            'POST /api/depth' => $this->depth(...), 'GET /tiles/depth/:z/:x/:y' => $this->depthTile(...), 'GET /tiles/image/:id/:z/:x/:y' => $this->imageTile(...),
            'GET /api/devices' => fn() => $this->store->listDevices($this->id()), 'DELETE /api/devices/:id' => $this->deleteDevice(...), 'DELETE /api/sync/device' => $this->forgetDevice(...),
            'GET /api/sync/size' => fn() => $this->layers()->size($this->box()), 'GET /api/sync/pack/:id' => $this->pack(...), 'GET /api/sync/tile/:id/:z/:x/:y' => $this->rawTile(...),
            ...$this->routes(),
        ];
        // Who may ask is settled before whether the address exists, so nothing is given away.
        foreach ($routes as $route => $handler) {
            [$method, $pattern] = explode(' ', $route);
            if (!preg_match('~^' . preg_replace('~:\w+~', '([^/]+)', $pattern) . '$~D', $path, $m)) continue;
            if ($method !== $this->method) {
                $known = true;
                continue;
            }
            $this->admit($pattern);
            $this->args = array_slice($m, 1);
            return $handler();
        }
        if (empty($known)) $this->admit($path);
        throw new HttpError(404, 'Not found.');
    }

    /** `$path` is the matched route, not the raw address, which could be percent-encoded to slip past this check. */
    protected function admit(string $path): void
    {
        // A cross-site form can't add a header, which with the strict cookie rules out forged requests.
        if ($this->method !== 'GET' && ($_SERVER['HTTP_X_OPENMARKS'] ?? '') !== '1') throw new HttpError(403, 'That request was blocked.');
        if (in_array($path, static::OPEN, true)) return;
        // Phones use a header of their own, because some web hosts remove the standard Authorization one on the way in.
        $auth = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
        $phone = $_SERVER['HTTP_X_OPENMARKS_DEVICE'] ?? (preg_match('/^Bearer (\S+)$/D', $auth, $m) ? $m[1] : null);
        if ($phone !== null) {
            $found = $this->store->findDevice($phone) ?? throw new HttpError(401, 'Sign in to continue.');
            if (preg_match(self::NOT_FOR_DEVICES, $path)) throw new HttpError(403, 'Do this on the ' . static::NAME . ' website.');
            $this->device = $found['device'];
        } else {
            $token = $_COOKIE[static::COOKIE] ?? null;
            $found = is_string($token) ? $this->store->sessionUser(hashToken($token)) : null;
            if (!$found) throw new HttpError(401, 'Sign in to continue.');
        }
        $this->user = ['id' => $found['id'], 'username' => $found['username'], 'admin' => (bool) $found['admin']];
    }
    protected function id(): int
    {
        return $this->user['id'];
    }
    protected function adminOnly(): void
    {
        if (!$this->user['admin']) throw new HttpError(403, 'Only the admin can do that.');
    }
    protected function param(int $i = 0): int
    {
        if (!preg_match('/^\d{1,15}$/D', $this->args[$i] ?? '')) throw new HttpError(404, 'Not found.');
        return (int) $this->args[$i];
    }
    protected function layers(): Layers
    {
        return $this->layers ??= new Layers($this->config['depthDir'] ?? $this->config['dataDir'] . '/depth', $this->config['dataDir'] . '/cache');
    }
    /** The request's JSON as an array, which is empty when there is none. */
    protected function body(int $limit = 1 << 20): array
    {
        $raw = $this->bytes($limit);
        if ($raw === '') return [];
        $v = json_decode($raw, true);
        if ($v === null && strtolower(trim($raw)) !== 'null') throw new HttpError(400, "That request couldn't be read.");
        return is_array($v) ? $v : [];
    }
    protected function bytes(int $limit): string
    {
        if ((int) ($_SERVER['CONTENT_LENGTH'] ?? 0) > $limit) throw new HttpError(413, 'That file is too large.');
        $raw = (string) file_get_contents('php://input', false, null, 0, $limit + 1);
        if (strlen($raw) > $limit) throw new HttpError(413, 'That file is too large.');
        return $raw;
    }
    protected function file(int $limit, string $none): string
    {
        if (strtok($_SERVER['CONTENT_TYPE'] ?? '', ';') !== 'application/octet-stream') throw new HttpError(400, $none);
        return $this->bytes($limit);
    }
    protected function query(string $name): ?string
    {
        return is_string($_GET[$name] ?? null) ? $_GET[$name] : null;
    }
    protected function cookie(string $name, string $value, int $seconds, string $path = '/', string $sameSite = 'Strict'): void
    {
        setcookie($name, $value, ['expires' => $value === '' ? 1 : time() + $seconds, 'path' => $path, 'httponly' => true, 'samesite' => $sameSite, 'secure' => $this->config['secureCookies']]);
    }

    // Signing in

    protected function signIn(int $user): void
    {
        $token = newToken();
        $this->store->addSession(hashToken($token), $user, nowMs() + self::SESSION_SECONDS * 1000);
        $this->cookie(static::COOKIE, $token, self::SESSION_SECONDS);
    }
    protected function checkLogin(array $b): array
    {
        $username = text($b['username'] ?? null, 100, 'Username');
        $password = is_string($b['password'] ?? null) ? mb_substr($b['password'], 0, 200) : '';
        $keys = ['ip:' . ($_SERVER['REMOTE_ADDR'] ?? ''), 'user:' . mb_strtolower($username)];
        $wait = $this->scratch->waitSeconds($keys);
        if ($wait) throw new HttpError(429, 'Too many failed sign-ins. Try again in ' . ($wait < 60 ? "$wait seconds" : ceil($wait / 60) . ' minutes') . '.');
        $user = $this->store->findUser($username);
        // Something is always checked, so that a username that doesn't exist takes as long as a wrong password.
        $stored = $user['passwordHash'] ?? '';
        $ok = verifyPassword($password, str_starts_with($stored, '$') ? $stored : $this->decoy());
        if (!$user || !$ok) {
            $this->scratch->fail($keys);
            throw new HttpError(401, "That username and password don't match.");
        }
        $this->scratch->clear($keys);
        if (!$user['active']) throw new HttpError(403, 'Your access has been turned off. Ask whoever invited you.');
        return $user;
    }
    /** The scrambled form of a password nobody knows. */
    protected function decoy(): string
    {
        $file = $this->config['dataDir'] . '/cache/decoy';
        $hash = @file_get_contents($file);
        if (!$hash) saveFile($file, $hash = hashPassword(newToken()));
        return $hash;
    }
    protected function checkPassword(mixed $given): void
    {
        $keys = ["password:{$this->id()}"];
        if ($this->scratch->waitSeconds($keys)) throw new HttpError(429, 'Too many attempts. Wait a few minutes and try again.');
        if (!is_string($given) || !verifyPassword(mb_substr($given, 0, 200), $this->store->findUser($this->user['username'])['passwordHash'])) {
            $this->scratch->fail($keys);
            throw new HttpError(400, "Your current password isn't right.");
        }
    }
    protected function login(): array
    {
        $user = $this->checkLogin($this->body());
        $this->signIn($user['id']);
        return ['username' => $user['username']];
    }
    protected function deviceLogin(): array
    {
        $b = $this->body();
        $user = array_key_exists('code', $b) ? $this->checkCode($b['code'], $b['secret'] ?? null) : $this->checkLogin($b);
        return ['username' => $user['username'], 'token' => $this->store->addDevice($user['id'], text($b['device'] ?? null, 100, 'Device name') ?: 'Phone')];
    }
    /**
     * The app can also sign in through the phone's browser, where every way of signing in to the website works, Google included.
     * It keeps a secret and opens the website with that secret's hash. The code the website hands back is no use without the secret.
     */
    protected function deviceCode(): array
    {
        $challenge = $this->body()['challenge'] ?? null;
        if (!is_string($challenge) || !preg_match('/^[A-Za-z0-9_-]{43}$/D', $challenge)) throw new HttpError(400, 'Start again from the app.');
        $code = newToken();
        // The prefix keeps these apart from Google sign-ins, which are remembered in the same place.
        $this->scratch->remember("app:$code", ['user' => $this->user['username'], 'challenge' => $challenge], 300_000);
        $this->note('app code', []);
        return ['code' => $code];
    }
    protected function checkCode(mixed $code, mixed $secret): array
    {
        $found = is_string($code) ? $this->scratch->take("app:$code") : null;
        $user = $found && is_string($secret) && hash_equals($found['challenge'], base64url(hash('sha256', $secret, true))) ? $this->store->findUser($found['user']) : null;
        $this->note('app sign-in', ['known' => $found !== null, 'ok' => (bool) $user]);
        if (!$user) throw new HttpError(401, 'That sign-in took too long. Try again.');
        if (!$user['active']) throw new HttpError(403, 'Your access has been turned off. Ask whoever invited you.');
        return $user;
    }
    protected function logout(): array
    {
        $this->store->dropSession(hashToken($_COOKIE[static::COOKIE]));
        $this->cookie(static::COOKIE, '', 0);
        return ['ok' => true];
    }
    /** People who joined with Google have no password until they set one. */
    protected function hasPassword(): bool
    {
        return $this->store->findUser($this->user['username'])['passwordHash'] !== '';
    }
    protected function password(): array
    {
        $b = $this->body();
        if ($this->hasPassword()) $this->checkPassword($b['current'] ?? null);
        $problem = passwordProblem($b['next'] ?? null);
        if ($problem) throw new HttpError(400, $problem);
        $this->store->setPassword($this->id(), hashPassword($b['next']), hashToken($_COOKIE[static::COOKIE]));
        return ['ok' => true];
    }
    /** Google only returns people to the one address it was given, so elsewhere it isn't offered. */
    protected function googleHere(): ?Google
    {
        $here = (($_SERVER['HTTPS'] ?? 'off') !== 'off' && ($_SERVER['HTTPS'] ?? '') !== '' ? 'https' : 'http') . '://' . ($_SERVER['HTTP_HOST'] ?? '');
        return $this->google?->origin === $here ? $this->google : null;
    }
    protected function toGoogle(?int $linkTo, ?string $invite = null): array
    {
        $g = $this->googleHere() ?? throw new HttpError(404, "Google sign-in isn't available at this address.");
        ['url' => $url, 'browser' => $browser] = $g->start($linkTo, $invite);
        // Lax, because the browser has to send it when Google hands the person back.
        $this->cookie(static::GOOGLE_COOKIE, $browser, 600, Google::CALLBACK, 'Lax');
        return ['url' => $url];
    }
    protected function googleStart(): array
    {
        $sent = $this->body()['invite'] ?? null;
        $sent = is_string($sent) ? substr($sent, 0, 200) : null;
        $kept = $_COOKIE[static::INVITE_COOKIE] ?? null;
        $kept = is_string($kept) && $this->store->openInvite($kept) !== null ? $kept : null;
        $this->note('start', ['sent' => $sent !== null, 'kept' => $kept !== null]);
        return $this->toGoogle(null, $sent !== null && $this->store->openInvite($sent) !== null ? $sent : $kept ?? $sent);
    }
    protected function googleConnect(): array
    {
        if (!$this->googleHere()) throw new HttpError(404, "Google sign-in isn't available at this address.");
        // Connecting an account gives lasting access, so like changing the password it needs the current one.
        $this->checkPassword($this->body()['current'] ?? null);
        return $this->toGoogle($this->id());
    }
    protected function googleDisconnect(): array
    {
        if (!$this->hasPassword()) throw new HttpError(400, "Set a password first, or you couldn't sign in again.");
        $this->store->connectGoogle($this->id(), null, null);
        return ['ok' => true];
    }
    protected function googleBack(): ?array
    {
        // Only the page can read what follows the #, so it asks again with the parts that are needed.
        if (!isset($_GET['state']) && !isset($_GET['error'])) {
            $script = "const a=new URLSearchParams(location.hash.slice(1)),b=new URLSearchParams();for(const k of ['state','code','error'])if(a.has(k))b.set(k,a.get(k));if(!b.has('state'))b.set('error','failed');location.replace(location.pathname+'?'+b)";
            header('content-security-policy: default-src \'none\'; script-src \'sha256-' . base64_encode(hash('sha256', $script, true)) . "'; base-uri 'none'; frame-ancestors 'none'");
            header('content-type: text/html; charset=utf-8');
            echo "<!doctype html><title>Signing in to " . static::NAME . "</title><script>$script</script><noscript>Turn on JavaScript to sign in.</noscript>";
            return null;
        }
        try {
            $outcome = $this->googleOutcome();
        } catch (GoogleError $e) {
            $outcome = $e->getMessage();
        }
        $this->note('back', ['outcome' => $outcome ?? 'signed in', 'cookie' => isset($_COOKIE[static::GOOGLE_COOKIE])]);
        $this->cookie(static::GOOGLE_COOKIE, '', 0, Google::CALLBACK, 'Lax');
        if ($outcome === null) $this->cookie(static::INVITE_COOKIE, '', 0, '/api/google', 'Lax');
        header('location: ' . ($outcome ? "/?google=$outcome" : '/'), true, 302);
        return null;
    }
    /** Null once the person is signed in, or a code for the page to explain. */
    protected function googleOutcome(): ?string
    {
        if (!$this->google) return 'failed';
        [$error, $code, $state] = [$this->query('error'), $this->query('code'), $this->query('state')];
        if ($error || !$code || !$state) return $error === 'access_denied' ? 'cancelled' : 'failed';
        $who = $this->google->finish($state, $code, is_string($_COOKIE[static::GOOGLE_COOKIE] ?? null) ? $_COOKIE[static::GOOGLE_COOKIE] : null);
        $owner = $this->store->findGoogleUser($who['sub']);
        if ($who['linkTo'] !== null) {
            if ($owner && $owner['id'] !== $who['linkTo']) return 'taken';
            $this->store->connectGoogle($who['linkTo'], $who['sub'], $who['email']);
            return 'connected';
        }
        if ($owner) {
            if (!$owner['active']) return 'off';
            $this->signIn($owner['id']);
            return null;
        }
        $join = function () use ($who) {
            $id = $this->store->createUser($this->freeName($who['email']), '');
            $this->store->connectGoogle($id, $who['sub'], $who['email']);
            return $id;
        };
        // The owner named in the settings gets the admin's login, once. After that it's tied to that Google account, not the address.
        $adminEmail = $this->config['adminEmail'] ?? '';
        if ($adminEmail !== '' && $who['verified'] && mb_strtolower($who['email']) === $adminEmail) {
            $id = transaction($this->store->db, function () use ($who, $join) {
                $admin = $this->store->findAdmin();
                if ($admin && $admin['googleId'] !== null) return null;
                if (!$admin) return $join();
                $this->store->connectGoogle($admin['id'], $who['sub'], $who['email']);
                return $admin['id'];
            });
            if ($id !== null) {
                $this->signIn($id);
                return null;
            }
        }
        // Nobody else gets a login without an invite.
        if ($who['invite'] === null) return 'unconnected';
        $id = $this->store->acceptInvite($who['invite'], $join);
        if ($id === null) return 'uninvited';
        $this->signIn($id);
        return null;
    }
    /** Shared hosts may keep no access log, so the steps of joining are noted here. Never names, addresses or tokens. */
    protected function note(string $step, array $facts): void
    {
        $file = $this->config['dataDir'] . '/signin.log';
        if (@filesize($file) > 200_000) @rename($file, "$file.old");
        $facts = ['at' => gmdate('c'), 'step' => $step, ...$facts, 'browser' => substr((string) ($_SERVER['HTTP_USER_AGENT'] ?? ''), 0, 200)];
        @file_put_contents($file, json_encode($facts, JSON_UNESCAPED_SLASHES) . "\n", FILE_APPEND | LOCK_EX);
    }
    protected function freeName(string $email): string
    {
        $base = mb_substr(explode('@', $email)[0], 0, 80) ?: 'friend';
        for ($n = 1; ; $n++) if (!$this->store->findUser($name = $n === 1 ? $base : "$base$n")) return $name;
    }

    // Who may use this website. Nobody can sign up without an invite from the admin.

    protected const NO_INVITE = 'This invite link has been used, cancelled or has expired. Ask for a new one.';
    protected function checkInvite(): array
    {
        $token = $this->body()['token'] ?? null;
        $open = $this->store->openInvite($token);
        $this->note('invite', ['open' => $open, 'used' => $this->store->usedInvite($token), 'length' => is_string($token) ? strlen($token) : null]);
        if ($open === null) throw new HttpError(404, self::NO_INVITE);
        $this->cookie(static::INVITE_COOKIE, substr($token, 0, 43), 7 * 86400, '/api/google', 'Lax');
        return ['ok' => true];
    }
    protected function join(): array
    {
        $b = $this->body();
        // Checked before the password is hashed, so a stranger can't make the server work.
        if ($this->store->openInvite($b['token'] ?? null) === null) throw new HttpError(404, self::NO_INVITE);
        $username = required($b['username'] ?? null, 100, 'Username');
        $problem = passwordProblem($b['password'] ?? null);
        if ($problem) throw new HttpError(400, $problem);
        $hash = hashPassword($b['password']);
        $id = $this->store->acceptInvite($b['token'], function () use ($username, $hash) {
            if ($this->store->findUser($username)) throw new HttpError(409, 'That username is taken. Choose another.');
            return $this->store->createUser($username, $hash);
        });
        if ($id === null) throw new HttpError(404, self::NO_INVITE);
        $this->signIn($id);
        return ['username' => $username];
    }
    protected function people(): array
    {
        $this->adminOnly();
        return ['people' => $this->store->listPeople(), 'invites' => $this->store->pendingInvites()];
    }
    protected function person(): array
    {
        $this->adminOnly();
        $active = $this->body()['active'] ?? null;
        if (!is_bool($active)) throw new HttpError(400, 'Say whether access is on or off.');
        if ($this->param() === $this->id()) throw new HttpError(400, "You can't turn off your own access.");
        if (!$this->store->setActive($this->param(), $active)) throw new HttpError(404, 'That person no longer exists.');
        return ['ok' => true];
    }
    protected function invite(): array
    {
        $this->adminOnly();
        return $this->store->createInvite(text($this->body()['note'] ?? null, 100, 'Name'));
    }
    protected function cancelInvite(): array
    {
        $this->adminOnly();
        if (!$this->store->cancelInvite($this->param())) throw new HttpError(404, 'That invite was already used or cancelled.');
        return ['ok' => true];
    }

    // The chart

    protected function places(): array
    {
        $near = is_numeric($this->query('lat')) && is_numeric($this->query('lng')) ? [(float) $this->query('lng'), (float) $this->query('lat')] : null;
        return (new Places($this->config['places'], $this->config['dataDir'] . '/cache'))->find(mb_substr($this->query('q') ?? '', 0, 100), $near);
    }
    protected function addLayer(): array
    {
        $this->adminOnly();
        throw new HttpError(400, "This website can't convert GeoTIFF files, because its hosting doesn't allow the long work it takes. Load the file in OpenMarks on a computer, then copy the new file from its data/depth folder to the website's.");
    }
    protected function deleteLayer(): array
    {
        $this->adminOnly();
        if (!$this->layers()->remove($this->args[0])) throw new HttpError(404, 'That layer no longer exists.');
        $this->layers = null;
        return $this->layers()->status();
    }
    protected function depth(): array
    {
        $points = $this->body()['points'] ?? null;
        $good = fn($p) => is_array($p) && array_is_list($p) && count($p) === 2 && (is_int($p[0]) || is_float($p[0])) && (is_int($p[1]) || is_float($p[1])) && abs($p[0]) <= 180 && abs($p[1]) <= 90;
        if (!is_array($points) || !array_is_list($points) || count($points) > 1000 || array_filter($points, fn($p) => !$good($p))) throw new HttpError(400, "Those positions aren't valid.");
        return $this->layers()->sample($points);
    }
    protected function tileAt(int $first, int $max): array
    {
        $this->args[$first + 2] = preg_replace('/\.webp$/D', '', $this->args[$first + 2] ?? '');
        [$z, $x, $y] = [$this->param($first), $this->param($first + 1), $this->param($first + 2)];
        if ($z > $max || $x >= 2 ** $z || $y >= 2 ** $z) throw new HttpError(404, 'Not found.');
        return [$z, $x, $y];
    }
    protected function depthTile(): null
    {
        // Tile addresses carry the layer version, so they can be kept for good.
        $at = $this->tileAt(0, $this->layers()->maxzoom());
        [$type, $tile] = $this->layers()->depthTile(...$at);
        $this->send($type, $tile);
        if ($type === 'image/png') {
            // The person has their tile by now. This makes it half the size for whoever is next.
            if (function_exists('fastcgi_finish_request')) fastcgi_finish_request();
            elseif (function_exists('litespeed_finish_request')) litespeed_finish_request();
            else flush();
            $this->layers()->shrink(...$at);
        }
        return null;
    }
    protected function tileOrNothing(?string $tile, string $cache): null
    {
        if ($tile === null) {
            http_response_code(204);
            header("cache-control: $cache");
        } else $this->send('image/webp', $tile, $cache);
        return null;
    }
    protected function imageTile(): null
    {
        return $this->tileOrNothing($this->layers()->image($this->args[0], ...$this->tileAt(1, 24)), self::KEEP);
    }

    // What the phone apps need beyond the website's own routes: lasting sign-in and chart downloads. See docs/sync.md.

    protected function deleteDevice(): array
    {
        if (!$this->store->removeDevice($this->id(), $this->param())) throw new HttpError(404, 'That device was already removed.');
        return ['ok' => true];
    }
    protected function forgetDevice(): array
    {
        if ($this->device !== null) $this->store->removeDevice($this->id(), $this->device);
        return ['ok' => true];
    }
    /** Saves sending a phone what it already has. */
    protected function sendIfChanged(array $value): null
    {
        $body = json($value);
        $tag = base64url(hash('sha256', $body, true));
        header("etag: \"$tag\"");
        // Some web hosts take every ETag off. The site's .htaccess puts this one back in its place.
        header("x-list-tag: \"$tag\"");
        header('cache-control: no-cache');
        // A web server that compresses replies may add an ending to the tag, or mark it as weak.
        if (preg_match('~^(W/)?"' . preg_quote($tag, '~') . '(-gzip|-br|;gzip|;br)?"$~D', $_SERVER['HTTP_IF_NONE_MATCH'] ?? '')) http_response_code(304);
        else $this->send('application/json; charset=utf-8', $body, 'no-cache');
        return null;
    }
    protected function box(): array
    {
        $b = explode(',', $this->query('bounds') ?? '');
        $max = $this->query('maxzoom');
        if (count($b) !== 4 || array_filter($b, fn($v) => !is_numeric($v)) || $b[0] < -180 || $b[2] > 180 || $b[1] < -90 || $b[3] > 90 || $b[0] >= $b[2] || $b[1] >= $b[3]) throw new HttpError(400, "That area isn't valid.");
        return ['bounds' => array_map('floatval', $b), 'maxzoom' => $max === null ? 24 : (int) $max];
    }
    /** Many tiles in one reply: a length, that much JSON listing them as [zoom, column, row, bytes], then the tiles themselves. */
    protected function pack(): null
    {
        $after = $this->query('after');
        if ($after && !preg_match('~^\d{1,2}/\d{1,9}/\d{1,9}$~D', $after)) throw new HttpError(400, "That place to resume from isn't valid.");
        $pack = $this->layers()->pack($this->args[0], $this->box(), $after ? array_map('intval', explode('/', $after)) : null, self::PACK_BYTES) ?? throw new HttpError(404, 'That layer no longer exists.');
        $head = json(['more' => $pack['more'], 'tiles' => array_map(fn($t) => [$t['z'], $t['x'], $t['y'], strlen($t['data'])], $pack['tiles'])]);
        $this->send('application/octet-stream', pack('N', strlen($head)) . $head . implode('', array_column($pack['tiles'], 'data')), 'no-store');
        return null;
    }
    /** One tile as stored, before surveys are combined. The phone combines them itself, so that it can offline. */
    protected function rawTile(): null
    {
        return $this->tileOrNothing($this->layers()->raw($this->args[0], ...$this->tileAt(1, 24)), 'no-store');
    }
}
