import { describe, expect, it } from "vitest";
import { callTool, rpc } from "./mcp";

async function create(account: string, text: string, tags?: string[]) {
  const result = await callTool("create_note", { account, kind: "meeting", text, ...(tags ? { tags } : {}) });
  expect(result.isError).toBeFalsy();
  return result.structuredContent.note as { id: string };
}

describe("notes as resources", () => {
  it("lists each note as a note:// resource, newest first", async () => {
    const note = await create("Quetta Dry Fruits", "Met the buyer, sample box next week.");
    const { result } = await rpc("resources/list", {});
    const first = result.resources[0];
    expect(first).toMatchObject({ uri: `note://${note.id}`, name: note.id, mimeType: "text/plain" });
    expect(first.title).toContain("Quetta Dry Fruits");
  });

  it("publishes the note://{id} template", async () => {
    const { result } = await rpc("resources/templates/list", {});
    expect(result.resourceTemplates.map((t: { uriTemplate: string }) => t.uriTemplate)).toContain("note://{id}");
  });

  it("reads a note's text through resources/read", async () => {
    const note = await create("Sialkot Sports", "Wants 200 footballs by March.");
    const uri = `note://${note.id}`;
    const { result } = await rpc("resources/read", { uri }, uri);
    expect(result.contents).toEqual([{ uri, mimeType: "text/plain", text: "Wants 200 footballs by March." }]);
  });

  it("answers a deleted or malformed note with a resource-not-found error", async () => {
    const note = await create("Gone Ltd", "Delete me.");
    await callTool("delete_note", { id: note.id });
    for (const uri of [`note://${note.id}`, "note://not-a-note"]) {
      const reply = await rpc("resources/read", { uri }, uri);
      expect(reply.result).toBeUndefined();
      expect(reply.error.message).toContain("No note at");
    }
  });

  it("completes note IDs for the template", async () => {
    const note = await create("Complete Co", "For completion.");
    const { result } = await rpc("completion/complete", {
      ref: { type: "ref/resource", uri: "note://{id}" },
      argument: { name: "id", value: note.id.slice(0, 6) },
    });
    expect(result.completion.values).toContain(note.id);
  });
});

describe("tags", () => {
  it("stores tags in lowercase without repeats and filters list_notes by tag", async () => {
    const tagged = await create("Tag Traders", "Sent the new price list.", ["Price-List", "price-list", "q1"]);
    await create("Tag Traders", "Untagged note.");

    const read = await callTool("get_note", { id: tagged.id });
    expect(read.structuredContent.note.tags).toEqual(["price-list", "q1"]);

    const list = await callTool("list_notes", { tag: "price-list", limit: 50 });
    const ids = (list.structuredContent.notes as { id: string; tags?: string[] }[]).map((n) => n.id);
    expect(ids).toContain(tagged.id);
    for (const n of list.structuredContent.notes as { tags?: string[] }[]) expect(n.tags).toContain("price-list");
  });

  it("finds tagged notes on later pages by following nextCursor", async () => {
    const tagged = await create("Deep Co", "Old tagged note.", ["deep-tag"]);
    for (let i = 0; i < 6; i++) await create("Deep Co", `Newer untagged ${i}`);

    let cursor: string | undefined;
    const found: string[] = [];
    do {
      const result = await callTool("list_notes", { tag: "deep-tag", limit: 1, ...(cursor ? { cursor } : {}) });
      expect(result.isError).toBeFalsy();
      found.push(...(result.structuredContent.notes as { id: string }[]).map((n) => n.id));
      cursor = result.structuredContent.nextCursor;
    } while (cursor);
    expect(found).toEqual([tagged.id]);
  });

  it("rejects a tag with spaces or symbols", async () => {
    const result = await callTool("create_note", { account: "X", kind: "call", text: "y", tags: ["price list!"] });
    expect(result.isError).toBe(true);
  });
});

describe("summarize_notes prompt", () => {
  it("is listed with an optional tag argument", async () => {
    const { result } = await rpc("prompts/list", {});
    const prompt = result.prompts.find((p: { name: string }) => p.name === "summarize_notes");
    expect(prompt.arguments).toEqual([expect.objectContaining({ name: "tag", required: false })]);
  });

  it("builds a message that points the model at the notes tools and resources", async () => {
    const all = await rpc("prompts/get", { name: "summarize_notes", arguments: {} }, "summarize_notes");
    const text = all.result.messages[0].content.text as string;
    expect(text).toContain("list_notes");
    expect(text).toContain("note://{id}");
    expect(text).not.toContain("tagged");

    const tagged = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "price-list" } }, "summarize_notes");
    expect(tagged.result.messages[0].content.text).toContain('tag "price-list"');
  });

  it("completes the tag argument from tags already in use", async () => {
    await create("Hint Co", "Tagged for completion.", ["renewal-2027"]);
    const { result } = await rpc("completion/complete", {
      ref: { type: "ref/prompt", name: "summarize_notes" },
      argument: { name: "tag", value: "renew" },
    });
    expect(result.completion.values).toContain("renewal-2027");
  });
});
