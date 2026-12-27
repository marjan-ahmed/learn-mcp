import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/base.css";
import "../shared/components.css";
import { SloCard } from "./SloCard";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SloCard />
  </StrictMode>,
);
