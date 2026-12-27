import { describe, expect, it } from "vitest";
import { ProfileInputSchema, ProfileSchema } from "../../src/profile";
import { weakest } from "../../src/revision";

const slo = (name: string, percent: number | null, weight = 1) => ({ name, attempts: percent === null ? 0 : 1, percent, weight });

describe("weakest", () => {
  it("lists SLOs never practised first, then the lowest marks", () => {
    const all = [slo("good", 90), slo("zero", 0), slo("new", null), slo("half", 50)];
    expect(weakest(all, 3).map((s) => s.name)).toEqual(["new", "zero", "half"]);
  });

  it("puts the one worth more first among equals, and keeps the given order otherwise", () => {
    const all = [slo("a", null), slo("b", null), slo("heavy", null, 5)];
    expect(weakest(all, 3).map((s) => s.name)).toEqual(["heavy", "a", "b"]);
  });

  it("gives what there is, and leaves the list it was given alone", () => {
    const all = [slo("good", 90), slo("new", null)];
    expect(weakest(all, 3)).toHaveLength(2);
    expect(all[0]!.name).toBe("good");
    expect(weakest([], 3)).toEqual([]);
  });
});

describe("an exam date", () => {
  const profile = { grade: 10, subjects: ["chemistry"] };
  const day = (fromToday: number) => new Date(Date.now() + fromToday * 86_400_000).toISOString().slice(0, 10);
  const accepts = (exam_date: string) => ProfileInputSchema.safeParse({ ...profile, exam_date }).success;

  it("must be after today, written YYYY-MM-DD, and may be left out", () => {
    expect(accepts(day(1))).toBe(true);
    expect(accepts(day(0))).toBe(false);
    expect(accepts(day(-1))).toBe(false);
    expect(accepts("20/04/2099")).toBe(false);
    expect(ProfileInputSchema.safeParse(profile).success).toBe(true);
  });

  it("may have passed once it is saved", () => {
    expect(ProfileSchema.safeParse({ ...profile, exam_date: day(-30) }).success).toBe(true);
  });
});
