import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/base.css";
import "../shared/components.css";
import { Practice } from "./Practice";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Practice />
  </StrictMode>,
);
