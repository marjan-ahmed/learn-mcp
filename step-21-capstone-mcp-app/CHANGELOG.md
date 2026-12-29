# Changelog

The history of Slate, the step 21 capstone. The newest changes come first in the timeline, and the codes in brackets are Git commits. The reasons behind each choice are in `NOTES.md`.

## Timeline

- **29 December 2026, value before price (live since 29 December 2026, version `c8c05a3c`, migration 0018):** the plans page is gone, and the home page now has it all in one place: one real explanation with its drawing and a test question, what a student can finish in 30 days, then Free and Monthly side by side, and only then Rs 499. The button says "Get the 30-day pass for Rs 499". The payment page a student opens from Claude or ChatGPT repeats the same points in the same order. The home page, the payment page and the payment message in the chat all say the pass does not renew by itself, no money is taken again unless the student pays again, and there are no refunds. In the chat, Slate names no price until the student has had one explanation and finished one short test. After that a limit message says what they did, what the pass opens next and the price, once a day. The daily limit no longer stops marking. `npm run funnel` counts first short tests, views of the plans, checkouts and payers. `npm run eval:limits` checks what an assistant says at a limit.
- **29 December 2026, most asked, and a short test after each topic (live since 29 December 2026, version `c8c05a3c`, migrations 0016 and 0017):** `list_slos`, `explain_slo` and the SLO card now say how often past papers asked an SLO's ideas and in which years, such as "asked 4 times: 2026, 2025, 2023". The website lists the three most asked ideas of each topic, with a line on how to practise each. All of it is a count of the papers we have, never a prediction, and an SLO with no record shows nothing. When a topic is finished, its short test is the next step, and a skip is remembered for a week. After a single SLO the student is offered one or two questions. Each short test leaves a practice state for its SLOs (learning, passed or weak), kept apart from marks. Two weak results move an SLO to the front of `revision_plan`, which suggests a specimen exam after three topics. Migrations `0016_skip_topic_test.sql` and `0017_practice_states.sql`. New: `npm run verify` and `npm run site:asked`.
- **29 December 2026, the usual exam ideas come first (live since 29 December 2026, version `c8c05a3c`):** a test plan now takes the ideas that came in more than half of the past papers before it leaves the rest to chance. After marking, the card says "This idea came in 5 of 5 past papers". The assistant names the idea it was given, and Slate checks that the SLO has it and counts the papers itself, so the number can't be made up. No question from a past paper is used.
- **29 December 2026, every question goes to Slate (live, version `6f712821`):** in a live try Claude called Slate for the first question and answered the next three from memory, one of them about the heart, a subject with no book. Slate can't refuse what it isn't asked. The server's instructions now start with "ask Slate before you answer any study question", and every SLO answer says it again for the next question, because a tool's result is read more surely than the instructions. An assistant can still skip it.
- **29 December 2026, only subjects with a book, and only drawings that show something (live since 29 December 2026, version `00bccf07`, with the next two):** the owner asked a biology question and got an answer and a drawing, though Slate holds only Chemistry. The teaching and drawing tools now refuse a subject with no approved passage for the student's part, read from the database, chosen or not. What is in the syllabus of a chosen subject with a book is never refused: the refusal first sends the assistant to that subject's SLO list, so "how do enzymes digest food" is taught as Chemistry 13.4.4. `draw_visual` has to name the SLO or say there is none, and refuses one whose drawing goes on its card, so an answer has one drawing. Examples, uses and "why it matters" SLOs get none. Words in boxes and lists of steps are refused unless the SLO asks for a flowchart, and `simple` is gone. Slate's own "compare" picture uses the book's two numbers on a true scale, or shows no number: it had put Qc = 8 above Kc. A number beside a moving marker must move with it. Formulas in chat are asked for with real superscripts or a fraction.
- **29 December 2026, one drawing in one place (live since 29 December 2026, version `00bccf07`, migration 0015):** the SLO card showed Slate's small picture and the assistant's drawing came as a second card. The assistant now sends it with `draw_for_slo`, and the card asks for it (`slo_drawing`). After 40 seconds with nothing, Slate draws the small one as before. The drawing is kept for 7 days in `slo_drawings`, under the student's own row-level security, so opening an old chat shows it again and draws nothing new. A subject the student hasn't chosen is no longer explained or drawn: `drawing_guide` and `draw_visual` take the subject and are checked against the profile like the other study tools. An idea in a chosen subject with no approved page keeps the "Not from your book" label. Drawings are for how, why, change, structure and quantities, not for definitions or lists.
- **29 December 2026, second live try (fix live in version `00bccf07`):** Claude drew SLO 9.3.3 and an idea outside the profile by itself, but not the two SLOs with no approved pages. Their rule only said it "may" draw, and the guide wasn't sent. They now get the same "draw first" rule and guide. Two drawings were only named boxes and an arrow. The check now sends that kind back with icons that may fit, once: the assistant can insist with `simple`. The guide has three patterns to adapt: an energy hill, a titration and particles on both sides.
- **29 December 2026, drawings first, and ideas outside the book:** in the first live try Claude drew an idea by itself, but not for two SLOs, because it was told to draw after the words and stopped when they were done. `explain_slo` now asks for the drawing first and brings the drawing guide and icons with it. An idea with no approved passage, or outside the student's subjects, may now be explained and drawn, starting with "Not from your book"; `draw_visual` has to say whether its facts are from the book, and the card shows the label. Tests, practice, marking and paid chapters keep the old rule. A readout that only repeats its slider is sent back, the reason a drawing is sent back is logged by kind, and the small "compare" picture shows the gap.
- **29 December 2026, more icons:** a drawing can now use 2,113 more icons from Bioicons, beside the 76 in Slate. `scripts/build-icon-library.ts` opened every file once and listed the ones that are safe, under 300 KB and not share-alike, and each was then opened in a browser to see that it draws. `drawing_guide` offers the ones whose names match, marked as not checked by a person. The Worker fetches a picture from GitHub when a drawing uses it and checks it again. If that fails, the card shows a box with its name.
- **29 December 2026, drawings for understanding, in any subject:** the chat's own AI now designs each drawing with a skill, `concept-drawings`, adapted from the concept-diagrams skill by Nous Research (MIT). Apps that don't show skills get the same text from the new tool `drawing_guide`, with the icons that fit the idea. There are 76 icons from Bioicons (`scripts/build-icons.ts`), each looked at by eye, because several don't show what their names say. The card prints the credit a CC BY icon needs. A drawing can also have parts to tap (`about`) and dots that travel along a line (`flow`), and the check now catches words on an icon and names wider than their box. For an SLO above the level "remember", `explain_slo` asks for a drawing after the explanation. The card's own small drawing stays, in case the assistant skips it.
- **29 December 2026, cards apps can't keep an old copy of:** the self-drawing card was live, but Claude kept showing the page it had fetched two deploys before, because the page's address hadn't changed. The logs showed no `resources/read` and no `draw_slo` at all. Each card's address now ends in a stamp of the page's own bytes, so a changed page always has a new address (`src/ui/widgets.ts`). Every earlier address still opens today's page.
- **29 December 2026, the SLO card draws itself:** in five live tries the chat's assistant explained an SLO and never drew. Now the card asks Slate for its drawing as soon as it opens (`draw_slo`, `src/draw.ts`), so nobody has to ask. Slate's own AI (Gemma 4 on Workers AI) writes it live from the approved passages. Asked for a whole picture, that AI drew wrong science, so it only picks one of four shapes and fills in facts, each with a quote. Slate drops a fact whose quote isn't on the page and draws the rest. Bars show a direction, never an amount. A student gets 40 drawings a day, and a card with none keeps a "Draw it for me" button.
- **29 December 2026, faster tests and drawings:** `show_test` no longer sends a whole test back for one bad question. It leaves that question out, puts right small slips itself (a near quote, a part's letter, a mark total, right answers all on one letter), and asks again only when too few questions are left. The card shows each question as the assistant writes it. "Topic 9" read as Class 9 no longer gets a student refused. Formulae are also set properly inside drawings, marking and the exam card.
- **29 December 2026, after the first real chats:** the test and practice cards now set formulae as a book does, so `k_f[HI]^2` shows with its small numbers low and high (`widgets/shared/notation.ts`). `explain_slo` now tells the assistant to draw before it explains, without being asked. Slate picks which SLOs get a drawing from the command word, because the assistant used to wait for the student. For a calculation, the assistant may use the standard equation when the book's one was lost as a picture. A drawing's title must be words.
- **29 December 2026, tests the AI writes itself:** short tests and specimen exams are now written new for each student, by the AI in their chat. `mock_paper` gives it a plan, the board's formula, the usual mistakes and the book passages. The new `show_test` checks what it wrote and opens a timed card. No AKU-EB question is used, no teacher has checked the questions, and their marks aren't saved to progress. Migration `0014_idea_slos.sql` links exam ideas to SLOs. The exam from stored questions is now `stored_paper`, and it's off on the live server.
- **29 December 2026, short tests:** when a student finishes an SLO or a topic, Slate offers a short test once. `mock_paper` sets it: real AKU-EB questions on that SLO where permission is recorded, with Slate's own in the same style. The Class X Chemistry bank grew to 134 of AKU-EB's questions and 186 of Slate's, so every one of the 153 SLOs has at least one. `SPECIMEN-FORMULA.md` now covers how the board builds its written questions.
- **29 December 2026, live drawings:** a new tool, `draw_visual`. The assistant writes an interactive picture for the student in front of it: a graph, a diagram, a chart, a sum with changing numbers or a process to put in order. Slate keeps no ready-made pictures. The assistant sends numbers and formulas, never code. Slate tries every slider at both ends first, and sends mistakes back to be corrected. A drawing doesn't use one of the day's calls. Explanations are now asked for as short revision notes: the main idea, key points, equations on their own lines, and one line for the exam.
- **27 December 2026, SLO card fixes:** the card no longer says "chapter Chapter 9", and shows "Practise this SLO" only when Slate has questions. `explain_slo` now tells the assistant, in both the text and the structured answer, to add no outside facts, pictures or questions of its own. The card is served at its old address too, because ChatGPT kept asking for it after the address changed.
- **27 December 2026, later:** Class X Chemistry went live. The live database now holds all 153 Grade X SLOs in Topics 9 to 16, up from 17. 121 of them have approved book passages, and the other 32 answer that no approved source covers them yet. Migration `0011_slo_levels.sql` adds the levels analyse and evaluate, and `scripts/add-content.ts` adds a subject to a database that already has content. Claude checked the passages; a teacher has not yet.
- **27 December 2026:** the Safepay sandbox secrets were saved on the live server. Raast turned out to be switched off on the sandbox account, so the payment page offers card until Safepay enables it. The finished work was committed in 55 small commits (`c264270` to `43c1400`), so Git shows this date for work done from 25 December on.
- **26 December 2026:** first release. The connector went live at https://slate.marjan-ahmed.workers.dev/mcp and the website at https://getslate.pages.dev. The 25 test prompts were run in ChatGPT for the first time.
- **25 December 2026:** the step started from a copy of step 20 (`6760b46`). The plan was agreed: a study tutor for individual AKU-EB students (`80955c7`).

## 0.1.0

### Removed from step 20

- The sales tools, widgets, order imports, reports, background tasks and events (`c264270` to `44b9464`).
- Company policies, members, invitations, single sign-on, settings and dedicated databases (`d71c19a` to `cd49f33`).
- Stripe billing, the sales evals, the old migrations, the old website and old design files (`ad9b5ed` to `5aa7f7e`).

### Added: base and sign-in

- The Slate package, Worker settings and environments. Book text, questions and private notes stay out of Git (`2d4a612` to `a370b59`).
- Database tables for students and content, with every query limited to the signed-in student (`e2c7c9f` to `73003cf`).
- Sign-in with Google or with an email and password, and new sign-in and consent pages (`07c45de` to `84fbb28`).

### Added: content

- The class and subject list, and the 17 SLOs of Topic 11, Organic Chemistry (`c03be1b`, `7b6b15c`).
- Scripts that load a syllabus and its books, match SLOs to book pages for review, load practice questions, and copy approved content to production (`42d4df5` to `63a626d`).

### Added: tools

- The rebuilt MCP server. It treats book text and student answers as untrusted, and has rate limits, an audit log and safe logging (`3c9a362` to `ad7a510`).
- `list_slos`, `explain_slo` and `search_books` (`65e6728`, `6595bf8`).
- Study profiles, answer marking, practice questions, mock papers, progress and revision plans (`59bef49` to `253852b`).
- `delete_my_data`, so students can delete their own learning records (`bf3ff55`).
- The AKU-EB examiner skill, starter prompts and reference lists (`c385ee9`, `70c4330`).

### Added: screens

- The SLO card, practice question card, mock paper screen and progress screen (`50dab71` to `49acf90`).

### Added: plans and payments

- A free plan with 20 calls a day, and a 30-day pass for Rs 499 with 100 calls a day. Tutors can buy seats at Rs 499 each (`31fa089`).
- Safepay card and Raast payments, in sandbox mode only (`152ba34`).

### Added: website and checks

- The Slate website (`fda12e3`).
- Security and architecture checks, study evals, automatic checks and a smoke test (`a99e2b8` to `a0afe71`).

### Changed after testing in ChatGPT

- Book search falls back to matching the question's own words when the AI search model can't be reached.
- The server tells the assistant which tool to call first, and not to write its own substitute.
- When a kind of question is missing, Slate says which kinds it has.
- The revision plan no longer skips weeks, and it names the topics Slate doesn't have.
- Changing the class keeps the subjects already chosen.

### Known limits

- Only Topic 11 is loaded in this version. No teacher has checked its page matches, questions or molecule structures.
- The first ChatGPT run passed 14 of 25 prompts. Two later runs retried the failures. Prompts 18 and 20 failed all three times, because ChatGPT can still answer from its own knowledge.
- The 25 prompts have no recorded run in Claude yet.
- No real sandbox payment has been completed yet.
- Email addresses aren't verified, and passwords can't be reset.
