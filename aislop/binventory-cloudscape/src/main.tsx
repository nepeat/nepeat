import "@cloudscape-design/global-styles/index.css";
import { applyMode, Mode } from "@cloudscape-design/global-styles";
import { useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { screens } from "./screens";

applyMode(Mode.Dark);

function subscribe(callback: () => void) {
  window.addEventListener("hashchange", callback);
  return () => window.removeEventListener("hashchange", callback);
}

function App() {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  const slug = hash.replace(/^#\/?/, "");
  const screen = screens.find((s) => s.slug === slug) ?? screens[0];
  const Screen = screen.component;
  return <Screen key={screen.slug} />;
}

createRoot(document.getElementById("root")!).render(<App />);
