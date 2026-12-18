# Stockroom widget components

The building blocks of every Stockroom MCP Apps page (step 19). Each widget
page in `widgets/<name>/` is built only from these, styled only by the tokens
in `base.css` (which read the host's own colours, fonts and radii first) and
the rules in `components.css`.

## How the model picks a screen

The model never names a component. It picks a **tool**, and each tool shows
one page:

| The user wants | Tool | Page | Built from |
| --- | --- | --- | --- |
| One trend or one ranking ("revenue by month", "best products") | `get_sales_summary` | Sales chart | KPI cards, BarChart, Figures (DataTable) |
| Particular orders ("orders from last week", "what did X order") | `list_orders` | Orders table | DataTable, WeightBar |
| To record an order | `create_order` | Order form | Form pieces, DataTable (receipt) |
| A saved, year-long report, then approval | `generate_sales_report` | Report progress | StepList, StatusLabel, ReportView |
| Several views at once, an overview ("how did we do last quarter", "morning overview") | `show_sales_dashboard` (step 19, prompt 4) | Sales dashboard | Any of: KPI cards, BarChart, DataTable, job and event lists |

Inside the dashboard the model picks **panels** by name (`src/sales/dashboard-schema.ts`,
`PANELS`), and each panel name fixes its component and its query. That is the
"approved parts" level of book lesson 20.10: the model composes, the server
decides what can be composed.

## Components

| Component | What it is for | Don't use it for |
| --- | --- | --- |
| `Panel` | The frame of every view: title, scope line (dates, filters), content, footer. `level={1}` for a page, `level={2}` inside the dashboard. | — |
| `Notice` | Loading, error (in the tool's own words), empty and plain notes, in place of content. | Problems inside a form (use `FormAlert`). |
| `KpiCard`, `KpiRow` | One headline number, optionally compared with the period before (fill gauge plus the change in words). Two to four in a row. | Long lists of numbers (use `DataTable`). |
| `BarChart` | Amounts as bars. `variant="columns"` for time (months, oldest first); `variant="ranked"` for a ranking (best first), optionally with last period's tick. | Counts of different kinds side by side, or anything that isn't one amount per row. |
| `Figures` | The exact numbers behind a chart, folded under "Show the figures" (also what screen readers get). | — |
| `DataTable`, `WeightBar` | Records: orders, products, customers, report lines. Columns declare alignment and which can be dropped on a phone; `WeightBar` sizes a number against the largest shown. | A single number (use `KpiCard`). |
| `ReportView`, `StepList`, `StatusLabel` | A finished report's totals and top-five lists; a job's steps; a short status word beside a title. | Live data that isn't a job or report. |
| `Field`, `FieldGroup`, `Help`, `FormAlert`, `FormActions` | Forms: a labelled control with help, a group of controls, the server's refusal or a problem to fix, the buttons. | Read-only content. |

## Rules every component keeps

- **Text is text.** Record values (names, cities, notes) are rendered by React
  as text and passed through `plain()` (`untrusted.ts`) first. No
  `dangerouslySetInnerHTML`, no links built from record text (book lesson 20.7).
- **No data of its own.** A page gets data only from tool results, and calls
  tools back only through the host (`app.callServerTool`), signed in as the user.
  No component takes or sends a company ID (book lesson 20.4).
- **Host theme first.** Colours, fonts and radii come from the host's CSS
  variables; our fallbacks follow its light or dark theme (`data-theme`).
- **Meaning never by colour alone.** A comparison is a gauge plus words; a
  flagged order is underlined and announced to screen readers.
- **Small.** Each page is one self-contained file under the 600 KB budget in
  `test/widgets.test.ts`, with a deny-all content security policy.
