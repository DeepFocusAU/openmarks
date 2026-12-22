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
  app = buildApp({ store, layers, loader: new Loader(layers, mkdtempSync(join(tmpdir(), "work-"))), webDir: "/nonexistent", secureCookies: false, google: google(), adminEmail: "owner@example.com" });
  answer = { status: 200 };
});

const session = async (username: string) => {
  const r = await app.inject({ method: "POST", url: "/api/login", headers, payload: { username, password: PASSWORD } });
  return { openmarks_session: r.cookies[0]!.value };
};
/** Goes to Google and back. `change` alters what Google says, and `cookies` what the browser sends on return. */
async function trip(as?: Record<string, string>, change: Record<string, unknown> = {}, cookies?: Record<string, string>, invite?: string) {
  const r = await app.inject({ method: "POST", url: as ? "/api/google/connect" : "/api/google/start", headers, cookies: as, payload: { current: PASSWORD, invite } });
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
  expect((await app.inject({ url: "/api/google", headers, cookies: me })).json()).toEqual({ available: true, email: "damo@example.com", password: true });
  const r = await trip();
  expect(r.to).toBe("/");
  expect(r.session).toMatchObject({ httpOnly: true, sameSite: "Strict" });
  expect((await app.inject({ url: "/api/me", headers, cookies: { openmarks_session: r.session!.value } })).json()).toMatchObject({ username: "damo" });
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

const owner = { sub: "own", email: "Owner@example.com", email_verified: true };
test("the owner's Google address opens the admin login, once", async () => {
  expect((await trip(undefined, { ...owner, email_verified: false })).to).toBe("/?google=unconnected");
  const r = await trip(undefined, owner);
  expect((await app.inject({ url: "/api/me", headers, cookies: { openmarks_session: r.session!.value } })).json()).toEqual({ username: "damo", admin: true });
  // Someone who later gets hold of the address, under another Google account, isn't let in.
  expect((await trip(undefined, { ...owner, sub: "someone else" })).to).toBe("/?google=unconnected");
  expect((await trip(undefined, owner)).to).toBe("/");
  expect(store.listUsers()).toHaveLength(2);
});
test("an opened invite is remembered when the page doesn't send it", async () => {
  const me = await session("damo");
  const invite = async () => (await app.inject({ method: "POST", url: "/api/invites", headers, cookies: me, payload: { note: "" } })).json().token as string;
  const start = async (kept: string, sent?: string) => {
    const r = await app.inject({ method: "POST", url: "/api/google/start", headers, cookies: { openmarks_invite: kept }, payload: { invite: sent } });
    const q = new URL(r.json().url).searchParams;
    return async (sub: string) => {
      claims = { iss: "https://accounts.google.com", aud: "me", sub, email: `${sub}@example.com`, exp: Date.now() / 1000 + 600, nonce: q.get("nonce") };
      return app.inject({ url: `${CALLBACK}?code=abc&state=${q.get("state")}`, headers, cookies: { openmarks_google: r.cookies.find((c) => c.name === "openmarks_google")!.value, openmarks_invite: kept } });
    };
  };
  const [first, second] = [await invite(), await invite()];
  const opened = await app.inject({ method: "POST", url: "/api/invite", headers, payload: { token: `${first}.&from=chat` } });
  const cookie = opened.cookies.find((c) => c.name === "openmarks_invite")!;
  expect(cookie).toMatchObject({ value: first, httpOnly: true, sameSite: "Lax", path: "/api/google" });
  expect((await app.inject({ method: "POST", url: "/api/invite", headers, payload: { token: "guess" } })).cookies).toEqual([]);

  const joined = await (await start(cookie.value))("sam");
  expect(joined.headers.location).toBe("/");
  expect(joined.cookies.find((c) => c.name === "openmarks_invite")).toMatchObject({ value: "", path: "/api/google" });
  // Used up now, so it lets nobody else in, and one that still works is preferred to one that doesn't.
  expect((await (await start(first))("eve")).headers.location).toBe("/?google=unconnected");
  expect((await (await start(second, first))("eve")).headers.location).toBe("/");
  expect(store.listUsers()).toHaveLength(4);
});
test("an invite lets one person join with Google", async () => {
  const me = await session("damo");
  const { token } = (await app.inject({ method: "POST", url: "/api/invites", headers, cookies: me, payload: { note: "Sam" } })).json();
  const sam = { sub: "sam", email: "guest@example.com" };
  const r = await trip(undefined, sam, undefined, token);
  const as = { openmarks_session: r.session!.value };
  expect((await app.inject({ url: "/api/me", headers, cookies: as })).json()).toEqual({ username: "guest2", admin: false });
  expect((await trip(undefined, { sub: "x" }, undefined, token)).to).toBe("/?google=uninvited");
  // With no password yet, dropping Google would lock them out.
  expect((await app.inject({ method: "DELETE", url: "/api/google", headers, cookies: as })).statusCode).toBe(400);
  expect((await app.inject({ method: "POST", url: "/api/login", headers, payload: { username: "guest2", password: "" } })).statusCode).toBe(401);
  expect((await app.inject({ method: "POST", url: "/api/password", headers, cookies: as, payload: { next: "a new long password" } })).statusCode).toBe(200);
  expect((await app.inject({ method: "DELETE", url: "/api/google", headers, cookies: as })).statusCode).toBe(200);
  const id = store.findUser("guest2")!.id;
  store.connectGoogle(id, "sam", "guest@example.com");
  store.setActive(id, false);
  expect((await trip(undefined, sam)).to).toBe("/?google=off");
});
