import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

const COST = { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 2 ** 20 };

const derive = (password: string, salt: Buffer, opts: ScryptOptions) =>
  new Promise<Buffer>((ok, fail) =>
    scrypt(password.normalize("NFKC"), salt, 32, opts, (e, key) => (e ? fail(e) : ok(key))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, COST);
  return ["scrypt", COST.N, COST.r, COST.p, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [, N, r, p, salt, key] = stored.split("$");
  if (!key) return false;
  const want = Buffer.from(key, "base64");
  const got = await derive(password, Buffer.from(salt!, "base64"), { N: Number(N), r: Number(r), p: Number(p), maxmem: COST.maxmem });
  return timingSafeEqual(got, want);
}

export const newToken = () => randomBytes(32).toString("base64url");
/** Only a hash of the session token is stored, so a leaked database can't be used to sign in. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function passwordProblem(password: unknown): string | null {
  if (typeof password !== "string" || password.length < 10) return "Use a password of at least 10 characters.";
  if (password.length > 200) return "That password is too long.";
  return null;
}

/** After a few failures, each further one doubles the wait, up to 15 minutes. */
export class LoginThrottle {
  private fails = new Map<string, { count: number; until: number; last: number }>();
  private free: number;
  constructor(free = 5) {
    this.free = free;
  }
  waitSeconds(keys: string[], now = Date.now()): number {
    return Math.max(0, ...keys.map((k) => Math.ceil(((this.fails.get(k)?.until ?? 0) - now) / 1000)));
  }
  fail(keys: string[], now = Date.now()) {
    for (const [k, f] of this.fails) if (now - f.last > 3_600_000) this.fails.delete(k);
    for (const k of keys) {
      const count = (this.fails.get(k)?.count ?? 0) + 1;
      const wait = count < this.free ? 0 : Math.min(900, 2 ** (count - this.free + 1));
      this.fails.set(k, { count, until: now + wait * 1000, last: now });
    }
  }
  clear(keys: string[]) {
    for (const k of keys) this.fails.delete(k);
  }
}
