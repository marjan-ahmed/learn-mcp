// Book text or a student's answer, made safe to put between separator lines.
// A line in it that starts with dashes could pose as the end of the text or as
// the next citation, so those dashes become a bullet. Characters that can hide
// or reorder text go. In its own file, with no imports, because the citation
// eval runs it in Node.
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

export function fenced(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(INVISIBLE, " ").replace(/^[ \t]*[-\u2010-\u2015\u2212]{3,}/gm, "•");
}
