import { z } from "zod";

// How a subject says what its examiners expect. The engine (mark.ts) knows the
// checks below and no subject. Each subject picks the checks it wants in the
// "marking" part of its subject.json, says which kinds of point they apply to,
// and words them for the student. A check a subject doesn't list isn't applied.

const id = z.string().regex(/^[a-z][a-z0-9-]*$/);
const kind = z.string().regex(/^[a-z][a-z_]*$/);
const base = { id, text: z.string().min(1).max(300) };
const words = z.array(z.string().min(1)).min(1);

export const MarkingRule = z.discriminatedUnion("check", [
  /** One mark for each different point, and an any-N group stops at N. */
  z.strictObject({ ...base, check: z.literal("distinct") }),
  /** The same words can't earn two points of one group. */
  z.strictObject({ ...base, check: z.literal("repeat") }),
  /** Advice for the judge only: nothing scores without a matching point. */
  z.strictObject({ ...base, check: z.literal("length") }),
  /** An answer to another question scores zero. */
  z.strictObject({ ...base, check: z.literal("off_target") }),
  /** The answer must use the question's own compound, reactants or case. */
  z.strictObject({ ...base, check: z.literal("own_terms") }),
  /** The words a point lists under "needs" must be there. With kinds, only for those. */
  z.strictObject({ ...base, check: z.literal("needs"), kinds: z.array(kind).min(1).optional() }),
  /** One kind counts only once another is earned: balancing after formulas. */
  z.strictObject({ ...base, check: z.literal("after"), kind, first: kind }),
  /** The answer must show one of the accepted written forms exactly. */
  z.strictObject({ ...base, check: z.literal("form"), kinds: z.array(kind).min(1) }),
  /** If only this kind is earned, the score stops at this share of the marks. */
  z.strictObject({ ...base, check: z.literal("only_kind"), kind, command_words: words, share: z.number().gt(0).lt(1) }),
  /** These kinds count together or not at all. */
  z.strictObject({ ...base, check: z.literal("together"), kinds: z.array(kind).min(2), command_words: words }),
  /** A statement that contradicts the point cancels it. */
  z.strictObject({ ...base, check: z.literal("contradiction") }),
  /** A wrong earlier result, used correctly, still earns the later point. */
  z.strictObject({ ...base, check: z.literal("carry") }),
  /** A wrong tick takes marks away, never below zero. */
  z.strictObject({ ...base, check: z.literal("ticks"), kind }),
  /** Any listed alternative earns the point. */
  z.strictObject({ ...base, check: z.literal("accept") }),
  /** An answer the scheme rejects loses the point. */
  z.strictObject({ ...base, check: z.literal("reject") }),
]);
export type MarkingRule = z.infer<typeof MarkingRule>;

/** A mistake students often make. `topic` and `slos` say where to look for it. */
export const Trap = z.strictObject({ id, topic: z.number().int().positive(), slos: z.array(z.string()).default([]), text: z.string().min(1).max(300), fix: z.string().min(1).max(300) });
export type Trap = z.infer<typeof Trap>;

export const MarkingConfig = z
  .strictObject({ written_by: z.string().min(1), rules: z.array(MarkingRule), traps: z.array(Trap) })
  .refine((m) => new Set(m.rules.map((r) => r.id)).size === m.rules.length && new Set(m.traps.map((t) => t.id)).size === m.traps.length, "Rule and trap ids must be unique.");
export type MarkingConfig = z.infer<typeof MarkingConfig>;

export const NO_RULES: MarkingConfig = { written_by: "nobody", rules: [], traps: [] };
