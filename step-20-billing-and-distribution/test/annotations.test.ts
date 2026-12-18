import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { authHeader, readReply } from "./mcp";

// Hosts decide when to ask the user before a call from these hints, so a
// wrong or missing hint is a safety bug, not a style issue. This test reads
// them the way a client does, from tools/list.
async function listTools() {
  const res = await exports.default.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/list",
        ...authHeader(),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1" },
          },
        },
      }),
    }),
  );
  const reply = (await readReply(res)) as unknown as {
    result: { tools: { name: string; title?: string; description?: string; inputSchema?: { properties?: object }; outputSchema?: unknown; annotations?: Record<string, boolean> }[] };
  };
  return new Map(reply.result.tools.map((t) => [t.name, t]));
}

describe("tool annotations", () => {
  // Tools that change no state. Everything not listed here is a write and is
  // checked below.
  const READS = new Set([
    "answer_business_question",
    "compare_designs",
    "describe_schema",
    "find_customers",
    "find_products",
    "get_company_settings",
    "get_import_status",
    "get_my_plan",
    "get_report_status",
    "get_sales_summary",
    "list_company_members",
    "list_my_companies",
    "list_orders",
    "list_recent_events",
    "search_sales_policy",
    "show_sales_dashboard",
    "view_draft",
  ]);

  it("marks every read tool read-only, non-destructive and closed-world", async () => {
    const tools = await listTools();
    expect([...tools.keys()].sort()).toEqual([
      "add_policy_document",
      "add_to_draft",
      "answer_business_question",
      "approve_report",
      "bulk_import_orders",
      "clear_draft",
      "compare_designs",
      "create_order",
      "describe_schema",
      "find_customers",
      "find_products",
      "generate_sales_report",
      "get_company_settings",
      "get_import_status",
      "get_my_plan",
      "get_report_status",
      "get_sales_summary",
      "invite_member",
      "list_company_members",
      "list_my_companies",
      "list_orders",
      "list_recent_events",
      "remove_member",
      "search_sales_policy",
      "show_sales_dashboard",
      "start_sales_report",
      "submit_draft",
      "update_company_playbook",
      "update_company_settings",
      "upgrade_plan",
      "view_draft",
    ]);

    for (const tool of tools.values()) {
      // Every tool has a title and an output schema, so its structured content can be checked.
      expect(tool.title, `${tool.name} has a title`).toBeTruthy();
      expect(tool.outputSchema, `${tool.name} has an output schema`).toBeTruthy();
      if (!READS.has(tool.name)) continue;
      // None of these changes anything, so hosts can run them without asking.
      expect(tool.annotations, `${tool.name} annotations`).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
    }
  });

  it("marks upgrade_plan as a write that reaches an outside service", async () => {
    expect((await listTools()).get("upgrade_plan")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    });
  });

  it("marks create_order as a write that only adds and is not safe to repeat", async () => {
    const tool = (await listTools()).get("create_order");
    // It writes, but only adds a new order, and a second identical call adds a second order.
    expect(tool?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
  });

  it("marks bulk_import_orders as a write that only adds and must not be retried blindly", async () => {
    // It queues new orders; a second identical call imports the same rows again.
    expect((await listTools()).get("bulk_import_orders")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
  });

  it("marks start_sales_report as a write that only adds and starts a new run each time", async () => {
    expect((await listTools()).get("start_sales_report")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
  });

  it("marks generate_sales_report (the task) like start_sales_report", async () => {
    expect((await listTools()).get("generate_sales_report")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
  });

  it("marks approve_report as a write that is safe to repeat", async () => {
    expect((await listTools()).get("approve_report")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
  });

  it("marks the draft writes: adding repeats, clearing destroys, submitting is safe to retry", async () => {
    const tools = await listTools();
    expect(tools.get("add_to_draft")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
    expect(tools.get("clear_draft")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
    expect(tools.get("submit_draft")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  });

  it("marks the settings and invitation writes as repeatable and non-destructive", async () => {
    const tools = await listTools();
    for (const name of ["update_company_settings", "invite_member"]) {
      expect(tools.get(name)?.annotations, name).toMatchObject({
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
    }
    // Removing a member takes away access: destructive, though repeating it
    // ends in the same state.
    expect(tools.get("remove_member")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    // Replacing a document deletes the passages of the version it replaces, so
    // a host should ask before running it. Repeating it with the same content
    // ends in the same state, so it is safe to retry.
    expect(tools.get("add_policy_document")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
  });

  it("marks update_company_playbook as destructive, because it replaces the lines it receives", async () => {
    // Replacing a list deletes the old lines, so a host should ask first. Saving the same lists again
    // ends in the same state, so it is safe to retry.
    expect((await listTools()).get("update_company_playbook")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
  });

  it("tells the model the old spreadsheet is on the server and which question answers two cities", async () => {
    const description = (await listTools()).get("compare_designs")?.description ?? "";
    expect(description).toContain("spreadsheet");
    expect(description).toContain("stored on this server");
    expect(description).toContain("instead of asking the user for the sheet");
    expect(description).toContain("two cities");
    expect(description).toContain("customer_copies");
  });

  it("offers no input field that could carry SQL", async () => {
    const tools = await listTools();
    for (const tool of tools.values()) {
      const props = Object.keys(tool.inputSchema?.properties ?? {});
      for (const name of props) expect(name, `${tool.name}.${name}`).not.toMatch(/sql|query|statement/i);
    }
  });
});
