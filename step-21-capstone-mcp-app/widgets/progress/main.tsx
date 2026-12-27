import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/base.css";
import "../shared/components.css";
import { Progress } from "./Progress";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Progress />
  </StrictMode>,
);
