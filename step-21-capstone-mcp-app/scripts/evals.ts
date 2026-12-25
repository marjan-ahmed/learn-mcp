// npm run evals            both parts
// npm run evals -- --choice-only
// npm run evals -- --live-only
// npm run evals:gate          both parts, and exit 1 if either scores below
//                             evals/baseline.json (step 18, used by CI)
// npm run evals -- --cases evals/dashboard-cases.json
//                             step 19: the 20 dashboard cases instead of the
//                             step 17 set (results are named dashboard-cases-...)
//
// Step 17, prompt 4: does the MODEL pick the right tool, with the right
// arguments, from this server's own descriptions? Tests can't answer that: every
// test can pass while Claude still reaches for the wrong tool.
//
// Part 1, choice only. Reads the tool definitions from the staging server's
// tools/list, sends each of the 30 prompts in evals/cases.json to the Claude
// API with those definitions, and checks which tool and arguments Claude
// chooses. Nothing runs: the tool calls are only read.
//
// Part 2, live. The read-only prompts (live: true) go to the Claude API with
// the staging server attached through the MCP connector, so the tools really
// run. Only tools marked readOnlyHint are allowed, so nothing is written. The
// connector returns no widgets: widgets are checked in the manual pass.
//
// Needs, in the git-ignored .env.evals (see .env.example):
//   ANTHROPIC_API_KEY   your Claude API key (costs a little per run)
//   EVAL_MCP_URL        the staging server's /mcp URL
//   EVAL_MCP_TOKEN      a fresh access token: npm run eval:token
// Writes evals/results/<date>-<part>.md (the table) and .json (every answer).

import Anthropic from "@anthropic-ai/sdk";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gateFailures, type Baseline, type Score } from "../evals/gate.ts";

// Two models, to keep the cost low. Haiku, the cheapest, takes the plain
// requests. Sonnet takes the ones that need more reasoning: a relative date to
// work out ("last month"), several tools that could fit, or a live run where it
// reads real data. --model <id> runs every prompt on one model instead.
const HAIKU = "claude-haiku-5-5";
const SONNET = "claude-sonnet-5-5";
// Per million tokens (Anthropic API rates).
const PRICE: Record<string, { input: number; output: number }> = {
  [HAIKU]: { input: 0.1, output: 0.5 },
  [SONNET]: { input: 2, output: 10 },
};

type Role = "manager" | "staff";
type Case = {
  id: number;
  role: Role;
  prompt: string;
  // tool: the one right first call (step 19: exactly one); "(none)" means
  // answering without a tool is right. then: the later calls the case needs,
  // checked in the manual pass. panels: what show_sales_dashboard must include.
  expect: { tool: string[]; then?: string[]; args: Record<string, unknown>; panels?: string[] };
  widget: string | null;
  live: boolean;
};
type McpTool = {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
  _meta?: { ui?: { resourceUri?: string } };
};
type Row = {
  id: number;
  role: Role;
  prompt: string;
  expected: string;
  chosen: string;
  args: unknown;
  toolOk: boolean;
  argsOk: boolean;
  argProblems: string[];
  widgetOk: boolean | null;
  note: string;
  model?: string;
};

// --cases <file> picks another case set in the same format (step 19).
const casesFile = process.argv.includes("--cases") ? process.argv[process.argv.indexOf("--cases") + 1]! : "evals/cases.json";
const setName = casesFile.replace(/^.*[\\/]/, "").replace(/\.json$/, "");
const { today, cases } = JSON.parse(readFileSync(casesFile, "utf8")) as { today: string; cases: Case[] };

const url = process.env.EVAL_MCP_URL ?? "";
const token = process.env.EVAL_MCP_TOKEN ?? "";
// No ANTHROPIC_API_KEY is fine if you signed in with `ant auth login`: the SDK finds that sign-in itself.
if (!url || !token) fail("EVAL_MCP_URL or EVAL_MCP_TOKEN is missing. Run npm run eval:token first.");

const client = new Anthropic();
const args = new Set(process.argv.slice(2));
const forced = process.argv.includes("--model") ? process.argv[process.argv.indexOf("--model") + 1] : undefined;
const usage: Record<string, { input: number; output: number }> = {};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
function modelFor(c: Case, live: boolean): string {
  if (forced) return forced;
  const needsDates = Object.values(c.expect.args).some((v) => typeof v === "string" && DATE.test(v));
  return live || needsDates || c.expect.tool.length > 1 ? SONNET : HAIKU;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

// One JSON-RPC request to the staging server, as a 2026-07-28 client sends it.
async function mcp(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
      authorization: `Bearer ${token}`,
    },
    // In 2026-07-28 there is no initialize handshake: the client's details
    // travel in _meta on every request instead.
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "stockroom-evals", version: "1" },
        },
      },
    }),
  });
  if (res.status === 401) fail("The staging server refused the token (401). It lasts an hour: run npm run eval:token again.");
  const text = await res.text();
  // A slow reply may come as a server-sent event: take its data line.
  const json = text.trimStart().startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:")) ?? "").slice(5);
  const reply = JSON.parse(json) as { result?: Record<string, unknown>; error?: unknown };
  if (!reply.result) fail(`${method} failed: ${JSON.stringify(reply.error)}`);
  return reply.result;
}

