import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/base.css";
import "../shared/components.css";
import { LivePaper } from "./LivePaper";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LivePaper />
  </StrictMode>,
);
