import { spawn } from "node:child_process";
import { existsSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll } from "vitest";
import type { Google } from "../../server/google.ts";
import type { Layers } from "../../server/layers.ts";
import { folderOf, type Store } from "./db.ts";

/** Stands in for server/app.ts, so that the Node server's own tests can be run against the PHP one. */

const port = await new Promise<number>((ok) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address() as AddressInfo;
    s.close(() => ok(port));
  });
});
const ini = { post_max_size: "256M", memory_limit: "512M", variables_order: "EGPCS", error_log: join(import.meta.dirname, "../../php-errors.log"), log_errors: "1" };
const php = spawn("php", [...Object.entries(ini).flatMap(([k, v]) => ["-d", `${k}=${v}`]), "-S", `127.0.0.1:${port}`, join(import.meta.dirname, "router.php")],
  { stdio: "ignore", env: { ...process.env, PHP_CLI_SERVER_WORKERS: "4" }, detached: true });
afterAll(() => void process.kill(-php.pid!));

/** Answers as Google would, by asking the test's own stand-in. */
let google: Google | null = null;
const fake = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d)).on("end", async () => {
    const r = await (google as unknown as { fetch: typeof fetch }).fetch("", { body: new URLSearchParams(body) });
    res.writeHead(r.status).end(await r.text());
  });
}).listen(0, "127.0.0.1");
await new Promise((ok) => fake.once("listening", ok));
afterAll(() => void fake.close());

interface Ask { method?: string; url: string; headers?: Record<string, string | undefined>; cookies?: Record<string, string>; payload?: object | Buffer }

export function buildApp(o: { store: Store; layers: Layers; secureCookies: boolean; google?: Google | null; adminEmail?: string }) {
  const data = folderOf(o.store);
  if (!existsSync(join(data, "depth"))) symlinkSync(o.layers.dir, join(data, "depth"));
  writeFileSync(join(data, "settings.json"), JSON.stringify({ publicUrl: "http://localhost:8080", adminEmail: o.adminEmail, insecureCookies: !o.secureCookies }));
  if (o.google) writeFileSync(join(data, "google.json"), JSON.stringify({ web: { client_id: o.google.config.clientId, client_secret: o.google.config.clientSecret } }));

  const send = ({ method = "GET", url, headers = {}, cookies = {}, payload }: Ask) => new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; raw: Buffer }>((ok, fail) => {
    google = o.google ?? null;
    const body = payload === undefined ? undefined : Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
    const h: Record<string, string> = { "x-test-data": data, "x-test-google": `http://127.0.0.1:${(fake.address() as AddressInfo).port}/`, connection: "close" };
    const ahead = Math.round(Date.now() - performance.timeOrigin - performance.now());
    if (ahead > 60_000) h["x-test-ahead"] = String(ahead);
    if (body) Object.assign(h, { "content-length": String(body.length), ...(!Buffer.isBuffer(payload) && { "content-type": "application/json" }) });
    for (const [k, v] of Object.entries(headers)) if (v !== undefined) h[k] = v;
    const jar = Object.entries(cookies).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("; ");
    if (jar) h.cookie = jar;
    const r = request({ host: "127.0.0.1", port, method, path: url, headers: h }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (d: Buffer) => parts.push(d)).on("end", () => ok({ status: res.statusCode!, headers: res.headers, raw: Buffer.concat(parts) })).on("error", fail);
    });
    r.on("error", fail).end(body);
  });
  return {
    async inject(ask: Ask | string) {
      const a = typeof ask === "string" ? { url: ask } : ask;
      for (let tries = 0; ; tries++) {
        try {
          const r = await send(a);
          return {
            statusCode: r.status, headers: r.headers as Record<string, string>, rawPayload: r.raw, body: r.raw.toString(), json: () => JSON.parse(r.raw.toString()),
            cookies: ((r.headers["set-cookie"] as string[] | undefined) ?? []).map((line) => {
              const [pair, ...rest] = line.split("; "), at = pair!.indexOf("="), flags = new Map(rest.map((f) => f.split("=") as [string, string?]).map(([k, v]) => [k.toLowerCase(), v]));
              // PHP clears a cookie by sending the word "deleted", already expired.
              return { name: pair!.slice(0, at), value: flags.get("max-age") === "0" ? "" : decodeURIComponent(pair!.slice(at + 1)), path: flags.get("path"), sameSite: flags.get("samesite"), ...(flags.has("httponly") && { httpOnly: true }), ...(flags.has("secure") && { secure: true }) };
            }),
          };
        } catch (e) {
          // Only the wait for PHP to start.
          if ((e as { code?: string }).code !== "ECONNREFUSED" || tries > 50) throw e;
          await new Promise((ok) => setTimeout(ok, 50));
        }
      }
    },
  };
}
