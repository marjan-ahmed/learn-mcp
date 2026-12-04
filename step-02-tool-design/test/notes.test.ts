import { describe, expect, it } from "vitest";
import { callTool } from "./mcp";

async function create(account: string, text: string, extra: Record<string, unknown> = {}) {
  const result = await callTool("create_note", { account, kind: "call", text, ...extra });
  expect(result.isError).toBeFalsy();
  return result.structuredContent.note as { id: string; account: string; text: string; followUpOn?: string };
}

describe("notes tools", () => {
  it("saves a note that get_note can read back in full", async () => {
    const note = await create("Karachi Foods", "Called Ali, wants a price list on Friday.", { followUpOn: "2026-12-11" });
    expect(note.id).toMatch(/^n_[0-9a-z]{15}$/);

    const result = await callTool("get_note", { id: note.id });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.note).toMatchObject({
      id: note.id,
      account: "Karachi Foods",
      kind: "call",
      text: "Called Ali, wants a price list on Friday.",
      followUpOn: "2026-12-11",
    });
  });

  it("lists notes newest first, with previews instead of full text", async () => {
    const longText = "x".repeat(300);
    const older = await create("Lahore Traders", "First visit.");
    const newer = await create("Lahore Traders", longText);

    const result = await callTool("list_notes", { limit: 2 });
    const notes = result.structuredContent.notes as { id: string; preview: string }[];
    expect(notes.map((n) => n.id)).toEqual([newer.id, older.id]);
    expect(notes[0]!.preview.length).toBeLessThanOrEqual(80);
  });

  it("pages with a cursor until every note has been seen", async () => {
    const ids = new Set<string>();
    for (let i = 0; i < 5; i++) ids.add((await create("Paging Co", `Note ${i}`)).id);

    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const result = await callTool("list_notes", cursor ? { limit: 2, cursor } : { limit: 2 });
      for (const n of result.structuredContent.notes as { id: string }[]) seen.add(n.id);
      cursor = result.structuredContent.nextCursor;
    } while (cursor);
    for (const id of ids) expect(seen.has(id)).toBe(true);
  });

  it("deletes a note, after which get_note and delete_note say it isn't there", async () => {
    const note = await create("Multan Mills", "Wrong account, delete me.");

    const deleted = await callTool("delete_note", { id: note.id });
    expect(deleted.isError).toBeFalsy();
    expect(deleted.structuredContent).toEqual({ deletedId: note.id, account: "Multan Mills" });

    const read = await callTool("get_note", { id: note.id });
    expect(read.isError).toBe(true);
    expect(read.content[0]!.text).toContain("list_notes");

    const again = await callTool("delete_note", { id: note.id });
    expect(again.isError).toBe(true);
  });

});
