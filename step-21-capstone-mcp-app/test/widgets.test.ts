import { createHash } from "node:crypto";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { describe, expect, it } from "vitest";
import { LIVE_PAPER_URI, MOCK_PAPER_URI, PRACTICE_URI, PROGRESS_URI, SLO_CARD_URI, VISUAL_URI } from "../src/ui/widgets";
import { rpc } from "./mcp";

// The MCP Apps wiring, read the way a host reads it: each tool names a ui://
// page in tools/list, and resources/read returns that page as one
// self-contained HTML file. None of this touches Neon.

// Our own budget for one widget page (React and the ext-apps runtime are most
// of it). A page this size loads instantly in a chat; if a change pushes past
// it, find out why before raising the number.
const PAGE_BUDGET_BYTES = 600 * 1024;

// Which tool shows which page.
const WIDGETS = [
  { tool: "explain_slo", uri: SLO_CARD_URI },
  { tool: "list_slos", uri: PROGRESS_URI },
  { tool: "draw_visual", uri: VISUAL_URI },
  { tool: "practice_question", uri: PRACTICE_URI },
  { tool: "check_answer", uri: PRACTICE_URI },
  { tool: "show_test", uri: LIVE_PAPER_URI },
  { tool: "stored_paper", uri: MOCK_PAPER_URI },
  { tool: "my_progress", uri: PROGRESS_URI },
  { tool: "revision_plan", uri: PROGRESS_URI },
] as const;

describe("MCP Apps widgets", () => {
  it.each(WIDGETS)("$tool points to its page", async ({ tool, uri }) => {
    const reply = await rpc("tools/list", {});
    const found = reply.result.tools.find((t: { name: string }) => t.name === tool);
    expect(found._meta.ui.resourceUri).toBe(uri);
    // The text path stays: a host without screens still gets the answer.
    expect(found.outputSchema).toBeDefined();
  });

  it("no other tool names a page, and only the cards' own tools are hidden from the model", async () => {
    const reply = await rpc("tools/list", {});
    const withPage = reply.result.tools.filter((t: { _meta?: { ui?: { resourceUri?: string } } }) => t._meta?.ui?.resourceUri).map((t: { name: string }) => t.name);
    expect(withPage.sort()).toEqual(WIDGETS.map((w) => w.tool).sort());
    // The widget calls these tools back through the host, so none may be
    // hidden from the app ("visibility" without "app").
    for (const t of reply.result.tools) {
      const visibility: string[] | undefined = t._meta?.ui?.visibility;
      if (visibility) expect(visibility, t.name).toContain("app");
      if (visibility && !visibility.includes("model")) expect(["mark_paper", "draw_slo", "slo_drawing", "save_practice", "save_answers", "reveal_answers"]).toContain(t.name);
    }
  });

  it("lists every page as an MCP Apps resource", async () => {
    const reply = await rpc("resources/list", {});
    for (const { uri } of WIDGETS) {
      const page = reply.result.resources.find((r: { uri: string }) => r.uri === uri);
      expect(page, uri).toBeDefined();
      expect(page.mimeType).toBe(RESOURCE_MIME_TYPE);
    }
  });

  it.each(WIDGETS)("serves $uri as one self-contained HTML page that loads nothing from outside", async ({ uri }) => {
    const reply = await rpc("resources/read", { uri }, uri);
    const [item] = reply.result.contents;
    expect(item.uri).toBe(uri);
    expect(item.mimeType).toBe(RESOURCE_MIME_TYPE);
    expect(item.text).toContain('<div id="root"></div>');
    // Everything is inlined: no script, stylesheet or font comes from a URL.
    expect(item.text).not.toMatch(/<script[^>]+src=/i);
    expect(item.text).not.toMatch(/<link[^>]+href=/i);
    expect(item.text).not.toMatch(/@import\s+url\(/i);
    // Deny-all content security policy, declared where hosts read it.
    expect(item._meta.ui.csp).toEqual({ connectDomains: [], resourceDomains: [] });
    expect(new TextEncoder().encode(item.text).length).toBeLessThan(PAGE_BUDGET_BYTES);
  });

  it("changes a page's address when the page changes, so no app keeps an old one", async () => {
    for (const { uri } of WIDGETS) {
      const { text } = (await rpc("resources/read", { uri }, uri)).result.contents[0];
      const stamp = createHash("sha256").update(text).digest("hex").slice(0, 8);
      expect(uri).toMatch(new RegExp(`^ui://slate/[a-z-]+-${stamp}\\.html$`));
    }
  });

  it.each([
    ["ui://slate/slo-card-v1.html", SLO_CARD_URI],
    ["ui://slate/slo-card-v2.html", SLO_CARD_URI],
    ["ui://slate/slo-card-0123abcd.html", SLO_CARD_URI],
    ["ui://slate/mock-paper-v1.html", MOCK_PAPER_URI],
    ["ui://slate/live-paper-v1.html", LIVE_PAPER_URI],
    ["ui://slate/visual-v1.html", VISUAL_URI],
    ["ui://slate/practice-v1.html", PRACTICE_URI],
    ["ui://slate/progress-v2.html", PROGRESS_URI],
  ])("still serves today's page at the earlier address %s", async (old, now) => {
    const read = async (uri: string) => (await rpc("resources/read", { uri }, uri)).result.contents[0];
    const page = await read(old);
    expect(page.uri).toBe(old);
    expect(page.text).toBe((await read(now)).text);
    expect(page._meta.ui.csp).toEqual({ connectDomains: [], resourceDomains: [] });
  });

  it.each(["ui://slate/progress-v0.html", "ui://slate/nothing-v1.html", "ui://slate/slo-v1.html"])("refuses %s, an address no page has had", async (uri) => {
    const reply = await rpc("resources/read", { uri }, uri);
    expect(reply.error).toBeDefined();
    expect(reply.result).toBeUndefined();
  });
});
