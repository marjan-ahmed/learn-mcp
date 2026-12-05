import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { callTool } from "./mcp";

// Every failure comes back as an isError result with a next step, never as a
// thrown exception or a JSON-RPC error the model can't read.
const text = (r: { content: { text: string }[] }) => r.content[0]!.text;

afterEach(() => vi.restoreAllMocks());

describe("invalid input", () => {
  it("explains a malformed note ID", async () => {
    const r = await callTool("get_note", { id: "note-1" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('"n_" followed by 15 letters or digits');
  });

  it("lists the allowed kinds when the kind is wrong", async () => {
    const r = await callTool("create_note", { account: "A", kind: "lunch", text: "Hi" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('"call"');
  });

  it("asks for a YYYY-MM-DD date instead of words", async () => {
    const r = await callTool("create_note", { account: "A", kind: "call", text: "Hi", followUpOn: "next Friday" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("YYYY-MM-DD");
  });

  it("says what to do with text that is too long or empty", async () => {
    const long = await callTool("create_note", { account: "A", kind: "call", text: "x".repeat(2001) });
    expect(text(long)).toContain("save it as two notes");
    const empty = await callTool("create_note", { account: "A", kind: "call", text: "   " });
    expect(text(empty)).toContain("Ask the user what to record");
  });
});

describe("a note that isn't there", () => {
  it("points get_note and delete_note to list_notes", async () => {
    for (const tool of ["get_note", "delete_note"]) {
      const r = await callTool(tool, { id: "n_000000000000000" });
      expect(r.isError).toBe(true);
      expect(text(r)).toContain("list_notes");
    }
  });
});

describe("when KV fails", () => {
  it("tells the model to check list_notes before retrying create_note", async () => {
    vi.spyOn(env.NOTES, "put").mockRejectedValue(new Error("KV PUT failed: 429 Too Many Requests"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await callTool("create_note", { account: "Karachi Foods", kind: "call", text: "Hi" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Call list_notes to check");
    // Our internals go to the logs, not to the model.
    expect(text(r)).not.toContain("429");
  });

  it("says a delete_note retry is safe", async () => {
    vi.spyOn(env.NOTES, "get").mockRejectedValue(new Error("network down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await callTool("delete_note", { id: "n_000000000000000" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("again is safe");
  });

  it("tells list_notes to try again", async () => {
    vi.spyOn(env.NOTES, "list").mockRejectedValue(new Error("network down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await callTool("list_notes", {});
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Try list_notes again");
  });
});
