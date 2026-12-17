import { describe, expect, it } from "vitest";
import { redact, redactedMessage } from "../../src/redact";
import { emptyTotals, mergeTotals, type Totals } from "../../src/reports/totals";
import { companyObjectName, tenantKey, tenantObjectName } from "../../src/tenant/names";
import type { TenantContext } from "../../src/tenant/context";

// Step 17 unit tests: the core logic that every request leans on, tested on its
// own in the Workers runtime with no database, network or MCP in the way. They
// run in milliseconds and point at the exact rule that broke, which an
// integration test (a whole tool call over MCP) can't do.

// A tenant as the tenant module builds it from a verified token. Only the
// fields these helpers read matter; the cast keeps the test from depending on
// the rest of the context's shape.
const tenant = (orgId: string, userId = "user_1") => ({ orgId, userId, role: "member", requestId: "req_1" }) as unknown as TenantContext;

describe("tenant names (src/tenant/names.ts)", () => {
  it("starts every key with the company, so two companies never share one", () => {
    expect(tenantKey(tenant("org_a"), "settings")).toBe("org:org_a:settings");
    expect(tenantKey(tenant("org_a"), "settings")).not.toBe(tenantKey(tenant("org_b"), "settings"));
  });

  it("names a user's Durable Object from the company AND the user", () => {
    // The same user ID in two companies must reach two different objects.
    expect(tenantObjectName(tenant("org_a", "u1"))).toBe("org:org_a:user:u1");
    expect(tenantObjectName(tenant("org_a", "u1"))).not.toBe(tenantObjectName(tenant("org_b", "u1")));
    // Two users of one company must too.
    expect(tenantObjectName(tenant("org_a", "u1"))).not.toBe(tenantObjectName(tenant("org_a", "u2")));
  });

  it("names a company-wide object from the company only", () => {
    expect(companyObjectName(tenant("org_a", "u1"), "events")).toBe(companyObjectName(tenant("org_a", "u2"), "events"));
  });

  it("refuses a missing company or user instead of building a shared name", () => {
    expect(() => tenantKey(tenant(""), "settings")).toThrow(/company/);
    expect(() => tenantKey(tenant("   "), "settings")).toThrow(/company/);
    expect(() => tenantObjectName(tenant("org_a", ""))).toThrow(/user/);
  });

  it("refuses parts that would make two different keys look the same", () => {
    // tenantKey(ctx, "a:b") would equal tenantKey(ctx, "a", "b").
    expect(() => tenantKey(tenant("org_a"), "a:b")).toThrow(/":"/);
    expect(() => tenantKey(tenant("org_a"), "")).toThrow(/non-empty/);
  });
});

describe("report totals (src/reports/totals.ts)", () => {
  const page = (all: [number, number, number], month: string, product: string, customer: string): Totals => ({
    all,
    months: { [month]: all },
    products: { [product]: all },
    customers: { [customer]: all },
  });

  it("adds pages together, group by group", () => {
    const merged = mergeTotals([page([1, 3, 12600], "2026-01", "Widget", "Acme"), page([2, 5, 1000], "2026-01", "Gadget", "Acme")]);
    expect(merged.all).toEqual([3, 8, 13600]);
    expect(merged.months["2026-01"]).toEqual([3, 8, 13600]);
    expect(merged.products).toEqual({ Widget: [1, 3, 12600], Gadget: [2, 5, 1000] });
    expect(merged.customers.Acme).toEqual([3, 8, 13600]);
  });

  it("gives the same report whatever order the pages come in (a Workflow step may be retried)", () => {
    const p1 = page([1, 1, 100], "2026-01", "A", "X");
    const p2 = page([4, 2, 250], "2026-02", "B", "Y");
    expect(mergeTotals([p1, p2])).toEqual(mergeTotals([p2, p1]));
  });

  it("returns empty totals for no pages, and never changes the pages it was given", () => {
    expect(mergeTotals([])).toEqual(emptyTotals());
    const p = page([1, 1, 100], "2026-01", "A", "X");
    const before = structuredClone(p);
    mergeTotals([p, p]);
    expect(p).toEqual(before);
  });

  it("keeps money in whole cents, so many pages never drift", () => {
    // 0.1 + 0.2 != 0.3 in floating point; 10 + 20 cents is exactly 30.
    const pages = Array.from({ length: 1000 }, () => page([1, 1, 10], "2026-01", "A", "X"));
    expect(mergeTotals(pages).all[2]).toBe(10_000);
  });
});

describe("redact (src/redact.ts): what may reach a log line", () => {
  it("hides connection strings, tokens and keys", () => {
    expect(redact("connect failed: postgresql://stockroom_app:s3cret@ep-x.neon.tech/stockroom")).not.toContain("s3cret");
    expect(redact("Authorization: Bearer abcdefghijklmnop")).toContain("<token>");
    expect(redact("token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEifQ.c2lnbmF0dXJlLWhlcmU")).toContain("<jwt>");
    expect(redact("key npg_AbCdEf123456 leaked")).toContain("<npg-secret>");
    expect(redact("password=hunter2&x=1")).toBe("password=<redacted>&x=1");
  });

  it("hides personal data (emails), but keeps codes and IDs readable", () => {
    expect(redact("invite for maria@example.com failed")).toBe("invite for <email> failed");
    expect(redact("tool=list_orders status=error code=sales_db_unavailable")).toBe("tool=list_orders status=error code=sales_db_unavailable");
  });

  it("caps the length, so one huge error can't flood the logs", () => {
    expect(redact("x ".repeat(1000)).length).toBeLessThanOrEqual(301);
  });

  it("reads the message from anything thrown, redacted", () => {
    expect(redactedMessage(new Error("bad password=abc"))).toBe("bad password=<redacted>");
    expect(redactedMessage({ message: "token=xyz" })).toBe("token=<redacted>");
    expect(redactedMessage("plain")).toBe("plain");
    expect(redactedMessage(42)).toBe("unknown error");
  });
});
