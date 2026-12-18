import { describe, expect, it } from "vitest";
import { confirmationCodeIn } from "../../widgets/shared/confirmation";

// The report panel reads the one-time PUBLISH code from approve_report's first
// answer (widgets/shared/confirmation.ts). The second case is ChatGPT's real
// shape from the step 19 eval: the answer thrown as an error, quotes escaped.
describe("confirmationCodeIn", () => {
  it("reads the code from a plain result", () => {
    expect(confirmationCodeIn('Nothing has changed yet. ... plus confirmation_token="C83B-8V5J" and confirm_text set to what they typed.')).toBe("C83B-8V5J");
  });

  it("reads it from ChatGPT's thrown error, with the quotes escaped", () => {
    const thrown =
      '{"detail":"Error code: INVALID_ARGUMENT; Error: RuntimeException: Error calling MCP tool: [TextContent(type=\'text\', ' +
      "text='Nothing has changed yet. ... plus confirmation_token=\\\"C83B-8V5J\\\" and confirm_text set to what they typed.')]\"}";
    expect(thrown).toContain('\\"C83B-8V5J\\"');
    expect(confirmationCodeIn(thrown)).toBe("C83B-8V5J");
  });

  it("finds nothing in an answer without a code", () => {
    expect(confirmationCodeIn("Only a company admin can approve a report.")).toBeUndefined();
    expect(confirmationCodeIn('confirmation_token="<code>"')).toBeUndefined();
  });
});
