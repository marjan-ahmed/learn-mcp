import { describe, expect, it } from "vitest";
import { KEY_TTL_SECONDS, openKey, sealKey, type Key } from "../../src/live-key";
import { nearestLine, ready, type Written } from "../../src/live-test";

// The key of a question the assistant wrote is sealed so it never comes back to the
// chat; only the card opens it, for the same person and test, before it expires.
const SECRET = "test-only-live-key-secret";
const ann = { orgId: "org-ann", userId: "user-ann" };
const bob = { orgId: "org-bob", userId: "user-bob" };
const keys: Key[] = [{ correct: "C", working: "Heat moves the balance to the left.", why_wrong: ["Wrong way.", "No change.", null, "Not a catalyst."], points: [], quote: "an increase in temperature" }];

describe("the sealed key", () => {
  it("opens for the same person and test, and reads as nothing to anyone else", async () => {
    const sealed = await sealKey(SECRET, ann, "test-1", keys);
    expect(sealed).not.toMatch(/Heat moves|Wrong way|"C"|correct/);
    expect(await openKey(SECRET, ann, "test-1", sealed)).toEqual(keys);
    expect(await openKey(SECRET, bob, "test-1", sealed)).toBeNull();
    expect(await openKey(SECRET, { ...ann, userId: "user-other" }, "test-1", sealed)).toBeNull();
    expect(await openKey(SECRET, ann, "test-2", sealed)).toBeNull();
    expect(await openKey("another-secret", ann, "test-1", sealed)).toBeNull();
  });

  it("refuses a changed seal, rubbish and an expired one", async () => {
    const now = Date.now();
    const sealed = await sealKey(SECRET, ann, "test-1", keys, now);
    const flipped = `${sealed.slice(0, 20)}${sealed[20] === "A" ? "B" : "A"}${sealed.slice(21)}`;
    expect(await openKey(SECRET, ann, "test-1", flipped)).toBeNull();
    expect(await openKey(SECRET, ann, "test-1", "not-a-seal")).toBeNull();
    expect(await openKey(SECRET, ann, "test-1", sealed, now + (KEY_TTL_SECONDS - 60) * 1000)).toEqual(keys);
    expect(await openKey(SECRET, ann, "test-1", sealed, now + (KEY_TTL_SECONDS + 60) * 1000)).toBeNull();
  });

  it("is new each time, so two seals of one key don't match", async () => {
    expect(await sealKey(SECRET, ann, "test-1", keys)).not.toBe(await sealKey(SECRET, ann, "test-1", keys));
  });
});

describe("a practice question sent without a quote", () => {
  const passages = ["Le Chatelier's principle says a system at equilibrium opposes a change. An increase in temperature favours the endothermic direction. A catalyst does not change the position of equilibrium."];
  const q: Written = {
    slo: "9.2.1", type: "mcq", demand: "apply", marks: 1,
    stem: "A factory heats an exothermic equilibrium mixture. Which way does the position move?",
    options: [{ text: "To the right" }, { text: "No change" }, { text: "To the left, the endothermic direction" }, { text: "It depends on the catalyst" }],
    working: "Raising temperature favours the endothermic direction, the reverse reaction.", correct: "C", blind: "C",
  };

  it("gets the nearest line of the book", () => {
    expect(nearestLine(q, passages)).toBe("An increase in temperature favours the endothermic direction.");
  });

  it("is still checked, and is kept with that line", () => {
    const { questions, left } = ready([q], new Map([["9.2.1", passages]]));
    expect(left).toEqual([]);
    expect(questions[0]!.quote).toBe("An increase in temperature favours the endothermic direction.");
    expect(ready([{ ...q, blind: "A" }], new Map([["9.2.1", passages]])).left[0]).toContain("gives A, but the key says C");
    // A quote that is given must still be in the book.
    expect(ready([{ ...q, quote: "heat always moves equilibrium to the right" }], new Map([["9.2.1", passages]])).left[0]).toContain("not in the passages");
  });
});
