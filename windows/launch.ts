/** Starts OpenMarks on a Windows computer: finishes setting up on the first run, then opens the browser. */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { dirname, join, resolve } from "node:path";

const home = resolve(import.meta.dirname, "..", "..");
const lan = process.argv.includes("lan");
process.env.DATA_DIR = join(home, "data");
process.env.INSECURE_COOKIES = "1";
process.env.HOST = lan ? "0.0.0.0" : "127.0.0.1";
process.env.PORT ??= "8080";
const url = `http://localhost:${process.env.PORT}`;
const openBrowser = () => spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).on("error", () => {}).unref();

/** Large files arrive in pieces. Each is joined, checked against its fingerprint, and only then put in place. */
function joinPieces() {
  const dir = join(home, "pieces"), list = join(dir, "pieces.json");
  if (!existsSync(list)) return;
  const files = JSON.parse(readFileSync(list, "utf8")) as { to: string; pieces: string[]; sha256: string }[];
  for (const f of files) {
    const to = join(home, f.to);
    if (existsSync(to)) continue;
    console.log(`Preparing ${f.to}...`);
    mkdirSync(dirname(to), { recursive: true });
    const hash = createHash("sha256"), out = openSync(`${to}.partial`, "w");
    try {
      for (const p of f.pieces) {
        if (!existsSync(join(dir, p))) throw new Error(`The file pieces\\${p} is missing, so ${f.to} can't be put together.`);
        const bytes = readFileSync(join(dir, p));
        hash.update(bytes);
        writeSync(out, bytes);
      }
    } finally {
      closeSync(out);
    }
    if (hash.digest("hex") !== f.sha256) throw new Error(`${f.to} was damaged while it was being copied. Ask for a fresh copy.`);
    renameSync(`${to}.partial`, to);
  }
  // Everything is in place, so the pieces are no longer needed.
  for (const f of readdirSync(dir)) if (f === "pieces.json" || files.some((x) => x.pieces.includes(f))) rmSync(join(dir, f));
}

async function chooseLogin() {
  const { DB_PATH } = await import("../server/config.ts");
  const { openStore } = await import("../server/db.ts");
  const { hashPassword, passwordProblem } = await import("../server/auth.ts");
  const { ask, askPassword } = await import("../server/prompt.ts");
  const store = openStore(DB_PATH);
  const [user] = store.listUsers();
  // A library prepared for someone arrives with their name on it and no password.
  if (user && store.findUser(user.username)!.passwordHash) return store.db.close();
  console.log("\nChoose a login for OpenMarks.\n");
  let username = user?.username ?? "";
  while (!username) username = (await ask("Username: ")).trim();
  if (user) console.log(`Username: ${username}`);
  for (;;) {
    const password = await askPassword("Choose a password, at least 10 characters (nothing shows as you type): ");
    const problem = passwordProblem(password);
    if (problem) console.log(problem);
    else if ((await askPassword("Type it again: ")) !== password) console.log("Those didn't match.");
    else {
      const hash = await hashPassword(password);
      if (user) store.setPassword(store.findUser(username)!.id, hash);
      else store.createUser(username, hash);
      break;
    }
  }
  store.db.close();
}

try {
  if (await fetch(`${url}/api/me`, { signal: AbortSignal.timeout(1500) }).then((r) => r.status === 401 || r.ok, () => false)) {
    console.log("OpenMarks is already running, so I've opened it in your browser.");
    openBrowser();
  } else {
    joinPieces();
    await chooseLogin();
    await import("../server/main.ts");
    console.log(`\nOpen ${url} in your browser. Keep this window open while you use OpenMarks, and close it to stop.`);
    if (lan) {
      const found = Object.values(networkInterfaces()).flat().filter((a) => a && a.family === "IPv4" && !a.internal).map((a) => `http://${a!.address}:${process.env.PORT}`);
      console.log(`On a phone or tablet using the same Wi-Fi, open ${found.join(" or ")}`);
    }
    openBrowser();
  }
} catch (e) {
  const code = (e as NodeJS.ErrnoException).code;
  console.error(`\n${code === "EADDRINUSE" ? `Another program is using port ${process.env.PORT}. Close it and try again.` : (e as Error).message}`);
  process.exitCode = 1;
}
