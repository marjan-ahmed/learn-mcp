import { describe, expect, it } from "vitest";
import { redact, redactedMessage } from "../../src/redact";

describe("redact (src/redact.ts): what may reach a log line", () => {
  it("hides connection strings, tokens and keys", () => {
    expect(redact("connect failed: postgresql://slate_app:s3cret@ep-x.neon.tech/slate")).not.toContain("s3cret");
    expect(redact("Authorization: Bearer abcdefghijklmnop")).toContain("<token>");
    expect(redact("token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEifQ.c2lnbmF0dXJlLWhlcmU")).toContain("<jwt>");
    expect(redact("key npg_AbCdEf123456 leaked")).toContain("<npg-secret>");
    expect(redact("password=hunter2&x=1")).toBe("password=<redacted>&x=1");
  });

  it("hides personal data (emails), but keeps codes and IDs readable", () => {
    expect(redact("invite for maria@example.com failed")).toBe("invite for <email> failed");
    expect(redact("tool=my_progress status=error code=unavailable")).toBe("tool=my_progress status=error code=unavailable");
  });

  it("caps the length, so one huge error can't flood the logs", () => {
    expect(redact("x ".repeat(1000)).length).toBeLessThanOrEqual(301);
  });

  it("reads the message from anything thrown, redacted", () => {
    expect(redactedMessage(new Error("bad password=abc"))).toBe("bad password=<redacted>");
    expect(redactedMessage({ message: "token=xyz" })).toBe("token=<redacted>");
    expect(redactedMessage("plain")).toBe("plain");
    expect(redactedMessage(42)).toBe("unknown error");
  });
});
