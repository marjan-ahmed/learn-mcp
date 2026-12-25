// Step 16 (SECURITY.md R1): names and other text in a tool result come from
// stored records, imports and other people, so the widgets treat them as data.
//
// React already escapes everything rendered as {text}: "<script>" in a
// customer name shows as those characters and never runs. The widgets never
// use dangerouslySetInnerHTML, innerHTML or a link built from record text,
// and must not start to. What escaping doesn't cover is text that LOOKS
// different from what it is: bidi overrides (U+202E) that reverse a name, and
// zero-width or control characters that hide part of it. plain() removes
// those and caps the length, for every record value a widget shows.

const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

export function plain(value: unknown, max = 120): string {
  const text = String(value ?? "").replace(INVISIBLE, " ").trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
