import { describe, expect, it } from "vitest";
import livePaper from "../dist/widgets/live-paper.html";
import mockPaper from "../dist/widgets/mock-paper.html";
import practice from "../dist/widgets/practice.html";
import progress from "../dist/widgets/progress.html";
import sloCard from "../dist/widgets/slo-card.html";
import visual from "../dist/widgets/visual.html";

// Claude's directory reads every page an app shows in the chat and refuses the
// server if one is 2048 KB or more, or if together they reach 2 MB, or if they
// look like they take payment. 1,900,000 leaves room before the real limit.
const pages = { livePaper, mockPaper, practice, progress, sloCard, visual };
const bytes = (s: string) => new TextEncoder().encode(s).length;

describe("widget pages fit the directory's limits", () => {
  it("are under 1.9 MB together", () => {
    expect(Object.values(pages).reduce((sum, html) => sum + bytes(html), 0)).toBeLessThan(1_900_000);
  });

  it.each(Object.entries(pages))("%s has no payment form, card field or checkout wording", (_name, html) => {
    expect(html).not.toMatch(/cc-number|cardnumber|PaymentRequest|js\.stripe\.com|checkout|upgrade the plan|Stripe page/i);
  });
});
