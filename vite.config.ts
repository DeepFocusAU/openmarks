import { defineConfig } from "vitest/config";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync } from "node:zlib";
import react from "@vitejs/plugin-react";

/** Saves a compressed copy beside each script and style sheet, which the server sends instead. */
const compress = {
  name: "compress",
  writeBundle: ({ dir }: { dir?: string }) => {
    const assets = join(dir!, "assets");
    for (const f of readdirSync(assets).filter((f) => /\.(m?js|css)$/.test(f))) writeFileSync(join(assets, `${f}.br`), brotliCompressSync(readFileSync(join(assets, f))));
  },
};

export default defineConfig({
  root: "web",
  plugins: [react(), compress],
  build: { outDir: "../dist", emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  server: { proxy: { "/api": "http://127.0.0.1:8080", "/tiles": "http://127.0.0.1:8080" } },
  test: { root: ".", include: ["test/**/*.test.ts"] },
});
