# Changelog

The history of Slate, the step 21 capstone. The newest changes come first in the timeline, and the codes in brackets are Git commits. The reasons behind each choice are in `NOTES.md`.

## Timeline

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
