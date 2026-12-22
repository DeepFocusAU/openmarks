import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BACKUP_DIR, DB_PATH } from "./config.ts";
import { openStore, type Store } from "./db.ts";

const KEEP = 14;

/** Copies the live database safely, and keeps the most recent 14 copies. */
export async function backup(store: Store, dir = BACKUP_DIR): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `openmarks-${new Date().toISOString().slice(0, 19).replace(/:/g, "")}.db`);
  await store.db.backup(file);
  for (const old of readdirSync(dir).filter((f) => /^openmarks-.*\.db$/.test(f)).sort().slice(0, -KEEP)) rmSync(join(dir, old));
  return file;
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) console.log(`Saved ${await backup(openStore(DB_PATH))}`);
