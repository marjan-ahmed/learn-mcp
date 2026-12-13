// Splitting a policy document into one passage per rule (book lesson 19.13).
//
// The citation an answer gives has to be checkable: "discounts, line 4" only
// helps if line 4 of the file the learner can open really is that rule. So a
// passage keeps the LINE NUMBER where its rule starts, counted in the original
// file, and the rule keeps its own numbering as written.
//
// Shared by both writers of passages:
//   scripts/embed-policies.ts   loading the policies in policies/ (prompt 4)
//   src/tools/add-policy-document.ts  an admin adding a document later (prompt 6)
// Both must split the same way, or a citation would depend on who wrote the row.

export type Rule = {
  /** 1-based line in the document the rule started on. */
  line: number;
  /** The rule as written, numbering included. */
  content: string;
};

export type SplitDocument = {
  /** The document's title, from its first `# ` line, or null if it has none. */
  title: string | null;
  rules: Rule[];
};

// A rule starts at a line like "1. ..." or "2) ...". Anything else that is
// not blank and not a heading continues the rule before it, so a rule wrapped
// over two lines is still one passage.
const RULE_START = /^\s*(\d+)[.)]\s+(.*)$/;
const HEADING = /^\s*#{1,6}\s+\S/;

export function splitIntoRules(markdown: string): SplitDocument {
  const lines = markdown.split(/\r?\n/);
  const rules: Rule[] = [];
  let title: string | null = null;
  let open: Rule | null = null;

  for (const [index, line] of lines.entries()) {
    const number = index + 1;

    if (title === null) {
      const heading = /^\s*#\s+(.+?)\s*$/.exec(line);
      if (heading) title = heading[1];
    }

    const start = RULE_START.exec(line);
    if (start) {
      open = { line: number, content: line.trim() };
      rules.push(open);
      continue;
    }

    // A blank line or a heading ends the current rule: what follows is a new
    // section or a note, not part of the rule above it.
    if (line.trim() === "" || HEADING.test(line)) {
      open = null;
      continue;
    }

    if (open) open.content += ` ${line.trim()}`;
  }

  return { title, rules };
}

/** The document id for a policy file: its filename without the extension. */
export function documentIdFromFilename(filename: string): string {
  return filename.replace(/\.[^.]+$/, "");
}
