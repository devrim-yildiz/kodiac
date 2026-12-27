import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./style.css";
// Area styles follow the shared ones so they win at equal specificity.
import "./home.css";
import "./library.css";
import "./settings.css";
import "./player.css";
import "./upgrade.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
