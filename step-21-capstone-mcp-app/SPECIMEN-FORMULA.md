# How AKU-EB builds a Class X Chemistry paper

The board keeps the same ideas and changes the setting. Of the 40 MCQs in 2026, 9 came back almost word for word from 2024 or 2025. The rest mostly ask an old idea with a new reaction.

This comes from the papers of 2019 and 2023 to 2026, their answer keys and e-marking notes, and the 2027 model papers. The 2020 to 2022 papers aren't in the folder. No question of the board's is quoted here.

## The formula

**One SLO + one idea that repeats + a new setting + three wrong answers a student would really reach.**

1. Pick one SLO, and an idea the board has asked before.
2. Change the setting: another reaction, another number, a lab bench, a factory, a kitchen.
3. Ask it in one or two short lines. Many stems are a sentence the option finishes.
4. Build each wrong option from a real slip (see below). Never fill a slot with nonsense.
5. Put the four options in a natural order: by size, by carbon number or by length.

The twist sits in step 2 or in one word. Capitals mark that word: NOT, EXCEPT, MAINLY, MOST, BEST.

## Shape of the paper

| Part | Questions | Marks | Time |
| --- | --- | --- | --- |
| Paper I, MCQ | 5 from each of topics 9 to 16 | 40 | 70 min |
| Paper II, short answers | Topic 9 (4 marks), topics 11, 13 and 15 (3 each) | 13 | 110 min for all of Paper II |
| Paper II, long answers | Topic 10 or 12, then topic 14 or 16 (6 each) | 12 | |

The 2019 paper used an older shape: 25 MCQs and 10 written questions.

Most MCQs test understanding. About 7 to 10 of the 40 are plain recall, and 6 to 10 ask the student to apply.

## Where the wrong options come from

| Trap | Example in our own words |
| --- | --- |
| Opposite direction | Heat favours the exothermic side |
| Right idea, one wrong step | The coefficient stays inside the Kc bracket; pOH is given as pH |
| Close neighbour | A vitamin or a pollutant from the same group |
| Off by a little | A formula two hydrogens out, or a chain numbered from the wrong end |
| Half true | One part of the option is right and the other isn't |
| Two topics mixed | Ozone loss given as the cause of global warming |

## What keeps coming back

Counted by paper, out of the five we have. It's a count of the past, not a forecast.

| Topic | In all 5 papers | In 4 of 5 |
| --- | --- | --- |
| 9 Equilibrium | Le Chatelier; Kc expression and unit | Exothermic or endothermic |
| 10 Acids, bases, salts | | pH and pOH; types of salt |
| 11 Organic chemistry | IUPAC names | General formula; functional group; alkyl radicals; what organic compounds share |
| 12 Hydrocarbons | Complete and incomplete combustion | KMnO₄ |
| 13 Biochemistry | Classes of carbohydrate | Protein structure; vitamins |
| 14 Atmosphere | | Pollutants and their effects; ways to cut air pollution |
| 15 Water | Hard water | Water's properties; waterborne disease |
| 16 Industry | | Iron; copper; Solvay process |

The 2027 model paper reuses 20 of the 25 MCQs from 2019. It also brings newer directions: Qc, silver nitrate with ethyne, amylase in bread, chlorine in pools, and acid rain in soil.

## How the written questions are built

Sixteen short questions and sixteen long options from 2023 to 2026, sorted by shape.

| Short question (CRQ) | How many of 16 | What it looks like |
| --- | --- | --- |
| A table or list to complete | 8 | Cause and reason; feature by feature; process and purpose; sort into classes |
| A ladder | 5 | 1 mark to name or identify, then 2 for the reason, test or effect |
| "Any THREE" or "any FOUR" | 2 | A plain list, one mark each |
| A drawing | 1 | Structures or a labelled sketch |

| Long question (ERQ) | How many of 16 | What it looks like |
| --- | --- | --- |
| Equations, then a type or an effect | 5 | Often 4 marks of balanced equations and 2 of naming |
| Uses, effects or benefits | 5 | Often three parts of 2 marks |
| A city or a daily-life scene | 3 | What harm it does, then what to do about it |
| A process, step by step | 3 | Six steps, each explained |

So a new short question goes like this: open with a real scene or one equation, ask for a name first, then ask why. Give each mark its own part or numeral. In 2019 nearly all the short ones were ladders, and the tables came later.

## Where written marks go

- One mark buys one separate point. The same point in new words earns nothing more.
- An equation is usually worth 1 mark and its balancing 1 more. Conditions carry their own marks.
- Naming the steps of a process isn't explaining them: six named steps earned 2 of 6.
- A temperature answer must mention the sign of ΔH. "It shifts right" isn't a reason.

The e-marking notes name two habits again and again: listing effects when the question asks for strategies, and writing "to purify water" for every step of treatment. The 2026 notes say the examiners are moving to unfamiliar real-life settings, and warn against memorising old wording.

## How Slate uses it

On the live server the AI in the student's chat writes every question itself, practice questions as well as tests, from the SLO's usual mistakes, the book passages and the **specimen-formula skill** (`src/skills/specimen-formula/`), which is this file turned into instructions for the writer. Slate's plan sets each question's demand from the mix above (recall, understand or apply), and Slate checks the questions before the student sees them (`src/live-test.ts`): an understand or apply answer copied from the book is refused, and each MCQ must be solved to the same letter twice. None is AKU-EB's. When this file changes, change the skill with it.

The rest of this section describes the stored exams, which are off on the live server.

- In each topic, 2 of the 5 MCQs are AKU-EB's own, from different years, and 3 are Slate's.
- About 1 written question in 3 is AKU-EB's.
- No idea is asked twice among the MCQs, and no past paper gives more than 4 of them.
- After marking, each question shows whose it is, the trap to watch for and how many papers asked that idea.

### The short test

When a student finishes an SLO or a topic, Slate asks once if they want a short test on it.

- One SLO: 4 MCQs and 1 short question, about 6 to 12 minutes. The SLO's own questions come first, usually up to 3 of the 5 AKU-EB's. If the SLO has too few, the SLOs just before it fill the gap, and the screen says so.
- One topic: 5 MCQs and 2 short questions, about 20 minutes.
- Questions the student hasn't tried come first.

AKU-EB's own questions stay hidden until its permission is recorded. Without it, all 48 questions are Slate's.

**Still unchecked:** no teacher has read Slate's 186 new questions. The sorting of past questions into ideas is Claude's reading, and the 2026 paper came without an answer key.
