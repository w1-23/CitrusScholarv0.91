import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.js";
import "./styles.css";
import "./workspace.css";
import "./scrollbars.css";
import { installScrollbarActivity } from "./lib/scrollbar-activity.js";

installScrollbarActivity(document);
if (/Macintosh/.test(navigator.userAgent)) document.documentElement.dataset.platform = "mac";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
