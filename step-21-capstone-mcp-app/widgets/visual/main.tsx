import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/base.css";
import "../shared/components.css";
import "./visual.css";
import { VisualCard } from "./VisualCard";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <VisualCard />
  </StrictMode>,
);
