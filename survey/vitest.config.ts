import { defineConfig } from "vitest/config";

/** npx vitest run --config survey/vitest.config.ts */
export default defineConfig({ test: { root: import.meta.dirname, include: ["test/*.test.ts"], testTimeout: 60_000, hookTimeout: 60_000 } });
