import type { App } from "@modelcontextprotocol/ext-apps";
import { structuredOrThrow } from "./tool-result";
import type { ToolResult } from "./use-slate-app";

// The two things a widget asks the host for, both standard MCP Apps calls.

// Puts a message in the chat as the person's own, for example "give me a
// question on this". False when this app can't or the person refused, so the
// widget can show the words to type instead.
export async function say(app: App | null, text: string): Promise<boolean> {
  if (!app?.getHostCapabilities()?.message) return false;
  try {
    return !(await app.sendMessage({ role: "user", content: [{ type: "text", text }] })).isError;
  } catch {
    return false;
  }
}

// Tells the assistant what happened on a card, without a message in the chat: what
// the student chose, once they have answered. False when this app can't.
export async function tellModel(app: App | null, text: string): Promise<boolean> {
  if (!app?.getHostCapabilities()?.updateModelContext) return false;
  try {
    await app.updateModelContext({ content: [{ type: "text", text }] });
    return true;
  } catch {
    return false;
  }
}

// The whole result, for a card that also reads what is beside the answer.
export async function callForResult(app: App | null, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  if (!app?.getHostCapabilities()?.serverTools) throw new Error("This app can't call Slate from a card.");
  return app.callServerTool({ name, arguments: args });
}

export async function callTool<T>(app: App | null, name: string, args: Record<string, unknown>, check: (d: unknown) => d is T): Promise<T> {
  if (!app?.getHostCapabilities()?.serverTools) throw new Error("This app can't send answers from here. Type them in the chat instead.");
  return structuredOrThrow(await app.callServerTool({ name, arguments: args }), check, "The marks couldn't be read. Try again.");
}
