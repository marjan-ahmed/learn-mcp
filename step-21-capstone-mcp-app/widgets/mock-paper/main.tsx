import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/base.css";
import "../shared/components.css";
import { MockPaper } from "./MockPaper";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MockPaper />
  </StrictMode>,
);
