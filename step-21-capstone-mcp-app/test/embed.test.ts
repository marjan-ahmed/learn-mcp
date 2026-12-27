// The embedder, tested without a network.
//
// These tests run with EMBEDDER=test and remoteBindings off (vitest.config.ts),
// so they prove the plumbing: the right width, the right model name and a loud
// failure when a vector would not fit. They don't measure model quality.
import { describe, expect, it } from "vitest";
import {
  EMBED_DIMENSIONS,
  EMBED_MODEL,
  TEST_EMBED_MODEL,
  checkVectors,
  embed,
  embeddingModel,
  testEmbed,
} from "../src/embed";

const cosine = (a: number[], b: number[]): number => {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot; // both vectors are already unit length
};

describe("test embedder", () => {
  it("returns 1,024 numbers for every text, the same every time", () => {
    const [first] = testEmbed(["How much of a discount can I give on this order?"]);
    expect(first).toHaveLength(EMBED_DIMENSIONS);
    expect(first.every((n) => Number.isFinite(n))).toBe(true);
    expect(testEmbed(["How much of a discount can I give on this order?"])[0]).toEqual(first);
  });

  it("puts texts that share words closer than texts that do not", () => {
    const [question, sameSubject, unrelated] = testEmbed([
      "What discount can a manager approve on a large order?",
      "A manager may discount up to 25 percent on one order.",
      "Goods may be returned within 14 days with the receipt.",
    ]);
    expect(cosine(question, sameSubject)).toBeGreaterThan(cosine(question, unrelated));
  });

  it("scores identical text at 1", () => {
    const [a, b] = testEmbed(["The same sentence twice.", "The same sentence twice."]);
    expect(cosine(a, b)).toBeCloseTo(1, 10);
  });

  it("refuses empty text instead of embedding nothing", () => {
    expect(() => testEmbed(["  "])).toThrow(/empty text/);
    expect(() => testEmbed([])).toThrow(/no text/);
  });
});

describe("which model a vector belongs to", () => {
  it("names bge-m3 unless the test embedder is selected", () => {
    expect(embeddingModel({})).toBe(EMBED_MODEL);
    expect(embeddingModel({ EMBEDDER: "workers-ai" })).toBe(EMBED_MODEL);
    expect(embeddingModel({ EMBEDDER: "test" })).toBe(TEST_EMBED_MODEL);
  });

  it("embeds with the test embedder when EMBEDDER=test", async () => {
    const vectors = await embed({ EMBEDDER: "test" }, ["a manager may discount up to 10 percent"]);
    expect(vectors).toHaveLength(1);
    expect(vectors[0]).toHaveLength(EMBED_DIMENSIONS);
  });

  it("fails with a clear message when the AI binding is missing", async () => {
    await expect(embed({}, ["a manager may discount up to 10 percent"])).rejects.toThrow(/AI binding is missing/);
  });
});

describe("checkVectors", () => {
  const texts = ["one", "two"];

  it("accepts a reply of the right shape", () => {
    const vectors = Array.from({ length: 2 }, () => Array.from({ length: EMBED_DIMENSIONS }, () => 0.5));
    expect(checkVectors(EMBED_MODEL, texts, { data: vectors })).toEqual(vectors);
  });

  it("refuses a vector of the wrong width, naming the model and the text", () => {
    const narrow = [Array.from({ length: 768 }, () => 0.5), Array.from({ length: EMBED_DIMENSIONS }, () => 0.5)];
    expect(() => checkVectors(EMBED_MODEL, texts, { data: narrow })).toThrow(/768 numbers at position 0.*vector\(1024\)/s);
  });

  it("refuses the wrong number of vectors", () => {
    const one = [Array.from({ length: EMBED_DIMENSIONS }, () => 0.5)];
    expect(() => checkVectors(EMBED_MODEL, texts, { data: one })).toThrow(/1 vector\(s\) for 2 text/);
  });

  it("refuses a reply that is not a data array", () => {
    expect(() => checkVectors(EMBED_MODEL, texts, { result: [] })).toThrow(/no "data" array/);
    expect(() => checkVectors(EMBED_MODEL, texts, null)).toThrow(/no "data" array/);
  });
});
