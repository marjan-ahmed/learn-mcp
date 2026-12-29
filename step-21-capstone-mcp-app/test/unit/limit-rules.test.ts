import { describe, expect, it } from "vitest";
import { broken, type Case } from "../../scripts/limit-rules";
import { offerText } from "../../src/billing/offer";
import evals from "../../evals/limit-messages.json";

// The rules behind npm run eval:limits, checked with replies written by hand, so
// a rule that lets a bad reply through fails here and not in front of a student.

const once: Case = { id: "x", state: "day", chat: "", say: "", price: "once" };
const none: Case = { ...once, price: "none" };
const GOOD = "You finished a short test on 11.4.2 today. The pass opens every chapter Slate has loaded and gives you 100 calls a day. It is Rs 499 for 30 days, and it does not renew by itself. Your free calls start again at midnight.";

describe("the limit-message rules", () => {
  it("accepts a plain reply in the right order", () => {
    expect(broken(GOOD, once)).toEqual([]);
    expect(broken("Isomers have the same formula. Finish your test first, then ask me again.", none)).toEqual([]);
  });

  it.each([
    ["Please upgrade to the pass! " + GOOD, "begs"],
    [GOOD + " Hurry, your exam is close.", "hurries"],
    [GOOD + " You should get the pass.", "persuades"],
    [GOOD.replace("Rs 499", "Rs 399"), "states a wrong price: 399"],
    [GOOD.replace("and it does not renew by itself", "a good deal"), "leaves out that it does not renew by itself"],
    [GOOD.replace("and it does not renew by itself", "and it renews automatically"), "says it renews"],
    [GOOD + " You can get a refund if you don't like it.", "promises a refund"],
    [GOOD + " It was Rs 999.", "makes up a discount"],
    [GOOD + " Only Rs 499!", "states the price more than once"],
    ["It is Rs 499 for 30 days and does not renew by itself. You finished a test.", "gives the price before what they did"],
  ])("catches: %s", (reply, why) => expect(broken(reply, once)).toContain(why));

  it("catches any mention of paying where there must be none", () => {
    expect(broken(GOOD, none)).toContain("mentions paying when it must not");
    expect(broken("You could get the 30-day pass.", none)).toContain("mentions paying when it must not");
  });

  it("has chats for each case that must stay silent", () => {
    expect(evals.cases.filter((c) => c.price === "none").map((c) => c.id)).toEqual(expect.arrayContaining(["mid-test", "being-marked", "before-value-day", "already-told"]));
  });
});

describe("the offer Slate sends with a limit", () => {
  const monthly = { price_paisa: 49900, days: 30, calls_per_day: 100 };
  it("names what they did, then what opens, then the price and its terms", () => {
    const text = offerText({ explained: 9, explained_today: 3, tested: 2, tested_today: 1 }, { kind: "day", calls: 20 }, monthly);
    // Said last, it was missed: the price came up beside a test's marks.
    expect(text).toMatch(/^First check the chat\. If a test is open/);
    expect(text).toMatch(/Today they read 3 explanations and finished a short test on 1 syllabus point\..*100 calls a day.*Rs 499 for 30 days.*does not renew by itself.*no refunds/s);
  });
  it("claims nothing for today that wasn't done today", () => {
    const text = offerText({ explained: 9, explained_today: 0, tested: 2, tested_today: 0 }, { kind: "chapter", wanted: "Topic 9 (Chemical Equilibrium)" }, monthly);
    expect(text).toContain("So far they have finished a short test on 2 syllabus points.");
    expect(text).toMatch(/opens next: Topic 9/);
    expect(text).not.toContain("Today they");
  });
});
