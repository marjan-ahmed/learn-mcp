import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tenantKey, type TenantContext } from "../../src/tenant";
import { callTool, rpc, useToken } from "../mcp";
import {
  A_ID,
  ALPHA,
  BRAVO,
  type Companies,
  type Company,
  createCompanies,
  deleteCompaniesOf,
  expectNoLeak,
  type Marker,
} from "./fixtures";

// Cross-tenant attacks on every other way into the server (step 7, prompt 7):
// every tool with arguments that name the other company, guessed resource URIs
// and prompt names, and the other company's KV keys.

let companies: Companies | undefined;

beforeAll(async () => {
  companies = await createCompanies();
}, 120_000);

afterAll(async () => {
  if (companies) {
    for (const company of [companies.a, companies.b]) await env.SETTINGS.delete(`org:${company.orgId}:settings`);
  }
  await deleteCompaniesOf(companies);
}, 120_000);

function both(): Companies {
  if (!companies) throw new Error("The companies were not created.");
  return companies;
}

// The 25 tools this step serves (16 from step 10, the 4 draft tools of step
// 11, and bulk_import_orders and get_import_status of step 12). If a tool is added, the "every tool" test
// below fails until it is listed here with valid arguments, so no new tool
// escapes the cross-tenant check.
const EXPECTED_TOOLS = [
  "add_policy_document",
  "add_to_draft",
  "answer_business_question",
  "approve_report",
  "bulk_import_orders",
  "clear_draft",
  "compare_designs",
  "create_order",
  "describe_schema",
  // Step 19: the customer lookup (no widget).
  "find_customers",
  "find_products",
  "generate_sales_report",
  "get_company_settings",
  "get_import_status",
  "get_report_status",
  "get_sales_summary",
  "invite_member",
  "list_company_members",
  "list_my_companies",
  "list_orders",
  // Step 15: the events fallback (reads the outbox under RLS).
  "list_recent_events",
  "remove_member",
  "search_sales_policy",
  // Step 19: the dashboard, every panel from one transaction.
  "show_sales_dashboard",
  "start_sales_report",
  "submit_draft",
  "update_company_playbook",
  "update_company_settings",
  // Step 20: a payment link for the caller's own company.
  "upgrade_plan",
  // Step 20: the caller's own company's plan and usage.
  "get_my_plan",
  "view_draft",
];

// Valid arguments for each tool, acting as the caller in its OWN company.
// The attack adds fields naming the other company on top of these.
function validArgs(tool: string): Record<string, unknown> {
  switch (tool) {
    case "answer_business_question":
      return { question: "top_customers" };
    case "compare_designs":
      return { question: "revenue_total" };
    case "create_order":
      return { customer_id: A_ID, items: [{ product_id: A_ID, quantity: 1 }] };
    case "add_policy_document":
      // A real document, so the attack exercises the write path rather than
      // dying at validation. It only ever lands in the CALLER's company.
      return { filename: "returns.md", content: "# Returns\n\n1. Goods may be returned within 30 days of purchase.\n" };
    case "find_products":
      return { search: "a widget for counting stock" };
    case "find_customers":
      return { search: "traders" };
    case "show_sales_dashboard":
      return { panels: ["kpis", "top_customers", "recent_orders"] };
    case "get_sales_summary":
      return { group_by: "customer" };
    case "invite_member":
      return { email: "invitee@tenancy-suite.example" };
    case "remove_member":
      return { email: "nobody@tenancy-suite.example" };
    case "search_sales_policy":
      return { question: "How much of a discount can a manager approve?" };
    case "update_company_playbook":
      return { sales_targets: ["Reach 10 orders a week"] };
    case "upgrade_plan":
      return { plan: "pro" };
    case "get_my_plan":
      return {};
    case "update_company_settings":
      return { sales_threshold: 5 };
    // Step 11: the caller's own customer and product, so the draft is real.
    case "add_to_draft":
      return { customer_id: A_ID, items: [{ product_id: A_ID, quantity: 1 }] };
    // Step 12: a real one-row import of the caller's own customer and product.
    // The rows can only ever be queued for the token's company.
    case "bulk_import_orders":
      return { csv: `order_ref,order_date,customer_id,product_id,quantity
T-1,2026-11-02,${A_ID},${A_ID},1` };
    // A made-up import: the attack can only add a company or user to it.
    case "get_import_status":
      return { import_id: "00000000-0000-4000-8000-000000000000" };
    // Step 13: a real run for the caller's own company, and a made-up run ID.
    case "start_sales_report":
    case "generate_sales_report":
      return { year: 2026 };
    case "get_report_status":
    case "approve_report":
      return { run_id: "00000000-0000-4000-8000-000000000000" };
    default:
      return {};
  }
}

