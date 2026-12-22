import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { newToken } from "./auth.ts";
import type { GoogleOutcome } from "../shared/types.ts";

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  /** Where people open the app, such as https://marks.example.com. Google only sends sign-ins back to an address it knows. */
  origin: string;
}
export const CALLBACK = "/api/google/callback";
const LIFETIME = 10 * 60_000;

/** Reads the file Google offers when a client is created. Returns null, saying why, when it can't be used. */
export function readGoogleConfig(path: string, origin: string): GoogleConfig | null {
  if (!existsSync(path)) return null;
  try {
    const { web } = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")) as { web?: { client_id?: string; client_secret?: string; redirect_uris?: string[] } };
    if (!web?.client_id || !web.client_secret) throw new Error('it isn\'t the file for a "Web application" client');
    if (web.redirect_uris && !web.redirect_uris.includes(origin + CALLBACK)) console.warn(`Google sign-in may be refused, because google.json doesn't list ${origin + CALLBACK} as a redirect URI.`);
    return { clientId: web.client_id, clientSecret: web.client_secret, origin };
  } catch (e) {
    console.warn(`Google sign-in is off, because google.json couldn't be used: ${(e as Error).message}`);
    return null;
  }
}

/** Carries a code for the page to explain, because the reply to a redirect can only be another address. */
export class GoogleError extends Error {
  code: GoogleOutcome;
  constructor(code: GoogleOutcome) {
    super(code);
    this.code = code;
  }
}

interface Pending { verifier: string; nonce: string; browser: string; linkTo: number | null; invite: string | null; expires: number }

/** Signs people in with Google, using the authorization code flow with PKCE. */
export class Google {
  private pending = new Map<string, Pending>();
  readonly config: GoogleConfig;
  private fetch: typeof fetch;
  constructor(config: GoogleConfig, fetcher: typeof fetch = fetch) {
    this.config = config;
    this.fetch = fetcher;
  }

  /** `linkTo` is the signed-in user who is connecting their Google account, or null for a sign-in. `invite` lets a new person join. */
  start(linkTo: number | null, invite: string | null = null): { url: string; browser: string } {
    const now = Date.now();
    for (const [k, p] of this.pending) if (p.expires < now || this.pending.size > 500) this.pending.delete(k);
    const state = newToken(), p: Pending = { verifier: newToken(), nonce: newToken(), browser: newToken(), linkTo, invite, expires: now + LIFETIME };
    this.pending.set(state, p);
    const q = new URLSearchParams({
      client_id: this.config.clientId, redirect_uri: this.config.origin + CALLBACK, response_type: "code", scope: "openid email", state, nonce: p.nonce,
      code_challenge: createHash("sha256").update(p.verifier).digest("base64url"), code_challenge_method: "S256", prompt: "select_account",
    });
    return { url: `https://accounts.google.com/o/oauth2/v2/auth?${q}`, browser: p.browser };
  }

  /** `browser` is the cookie set at the start, which proves the same browser is finishing. */
  async finish(state: string, code: string, browser: string | undefined): Promise<{ sub: string; email: string; verified: boolean; linkTo: number | null; invite: string | null }> {
    const p = this.pending.get(state);
    this.pending.delete(state);
    if (!p || p.expires < Date.now() || p.browser !== browser) throw new GoogleError("expired");
    const res = await this.fetch("https://oauth2.googleapis.com/token", {
      method: "POST", signal: AbortSignal.timeout(15_000),
      body: new URLSearchParams({
        grant_type: "authorization_code", code, client_id: this.config.clientId, client_secret: this.config.clientSecret,
        redirect_uri: this.config.origin + CALLBACK, code_verifier: p.verifier,
      }),
    }).catch(() => { throw new GoogleError("offline"); });
    const reply = (await res.json().catch(() => ({}))) as { id_token?: string; error?: string };
    if (!res.ok || !reply.id_token) {
      console.error(`Google refused the sign-in: ${reply.error ?? res.status}`);
      throw new GoogleError(reply.error === "invalid_client" ? "secret" : "failed");
    }
    // This token came straight from Google over HTTPS in answer to our secret, so its contents are checked but its signature needn't be.
    const c = JSON.parse(Buffer.from(reply.id_token.split(".")[1] ?? "", "base64url").toString() || "{}") as Record<string, unknown>;
    const issued = c.iss === "https://accounts.google.com" || c.iss === "accounts.google.com";
    if (!issued || c.aud !== this.config.clientId || c.nonce !== p.nonce || typeof c.sub !== "string" || !c.sub || typeof c.exp !== "number" || c.exp * 1000 < Date.now())
      throw new GoogleError("failed");
    return { sub: c.sub, email: typeof c.email === "string" ? c.email : "", verified: c.email_verified === true, linkTo: p.linkTo, invite: p.invite };
  }
}
