// Formatting shared by the widgets. The locale comes from the host (the
// user's app language); undefined falls back to the browser's.

// "2026-11-12" -> "12 Nov 2026". Parsed as UTC so the day never shifts with
// the viewer's time zone: an order date is a calendar date, not an instant.
export function formatDate(isoDate: string, locale: string | undefined): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return isoDate;
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(y, m - 1, d)),
  );
}

// 4210.5 -> "4,210.50". No currency symbol: list_orders doesn't return one,
// and guessing a currency would be wrong for some companies.
export function formatAmount(value: number, locale: string | undefined): string {
  return new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
}

export function formatCount(value: number, locale: string | undefined): string {
  return new Intl.NumberFormat(locale).format(value);
}

// "2026-11" -> { month: "Nov", year: "2026" }, UTC for the same reason as
// formatDate. The chart prints the year only where it changes, so a row of
// twelve short labels still fits in a narrow chat column.
export function formatMonthParts(month: string, locale: string | undefined): { month: string; year: string } {
  const [y, m] = month.split("-").map(Number);
  if (!y || !m) return { month, year: "" };
  const at = new Date(Date.UTC(y, m - 1, 1));
  return {
    month: new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" }).format(at),
    year: String(y),
  };
}

// "2026-11" -> "Nov 2026", for tooltips and the figures table.
export function formatMonth(month: string, locale: string | undefined): string {
  const { month: m, year } = formatMonthParts(month, locale);
  return year ? `${m} ${year}` : m;
}

// 12650.75 -> "12.7K": short enough to sit above a bar.
export function formatCompact(value: number, locale: string | undefined): string {
  return new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

// A date range in words: "1 Oct 2026 to 31 Dec 2026", "From ...", "All time".
// Every panel's scope line uses this, so the wording is the same everywhere.
export function formatPeriod(period: { from: string | null; to: string | null }, locale: string | undefined): string {
  if (period.from && period.to) return `${formatDate(period.from, locale)} to ${formatDate(period.to, locale)}`;
  if (period.from) return `From ${formatDate(period.from, locale)}`;
  if (period.to) return `Up to ${formatDate(period.to, locale)}`;
  return "All time";
}
