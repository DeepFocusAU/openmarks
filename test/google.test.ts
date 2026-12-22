import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { beforeEach, expect, test } from "vitest";
import { buildApp } from "../server/app.ts";
import { hashPassword } from "../server/auth.ts";
import { openStore, type Store } from "../server/db.ts";
import { CALLBACK, Google, readGoogleConfig } from "../server/google.ts";
import { Layers } from "../server/layers.ts";
import { Loader } from "../server/loader.ts";

const PASSWORD = "correct horse battery", hash = await hashPassword(PASSWORD);
const headers = { "x-openmarks": "1", host: "localhost:8080" };
let store: Store, app: ReturnType<typeof buildApp>;
/** What the stand-in for Google says about whoever signs in, and the last request it was sent. */
let claims: Record<string, unknown>, asked: URLSearchParams, answer: { status: number; error?: string };

const google = () => new Google({ clientId: "me", clientSecret: "hush", origin: "http://localhost:8080" }, async (_url, init) => {
  asked = init!.body as URLSearchParams;
  const id_token = `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
  return new Response(JSON.stringify(answer.error ? { error: answer.error } : { id_token }), { status: answer.status });
});
beforeEach(() => {
  store = openStore(":memory:");
  store.createUser("damo", hash);
  store.createUser("guest", hash);
  const layers = new Layers(mkdtempSync(join(tmpdir(), "depth-")));
  app = buildApp({ store, layers, loader: new Loader(layers, mkdtempSync(join(tmpdir(), "work-"))), webDir: "/nonexistent", secureCookies: false, google: google() });
  answer = { status: 200 };
});

const session = async (username: string) => {
  const r = await app.inject({ method: "POST", url: "/api/login", headers, payload: { username, password: PASSWORD } });
  return { openmarks_session: r.cookies[0]!.value };
};
/** Goes to Google and back. `change` alters what Google says, and `cookies` what the browser sends on return. */
async function trip(as?: Record<string, string>, change: Record<string, unknown> = {}, cookies?: Record<string, string>) {
  const r = await app.inject({ method: "POST", url: as ? "/api/google/connect" : "/api/google/start", headers, cookies: as, payload: { current: PASSWORD } });
  expect(r.statusCode).toBe(200);
  const q = new URL(r.json().url).searchParams;
  claims = { iss: "https://accounts.google.com", aud: "me", sub: "g-1", email: "damo@example.com", exp: Date.now() / 1000 + 600, nonce: q.get("nonce"), ...change };
  const back = { method: "GET", url: `${CALLBACK}?code=abc&state=${q.get("state")}`, headers, cookies: cookies ?? { openmarks_google: r.cookies[0]!.value } } as const;
  const done = await app.inject(back);
  return { q, back, to: done.headers.location, session: done.cookies.find((c) => c.name === "openmarks_session") };
}

test("a connected Google account signs in, and the password still works", async () => {
  const me = await session("damo");
  const linked = await trip(me);
  expect(linked.to).toBe("/?google=connected");
  expect((await app.inject({ url: "/api/google", headers, cookies: me })).json()).toEqual({ available: true, email: "damo@example.com" });
  const r = await trip();
  expect(r.to).toBe("/");
  expect(r.session).toMatchObject({ httpOnly: true, sameSite: "Strict" });
  expect((await app.inject({ url: "/api/me", headers, cookies: { openmarks_session: r.session!.value } })).json()).toEqual({ username: "damo" });
  expect(createHash("sha256").update(asked.get("code_verifier")!).digest("base64url")).toBe(r.q.get("code_challenge"));
  await session("damo");
});
test("an unknown Google account gets no session and no new login", async () => {
  const r = await trip();
  expect(r.to).toBe("/?google=unconnected");
  expect(r.session).toBeUndefined();
  expect(store.listUsers()).toHaveLength(2);
});
test("disconnecting stops Google sign-in", async () => {
  const me = await session("damo");
  await trip(me);
  await app.inject({ method: "DELETE", url: "/api/google", headers, cookies: me });
  expect((await trip()).to).toBe("/?google=unconnected");
});
test("one Google account can't be connected to two logins", async () => {
  await trip(await session("damo"));
  expect((await trip(await session("guest"))).to).toBe("/?google=taken");
});
test("connecting needs a session and the password", async () => {
  const go = (cookies: Record<string, string>, current: string) => app.inject({ method: "POST", url: "/api/google/connect", headers, cookies, payload: { current } });
  expect((await go({}, PASSWORD)).statusCode).toBe(401);
  expect((await go(await session("damo"), "wrong")).statusCode).toBe(400);
});
test("refuses another browser, a replay, and replies that don't check out", async () => {
  await trip(await session("damo"));
  expect((await trip(undefined, {}, {})).to).toBe("/?google=expired");
  expect((await trip(undefined, {}, { openmarks_google: "someone else" })).to).toBe("/?google=expired");
  const used = await trip();
  expect((await app.inject(used.back)).headers.location).toBe("/?google=expired");
  for (const bad of [{ aud: "other" }, { iss: "https://evil.example" }, { nonce: "x" }, { exp: 1 }, { sub: "" }]) {
    const r = await trip(undefined, bad);
    expect([r.to, r.session]).toEqual(["/?google=failed", undefined]);
  }
});
test("explains a refused secret and a cancelled sign-in", async () => {
  answer = { status: 401, error: "invalid_client" };
  expect((await trip()).to).toBe("/?google=secret");
  expect((await app.inject({ url: `${CALLBACK}?error=access_denied&state=x`, headers })).headers.location).toBe("/?google=cancelled");
});
test("is offered only at the address Google knows", async () => {
  const at = async (host: string) => (await app.inject({ url: "/api/login-options", headers: { host } })).json().google;
  expect([await at("localhost:8080"), await at("192.168.1.20:8080")]).toEqual([true, false]);
  expect((await app.inject({ method: "POST", url: "/api/google/start", headers: { ...headers, host: "192.168.1.20:8080" } })).statusCode).toBe(404);
});
test("reads Google's file, and does without a broken one", () => {
  const path = join(mkdtempSync(join(tmpdir(), "cfg-")), "google.json");
  expect(readGoogleConfig(path, "http://localhost:8080")).toBeNull();
  writeFileSync(path, "\uFEFF" + JSON.stringify({ web: { client_id: "a", client_secret: "b", redirect_uris: [`http://localhost:8080${CALLBACK}`] } }));
  expect(readGoogleConfig(path, "http://localhost:8080")).toEqual({ clientId: "a", clientSecret: "b", origin: "http://localhost:8080" });
  writeFileSync(path, '{"installed":{}}');
  expect(readGoogleConfig(path, "http://localhost:8080")).toBeNull();
});
test("a library made before Google sign-in keeps its logins", () => {
  const path = join(mkdtempSync(join(tmpdir(), "old-")), "old.db"), old = new Database(path);
  old.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, created_at TEXT NOT NULL); INSERT INTO users VALUES (1, 'damo', 'x', '2026')");
  old.close();
  for (let i = 0; i < 2; i++) {
    const s = openStore(path);
    expect(s.findUser("damo")!.passwordHash).toBe("x");
    expect(s.googleEmail(1)).toBeNull();
    s.db.close();
  }
});
