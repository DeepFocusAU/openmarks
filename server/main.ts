import { buildApp } from "./app.ts";
import { backup } from "./backup.ts";
import { DB_PATH, DEPTH_DIR, HOST, PORT, SECURE_COOKIES, TRUST_PROXY, WEB_DIR } from "./config.ts";
import { openStore } from "./db.ts";
import { Depth } from "./depth.ts";

const store = openStore(DB_PATH);
const depth = new Depth(DEPTH_DIR);
const app = buildApp({ store, depth, webDir: WEB_DIR, secureCookies: SECURE_COOKIES, trustProxy: TRUST_PROXY });

const nightly = () => backup(store).catch((e) => console.error("Backup failed", e));
void nightly();
setInterval(nightly, 86400_000).unref();

for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => void app.close().then(() => {
    store.db.close();
    process.exit(0);
  }));

await app.listen({ port: PORT, host: HOST });
console.log(`OpenMarks is running on http://${HOST}:${PORT}`);
console.log(depth.info.length ? `Depth data: ${depth.info.map((s) => s.name).join(", ")}` : `No depth data found in ${DEPTH_DIR}`);
if (!store.listUsers().length) console.log("There are no users yet. Create one with: npm run user -- add <username>");
