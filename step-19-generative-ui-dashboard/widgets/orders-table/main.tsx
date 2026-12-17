import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/base.css";
import "../shared/components.css";
import "./orders-table.css";
import { OrdersTable } from "./OrdersTable";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTable />
  </StrictMode>,
);
