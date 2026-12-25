// The numbers a report is made of, and how pages are added together. Pure
// functions: the same pages always give the same report, however often
// save-report runs.
//
// Money is kept in whole cents, so adding many pages never drifts the way
// adding decimal fractions would.

// [orders, units, revenue in cents]
export type Sums = [number, number, number];

// A plain object, because a step's result is saved as data between steps.
export type Totals = {
  all: Sums;
  months: Record<string, Sums>;
  products: Record<string, Sums>;
  customers: Record<string, Sums>;
};

export function emptyTotals(): Totals {
  return { all: [0, 0, 0], months: {}, products: {}, customers: {} };
}

const add = (a: Sums | undefined, b: Sums): Sums => (a ? [a[0] + b[0], a[1] + b[1], a[2] + b[2]] : [...b]);

// Pages split the ORDERS between them, so each order is counted in exactly one
// page and order counts can simply be added.
export function mergeTotals(pages: Totals[]): Totals {
  const out = emptyTotals();
  for (const page of pages) {
    out.all = add(out.all, page.all);
    for (const group of ["months", "products", "customers"] as const) {
      for (const [key, sums] of Object.entries(page[group])) out[group][key] = add(out[group][key], sums);
    }
  }
  return out;
}
