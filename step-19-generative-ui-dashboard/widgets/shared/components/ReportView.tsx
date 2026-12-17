import { formatAmount, formatCount } from "../format";
import { plain } from "../untrusted";

// A finished report, or a job's progress. Used by the yearly sales report
// (task status) and by the dashboard's running-jobs panel.

// The steps of a job, with the one under way marked. A real sequence, so it
// is an ordered list with aria-current on the step in progress.
export function StepList({ steps, current }: { steps: readonly string[]; current: number }) {
  return (
    <ol className="sr-steps" aria-label="Progress">
      {steps.map((name, i) => (
        <li key={name} className={i < current ? "sr-step--done" : i === current ? "sr-step--now" : undefined} aria-current={i === current ? "step" : undefined}>
          {name}
        </li>
      ))}
    </ol>
  );
}

// A short status word beside a title: working, done or stopped.
export function StatusLabel({ tone, children }: { tone: "work" | "ok" | "bad"; children: string }) {
  return <span className={`sr-status sr-status--${tone}`}>{children}</span>;
}

export type ReportSummary = {
  totals: { orders: number; units: number; revenue: number };
  best_month: { month: string; orders: number; revenue: number } | null;
  top_products: { product: string; units: number; revenue: number }[];
  top_customers: { customer: string; orders: number; revenue: number }[];
};

// The figures of a finished report: totals in one quiet line, then the two
// top-five lists side by side (stacked on a narrow column).
export function ReportView({ summary, locale }: { summary: ReportSummary; locale: string | undefined }) {
  const s = summary;
  return (
    <>
      <dl className="sr-totals">
        <div>
          <dt>Orders</dt>
          <dd>{formatCount(s.totals.orders, locale)}</dd>
        </div>
        <div>
          <dt>Units</dt>
          <dd>{formatCount(s.totals.units, locale)}</dd>
        </div>
        <div>
          <dt>Revenue</dt>
          <dd>{formatAmount(s.totals.revenue, locale)}</dd>
        </div>
        {s.best_month && (
          <div>
            <dt>Best month</dt>
            <dd>{s.best_month.month}</dd>
          </div>
        )}
      </dl>
      <div className="sr-report-lists">
        <RankList title="Top products" items={s.top_products.map((p) => ({ name: p.product, value: p.revenue }))} locale={locale} />
        <RankList title="Top customers" items={s.top_customers.map((c) => ({ name: c.customer, value: c.revenue }))} locale={locale} />
      </div>
    </>
  );
}

function RankList({ title, items, locale }: { title: string; items: { name: string; value: number }[]; locale: string | undefined }) {
  return (
    <div>
      <h3 className="sr-report-list-title">{title}</h3>
      <ol className="sr-report-list">
        {items.map((it, i) => (
          <li key={`${i}-${it.name}`}>
            <span>{plain(it.name)}</span>
            <span>{formatAmount(it.value, locale)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
