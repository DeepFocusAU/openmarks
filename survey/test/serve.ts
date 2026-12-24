import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

const here = import.meta.dirname;
export async function freePort() {
  return new Promise<number>((ok) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => ok(port));
    });
  });
}
/** Runs a PHP website until stop is called. */
export async function serve(router: string, env: Record<string, string>, port = 0) {
  port ||= await freePort();
  const ini = { post_max_size: "256M", memory_limit: "256M", variables_order: "EGPCS", error_log: join(here, "../../php-errors.log"), log_errors: "1" };
  const php = spawn("php", [...Object.entries(ini).flatMap(([k, v]) => ["-d", `${k}=${v}`]), "-S", `127.0.0.1:${port}`, router], { stdio: "ignore", env: { ...process.env, PHP_CLI_SERVER_WORKERS: "4", ...env }, detached: true });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try {
      await fetch(`${url}/api/health`);
      break;
    } catch (e) {
      if (i > 100) throw e;
      await new Promise((ok) => setTimeout(ok, 50));
    }
  }
  return { url, stop: () => void process.kill(-php.pid!) };
}
export function survey(data: string, port?: number) {
  return serve(join(here, "router.php"), { OPENSURVEY_DATA: data }, port);
}
export function login(data: string, name: string, password: string) {
  const r = spawnSync("php", [join(here, "../server/cli.php"), "login", name], { env: { ...process.env, OPENSURVEY_DATA: data, OPENSURVEY_PASSWORD: password } });
  if (!/ready|changed/.test(String(r.stdout))) throw new Error(String(r.stdout) + String(r.stderr));
}
/** Signs in as a phone does, and returns a way to ask for things. Fails unless the reply has the expected status. */
export async function person(url: string, username: string, password: string) {
  const r = await fetch(`${url}/api/device-login`, { method: "POST", headers: { "x-openmarks": "1" }, body: JSON.stringify({ username, password, device: "test" }) });
  const { token } = (await r.json()) as { token: string };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return async (route: string, body?: unknown, status = 200): Promise<any> => {
    const [method, path] = route.split(" ") as [string, string], raw = body instanceof Uint8Array;
    const r = await fetch(url + path, { method, headers: { "x-openmarks": "1", "x-openmarks-device": token, ...(raw && { "content-type": "application/octet-stream" }) }, ...(body !== undefined && { body: raw ? Buffer.from(body) : JSON.stringify(body) }) });
    const bytes = Buffer.from(await r.arrayBuffer());
    if (r.status !== status) throw new Error(`${route}: ${r.status} ${bytes.toString().slice(0, 300)}`);
    return r.headers.get("content-type")?.startsWith("application/json") ? JSON.parse(bytes.toString()) : bytes;
  };
}
