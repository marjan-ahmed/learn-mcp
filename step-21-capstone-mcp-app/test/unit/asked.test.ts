import { describe, expect, it } from "vitest";
import { askedLine } from "../../src/asked";

describe("how often an idea was asked", () => {
  it("reads as a count with its years, and as nothing where there is no record", () => {
    expect(askedLine({ times: 4, years: [2026, 2025, 2023, 2022] })).toBe("asked 4 times: 2026, 2025, 2023, 2022");
    expect(askedLine({ times: 1, years: [2019] })).toBe("asked once: 2019");
    expect(askedLine(null)).toBe("");
  });
});
