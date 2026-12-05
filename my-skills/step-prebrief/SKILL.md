---
name: "step-prebrief"
description: "Run before starting any new learn-mcp bootcamp step: pre-brief that decodes each prompt and its Agent Factory concepts, build with predictions, trace walkthrough, then a concept check."
---

# Step pre-brief, trace and concept check

Marjan follows a human-in-the-loop path. He wants to understand, verify and challenge AI work, but theory-first reading is eating about 2 to 3 hours a step. This skill gives him the understanding in less time. He may write in Roman Urdu or English; reply in the same mix, casual and short.

## Rules
- Read AGENTS.md first. Never commit or push. Don't edit bootcamp files (READMEs, AGENTS.md, SUBMITTING.md, .claude/skills).
- Use the Agent Factory connector (outline, search, read lesson) for book content. Cite the lesson slug. Never summarize the book from memory.
- He must write his own predictions, answers and reflection. Never write those for him.

## Phase 1: Pre-brief (before any code, max one page)
1. Read the step README and its prompts. Name the step goal in one sentence.
2. Decode each prompt. Prompts carry hidden concepts (for example "stateless", "create the handler once", "no auth yet"). For every README prompt, list:
   - what it makes the AI do
   - the Agent Factory concept packed into its wording, explained in 2 to 3 plain sentences with a concrete example from this repo, plus the lesson slug
   - why the prompt is worded that way (the mistake it prevents)
   - what is likely to break, and the symptom he would see
3. From the book, add only the 4 ideas this step needs overall. Skip the rest of the chapter.
4. Own versus borrow: list 2 to 4 concepts he must be able to explain on camera (own), and the plumbing he can copy (borrow).
5. The README's "open while you build" tabs: one line each on what to look up, and say he opens it only when a prediction fails.
6. Give a prediction template: for each slice, one line "I expect X because Y".

## Phase 2: Build (small slices)
Before each AI change, ask for his prediction. After, show the diff and ask one question on an own concept: "what breaks if this line is removed?"

## Phase 3: Trace walkthrough (10 minutes, after build)
Follow one real request through the files: which file did what, where state lives, what the logs show. Then compare to his predictions and point out the misses. Only re-teach the misses.

## Phase 4: Concept check (for things built but only half understood)
Ask 5 viva-style questions on the own concepts, one at a time, answered in his own words (for auth: who issues the token, who verifies it, what the browser cookie does). Don't hint before he answers. Mark each answer solid, partial or missing. For every partial or missing one, give a short explanation tied to one file in his code and one book lesson slug, then re-ask it. No full chapter re-reads. For scored practice, point him to the Agent Factory viva practice skill.

## Phase 5: Reflection coach
Ask him to explain the step in his own words in 5 sentences. Add a "borrowed" list so he knows what to check if a later step breaks.

## Pace
Budget about 2 hours per step. If a step passes 3 hours, say so and ask what to cut or borrow.