import { env } from "cloudflare:workers";
import { McpServer, type ScopeChallengeHandler } from "@modelcontextprotocol/server";
import { argKeysOf, auditCaller, classify, writeAudit } from "./audit";
import { planCheck } from "./billing/enforce";
import { classLock } from "./class-lock";
import { verifyRequestState } from "./confirm";
import { INSTRUCTIONS } from "./instructions";
import { errorType, withSpan } from "./observability";
import { registerPrompts } from "./prompts";
import { registerReferenceResources } from "./resources";
import { readScope } from "./scope";
import { skills } from "./skills";
import { registerCheckAnswer } from "./tools/check-answer";
import { registerFindSlo } from "./tools/find-slo";
import { registerListSlos } from "./tools/list-slos";
import { registerMarkPaper } from "./tools/mark-paper";
import { registerMockPaper } from "./tools/mock-paper";
import { registerPracticeQuestion } from "./tools/practice-question";
import { registerRevisionPlan } from "./tools/revision-plan";
import { registerSaveAnswers } from "./tools/save-answers";
import { registerRevealAnswers } from "./tools/reveal-answers";
import { registerSavePractice } from "./tools/save-practice";
import { registerShowTest } from "./tools/show-test";
import { registerStoredPaper } from "./tools/stored-paper";
import { registerSearchBooks } from "./tools/search-books";
import { registerToday } from "./tools/today";
import { registerDeleteMyData } from "./tools/delete-my-data";
import { registerDrawForSlo, registerSloDrawing } from "./tools/draw-for-slo";
import { registerDrawSlo } from "./tools/draw-slo";
import { registerDrawVisual } from "./tools/draw-visual";
import { registerDrawingGuide } from "./tools/drawing-guide";
import { registerExplainSlo } from "./tools/explain-slo";
import { registerMyMistakes } from "./tools/my-mistakes";
import { registerMyProgress } from "./tools/my-progress";
import { registerPlanTools } from "./tools/plan";
import { registerProfileTools } from "./tools/profile";
import { rateLimit } from "./tools/rate-limit";
import { registerWidgetResources } from "./ui/widgets";

// Which scope each method that is not a tool needs. The SDK's own resolver
// covers what was registered with a scopeChallenge; widget pages were not.
const NON_TOOL_SCOPES: Record<string, ScopeChallengeHandler> = {
  "resources/list": readScope(),
  "resources/read": readScope(),
  "prompts/get": readScope(),
  "skills/list": readScope(),
  "skills/get": readScope(),
};

// One wrapper around every tool's handler, put in place before any tool
// registers (registerAppTool calls registerTool too), so no tool can be added
// without it. For each call it:
//   1. counts the call against the caller's rate limit, and refuses with a
//      clear, recoverable error when it is used up (the tool doesn't run);
//   2. keeps a student to their own class and subjects (src/class-lock.ts),
//      then checks the plan: the calls left today, and whether the chapter is
//      included (src/billing/enforce.ts);
//   3. runs the tool;
//   4. writes one audit row (src/audit.ts), never holding a value.
// The SDK checks scopes and the input schema before this runs, so a call
// refused there never reaches a tool and has no row.
function limitAndAudit(server: McpServer): void {
  // `any`: registerTool is a set of generic overloads; this wrapper passes
  // every argument through unchanged and only wraps the handler.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const register = server.registerTool.bind(server) as (...a: any[]) => unknown;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (server as any).registerTool = (name: string, config: any, handler: (...a: unknown[]) => unknown) => {
    const kind = config?.annotations?.readOnlyHint === true ? "read" : "write";
    const run = async (...a: unknown[]) => {
      const started = Date.now();
      const row = { ...auditCaller(), tool: name, argKeys: a.length > 1 ? argKeysOf(a[0]) : [] };
      let result: unknown;
      try {
        result = await rateLimit(kind, name);
        if (!result) {
          const lock = await classLock(name, a.length > 1 ? a[0] : {});
          if (lock.refused) result = lock.refused;
          else {
            const input = a.length > 1 ? [lock.args, ...a.slice(1)] : a;
            const gate = await planCheck(name, a.length > 1 ? lock.args : {});
            result = gate.refused ?? (await handler(...input));
            if (gate.note) result = withNote(result, gate.note);
          }
        }
      } catch (err) {
        await writeAudit({ ...row, outcome: "error", code: "exception", errorType: errorType(err), durationMs: Date.now() - started });
        throw err;
      }
      await writeAudit({ ...row, ...classify(result), durationMs: Date.now() - started });
      return result;
    };
    return register(name, config, (...a: unknown[]) => withSpan(`tool ${name}`, { "mcp.tool": name }, () => run(...a)));
  };
}

// Adds a line for the model to a tool's answer.
function withNote(result: unknown, note: string): unknown {
  const r = result as { content?: unknown[] } | null;
  return r && Array.isArray(r.content) ? { ...r, content: [...r.content, { type: "text", text: note }] } : result;
}

// The factory the handler calls on every request. It builds a brand-new
// McpServer each time, so nothing from one request can leak into another.
export function createServer(): McpServer {
  const server = new McpServer(
    { name: "slate", version: "0.1.0" },
    // Every echoed requestState is checked by the SDK BEFORE any handler runs:
    // HMAC, expiry and the bind tag (org, user, method). See src/confirm.ts.
    {
      requestState: { verify: verifyRequestState },
      instructions: INSTRUCTIONS,
    },
  );
  limitAndAudit(server);

  // Content tools read approved passages. The others act only on the signed-in
  // person's own records.
  registerProfileTools(server);
  registerListSlos(server);
  registerFindSlo(server);
  registerExplainSlo(server);
  registerSearchBooks(server);
  registerDrawingGuide(server);
  registerDrawVisual(server);
  registerDrawForSlo(server);
  registerSloDrawing(server);
  registerDrawSlo(server);
  registerPracticeQuestion(server);
  registerCheckAnswer(server);
  registerMockPaper(server);
  registerShowTest(server);
  registerSavePractice(server);
  registerRevealAnswers(server);
  registerSaveAnswers(server);
  // Papers from stored questions, the board's own among them. Off until AKU-EB
  // allows its questions to be shown (cloudflare.config.ts).
  if ((env.STORED_PAPERS as string) === "on") registerStoredPaper(server);
  registerMarkPaper(server);
  registerRevisionPlan(server);
  registerToday(server);
  registerMyProgress(server);
  registerMyMistakes(server);
  registerDeleteMyData(server);
  registerPlanTools(server);

  registerWidgetResources(server);
  registerReferenceResources(server);
  registerPrompts(server);
  // The examiner and drawing skills (Skills over MCP): skills/list, skills/get and their files.
  skills.attach(server);

  // Run the scope check for the non-tool methods too, by wrapping the resolver
  // the SDK put on this server.
  const sdkScopeChallenge = server.resolveScopeChallenge;
  server.resolveScopeChallenge = (context) => sdkScopeChallenge(context) ?? NON_TOOL_SCOPES[context.request.method]?.(context);
  return server;
}
