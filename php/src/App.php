<?php
declare(strict_types=1);
namespace OpenMarks;

/** Answers the same addresses as server/app.ts, for hosting that runs PHP but not Node. */
final class App
{
    private const COOKIE = 'openmarks_session';
    private const GOOGLE_COOKIE = 'openmarks_google';
    /** Remembers the invite someone opened, so that signing in with Google finds it from any page or tab of that browser. */
    private const INVITE_COOKIE = 'openmarks_invite';
    private const SESSION_SECONDS = 30 * 86400;
    /** The only marks, pictures and documents anyone can get without signing in. */
    private const PUBLIC = ['/api/public/:token', '/api/public/:token/photos/:id', '/api/public/:token/documents/:id'];
    private const OPEN = ['/api/login', '/api/health', '/api/login-options', '/api/google/start', '/api/device-login', '/api/invite', '/api/join', Google::CALLBACK, ...self::PUBLIC];
    /** A phone app stays signed in for good, so it can't change who gets in: that takes a sign-in on the website. */
    private const NOT_FOR_DEVICES = '~^/api/(password|google|devices|device-code|logout|people|invites)(/|$)~';
    private const KEEP = 'private, max-age=31536000, immutable';
    private const PACK_BYTES = 4 << 20;

    private Store $store;
    private Shares $shares;
    private Scratch $scratch;
    private ?Google $google;
    private ?Layers $layers = null;
    private array $user = [];
    private ?int $device = null;
    private string $method;
    /** @var string[] */
    private array $args = [];

