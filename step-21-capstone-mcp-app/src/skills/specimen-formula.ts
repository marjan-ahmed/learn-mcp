import skill from "./specimen-formula/SKILL.md?raw";
import difficulty from "./specimen-formula/references/difficulty.md?raw";
import formula from "./specimen-formula/references/formula.md?raw";
import written from "./specimen-formula/references/written-questions.md?raw";
import wrong from "./specimen-formula/references/wrong-options.md?raw";

// The specimen-formula skill: how to write a question the way AKU-EB builds its
// papers, at the difficulty Slate's plan sets. One source for everything that writes
// questions: skills/list serves it to apps that read skills, and mock_paper and
// practice_question carry it in their results for apps that don't (ChatGPT), so the
// model has the same formula either way. It quotes no board question.

export const SPECIMEN_FORMULA = "specimen-formula";

export const specimenFormulaFiles: Record<string, string> = {
  "SKILL.md": skill,
  "references/formula.md": formula,
  "references/wrong-options.md": wrong,
  "references/difficulty.md": difficulty,
  "references/written-questions.md": written,
};

// What a plan carries: the skill without its front matter, then the references
// a writer needs every time. The paper's shape stays in the skill's files.
export function formulaForPlan(): string {
  return [skill.replace(/^---[\s\S]*?---\s*/, ""), wrong, difficulty, written].map((t) => t.trim()).join("\n\n");
}
