/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

// No teacher has checked Slate's questions, keys, mark points or counts. Cards no
// longer say "not checked by a teacher" (the owner's decision), so nothing may say
// the opposite either: every line a student or an assistant could read is searched
// for a claim that a teacher checked, approved or reviewed something.

const files = {
  ...import.meta.glob("../../src/**/*.{ts,tsx,md}", { query: "?raw", import: "default", eager: true }),
  ...import.meta.glob("../../widgets/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }),
} as Record<string, string>;

// "checked by a teacher", "teacher-checked", "a teacher approved", "reviewed by teachers"...
const CLAIM = /\b(?:checked|approved|reviewed|verified|vetted)\s+by\s+(?:a\s+|the\s+|your\s+|our\s+)?teachers?\b|\bteacher[- ](?:checked|approved|reviewed|verified)\b|\bteachers?\s+(?:has\s+|have\s+)?(?:checked|approved|reviewed|verified)\b/i;
// A line that says it hasn't happened is honest, not a claim.
const DENIES = /\b(?:not|no|never|nobody|hasn't|haven't|isn't|without|until|before|yet)\b/i;

// The "not checked by a teacher" labels the owner asked to take off the student's cards.
const LABEL = /not (?:yet )?checked by a teacher|no teacher has checked them|a teacher hasn't approved/i;
const STUDENT_FACING = (path: string) => path.includes("/widgets/") || path.endsWith("/src/content.ts");

describe("teacher checks", () => {
  it("has files to read", () => {
    expect(Object.keys(files).length).toBeGreaterThan(50);
  });

  it("never claims a teacher checked anything", () => {
    const claims = Object.entries(files).flatMap(([path, text]) =>
      text.split("\n").flatMap((line, i) => (CLAIM.test(line) && !DENIES.test(line) ? [`${path}:${i + 1}: ${line.trim()}`] : [])),
    );
    expect(claims).toEqual([]);
  });

  it("shows no 'not checked by a teacher' label on the student's cards", () => {
    const labels = Object.entries(files)
      .filter(([path]) => STUDENT_FACING(path))
      .flatMap(([path, text]) => text.split("\n").flatMap((line, i) => (LABEL.test(line) ? [`${path}:${i + 1}`] : [])));
    expect(labels).toEqual([]);
  });

  it("catches a claim when there is one", () => {
    expect(CLAIM.test("Every question is checked by a teacher.") && !DENIES.test("Every question is checked by a teacher.")).toBe(true);
    expect(CLAIM.test("Teacher-approved keys")).toBe(true);
    expect(DENIES.test("No teacher has checked them yet.")).toBe(true);
  });
});
