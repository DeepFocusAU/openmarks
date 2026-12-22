<?php
declare(strict_types=1);
namespace OpenMarks;

/** Carries a code for the page to explain, because the reply to a redirect can only be another address. */
final class GoogleError extends \Exception {}

/** Signs people in with Google, using the authorization code flow with PKCE. */
final class Google
{
    public const CALLBACK = '/api/google/callback';

    public function __construct(private string $clientId, private string $clientSecret, public readonly string $origin, private Scratch $scratch, private string $tokenUrl = 'https://oauth2.googleapis.com/token') {}

    /** Reads the file Google offers when a client is created. Returns null, noting why, when it can't be used. */
    public static function read(string $path, string $origin, Scratch $scratch, ?string $tokenUrl): ?self
    {
        if (!is_file($path)) return null;
        $web = json_decode(preg_replace('/^\xEF\xBB\xBF/', '', (string) file_get_contents($path)), true)['web'] ?? null;
        if (!is_string($web['client_id'] ?? null) || !is_string($web['client_secret'] ?? null)) {
            error_log('OpenMarks: Google sign-in is off, because google.json isn\'t the file for a "Web application" client.');
            return null;
        }
        return new self($web['client_id'], $web['client_secret'], $origin, $scratch, ...($tokenUrl ? [$tokenUrl] : []));
    }

    /** `$linkTo` is the signed-in user who is connecting their Google account, or null for a sign-in. `$invite` lets a new person join. */
    public function start(?int $linkTo, ?string $invite = null): array
    {
        [$state, $verifier, $nonce, $browser] = [newToken(), newToken(), newToken(), newToken()];
        $this->scratch->remember($state, compact('verifier', 'nonce', 'browser', 'linkTo', 'invite'), 600_000);
        return ['browser' => $browser, 'url' => 'https://accounts.google.com/o/oauth2/v2/auth?' . http_build_query([
            'client_id' => $this->clientId, 'redirect_uri' => $this->origin . self::CALLBACK, 'scope' => 'openid email', 'state' => $state, 'nonce' => $nonce,
            'code_challenge' => base64url(hash('sha256', $verifier, true)), 'code_challenge_method' => 'S256', 'prompt' => 'select_account',
            // Google's answer includes its own web address. Many web hosts' firewalls refuse that in a query, so it has to come back after the # instead.
            // For a code alone Google ignores response_mode=fragment, but with an id_token it always does it. That token is dropped by the page, unused.
            'response_type' => 'code id_token',
        ])];
    }

    /** `$browser` is the cookie set at the start, which proves the same browser is finishing. */
    public function finish(string $state, string $code, ?string $browser): array
    {
        $p = $this->scratch->take($state);
        if (!$p || !hash_equals($p['browser'], (string) $browser)) throw new GoogleError('expired');
        $c = curl_init($this->tokenUrl);
        curl_setopt_array($c, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 15, CURLOPT_POSTFIELDS => http_build_query([
            'grant_type' => 'authorization_code', 'code' => $code, 'client_id' => $this->clientId, 'client_secret' => $this->clientSecret,
            'redirect_uri' => $this->origin . self::CALLBACK, 'code_verifier' => $p['verifier'],
        ])]);
        $body = curl_exec($c);
        $status = curl_getinfo($c, CURLINFO_RESPONSE_CODE);
        if ($body === false) throw new GoogleError('offline');
        $reply = json_decode($body, true);
        if ($status !== 200 || !is_string($reply['id_token'] ?? null)) {
            $why = is_string($reply['error'] ?? null) ? $reply['error'] : (string) $status;
            error_log("OpenMarks: Google refused the sign-in: $why");
            throw new GoogleError($why === 'invalid_client' ? 'secret' : 'failed');
        }
        // This token came straight from Google over HTTPS in answer to our secret, so its contents are checked but its signature needn't be.
        $t = json_decode((string) base64_decode(strtr(explode('.', $reply['id_token'])[1] ?? '', '-_', '+/')), true) ?: [];
        $ok = in_array($t['iss'] ?? null, ['https://accounts.google.com', 'accounts.google.com'], true) && ($t['aud'] ?? null) === $this->clientId && ($t['nonce'] ?? null) === $p['nonce']
            && is_string($t['sub'] ?? null) && $t['sub'] !== '' && is_numeric($t['exp'] ?? null) && $t['exp'] >= time();
        if (!$ok) throw new GoogleError('failed');
        return ['sub' => $t['sub'], 'email' => is_string($t['email'] ?? null) ? $t['email'] : '', 'verified' => ($t['email_verified'] ?? null) === true, 'linkTo' => $p['linkTo'], 'invite' => $p['invite']];
    }
}
