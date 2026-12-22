import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openStore as open, type Store } from "../../server/db.ts";
export * from "../../server/db.ts";

/** A library in a file, which the PHP server can open at the same time as the test does. */
export const openStore = (path: string): Store => open(path === ":memory:" ? join(mkdtempSync(join(tmpdir(), "php-")), "openmarks.db") : path);
export const folderOf = (store: Store) => dirname(store.db.name);