    /** `$config`: dataDir, publicUrl, adminEmail, secureCookies, places, and for tests googleTokenUrl. */
    public function __construct(private array $config)
    {
        $data = $config['dataDir'];
        if (!is_dir("$data/cache")) mkdir("$data/cache", 0700, true);
        $this->store = new Store("$data/openmarks.db");
        $this->shares = new Shares($this->store);
        $this->scratch = new Scratch("$data/cache/scratch.db");
        $this->google = Google::read("$data/google.json", $config['publicUrl'], $this->scratch, $config['googleTokenUrl'] ?? null);
    }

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
            error_log("OpenMarks: $this->method " . explode('?', $_SERVER['REQUEST_URI'])[0] . " $e");
            $this->reply(['error' => 'Something went wrong on the server. Try again.'], 500);
        }
    }
    private function reply(array $body, int $status = 200): void
    {
        http_response_code($status);
        header('content-type: application/json; charset=utf-8');
        echo json($body);
    }
    private function send(string $type, string $bytes, string $cache = self::KEEP): void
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
            'GET /api/collections' => fn() => $this->store->listCollections($this->id()), 'POST /api/collections' => $this->addCollection(...),
            'PUT /api/collections/:id' => $this->editCollection(...), 'DELETE /api/collections/:id' => $this->deleteCollection(...),
            'GET /api/marks' => fn() => $this->sendIfChanged($this->store->listMarks($this->id())), 'POST /api/marks' => $this->addMark(...), 'POST /api/marks/bulk' => $this->bulk(...), 'POST /api/marks/copy' => $this->copyMarks(...),
            'PUT /api/marks/:id' => $this->editMark(...), 'DELETE /api/marks/:id' => $this->deleteMark(...),
            'POST /api/marks/:id/photos' => $this->addPhoto(...), 'GET /api/photos/:id' => $this->photo(...), 'DELETE /api/photos/:id' => $this->deletePhoto(...),
            'POST /api/marks/:id/documents' => $this->addDocument(...), 'GET /api/documents/:id' => $this->document(...), 'DELETE /api/documents/:id' => $this->deleteDocument(...),
            'GET /api/shared' => fn() => $this->sendIfChanged($this->shares->shared($this->id())), 'GET /api/shares' => fn() => $this->shares->sharing($this->id()),
            'PUT /api/shares/:kind/:id' => $this->share(...), 'PUT /api/marks/:id/link' => $this->publicLink(...),
            'GET ' . self::PUBLIC[0] => $this->publicMark(...), 'GET ' . self::PUBLIC[1] => $this->publicPhoto(...), 'GET ' . self::PUBLIC[2] => $this->publicDocument(...),
            'POST /api/export' => $this->export(...), 'POST /api/import' => $this->import(...),
            'GET /api/layers' => fn() => $this->layers()->status(), 'POST /api/layers' => $this->addLayer(...), 'DELETE /api/layers/:id' => $this->deleteLayer(...),
            'POST /api/depth' => $this->depth(...), 'GET /tiles/depth/:z/:x/:y' => $this->depthTile(...), 'GET /tiles/image/:id/:z/:x/:y' => $this->imageTile(...),
            'GET /api/devices' => fn() => $this->store->listDevices($this->id()), 'DELETE /api/devices/:id' => $this->deleteDevice(...), 'DELETE /api/sync/device' => $this->forgetDevice(...),
            'GET /api/sync' => $this->sync(...), 'POST /api/sync/collections' => $this->syncCollection(...), 'POST /api/sync/marks' => $this->syncMark(...),
            'PUT /api/sync/marks/:id' => $this->syncEdit(...), 'DELETE /api/sync/marks/:id' => $this->syncDelete(...),
            'POST /api/sync/marks/:id/photos' => $this->syncPhoto(...), 'POST /api/sync/marks/:id/documents' => $this->syncDocument(...),
            'GET /api/sync/size' => fn() => $this->layers()->size($this->box()), 'GET /api/sync/pack/:id' => $this->pack(...), 'GET /api/sync/tile/:id/:z/:x/:y' => $this->rawTile(...),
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
    private function admit(string $path): void
    {
        // A cross-site form can't add a header, which with the strict cookie rules out forged requests.
        if ($this->method !== 'GET' && ($_SERVER['HTTP_X_OPENMARKS'] ?? '') !== '1') throw new HttpError(403, 'That request was blocked.');
        if (in_array($path, self::OPEN, true)) return;
        // Phones use a header of their own, because some web hosts remove the standard Authorization one on the way in.
        $auth = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
        $phone = $_SERVER['HTTP_X_OPENMARKS_DEVICE'] ?? (preg_match('/^Bearer (\S+)$/D', $auth, $m) ? $m[1] : null);
        if ($phone !== null) {
            $found = $this->store->findDevice($phone) ?? throw new HttpError(401, 'Sign in to continue.');
            if (preg_match(self::NOT_FOR_DEVICES, $path)) throw new HttpError(403, 'Do this on the OpenMarks website.');
            $this->device = $found['device'];
        } else {
            $token = $_COOKIE[self::COOKIE] ?? null;
            $found = is_string($token) ? $this->store->sessionUser(hashToken($token)) : null;
            if (!$found) throw new HttpError(401, 'Sign in to continue.');
        }
        $this->user = ['id' => $found['id'], 'username' => $found['username'], 'admin' => (bool) $found['admin']];
    }
    private function id(): int
    {
        return $this->user['id'];
    }
    private function adminOnly(): void
    {
        if (!$this->user['admin']) throw new HttpError(403, 'Only the admin can do that.');
    }
    private function param(int $i = 0): int
    {
        if (!preg_match('/^\d{1,15}$/D', $this->args[$i] ?? '')) throw new HttpError(404, 'Not found.');
        return (int) $this->args[$i];
    }
    private function layers(): Layers
    {
        return $this->layers ??= new Layers($this->config['dataDir'] . '/depth', $this->config['dataDir'] . '/cache');
    }

    /** The request's JSON as an array, which is empty when there is none. */
    private function body(): array
    {
        $raw = $this->bytes(1 << 20);
        if ($raw === '') return [];
        $v = json_decode($raw, true);
        if ($v === null && strtolower(trim($raw)) !== 'null') throw new HttpError(400, "That request couldn't be read.");
        return is_array($v) ? $v : [];
    }
    private function bytes(int $limit): string
    {
        if ((int) ($_SERVER['CONTENT_LENGTH'] ?? 0) > $limit) throw new HttpError(413, 'That file is too large.');
        $raw = (string) file_get_contents('php://input', false, null, 0, $limit + 1);
        if (strlen($raw) > $limit) throw new HttpError(413, 'That file is too large.');
        return $raw;
    }
    private function file(int $limit, string $none): string
    {
        if (strtok($_SERVER['CONTENT_TYPE'] ?? '', ';') !== 'application/octet-stream') throw new HttpError(400, $none);
        return $this->bytes($limit);
    }
    private function query(string $name): ?string
    {
        return is_string($_GET[$name] ?? null) ? $_GET[$name] : null;
    }
    private function cookie(string $name, string $value, int $seconds, string $path = '/', string $sameSite = 'Strict'): void
    {
        setcookie($name, $value, ['expires' => $value === '' ? 1 : time() + $seconds, 'path' => $path, 'httponly' => true, 'samesite' => $sameSite, 'secure' => $this->config['secureCookies']]);
    }

    // Signing in

    private function signIn(int $user): void
    {
        $token = newToken();
        $this->store->addSession(hashToken($token), $user, nowMs() + self::SESSION_SECONDS * 1000);
        $this->cookie(self::COOKIE, $token, self::SESSION_SECONDS);
    }
    private function checkLogin(array $b): array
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
    private function decoy(): string
    {
        $file = $this->config['dataDir'] . '/cache/decoy';
        $hash = @file_get_contents($file);
        if (!$hash) saveFile($file, $hash = hashPassword(newToken()));
        return $hash;
    }
    private function checkPassword(mixed $given): void
    {
        $keys = ["password:{$this->id()}"];
        if ($this->scratch->waitSeconds($keys)) throw new HttpError(429, 'Too many attempts. Wait a few minutes and try again.');
        if (!is_string($given) || !verifyPassword(mb_substr($given, 0, 200), $this->store->findUser($this->user['username'])['passwordHash'])) {
            $this->scratch->fail($keys);
            throw new HttpError(400, "Your current password isn't right.");
        }
    }
    private function login(): array
    {
        $user = $this->checkLogin($this->body());
        $this->signIn($user['id']);
        return ['username' => $user['username']];
    }
    private function deviceLogin(): array
    {
        $b = $this->body();
        $user = array_key_exists('code', $b) ? $this->checkCode($b['code'], $b['secret'] ?? null) : $this->checkLogin($b);
        return ['username' => $user['username'], 'token' => $this->store->addDevice($user['id'], text($b['device'] ?? null, 100, 'Device name') ?: 'Phone')];
    }
    /**
     * The app can also sign in through the phone's browser, where every way of signing in to the website works, Google included.
     * It keeps a secret and opens the website with that secret's hash. The code the website hands back is no use without the secret.
     */
    private function deviceCode(): array
    {
        $challenge = $this->body()['challenge'] ?? null;
        if (!is_string($challenge) || !preg_match('/^[A-Za-z0-9_-]{43}$/D', $challenge)) throw new HttpError(400, 'Start again from the app.');
        $code = newToken();
        // The prefix keeps these apart from Google sign-ins, which are remembered in the same place.
        $this->scratch->remember("app:$code", ['user' => $this->user['username'], 'challenge' => $challenge], 300_000);
        $this->note('app code', []);
        return ['code' => $code];
    }
    private function checkCode(mixed $code, mixed $secret): array
    {
        $found = is_string($code) ? $this->scratch->take("app:$code") : null;
        $user = $found && is_string($secret) && hash_equals($found['challenge'], base64url(hash('sha256', $secret, true))) ? $this->store->findUser($found['user']) : null;
        $this->note('app sign-in', ['known' => $found !== null, 'ok' => (bool) $user]);
        if (!$user) throw new HttpError(401, 'That sign-in took too long. Try again.');
        if (!$user['active']) throw new HttpError(403, 'Your access has been turned off. Ask whoever invited you.');
        return $user;
    }
    private function logout(): array
    {
        $this->store->dropSession(hashToken($_COOKIE[self::COOKIE]));
        $this->cookie(self::COOKIE, '', 0);
        return ['ok' => true];
    }
    /** People who joined with Google have no password until they set one. */
    private function hasPassword(): bool
    {
        return $this->store->findUser($this->user['username'])['passwordHash'] !== '';
    }
    private function password(): array
    {
        $b = $this->body();
        if ($this->hasPassword()) $this->checkPassword($b['current'] ?? null);
        $problem = passwordProblem($b['next'] ?? null);
        if ($problem) throw new HttpError(400, $problem);
        $this->store->setPassword($this->id(), hashPassword($b['next']), hashToken($_COOKIE[self::COOKIE]));
        return ['ok' => true];
    }

    /** Google only returns people to the one address it was given, so elsewhere it isn't offered. */
    private function googleHere(): ?Google
    {
        $here = (($_SERVER['HTTPS'] ?? 'off') !== 'off' && ($_SERVER['HTTPS'] ?? '') !== '' ? 'https' : 'http') . '://' . ($_SERVER['HTTP_HOST'] ?? '');
        return $this->google?->origin === $here ? $this->google : null;
    }
    private function toGoogle(?int $linkTo, ?string $invite = null): array
    {
        $g = $this->googleHere() ?? throw new HttpError(404, "Google sign-in isn't available at this address.");
        ['url' => $url, 'browser' => $browser] = $g->start($linkTo, $invite);
        // Lax, because the browser has to send it when Google hands the person back.
        $this->cookie(self::GOOGLE_COOKIE, $browser, 600, Google::CALLBACK, 'Lax');
        return ['url' => $url];
    }
    private function googleStart(): array
    {
        $sent = $this->body()['invite'] ?? null;
        $sent = is_string($sent) ? substr($sent, 0, 200) : null;
        $kept = $_COOKIE[self::INVITE_COOKIE] ?? null;
        $kept = is_string($kept) && $this->store->openInvite($kept) !== null ? $kept : null;
        $this->note('start', ['sent' => $sent !== null, 'kept' => $kept !== null]);
        return $this->toGoogle(null, $sent !== null && $this->store->openInvite($sent) !== null ? $sent : $kept ?? $sent);
    }
    private function googleConnect(): array
    {
        if (!$this->googleHere()) throw new HttpError(404, "Google sign-in isn't available at this address.");
        // Connecting an account gives lasting access, so like changing the password it needs the current one.
        $this->checkPassword($this->body()['current'] ?? null);
        return $this->toGoogle($this->id());
    }
    private function googleDisconnect(): array
    {
        if (!$this->hasPassword()) throw new HttpError(400, "Set a password first, or you couldn't sign in again.");
        $this->store->connectGoogle($this->id(), null, null);
        return ['ok' => true];
    }
    private function googleBack(): ?array
    {
        // Only the page can read what follows the #, so it asks again with the parts that are needed.
        if (!isset($_GET['state']) && !isset($_GET['error'])) {
            $script = "const a=new URLSearchParams(location.hash.slice(1)),b=new URLSearchParams();for(const k of ['state','code','error'])if(a.has(k))b.set(k,a.get(k));if(!b.has('state'))b.set('error','failed');location.replace(location.pathname+'?'+b)";
            header('content-security-policy: default-src \'none\'; script-src \'sha256-' . base64_encode(hash('sha256', $script, true)) . "'; base-uri 'none'; frame-ancestors 'none'");
            header('content-type: text/html; charset=utf-8');
            echo "<!doctype html><title>Signing in to OpenMarks</title><script>$script</script><noscript>Turn on JavaScript to sign in.</noscript>";
            return null;
        }
        try {
            $outcome = $this->googleOutcome();
        } catch (GoogleError $e) {
            $outcome = $e->getMessage();
        }
        $this->note('back', ['outcome' => $outcome ?? 'signed in', 'cookie' => isset($_COOKIE[self::GOOGLE_COOKIE])]);
        $this->cookie(self::GOOGLE_COOKIE, '', 0, Google::CALLBACK, 'Lax');
        if ($outcome === null) $this->cookie(self::INVITE_COOKIE, '', 0, '/api/google', 'Lax');
        header('location: ' . ($outcome ? "/?google=$outcome" : '/'), true, 302);
        return null;
    }
    /** Null once the person is signed in, or a code for the page to explain. */
    private function googleOutcome(): ?string
    {
        if (!$this->google) return 'failed';
        [$error, $code, $state] = [$this->query('error'), $this->query('code'), $this->query('state')];
        if ($error || !$code || !$state) return $error === 'access_denied' ? 'cancelled' : 'failed';
        $who = $this->google->finish($state, $code, is_string($_COOKIE[self::GOOGLE_COOKIE] ?? null) ? $_COOKIE[self::GOOGLE_COOKIE] : null);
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
    private function note(string $step, array $facts): void
    {
        $file = $this->config['dataDir'] . '/signin.log';
        if (@filesize($file) > 200_000) @rename($file, "$file.old");
        $facts = ['at' => gmdate('c'), 'step' => $step, ...$facts, 'browser' => substr((string) ($_SERVER['HTTP_USER_AGENT'] ?? ''), 0, 200)];
        @file_put_contents($file, json_encode($facts, JSON_UNESCAPED_SLASHES) . "\n", FILE_APPEND | LOCK_EX);
    }
    private function freeName(string $email): string
    {
        $base = mb_substr(explode('@', $email)[0], 0, 80) ?: 'friend';
        for ($n = 1; ; $n++) if (!$this->store->findUser($name = $n === 1 ? $base : "$base$n")) return $name;
    }

    // Who may use this copy of OpenMarks. Nobody can sign up without an invite from the admin.

    private const NO_INVITE = 'This invite link has been used, cancelled or has expired. Ask for a new one.';
    private function checkInvite(): array
    {
        $token = $this->body()['token'] ?? null;
        $open = $this->store->openInvite($token);
        $this->note('invite', ['open' => $open, 'used' => $this->store->usedInvite($token), 'length' => is_string($token) ? strlen($token) : null]);
        if ($open === null) throw new HttpError(404, self::NO_INVITE);
        $this->cookie(self::INVITE_COOKIE, substr($token, 0, 43), 7 * 86400, '/api/google', 'Lax');
        return ['ok' => true];
    }
    private function join(): array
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
    private function people(): array
    {
        $this->adminOnly();
        return ['people' => $this->store->listPeople(), 'invites' => $this->store->pendingInvites()];
    }
    private function person(): array
    {
        $this->adminOnly();
        $active = $this->body()['active'] ?? null;
        if (!is_bool($active)) throw new HttpError(400, 'Say whether access is on or off.');
        if ($this->param() === $this->id()) throw new HttpError(400, "You can't turn off your own access.");
        if (!$this->store->setActive($this->param(), $active)) throw new HttpError(404, 'That person no longer exists.');
        return ['ok' => true];
    }
    private function invite(): array
    {
        $this->adminOnly();
        return $this->store->createInvite(text($this->body()['note'] ?? null, 100, 'Name'));
    }
    private function cancelInvite(): array
    {
        $this->adminOnly();
        if (!$this->store->cancelInvite($this->param())) throw new HttpError(404, 'That invite was already used or cancelled.');
        return ['ok' => true];
    }

    // Marks and collections

    private function places(): array
    {
        $near = is_numeric($this->query('lat')) && is_numeric($this->query('lng')) ? [(float) $this->query('lng'), (float) $this->query('lat')] : null;
        return (new Places($this->config['places'], $this->config['dataDir'] . '/cache'))->find(mb_substr($this->query('q') ?? '', 0, 100), $near);
    }
    private function addCollection(): array
    {
        return ['id' => $this->store->createCollection($this->id(), readCollection($this->body()))];
    }
    private function editCollection(): array
    {
        $this->store->updateCollection($this->id(), $this->param(), readCollection($this->body()));
        return ['ok' => true];
    }
    private function deleteCollection(): array
    {
        $this->store->deleteCollection($this->id(), $this->param());
        return ['ok' => true];
    }
    private function addMark(): array
    {
        return $this->store->getMark($this->id(), $this->store->createMark($this->id(), readMark($this->body())));
    }
    private function editMark(): array
    {
        $this->store->updateMark($this->id(), $this->param(), readMark($this->body()));
        return $this->store->getMark($this->id(), $this->param());
    }
    private function deleteMark(): array
    {
        $this->store->deleteMark($this->id(), $this->param());
        return ['ok' => true];
    }
    /** Changes many marks at once. Anything left out of the request stays as it is. */
    private function bulk(): array
    {
        $b = $this->body();
        $ids = array_unique(idList($b['ids'] ?? null));
        [$add, $remove] = array_map(fn($v) => is_int($v) ? $v : null, [$b['addCollection'] ?? null, $b['removeCollection'] ?? null]);
        transaction($this->store->db, function () use ($b, $ids, $add, $remove) {
            $user = $this->id();
            $unsorted = array_values(array_filter($this->store->listCollections($user), fn($c) => $c['isDefault']))[0]['id'];
            foreach ($ids as $id) {
                if (($b['delete'] ?? null) === true) {
                    $this->store->deleteMark($user, $id);
                    continue;
                }
                $m = $this->store->getMark($user, $id);
                $cols = array_values(array_filter($m['collectionIds'], fn($c) => $c !== $remove));
                // Filing a mark somewhere takes it out of Unsorted.
                if ($add !== null) $cols = [...array_values(array_filter($cols, fn($c) => $c !== $unsorted || $add === $unsorted)), $add];
                if (array_key_exists('moveTo', $b)) $cols = idList([$b['moveTo']]);
                $this->store->updateMark($user, $id, readMark([...$m, 'collectionIds' => $cols, 'type' => $b['type'] ?? $m['type'], 'confirmed' => $b['confirmed'] ?? $m['confirmed']]));
            }
        });
        return ['ok' => true];
    }

    /** All or nothing, and only the person's own marks. */
    private function copyMarks(): array
    {
        $b = $this->body();
        $ids = array_values(array_unique(idList($b['ids'] ?? null)));
        $into = array_key_exists('collection', $b) ? idList([$b['collection']])[0] : null;
        set_time_limit(300);
        return ['ids' => transaction($this->store->db, fn() => array_map(fn($id) => $this->store->copyMark($this->id(), $id, $into), $ids))];
    }

    /** Checks the mark before the photo, and again after, because preparing one takes a moment. */
    private function newPhoto(callable $save): int
    {
        $mark = $this->store->getMark($this->id(), $this->param());
        if (count($mark['photoIds']) >= 50) throw new HttpError(400, 'A mark can have up to 50 photos.');
        $photo = preparePhoto($this->file(40 << 20, 'No photo was sent.'));
        return $save(fn() => $this->store->addPhoto($this->store->getMark($this->id(), $mark['id'])['id'], $photo));
    }
    private function addPhoto(): array
    {
        return ['id' => $this->newPhoto(fn($make) => $make())];
    }
    private function photo(): null
    {
        return $this->sendPhoto($this->id(), $this->param());
    }
    private function sendPhoto(int $user, int $id, string $cache = self::KEEP): null
    {
        $thumb = $this->query('size') === 'thumb';
        $p = $this->store->getPhoto($user, $id, $thumb ? 'thumb' : 'image');
        $this->send($thumb ? 'image/jpeg' : $p['mime'], $p['data'], $cache);
        return null;
    }
    private function deletePhoto(): array
    {
        $this->store->deletePhoto($this->id(), $this->param());
        return ['ok' => true];
    }
    private function newDocument(): array
    {
        $mark = $this->store->getMark($this->id(), $this->param());
        return $this->store->addDocument($mark['id'], checkDocument($this->query('name'), $this->file(DOCUMENT_BYTES, 'That file is empty.'), count($mark['documents'])));
    }
    private function addDocument(): array
    {
        return $this->newDocument();
    }
    private function document(): null
    {
        return $this->sendDocument($this->id(), $this->param());
    }
    private function sendDocument(int $user, int $id, array $headers = []): null
    {
        $d = $this->store->getDocument($user, $id);
        foreach ([...documentHeaders($d), ...$headers] as $k => $v) header("$k: $v");
        header('content-length: ' . strlen($d['data']));
        echo $d['data'];
        return null;
    }
    private function deleteDocument(): array
    {
        $this->store->deleteDocument($this->id(), $this->param());
        return ['ok' => true];
    }

    // Sharing

    private function share(): array
    {
        [$kind, $b] = [$this->args[0], $this->body()];
        [$everyone, $users] = [$b['everyone'] ?? null, $b['users'] ?? null];
        if ($kind !== 'mark' && $kind !== 'collection') throw new HttpError(404, 'Not found.');
        if (!is_bool($everyone) || !is_array($users) || !array_is_list($users) || array_filter($users, fn($u) => !is_int($u))) throw new HttpError(400, 'Say who to share it with.');
        $this->shares->set($this->id(), $kind, $this->param(1), $everyone, $users);
        return ['ok' => true];
    }
    private function publicLink(): array
    {
        $on = $this->body()['on'] ?? null;
        if (!is_bool($on)) throw new HttpError(400, 'Say whether the link is on or off.');
        return ['token' => $this->shares->setPublic($this->id(), $this->param(), $on)];
    }
    /** Nothing here is kept by browsers or search engines, so turning a link off works at once. */
    private function openLink(): array
    {
        header('x-robots-tag: noindex, nofollow');
        return $this->shares->open($this->args[0]);
    }
    private function publicMark(): array
    {
        [, $m] = $this->openLink();
        [$depth] = $this->layers()->sample([[$m['lng'], $m['lat']]]);
        $names = array_column($this->layers()->info(), 'name', 'id');
        return [...array_intersect_key($m, array_flip(['name', 'type', 'lat', 'lng', 'description', 'confirmed', 'photoIds', 'documents'])),
            'depth' => ['elevation' => $depth['elevation'], 'source' => $names[$depth['source'] ?? ''] ?? null]];
    }
    private function publicPhoto(): null
    {
        [$owner, $m] = $this->openLink();
        $id = $this->param(1);
        if (!in_array($id, $m['photoIds'], true)) throw new HttpError(404, 'That photo no longer exists.');
        return $this->sendPhoto($owner, $id, 'no-store');
    }
    private function publicDocument(): null
    {
        [$owner, $m] = $this->openLink();
        $id = $this->param(1);
        if (!in_array($id, array_column($m['documents'], 'id'), true)) throw new HttpError(404, 'That document no longer exists.');
        return $this->sendDocument($owner, $id, ['cache-control' => 'no-store']);
    }

    private function export(): null
    {
        $b = $this->body();
        $format = $b['format'] ?? null;
        if (!in_array($format, ['gpx', 'kml', 'kmz'], true)) throw new HttpError(400, 'Choose GPX, KML or KMZ.');
        $wanted = array_flip(idList($b['markIds'] ?? null));
        $marks = array_values(array_filter([...$this->store->listMarks($this->id()), ...$this->store->listSharedMarks($this->id())], fn($m) => isset($wanted[$m['id']])));
        if (!$marks) throw new HttpError(400, 'There are no marks to export.');
        $title = text($b['title'] ?? null, 200, 'Title') ?: 'OpenMarks';
        if (($b['withoutLinks'] ?? null) === true) $marks = array_map(Exchange::withoutLinks(...), $marks);
        $named = array_column(array_filter([...$this->store->listCollections($this->id()), ...$this->store->listSharedCollections($this->id())], fn($c) => !$c['isDefault']), null, 'id');
        $collections = fn(array $m) => array_values(array_filter(array_map(fn($id) => $named[$id] ?? null, $m['collectionIds'])));
        if ($format === 'gpx') $this->send('application/gpx+xml', Exchange::gpx($title, $marks), 'no-store');
        elseif ($format === 'kml') $this->send('application/vnd.google-earth.kml+xml', Exchange::kml($title, $marks, $collections), 'no-store');
        else {
            $file = Exchange::kmz($title, $marks, $collections, fn($id) => $this->store->photoMime($this->id(), $id), fn($id) => $this->store->getPhoto($this->id(), $id)['data']);
            header('content-type: application/vnd.google-earth.kmz');
            header('content-length: ' . filesize($file));
            readfile($file);
            unlink($file);
        }
        return null;
    }

    private function import(): array
    {
        if (strtok($_SERVER['CONTENT_TYPE'] ?? '', ';') !== 'application/octet-stream') throw new HttpError(400, 'No file was sent.');
        if ((int) ($_SERVER['CONTENT_LENGTH'] ?? 0) > 250 << 20) throw new HttpError(413, 'That file is too large.');
        set_time_limit(300);
        $path = tempnam(sys_get_temp_dir(), 'om');
        try {
            // Straight to disk, because these can be large.
            $in = fopen('php://input', 'rb');
            $out = fopen($path, 'wb');
            $size = stream_copy_to_stream($in, $out, (250 << 20) + 1);
            fclose($out);
            if ($size > 250 << 20) throw new HttpError(413, 'That file is too large.');
            return $this->importFile($path);
        } finally {
            unlink($path);
        }
    }
    private function importFile(string $path): array
    {
        $user = $this->id();
        $target = (int) ($this->query('collection') ?? 0) ?: null;
        $newCollection = text($this->query('newCollection'), 100, 'Collection name');
        $defaultType = in_array($this->query('type'), MARK_TYPES, true) ? $this->query('type') : 'other';
        $defaultOrigin = text($this->query('origin'), 500, 'Origin');
        ['marks' => $marks, 'ignored' => $ignored] = Exchange::parse($path);
        if (!$marks) throw new HttpError(400, 'That file has no waypoints or placemarks in it.');
        if ($target && !in_array($target, array_column($this->store->listCollections($user), 'id'), true)) throw new HttpError(400, 'That collection no longer exists.');

        $seen = [];
        $isNew = function (array $m) use (&$seen) {
            $key = mb_strtolower($m['name']);
            foreach ($seen[$key] ?? [] as $p) if (distance($p, [$m['lng'], $m['lat']]) < 1) return false;
            $seen[$key][] = [$m['lng'], $m['lat']];
            return true;
        };
        $mine = $this->store->listMarks($user);
        foreach ($mine as $m) $isNew($m);
        $fresh = array_values(array_filter($marks, $isNew));
        // Photos are prepared before the transaction, so that nobody else has to wait for them.
        $photos = 0;
        foreach ($fresh as &$m) {
            foreach ($m['photos'] as $i => $read) {
                try {
                    $m['photos'][$i] = preparePhoto($read());
                    $photos++;
                } catch (HttpError) {
                    unset($m['photos'][$i]);
                }
            }
        }
        unset($m);
        transaction($this->store->db, function () use ($user, $target, $newCollection, $defaultType, $defaultOrigin, $marks, $mine, $fresh) {
            $byName = [];
            foreach ($this->store->listCollections($user) as $c) $byName[mb_strtolower($c['name'])] = $c['id'];
            $collection = function (string $name) use (&$byName, $user) {
                return $byName[mb_strtolower($name)] ??= $this->store->createCollection($user, ['name' => $name, 'description' => '']);
            };
            foreach ($fresh as $m) {
                $ids = $target ? [$target] : ($newCollection !== '' ? [$collection($newCollection)] : array_map($collection, $m['collections']));
                $id = $this->store->createMark($user, [
                    ...$m, 'collectionIds' => $ids, 'type' => $m['type'] ?? $defaultType, 'origin' => $m['origin'] ?: $defaultOrigin, 'confirmed' => $m['confirmed'] ?? $this->query('confirmed') === '1',
                ], $m['createdAt'], $m['updatedAt']);
                foreach ($m['photos'] as $photo) $this->store->addPhoto($id, $photo);
            }
            // Marks that were already here still join the collection they arrived in.
            $join = $target ?? ($newCollection !== '' ? $collection($newCollection) : null);
            if ($join !== null) foreach ($marks as $m) foreach ($mine as &$old) {
                if (mb_strtolower($old['name']) !== mb_strtolower($m['name']) || distance([$old['lng'], $old['lat']], [$m['lng'], $m['lat']]) >= 1) continue;
                if (!in_array($join, $old['collectionIds'], true)) {
                    $old['collectionIds'][] = $join;
                    $this->store->setCollections($user, $old['id'], $old['collectionIds']);
                }
                break;
            }
        });
        return ['added' => count($fresh), 'skipped' => count($marks) - count($fresh), 'ignored' => $ignored, 'photos' => $photos];
    }

    // The chart

    private function addLayer(): array
    {
        $this->adminOnly();
        throw new HttpError(400, "This website can't convert GeoTIFF files, because its hosting doesn't allow the long work it takes. Load the file in OpenMarks on a computer, then copy the new file from its data/depth folder to the website's.");
    }
    private function deleteLayer(): array
    {
        $this->adminOnly();
        if (!$this->layers()->remove($this->args[0])) throw new HttpError(404, 'That layer no longer exists.');
        $this->layers = null;
        return $this->layers()->status();
    }
    private function depth(): array
    {
        $points = $this->body()['points'] ?? null;
        $good = fn($p) => is_array($p) && array_is_list($p) && count($p) === 2 && (is_int($p[0]) || is_float($p[0])) && (is_int($p[1]) || is_float($p[1])) && abs($p[0]) <= 180 && abs($p[1]) <= 90;
        if (!is_array($points) || !array_is_list($points) || count($points) > 1000 || array_filter($points, fn($p) => !$good($p))) throw new HttpError(400, "Those positions aren't valid.");
        return $this->layers()->sample($points);
    }
    private function tileAt(int $first, int $max): array
    {
        $this->args[$first + 2] = preg_replace('/\.webp$/D', '', $this->args[$first + 2] ?? '');
        [$z, $x, $y] = [$this->param($first), $this->param($first + 1), $this->param($first + 2)];
        if ($z > $max || $x >= 2 ** $z || $y >= 2 ** $z) throw new HttpError(404, 'Not found.');
        return [$z, $x, $y];
    }
    private function depthTile(): null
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
    private function tileOrNothing(?string $tile, string $cache): null
    {
        if ($tile === null) {
            http_response_code(204);
            header("cache-control: $cache");
        } else $this->send('image/webp', $tile, $cache);
        return null;
    }
    private function imageTile(): null
    {
        return $this->tileOrNothing($this->layers()->image($this->args[0], ...$this->tileAt(1, 24)), self::KEEP);
    }

    // What the phone app needs beyond the website's own routes: lasting sign-in, safe retries, and chart downloads. See docs/sync.md.

    private function deleteDevice(): array
    {
        if (!$this->store->removeDevice($this->id(), $this->param())) throw new HttpError(404, 'That device was already removed.');
        return ['ok' => true];
    }
    private function forgetDevice(): array
    {
        if ($this->device !== null) $this->store->removeDevice($this->id(), $this->device);
        return ['ok' => true];
    }
    private function sync(): null
    {
        return $this->sendIfChanged(['library' => $this->store->library(), 'marks' => $this->store->listMarks($this->id()), 'collections' => $this->store->listCollections($this->id()), 'layers' => $this->layers()->info()]);
    }
    /** Saves sending a phone what it already has. */
    private function sendIfChanged(array $value): null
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
    private function syncCollection(): array
    {
        $b = $this->body();
        $input = readCollection($b);
        // One with that name may have been made on the website in the meantime. They become the same collection.
        return ['id' => $this->store->once($this->id(), required($b['key'] ?? null, 100, 'Key'), function () use ($input) {
            foreach ($this->store->listCollections($this->id()) as $c) if (mb_strtolower($c['name']) === mb_strtolower($input['name'])) return $c['id'];
            return $this->store->createCollection($this->id(), $input);
        })];
    }
    private function syncMark(): array
    {
        $b = $this->body();
        $mark = readMark($b);
        // Made offline, so the time is the phone's. A phone with a fast clock can't date a mark in the future.
        $at = is_string($b['createdAt'] ?? null) ? parseDate($b['createdAt']) : null;
        $created = iso(min($at ?? INF, nowMs()));
        $id = $this->store->once($this->id(), required($b['key'] ?? null, 100, 'Key'), fn() => $this->store->createMark($this->id(), $mark, $created));
        return $this->store->getMark($this->id(), $id);
    }
    private function unchanged(mixed $since): array
    {
        $mark = $this->store->getMark($this->id(), $this->param());
        if ($since !== $mark['updatedAt']) throw new HttpError(409, 'That mark has changed on the website.');
        return $mark;
    }
    private function syncEdit(): array
    {
        $b = $this->body();
        $mark = readMark($b);
        return transaction($this->store->db, function () use ($b, $mark) {
            ['id' => $id] = $this->unchanged($b['unchangedSince'] ?? null);
            $this->store->updateMark($this->id(), $id, $mark);
            return $this->store->getMark($this->id(), $id);
        });
    }
    private function syncDelete(): array
    {
        transaction($this->store->db, fn() => $this->store->deleteMark($this->id(), $this->unchanged($this->query('unchangedSince'))['id']));
        return ['ok' => true];
    }
    private function syncPhoto(): array
    {
        $key = required($this->query('key'), 100, 'Key');
        $this->store->getMark($this->id(), $this->param());
        return ['id' => $this->store->made($this->id(), $key) ?? $this->newPhoto(fn($make) => $this->store->once($this->id(), $key, $make))];
    }
    private function syncDocument(): array
    {
        $key = required($this->query('key'), 100, 'Key');
        $this->store->getMark($this->id(), $this->param());
        // Only counted against the limit if it isn't one that's already here.
        $id = $this->store->once($this->id(), $key, fn() => $this->newDocument()['id']);
        foreach ($this->store->getMark($this->id(), $this->param())['documents'] as $d) if ($d['id'] === $id) return $d;
        throw new HttpError(404, 'That document was deleted.');
    }
    private function box(): array
    {
        $b = explode(',', $this->query('bounds') ?? '');
        $max = $this->query('maxzoom');
        if (count($b) !== 4 || array_filter($b, fn($v) => !is_numeric($v)) || $b[0] < -180 || $b[2] > 180 || $b[1] < -90 || $b[3] > 90 || $b[0] >= $b[2] || $b[1] >= $b[3]) throw new HttpError(400, "That area isn't valid.");
        return ['bounds' => array_map('floatval', $b), 'maxzoom' => $max === null ? 24 : (int) $max];
    }
    /** Many tiles in one reply: a length, that much JSON listing them as [zoom, column, row, bytes], then the tiles themselves. */
    private function pack(): null
    {
        $after = $this->query('after');
        if ($after && !preg_match('~^\d{1,2}/\d{1,9}/\d{1,9}$~D', $after)) throw new HttpError(400, "That place to resume from isn't valid.");
        $pack = $this->layers()->pack($this->args[0], $this->box(), $after ? array_map('intval', explode('/', $after)) : null, self::PACK_BYTES) ?? throw new HttpError(404, 'That layer no longer exists.');
        $head = json(['more' => $pack['more'], 'tiles' => array_map(fn($t) => [$t['z'], $t['x'], $t['y'], strlen($t['data'])], $pack['tiles'])]);
        $this->send('application/octet-stream', pack('N', strlen($head)) . $head . implode('', array_column($pack['tiles'], 'data')), 'no-store');
        return null;
    }
    /** One tile as stored, before surveys are combined. The phone combines them itself, so that it can offline. */
    private function rawTile(): null
    {
        return $this->tileOrNothing($this->layers()->raw($this->args[0], ...$this->tileAt(1, 24)), 'no-store');
    }
}
