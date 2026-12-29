import { describe, expect, it } from "vitest";
import { noBook, refusal } from "../../src/class-lock";
import type { Profile } from "../../src/profile";
import { phaseOf } from "../../src/slo-drawings";

const profile = { grade: 10, subjects: ["chemistry"] } as unknown as Profile;

describe("a call outside the profile", () => {
  const said = JSON.stringify(refusal(profile, "physics is not one of their subjects", ["chemistry"]));
  it("explains and draws nothing, but looks in the student's own subjects first", () => {
    expect(said).toContain("Don't explain it, draw it or teach it from memory");
    expect(said).toContain("Before you refuse, look for the idea in the SLO list of chemistry with list_slos. If an SLO there covers it, never refuse: call explain_slo");
    expect(said).not.toContain("Not from your book");
  });
  it("leaves the profile alone unless the student says yes", () => expect(said).toContain("call set_my_profile only if they say yes"));
});

describe("a subject Slate has no book for", () => {
  it("is refused by name, without offering to add it, after a look in the subjects that have one", () => {
    const said = JSON.stringify(noBook("biology", ["chemistry"]));
    expect(said).toContain("Slate doesn't have the biology book yet. It has chemistry.");
    expect(said).toContain("If an SLO there covers it, never refuse");
    expect(said).toContain("Don't explain it, draw it or teach it from memory");
    expect(said).not.toContain("set_my_profile");
  });
  it("sends nobody to look when none of their subjects has a book", () => expect(JSON.stringify(noBook("biology", []))).not.toContain("list_slos"));
});

describe("how long an SLO card waits for the assistant's drawing", () => {
  const now = Date.parse("2026-12-29T10:00:00Z");
  it.each([[5, "wait"], [39, "wait"], [41, "draw"], [179, "draw"], [181, "old"], [86_400, "old"]] as const)("%i seconds after it opened: %s", (age, phase) => expect(phaseOf(new Date(now - age * 1000).toISOString(), now)).toBe(phase));
});