async function listTools(): Promise<McpTool[]> {
  const tools: McpTool[] = [];
  let cursor: string | undefined;
  do {
    const page = await mcp("tools/list", cursor ? { cursor } : {});
    tools.push(...(page.tools as McpTool[]));
    cursor = page.nextCursor as string | undefined;
  } while (cursor);
  return tools;
}

// The same system prompt in both parts: who is asking, and what day it is,
// because "last month" and "this year" depend on it.
function systemFor(role: Role): string {
  const who = role === "manager" ? "a sales manager (a company admin)" : "a member of the sales staff (not an admin)";
  return `You are Stockroom's sales assistant. The person asking is ${who}. Today is ${today}. Use the tools to answer. Call the one tool that best fits the request; don't ask the person a question first.`;
}

// Does the argument Claude sent match what the case expects? Dates, numbers and
// enums exactly; other strings case-insensitively; arrays item by item; any
// argument the case doesn't mention may be anything.
function compare(expected: unknown, actual: unknown, path: string, problems: string[]): void {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) {
      problems.push(`${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
      return;
    }
    expected.forEach((item, i) => compare(item, actual[i], `${path}[${i}]`, problems));
  } else if (expected !== null && typeof expected === "object") {
    const obj = (actual ?? {}) as Record<string, unknown>;
    for (const [key, value] of Object.entries(expected)) compare(value, obj[key], path ? `${path}.${key}` : key, problems);
  } else if (typeof expected === "string" && typeof actual === "string") {
    if (expected.toLowerCase() !== actual.toLowerCase()) problems.push(`${path}: expected "${expected}", got "${actual}"`);
  } else if (expected !== actual) {
    problems.push(`${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function judge(c: Case, chosen: string | undefined, input: unknown, tools: McpTool[], note: string): Row {
  const toolOk = c.expect.tool.includes(chosen ?? "(none)");
  const argProblems: string[] = [];
  if (toolOk && chosen !== undefined) compare(c.expect.args, input, "", argProblems);
  // Step 19: the dashboard's panels, in any order; extra panels are allowed.
  if (toolOk && chosen === "show_sales_dashboard" && c.expect.panels) {
    const sent = ((input as { panels?: unknown })?.panels ?? []) as unknown[];
    const missing = c.expect.panels.filter((p) => !sent.includes(p));
    if (missing.length > 0) argProblems.push(`panels: missing ${missing.join(", ")} (sent ${JSON.stringify(sent)})`);
  }
  const widget = tools.find((t) => t.name === chosen)?._meta?.ui?.resourceUri ?? null;
  return {
    id: c.id,
    role: c.role,
    prompt: c.prompt,
    expected: [...c.expect.tool, ...(c.expect.then ?? [])].join(" then "),
    chosen: chosen ?? "(no tool)",
    args: input ?? null,
    toolOk,
    argsOk: toolOk && argProblems.length === 0,
    argProblems,
    // A chain (then) ends on a later tool's page, which only the manual pass sees.
    widgetOk: toolOk && c.expect.tool.length === 1 && !c.expect.then?.length ? widget === c.widget : null,
    note,
  };
}

function count(model: string, u: { input_tokens: number; output_tokens: number }): void {
  const m = (usage[model] ??= { input: 0, output: 0 });
  m.input += u.input_tokens;
  m.output += u.output_tokens;
}

// Part 1: Claude sees the server's tool definitions, and we only read its choice.
async function choiceOnly(tools: McpTool[]): Promise<Row[]> {
  const definitions: Anthropic.Tool[] = tools.map((t) => ({
    name: t.name,
    description: t.description ?? "",
    input_schema: t.inputSchema as Anthropic.Tool.InputSchema,
  }));
  const rows: Row[] = [];
  for (const c of cases) {
    const model = modelFor(c, false);
    const response = await client.messages.create({
      model,
      max_tokens: 8000,
      system: systemFor(c.role),
      tools: definitions,
      // Forced tool use ("any") is refused by this model, and would stop the
      // eval testing Claude's own choice anyway.
      tool_choice: { type: "auto" },
      messages: [{ role: "user", content: c.prompt }],
    });
    count(model, response.usage);
    const call = response.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    const note = response.stop_reason === "refusal" ? "refused" : call ? "" : "answered without a tool";
    rows.push({ ...judge(c, call?.name, call?.input, tools, note), model });
    process.stdout.write(rows.at(-1)!.argsOk ? "." : "x");
  }
  process.stdout.write("\n");
  return rows;
}

// Part 2: the staging server attached through the MCP connector, read-only tools only.
async function live(tools: McpTool[]): Promise<Row[]> {
  const readOnly = tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name);
  const rows: Row[] = [];
  for (const c of cases.filter((x) => x.live)) {
    const model = modelFor(c, true);
    const response = await client.beta.messages.create({
      model,
      max_tokens: 8000,
      betas: ["mcp-client-2025-11-20"],
      system: systemFor(c.role),
      mcp_servers: [{ type: "url", url, name: "stockroom", authorization_token: token }],
      tools: [
        {
          type: "mcp_toolset",
          mcp_server_name: "stockroom",
          // Every tool off, then only the read-only ones on: a live eval must never write.
          default_config: { enabled: false },
          configs: Object.fromEntries(readOnly.map((name) => [name, { enabled: true }])),
        },
      ],
      messages: [{ role: "user", content: c.prompt }],
    });
    count(model, response.usage);
    const call = response.content.find((b): b is Anthropic.Beta.BetaMCPToolUseBlock => b.type === "mcp_tool_use");
    const result = response.content.find((b) => b.type === "mcp_tool_result") as { is_error?: boolean } | undefined;
    const note = response.stop_reason === "refusal" ? "refused" : !call ? "answered without a tool" : result?.is_error ? "the tool returned an error" : "";
    const row = { ...judge(c, call?.name, call?.input, tools, note), model };
    // The connector shows no widgets, so there is nothing to check here.
    row.widgetOk = null;
    if (result?.is_error) row.argsOk = false;
    rows.push(row);
    process.stdout.write(row.argsOk ? "." : "x");
  }
  process.stdout.write("\n");
  return rows;
}

const mark = (ok: boolean | null) => (ok === null ? "n/a" : ok ? "pass" : "FAIL");
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

const scores: Record<string, Score> = {};

function report(part: string, rows: Row[]): void {
  const passed = rows.filter((r) => r.argsOk).length;
  scores[part] = { passed, total: rows.length };
  const lines = [
    `# Eval results: ${part} (${new Date().toISOString()})`,
    "",
    `Server ${url}. Haiku for plain requests, Sonnet for dates, overlaps and live runs. ${passed} of ${rows.length} passed (right tool and right arguments).`,
    "",
    "| # | Who | Model | Prompt | Expected | Chosen | Tool | Args | Widget | Notes |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map((r) =>
      [
        r.id,
        r.role,
        (r.model ?? "").replace("claude-", ""),
        cell(r.prompt.length > 70 ? `${r.prompt.slice(0, 67)}...` : r.prompt),
        r.expected,
        r.chosen,
        mark(r.toolOk),
        r.toolOk ? mark(r.argsOk) : "-",
        mark(r.widgetOk),
        cell([r.note, ...r.argProblems].filter(Boolean).join("; ")),
      ].join(" | ").replace(/^/, "| ").concat(" |"),
    ),
    "",
  ];
  mkdirSync("evals/results", { recursive: true });
  const prefix = setName === "cases" ? "" : `${setName}-`;
  const stem = `evals/results/${new Date().toISOString().slice(0, 10)}-${prefix}${part}`;
  writeFileSync(`${stem}.md`, lines.join("\n"));
  writeFileSync(`${stem}.json`, JSON.stringify(rows, null, 2));
  console.log(`${part}: ${passed}/${rows.length} passed. Table: ${stem}.md`);
}

const tools = await listTools();
console.log(`${tools.length} tools on ${url}.`);
if (!args.has("--live-only")) report("choice", await choiceOnly(tools));
if (!args.has("--choice-only")) report("live", await live(tools));
let dollars = 0;
for (const [model, u] of Object.entries(usage)) {
  const price = PRICE[model] ?? PRICE[SONNET]!;
  dollars += (u.input * price.input + u.output * price.output) / 1_000_000;
  console.log(`${model}: ${u.input} tokens in, ${u.output} out.`);
}
console.log(`About ${dollars.toFixed(2)} for this run.`);

if (args.has("--gate")) {
  const baseline = JSON.parse(readFileSync("evals/baseline.json", "utf8")) as Baseline;
  const failures = gateFailures(baseline, scores);
  if (failures.length > 0) {
    console.error(`Release blocked: ${failures.join("; ")}.`);
    process.exitCode = 1;
  } else {
    console.log("Release gate passed: no part is below its baseline.");
  }
}
