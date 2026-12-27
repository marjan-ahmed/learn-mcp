import type { App } from "@modelcontextprotocol/ext-apps";
import { structuredOrThrow } from "./tool-result";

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

export async function callTool<T>(app: App | null, name: string, args: Record<string, unknown>, check: (d: unknown) => d is T): Promise<T> {
  if (!app?.getHostCapabilities()?.serverTools) throw new Error("This app can't send answers from here. Type them in the chat instead.");
  return structuredOrThrow(await app.callServerTool({ name, arguments: args }), check, "The marks couldn't be read. Try again.");
}
