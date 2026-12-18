import type { ReactNode } from "react";

// A table of records: orders, products, customers, report lines.
//
// Columns are described once (header, alignment, how to draw a cell), so every
// table in every widget lines up numbers the same way, scrolls sideways in a
// narrow chat column instead of squashing, and drops its least-needed columns
// on a phone. Cells are React nodes: record text is rendered as text, never as
// HTML (pass it through plain() first; see ../untrusted.ts).
export type Column<Row> = {
  key: string;
  header: string;
  // Numbers align to the end so their digits line up.
  align?: "start" | "end";
  // Hidden on narrow screens (phones, side panels).
  optional?: boolean;
  // The row's heading cell (one per table, usually the name).
  rowHeader?: boolean;
  cell: (row: Row) => ReactNode;
};

export type DataTableProps<Row> = {
  columns: Column<Row>[];
  rows: Row[];
  rowKey: (row: Row, index: number) => string | number;
  // For screen readers: what the table is.
  caption: string;
  // Optional footer row, for example an order total.
  foot?: { label: string; value: ReactNode };
};

export function DataTable<Row>({ columns, rows, rowKey, caption, foot }: DataTableProps<Row>) {
  const cls = (c: Column<Row>) => [c.align === "end" ? "sr-num" : "", c.optional ? "sr-optional" : ""].filter(Boolean).join(" ") || undefined;
  return (
    <div className="sr-table-scroll">
      <table className="sr-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={cls(c)}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={rowKey(row, index)}>
              {columns.map((c) =>
                c.rowHeader ? (
                  <th key={c.key} scope="row" className={cls(c)}>
                    {c.cell(row)}
                  </th>
                ) : (
                  <td key={c.key} className={cls(c)}>
                    {c.cell(row)}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
        {foot && (
          <tfoot>
            <tr>
              <th scope="row" colSpan={columns.length - 1}>
                {foot.label}
              </th>
              <td className="sr-num">{foot.value}</td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

// A thin bar under a number, its length a share of the largest on screen, so
// the big values stand out as the eye runs down the column.
export function WeightBar({ share }: { share: number }) {
  return (
    <span className="sr-weight" aria-hidden="true">
      <span style={{ inlineSize: `${Math.max(0, Math.min(100, share))}%` }} />
    </span>
  );
}
