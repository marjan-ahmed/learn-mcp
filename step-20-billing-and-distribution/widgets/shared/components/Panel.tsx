import { useId, type ReactNode } from "react";

// The frame every Stockroom view sits in: a title, an optional line saying
// what the numbers cover (dates, filters), the content, and an optional
// footer. A widget page is one Panel; the dashboard stacks several, each with
// a smaller heading, so headings stay in order for screen readers.
export type PanelProps = {
  title: string;
  // What the content covers, for example "1 Oct 2026 to 31 Dec 2026".
  scope?: string | null;
  // 1 for a whole widget page, 2 for a panel inside the dashboard.
  level?: 1 | 2;
  // Extra content beside the title, for example a status label.
  aside?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
};

export function Panel({ title, scope, level = 1, aside, footer, children }: PanelProps) {
  const id = useId();
  const Heading = level === 1 ? "h1" : "h2";
  return (
    <section className={`sr-panel sr-panel--${level === 1 ? "page" : "part"}`} aria-labelledby={id}>
      <header className="sr-panel-head">
        <Heading id={id} className="sr-panel-title">
          {title}
          {aside}
        </Heading>
        {scope && <p className="sr-panel-scope">{scope}</p>}
      </header>
      {children}
      {footer && <footer className="sr-panel-foot">{footer}</footer>}
    </section>
  );
}
