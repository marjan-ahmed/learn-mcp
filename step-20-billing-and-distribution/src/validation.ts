import { z } from "zod";

// Step 16 (risk R8 in SECURITY.md): shared rules for free text a tool accepts.
//
// Every other input is already an enum, a bounded number, a date, a UUID or an
// email. Free text is the one place a caller can send anything, so it gets the
// same three checks everywhere:
//   - trimmed, and not empty once trimmed ("   " is not a search);
//   - a length limit;
//   - no control characters (NUL, escape sequences, bidi overrides...). They
//     have no business in a search or a document, can hide text from the
//     person reading it, and are a classic way to smuggle instructions past a
//     reviewer. A newline and a tab are allowed only where multi-line text is.
// refine, not regex: a regex would become a "pattern" in the tool's JSON
// Schema, and some clients reject unfamiliar patterns (see src/playbook.ts).

// C0 controls except tab/newline/carriage return, DEL, C1 controls, and the
// Unicode bidi and zero-width format characters.
const CONTROL_SINGLE_LINE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
const CONTROL_MULTI_LINE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;

export function hasControlCharacters(text: string, multiLine = false): boolean {
  return (multiLine ? CONTROL_MULTI_LINE : CONTROL_SINGLE_LINE).test(text);
}

// One line of free text: a search, a question.
export function singleLineText(max: number) {
  return z
    .string()
    .trim()
    .min(1, "Must not be empty.")
    .max(max)
    .refine((s) => !hasControlCharacters(s), "Must be plain text on one line, with no control characters.");
}

// A whole document (Markdown): newlines and tabs allowed, other controls not.
export function multiLineText(max: number) {
  return z
    .string()
    .min(1)
    .max(max)
    .refine((s) => s.trim().length > 0, "Must not be empty.")
    .refine((s) => !hasControlCharacters(s, true), "Must be plain text, with no control characters.");
}
