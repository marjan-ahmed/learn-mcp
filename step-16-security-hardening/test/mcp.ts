import { exports } from "cloudflare:workers";

// Small helpers that send real MCP requests to the Worker, the way a client would.

// /mcp needs a bearer token. test/setup.ts signs in a default admin before
// each file and calls useToken(); a test can switch user with useToken() too.
let bearer = "";
export function useToken(token: string): void {
  bearer = token;
}

// The Authorization header for the current test user.
export function authHeader(): { authorization: string } {
  return { authorization: `Bearer ${bearer}` };
}

// A getter, so each request reads the token in use at that moment.
const baseHeaders = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
  get authorization() {
    return authHeader().authorization;
  },
};

export type Args = Record<string, unknown>;

// A 2026-07-28 request: no handshake and no session. The protocol version and
// the client's details travel in `_meta` on every request.
export function modernCall(tool: string, args: Args, id: number): Request {
  return new Request("https://example.com/mcp", {
    method: "POST",
    headers: { ...baseHeaders, "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": tool },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: tool,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1" },
        },
      },
    }),
  });
}

// A 2025-era request, which some clients still send.
export function legacyCall(tool: string, args: Args, id: number): Request {
  return new Request("https://example.com/mcp", {
    method: "POST",
    headers: { ...baseHeaders, "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: tool, arguments: args } }),
  });
}

export type ToolResult = {
  isError?: boolean;
  content: { type: string; text: string }[];
  // `any` on purpose: each test reads the fields of the tool it called, and a
  // type per tool would add more code than these tests are worth.
  structuredContent?: any;
};
export type Reply = { id: number; result?: ToolResult; error?: unknown };

// Legacy replies come back as a server-sent event stream, so read the `data:`
// line. A slow reply (a database call) may first get `: keepalive` comment
// lines, so look for the data line whenever the body isn't plain JSON.
export async function readReply(res: Response): Promise<Reply> {
  const text = await res.text();
  const data = text.trimStart().startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))!.slice(5);
  return JSON.parse(data) as Reply;
}

let nextId = 1000;

// Calls one tool with a 2026-07-28 request and returns its result.
export async function callTool(tool: string, args: Args): Promise<ToolResult> {
  const reply = await readReply(await exports.default.fetch(modernCall(tool, args, nextId++)));
  if (reply.error || !reply.result) throw new Error(`${tool} returned a JSON-RPC error: ${JSON.stringify(reply.error)}`);
  return reply.result;
}

// Sends any 2026-07-28 request (resources/list, prompts/get, ...) and returns
// the whole JSON-RPC reply, so tests can check both results and errors.
// `name` fills the Mcp-Name header, which the spec asks for on resources/read
// (the URI) and prompts/get (the prompt name).
export function modernRequest(method: string, params: Args, name?: string): Request {
  const headers: Record<string, string> = { ...baseHeaders, "mcp-protocol-version": "2026-07-28", "mcp-method": method };
  if (name) headers["mcp-name"] = name;
  return new Request("https://example.com/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1" },
        },
      },
    }),
  });
}

// `any` on purpose, as in ToolResult: each test reads the fields it expects.
export async function rpc(method: string, params: Args, name?: string): Promise<{ result?: any; error?: any }> {
  return readReply(await exports.default.fetch(modernRequest(method, params, name))) as Promise<{ result?: any; error?: any }>;
}

// Like modernRequest, but the client declares the Tasks extension
// (io.modelcontextprotocol/tasks), so a server may answer with a task.
export function taskRequest(method: string, params: Args, name?: string, withTasks = true): Request {
  const headers: Record<string, string> = { ...baseHeaders, "mcp-protocol-version": "2026-07-28", "mcp-method": method };
  if (name) headers["mcp-name"] = name;
  return new Request("https://example.com/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": withTasks ? { extensions: { "io.modelcontextprotocol/tasks": {} } } : {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1" },
        },
      },
    }),
  });
}

// `any` on purpose, as in rpc().
export async function taskRpc(method: string, params: Args, name?: string, withTasks = true): Promise<{ result?: any; error?: any }> {
  return readReply(await exports.default.fetch(taskRequest(method, params, name, withTasks))) as Promise<{ result?: any; error?: any }>;
}

// Step 16: the destructive tools ask for a confirmation first (src/confirm.ts).
// With no elicitation declared, the first call changes nothing and returns a
// confirmation_token and the word the person must type. This helper plays the
// person who agrees: it sends the same arguments again with the token and the
// word. Any other first answer (a 403, "not a member", no draft) comes back as
// it is. test/confirm.test.ts covers every way a confirmation is refused.
export function confirmationOf(result: ToolResult): { token: string; word: string } | undefined {
  const text = result.content[0]?.text ?? "";
  const token = /confirmation_token="([^"]+)"/.exec(text)?.[1];
  const word = /confirm by typing (.+?); don't type it for them/.exec(text)?.[1];
  return result.isError && token && word ? { token, word } : undefined;
}

export async function callConfirmed(tool: string, args: Args): Promise<ToolResult> {
  const first = await callTool(tool, args);
  const ask = confirmationOf(first);
  if (!ask) return first;
  return callTool(tool, { ...args, confirmation_token: ask.token, confirm_text: ask.word });
}
