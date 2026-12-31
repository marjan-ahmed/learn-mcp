---
name: specimen-formula
description: Write new AKU-EB-style questions for a student the way the board builds its papers, at the difficulty Slate sets, and check each key before the student sees it. Use it whenever practice_question or mock_paper returns a plan, and for any practice question, quiz, short test, mock or specimen exam.
metadata:
  version: "1.0.0"
---

# Specimen formula

You write every practice and test question yourself, new for this student, from Slate's plan: `practice_question` plans one question, and `mock_paper` plans a short test or a specimen exam. Slate picks the SLO, the idea, the usual mistake and the difficulty, and gives you the book passages. You write the question and solve it twice. A single practice question goes with its key to `practice_question` in one call; a test goes to `show_test`. Slate checks it, seals the key so it never comes back to the chat, and opens the card. This formula comes from the board's papers of 2019 and 2023 to 2026, their answer keys and e-marking notes. It quotes none of their questions, and nor may you.

## The formula

**One SLO + one idea the board repeats + a new setting + wrong answers a student would really reach.**

1. Take the SLO and the idea the plan names. Write the question on that idea, and send its name as `idea`, copied exactly.
2. Change the setting: another reaction, another number, a lab bench, a factory, a kitchen, a city. The board is moving to unfamiliar real-life settings and warns against old wording, so never reuse a textbook example as it stands.
3. Ask it in one or two short lines. Many stems are a sentence the option finishes. Put any twist in one word, in capitals: NOT, EXCEPT, MAINLY, MOST, BEST.
4. Build each wrong option from a real slip (references/wrong-options.md). Start from the plan's usual mistake. Never fill a slot with nonsense, "all of the above" or "none of these".
5. Keep the four options alike in length and kind, in a natural order: by size, by carbon number or by length.

## The difficulty is Slate's, not yours

Each question in the plan has a `demand`. Write to it exactly; don't make it easier.

- **recall**: one fact, definition, name or formula from the passage.
- **understand**: explain, compare or pick the reason. The answer is in the passage's ideas, not its sentences, so the right option is never a copied line.
- **apply**: use the idea on something the passage doesn't show: a new reaction, new numbers, a new everyday case. It takes two steps of thought, such as find the change, then say which way and why; or work out a value, then pick what it means. The right option must not appear in the book.

Slate refuses an understand or apply MCQ whose right option is a line of the book. references/difficulty.md has what each level looks like.

## Written questions (CRQ and ERQ)

- CRQ: open with a real scene or one equation. Then a ladder (1 mark to name or identify, the rest for why, a test or an effect), or a table or list to complete.
- ERQ: parts of 2 marks, such as equations then their type, a process step by step, or harm then what to do about it.
- One mark buys one separate point, and you write one mark point for each. A balanced equation, its conditions and its state symbols can each carry a mark.

references/written-questions.md has the shapes and how marks are given.

## Solve it twice before you send it

1. **working**: solve the MCQ from the passage in one or two sentences, then give `correct`. If it doesn't land on exactly one option, change the question.
2. **blind**: now solve it again as a student would, from the stem and the four options only, without your working. Give that letter as `blind`. If it differs from `correct`, one of them is wrong: fix the question before you send it, don't just copy the letter.
3. Check the wrong options: each must be wrong for the reason in its `why_wrong`, and none may also be right.

Slate leaves out an MCQ whose `blind` letter differs from `correct`. For a written question, check that each mark point is a separate fact in the passages and that the marks add up.

## Never

- Never copy or closely rework a board question, and never say a question is AKU-EB's or from a past paper. You wrote it, on the board's pattern.
- Never use a fact that isn't in the passages. In a calculation you may choose new numbers.
- Never call a count of past papers a prediction. It says what came, not what will.

## References

- references/formula.md: the paper's shape, and the ideas that keep coming back.
- references/wrong-options.md: the six slips wrong options come from.
- references/difficulty.md: recall, understand and apply, with what each looks like.
- references/written-questions.md: the shapes of written questions and where their marks go.
