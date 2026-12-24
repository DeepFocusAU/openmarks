import { defineConfig } from "vitest/config";
import { copyFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync } from "node:zlib";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { build, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/** Saves a compressed copy beside each script and style sheet, which the server sends instead. */
export const compress = {
  name: "compress",
  writeBundle: ({ dir }: { dir?: string }) => {
    const assets = join(dir!, "assets");
    for (const f of readdirSync(assets).filter((f) => /\.(m?js|css)$/.test(f))) writeFileSync(join(assets, `${f}.br`), brotliCompressSync(readFileSync(join(assets, f))));
  },
};

/** Puts the place names inside the phone apps. It would unzip a .gz file by itself, so the name hides that. */
export const places = {
  name: "places",
  writeBundle: ({ dir }: { dir?: string }) => copyFileSync("server/places/au.tsv.gz", join(dir!, "places.bin")),
};

/** Lets the browser ask who is signed in, and fetch the map's own worker, before the scripts have arrived. The app has no server to ask. */
export const preload: Plugin = {
  name: "preload",
  transformIndexHtml: {
    order: "post",
    handler: (_, { bundle }) => ["/api/me", ...Object.keys(bundle ?? {}).filter((f) => /maplibre-gl-worker.*\.js$/.test(f)).map((f) => `/${f}`)]
      .map((href) => ({ tag: "link", attrs: { rel: "preload", as: "fetch", crossorigin: true, href }, injectTo: "head" })),
  },
};

/** What makes the iPhone build an app: its name and icons, and the worker that opens it without a connection. */
const homeScreen: Plugin = {
  name: "home-screen",
  transformIndexHtml: () => [
    { tag: "link", attrs: { rel: "manifest", href: "/app/manifest.webmanifest" }, injectTo: "head" },
    { tag: "link", attrs: { rel: "apple-touch-icon", href: "/app/icon-180.png" }, injectTo: "head" },
    { tag: "meta", attrs: { name: "apple-mobile-web-app-title", content: "OpenMarks" }, injectTo: "head" },
  ],
  async writeBundle({ dir }) {
    const out = dir!, icon = readFileSync("web/public/icon.svg", "utf8").replace('rx="14" ', "");
    // iOS rounds the corners itself, and shows anything see-through as black.
    for (const size of [180, 192, 512]) await sharp(Buffer.from(icon), { density: 600 }).resize(size).flatten().png().toFile(join(out, `icon-${size}.png`));
    writeFileSync(join(out, "manifest.webmanifest"), JSON.stringify({
      name: "OpenMarks", short_name: "OpenMarks", id: "/app/", start_url: "/app/",
      // The whole website, so that coming back from Google stays in the app.
      scope: "/", display: "standalone", background_color: "#0e2a3f", theme_color: "#0e2a3f",
      icons: [192, 512].map((n) => ({ src: `/app/icon-${n}.png`, sizes: `${n}x${n}`, type: "image/png" })),
    }));
    const files = (readdirSync(out, { recursive: true }) as string[]).map((f) => f.replaceAll("\\", "/")).filter((f) => /\.\w+$/.test(f) && !/\.br$|^(index\.html|sw\.js)$/.test(f)).sort();
    const version = createHash("sha256");
    for (const f of ["index.html", ...files]) version.update(f).update(readFileSync(join(out, f)));
    await build({
      configFile: false, logLevel: "warn", publicDir: false,
      define: { SHELL: JSON.stringify(["/app/", "/icon.svg", ...files.map((f) => `/app/${f}`)]), VERSION: JSON.stringify(version.digest("hex").slice(0, 7)) },
      build: { outDir: out, emptyOutDir: false, copyPublicDir: false, lib: { entry: "web/src/iphone/sw.ts", formats: ["iife"], name: "sw", fileName: () => "sw.js" } },
    });
  },
};

export default defineConfig(({ mode }) => ({
  root: "web",
  base: mode === "iphone" ? "/app/" : "/",
  define: { PHONE: JSON.stringify(mode === "phone" || mode === "iphone"), IPHONE: JSON.stringify(mode === "iphone") },
  plugins: [react(), ...(mode === "phone" ? [places] : mode === "iphone" ? [places, compress, homeScreen] : [compress, preload])],
  worker: { format: "es" },
  build: {
    // The iPhone app is a folder of the website, so build the website first.
    outDir: mode === "phone" ? "../android/web" : mode === "iphone" ? "../dist/app" : "../dist", emptyOutDir: true, chunkSizeWarningLimit: 2000,
    // The website leaves out everything only the phone apps use.
    rolldownOptions: { treeshake: { moduleSideEffects: (id: string) => id.includes("/src/iphone/") ? mode === "iphone" : mode !== "production" || !id.includes("/src/phone/") } },
  },
  server: { proxy: { "/api": "http://127.0.0.1:8080", "/tiles": "http://127.0.0.1:8080" } },
  test: { root: ".", include: ["test/**/*.test.ts"] },
}));
