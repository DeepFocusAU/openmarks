import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { compress, places, preload } from "../vite.config.ts";

/** Builds OpenSurvey's website, or with `--mode phone` what goes inside its Android app. */
export default defineConfig(({ mode }) => ({
  root: "survey/web",
  define: { PHONE: JSON.stringify(mode === "phone"), IPHONE: "false" },
  plugins: [react(), ...(mode === "phone" ? [places] : [compress, preload])],
  worker: { format: "es" },
  build: {
    outDir: mode === "phone" ? "../../android/survey/web" : "../dist", emptyOutDir: true, chunkSizeWarningLimit: 2500,
    rolldownOptions: { treeshake: { moduleSideEffects: (id: string) => !id.includes("/src/iphone/") && (mode === "phone" || !id.includes("/web/src/phone/")) } },
  },
}));
