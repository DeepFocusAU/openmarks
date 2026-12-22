import { buildApp } from "./app.ts";
import { backup } from "./backup.ts";
import { ADMIN_EMAIL, DB_PATH, GOOGLE_FILE, PUBLIC_URL, DEPTH_DIR, WORK_DIR, HOST, PORT, SECURE_COOKIES, TRUST_PROXY, WEB_DIR } from "./config.ts";
import { openStore } from "./db.ts";
import { Google, readGoogleConfig } from "./google.ts";
import { Layers } from "./layers.ts";
import { Loader } from "./loader.ts";

const store = openStore(DB_PATH);
const layers = new Layers(DEPTH_DIR);
const loader = new Loader(layers, WORK_DIR);
const google = readGoogleConfig(GOOGLE_FILE, PUBLIC_URL);
const app = buildApp({ google: google && new Google(google), adminEmail: ADMIN_EMAIL, store, layers, loader, webDir: WEB_DIR, secureCookies: SECURE_COOKIES, trustProxy: TRUST_PROXY });

const nightly = () => backup(store).catch((e) => console.error("Backup failed", e));
void nightly();
setInterval(nightly, 86400_000).unref();

for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => void app.close().then(() => {
    store.db.close();
    layers.close();
    process.exit(0);
  }));

await app.listen({ port: PORT, host: HOST });
console.log(`OpenMarks is running on http://${HOST}:${PORT}`);
console.log(layers.info.length ? `Chart layers: ${layers.info.map((s) => s.name).join(", ")}` : `No chart layers found in ${DEPTH_DIR}`);
if (google) console.log(`Google sign-in is on at ${PUBLIC_URL}`);
if (!store.listUsers().length) console.log("There are no users yet. Create one with: npm run user -- add <username>");
