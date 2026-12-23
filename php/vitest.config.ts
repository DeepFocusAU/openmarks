import { join } from "node:path";
import { defineConfig } from "vitest/config";

/** Runs the Node server's tests against the PHP server: npx vitest run --config php/vitest.config.ts */
const here = import.meta.dirname, swapped = ["app", "auth", "db"];
export default defineConfig({
  plugins: [{
    name: "php-server", enforce: "pre",
    resolveId(id: string, from?: string) {
      const name = /^\.\.\/server\/(\w+)\.ts$/.exec(id)?.[1];
      return name && swapped.includes(name) && from?.startsWith(join(here, "../test/")) ? join(here, "test", `${name}.ts`) : null;
    },
  }],
  test: { root: join(here, ".."), include: ["test/{app,google,marks,phone,shares}.test.ts", "php/test/*.test.ts"], testTimeout: 60_000 },
});
