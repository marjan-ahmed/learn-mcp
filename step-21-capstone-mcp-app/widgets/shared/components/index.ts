// The Stockroom widget component library (step 19). Every widget page builds
// its screen from these, styled only by the tokens in ../base.css and the
// rules in ../components.css. CATALOG.md (next to this file) says what each
// one is for and which tool shows it.
export { Panel, type PanelProps } from "./Panel";
export { Notice, type NoticeProps } from "./Notice";
export { KpiCard, KpiRow, type KpiCardProps, type KpiFormat } from "./KpiCard";
export { DataTable, WeightBar, type Column, type DataTableProps } from "./DataTable";
export { BarChart, Figures, type ChartRow, type BarChartProps } from "./BarChart";
export { ReportView, StepList, StatusLabel, type ReportSummary } from "./ReportView";
export { Field, FieldGroup, Help, FormAlert, FormActions } from "./Form";
