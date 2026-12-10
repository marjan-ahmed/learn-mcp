import type { ToolResult } from "./use-stockroom-app";

// The first text block of a result: the tool's own words. Tool errors put
// their "what went wrong and what to do" here, so the widgets show it as is.
export function textOf(result: ToolResult): string {
  const block = result.content?.find((c) => c.type === "text");
  return block && "text" in block ? block.text : "";
}

// Asks the server, through the host, for one of its tools and returns the
// structured result, or an Error carrying the tool's own message.
//
// This is how a widget "calls the tool back": app.callServerTool sends a
// tools/call to the host, the host forwards it to this server over the same
// connection (and with the same sign-in) as the model's own calls, and the
// answer comes back here. The widget never holds a token or a company ID.
export type CallTool = (name: string, args: Record<string, unknown>) => Promise<ToolResult>;

// Checks the result of a call and hands back its structuredContent as T, or
// throws an Error with the tool's message. `check` is a small shape test,
// because structuredContent crosses the host and isn't trusted blindly.
export function structuredOrThrow<T>(result: ToolResult, check: (data: unknown) => data is T, fallback: string): T {
  if (result.isError) throw new Error(textOf(result) || fallback);
  const data = result.structuredContent;
  if (!check(data)) throw new Error(fallback);
  return data;
}
