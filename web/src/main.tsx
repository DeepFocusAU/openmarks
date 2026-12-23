import { leaving } from "./back.ts";
import "@fontsource/barlow/latin-400.css";
import "@fontsource/barlow/latin-500.css";
import "@fontsource/barlow/latin-600.css";
import "@fontsource/barlow-semi-condensed/latin-500.css";
import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";
import "./features.css";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { keepOffline } from "./iphone/host.ts";
import { Install, onHomeScreen } from "./iphone/Install.tsx";

if (IPHONE) {
  document.documentElement.dataset.device = "iphone";
  keepOffline();
}
if (!leaving) createRoot(document.getElementById("root")!).render(IPHONE && !onHomeScreen() ? <Install /> : <App />);
