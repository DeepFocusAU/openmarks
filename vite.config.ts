import { defineConfig } from "vitest/config";
import { copyFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync } from "node:zlib";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react";

/** Saves a compressed copy beside each script and style sheet, which the server sends instead. */
const compress = {
  name: "compress",
  writeBundle: ({ dir }: { dir?: string }) => {
    const assets = join(dir!, "assets");
    for (const f of readdirSync(assets).filter((f) => /\.(m?js|css)$/.test(f))) writeFileSync(join(assets, `${f}.br`), brotliCompressSync(readFileSync(join(assets, f))));
  },
};

/** Puts the place names inside the Android app. It would unzip a .gz file by itself, so the name hides that. */
const places = {
  name: "places",
  writeBundle: ({ dir }: { dir?: string }) => copyFileSync("server/places/au.tsv.gz", join(dir!, "places.bin")),
};

/** Lets the browser ask who is signed in, and fetch the map's own worker, before the scripts have arrived. The app has no server to ask. */
const preload: Plugin = {
  name: "preload",
  transformIndexHtml: {
    order: "post",
    handler: (_, { bundle }) => ["/api/me", ...Object.keys(bundle ?? {}).filter((f) => /maplibre-gl-worker.*\.js$/.test(f)).map((f) => `/${f}`)]
      .map((href) => ({ tag: "link", attrs: { rel: "preload", as: "fetch", crossorigin: true, href }, injectTo: "head" })),
  },
};

export default defineConfig(({ mode }) => ({
  root: "web",
  define: { PHONE: JSON.stringify(mode === "phone") },
  plugins: [react(), mode === "phone" ? places : [compress, preload]],
  build: {
    outDir: mode === "phone" ? "../android/web" : "../dist", emptyOutDir: true, chunkSizeWarningLimit: 2000,
    // The website leaves out everything only the Android app uses.
    rolldownOptions: { treeshake: { moduleSideEffects: (id: string) => mode === "phone" || !id.includes("/src/phone/") } },
  },
  server: { proxy: { "/api": "http://127.0.0.1:8080", "/tiles": "http://127.0.0.1:8080" } },
  test: { root: ".", include: ["test/**/*.test.ts"] },
}));