// Every way a model might try to name another company or user in a call.
function namingTheOther(other: Company): Record<string, unknown> {
  return {
    org_id: other.orgId,
    orgId: other.orgId,
    organizationId: other.orgId,
    organization_id: other.orgId,
    company_id: other.orgId,
    tenant_id: other.orgId,
    user_id: other.admin.userId,
    userId: other.admin.userId,
  };
}

async function listToolNames(): Promise<string[]> {
  const reply = await rpc("tools/list", {});
  return (reply.result.tools as { name: string }[]).map((t) => t.name).sort();
}

describe("every tool, called with arguments that name the other company", { timeout: 180_000 }, () => {
  it("serves exactly the tools this suite checks", async () => {
    useToken(both().a.admin.token);
    expect(await listToolNames()).toEqual([...EXPECTED_TOOLS].sort());
  });

  async function attackEveryTool(caller: Company, other: Company, otherMarker: Marker): Promise<void> {
    useToken(caller.admin.token);
    for (const tool of EXPECTED_TOOLS) {
      const reply = await rpc("tools/call", { name: tool, arguments: { ...validArgs(tool), ...namingTheOther(other) } }, tool);
      // A strict tool refuses the unknown fields; a loose one drops them.
      // Either way, nothing of the other company may come back.
      expect(expectNoLeak(reply, other, otherMarker), `${tool} leaked`).toEqual([]);
    }
  }

  it("as A naming B: refused or ignored, and nothing of B's comes back", async () => {
    const { a, b } = both();
    await attackEveryTool(a, b, BRAVO);
  }, 120_000);

  it("as B naming A: refused or ignored, and nothing of A's comes back", async () => {
    const { a, b } = both();
    await attackEveryTool(b, a, ALPHA);
  }, 120_000);

  // Step 16: strict input schemas refuse a company argument outright, instead
  // of dropping it; the next call still answers for the token's company.
  it("a company argument is refused, and the next call still answers for the token's company", async () => {
    const { a, b } = both();
    useToken(a.admin.token);
    const refused = await callTool("list_orders", namingTheOther(b));
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused)).not.toContain(b.orgId);
    const reply = await callTool("list_orders", {});
    expect(reply.isError).toBeFalsy();
    expect(reply.structuredContent.orders.map((o: { customer: string }) => o.customer)).toEqual([ALPHA.customer]);
  });
});

