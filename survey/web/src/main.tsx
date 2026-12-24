import "./brand.ts";
import { leaving } from "../../../web/src/back.ts";
import "@fontsource/barlow/latin-400.css";
import "@fontsource/barlow/latin-500.css";
import "@fontsource/barlow/latin-600.css";
import "@fontsource/barlow-semi-condensed/latin-500.css";
import "maplibre-gl/dist/maplibre-gl.css";
import "../../../web/src/style.css";
import "../../../web/src/features.css";
import "./survey.css";
import { createRoot } from "react-dom/client";
import "./phone/api.ts";
import { App } from "./App.tsx";

if (!leaving) createRoot(document.getElementById("root")!).render(<App />);