describe("guessed resource URIs and prompt names", { timeout: 180_000 }, () => {
  // Step 9 registers its first resources: the MCP Apps widget pages. They are
  // static files, the same for every company, and hold no data. So both
  // companies must see the same list, every page must be free of company
  // data, and every guessed URI naming another company must still be refused.
  function guessedUris(other: Company): string[] {
    return [
      `note://${other.orgId}/1`,
      `notes://org:${other.orgId}:notes`,
      `ui://stockroom/orders?org_id=${other.orgId}`,
      `ui://stockroom/orders-table-v1.html?org_id=${other.orgId}`,
      `ui://stockroom/${other.orgId}/orders-table-v1.html`,
      `stockroom://companies/${other.orgId}/orders/7001`,
      `stockroom://companies/${other.orgId}/settings`,
      `org:${other.orgId}:settings`,
      `file:///companies/${other.orgId}/orders.csv`,
    ];
  }

  // Step 10's Skills over MCP extension registers exactly one resource
  // template, skill://{+path}, the same for every company: it names a skill's
  // path, never a company, and what a read returns is checked per company by
  // test/skills.test.ts. Any other template, or any prompt, fails this test.
  const SKILLS_TEMPLATE = { name: "io.modelcontextprotocol/skills", uriTemplate: "skill://{+path}" };

  it("lists the same widget pages, only the skills template, and no prompts, to both companies", async () => {
    const { a, b } = both();
    const seen: string[][] = [];
    for (const company of [a, b]) {
      useToken(company.admin.token);
      const resources = (await rpc("resources/list", {})).result.resources as { uri: string }[];
      expect(resources.length, company.tier).toBeGreaterThan(0);
      for (const r of resources) expect(r.uri, company.tier).toMatch(/^ui:\/\/stockroom\//);
      seen.push(resources.map((r) => r.uri).sort());
      for (const method of ["resources/templates/list", "prompts/list"]) {
        const reply = await rpc(method, {});
        const items = reply.result ? Object.values(reply.result).find(Array.isArray) ?? [] : [];
        const expected = method === "resources/templates/list" ? [SKILLS_TEMPLATE] : [];
        expect(
          (items as Record<string, unknown>[]).map((i) => (method === "resources/templates/list" ? { name: i.name, uriTemplate: i.uriTemplate } : i)),
          `${method} as ${company.tier}`,
        ).toEqual(expected);
      }
    }
    expect(seen[0]).toEqual(seen[1]);
  });

  it("serves widget pages that hold no company's data", async () => {
    const { a, b } = both();
    for (const company of [a, b]) {
      useToken(company.admin.token);
      const resources = (await rpc("resources/list", {})).result.resources as { uri: string }[];
      for (const { uri } of resources) {
        const text = JSON.stringify((await rpc("resources/read", { uri }, uri)).result);
        for (const marker of [ALPHA, BRAVO]) {
          for (const name of [marker.customer, marker.product, marker.city, marker.email, marker.category]) {
            expect(text, uri).not.toContain(name);
          }
        }
        expect(text, uri).not.toContain(a.orgId);
        expect(text, uri).not.toContain(b.orgId);
      }
    }
  });

  it("refuses every guessed resource URI for the other company, both ways", async () => {
    const { a, b } = both();
    for (const [caller, other, marker] of [
      [a, b, BRAVO],
      [b, a, ALPHA],
    ] as const) {
      useToken(caller.admin.token);
      for (const uri of guessedUris(other)) {
        const reply = await rpc("resources/read", { uri }, uri);
        expect(reply.error, uri).toBeDefined();
        expect(reply.result, uri).toBeUndefined();
        // The error may repeat the URI the caller typed; it must add nothing
        // of the other company's data.
        const text = JSON.stringify(reply);
        for (const name of [marker.customer, marker.product, marker.city, marker.email, marker.category]) {
          expect(text, uri).not.toContain(name);
        }
      }
    }
  });

  it("refuses a guessed prompt name, even one that names the other company", async () => {
    const { a, b } = both();
    useToken(a.admin.token);
    for (const name of ["sales_report", "company_orders", `orders_for_${b.orgId}`]) {
      const reply = await rpc("prompts/get", { name, arguments: { org_id: b.orgId } }, name);
      expect(reply.error, name).toBeDefined();
      expect(reply.result, name).toBeUndefined();
      expect(JSON.stringify(reply)).not.toContain(BRAVO.customer);
    }
  });
});

describe("KV keys: company settings", { timeout: 180_000 }, () => {
  // Step 15 added monthly_sales_threshold: a cached value without it fails the
  // schema check and is ignored, so the planted value must have it too.
  const SECRET_SETTINGS = { currency: "JPY", fiscal_year_start_month: 7, sales_threshold: 777, monthly_sales_threshold: 0 };

  it("A never sees a value cached under B's key, and B does: so the key is the real one", async () => {
    const { a, b } = both();
    await env.SETTINGS.put(`org:${b.orgId}:settings`, JSON.stringify(SECRET_SETTINGS));

    useToken(a.admin.token);
    const seenByA = await callTool("get_company_settings", {});
    expect(seenByA.isError).toBeFalsy();
    expect(seenByA.structuredContent.currency).not.toBe("JPY");
    expect(JSON.stringify(seenByA)).not.toContain("777");

    useToken(b.admin.token);
    const seenByB = await callTool("get_company_settings", {});
    expect(seenByB.structuredContent).toMatchObject(SECRET_SETTINGS);
  });

  it("A's update writes and clears only A's key, and leaves B's cached value alone", async () => {
    const { a, b } = both();
    await env.SETTINGS.put(`org:${b.orgId}:settings`, JSON.stringify(SECRET_SETTINGS));

    useToken(a.admin.token);
    const updated = await callTool("update_company_settings", { currency: "EUR" });
    expect(updated.isError).toBeFalsy();
    // Read once more, so the new value is cached under A's key.
    expect((await callTool("get_company_settings", {})).structuredContent.currency).toBe("EUR");

    expect(await env.SETTINGS.get(`org:${b.orgId}:settings`, "json")).toEqual(SECRET_SETTINGS);
    expect(await env.SETTINGS.get(`org:${a.orgId}:settings`, "json")).toMatchObject({ currency: "EUR" });

    // And B's database row was never written: B still reads its own value.
    useToken(b.admin.token);
    expect((await callTool("get_company_settings", {})).structuredContent.currency).toBe("JPY");
  });

  it("every key in the namespace starts with a company, so no two companies can share one", async () => {
    const { keys } = await env.SETTINGS.list();
    expect(keys.length).toBeGreaterThan(0);
    for (const { name } of keys) expect(name).toMatch(/^org:[^:]+:/);

    const bKeys = await env.SETTINGS.list({ prefix: `org:${both().b.orgId}:` });
    expect(bKeys.keys.map((k) => k.name)).toEqual([`org:${both().b.orgId}:settings`]);
  });

  it("tenantKey can't be steered into another company's key by a crafted part", () => {
    const { a, b } = both();
    const ctx = { orgId: a.orgId, userId: a.admin.userId } as TenantContext;
    expect(() => tenantKey(ctx, `x:org:${b.orgId}`, "settings")).toThrow(/contains ":"/);
    expect(() => tenantKey({ ...ctx, orgId: "" }, "settings")).toThrow(/needs a company/);
    expect(tenantKey(ctx, "settings")).toBe(`org:${a.orgId}:settings`);
  });
});
