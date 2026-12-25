# Step 21 notes: Slate

**Live `/mcp` URL:** TODO(me): add after the first deploy.

**Status:** design proposed on 25 December 2026. Nothing below is built yet. I answered some questions the same day, and then simplified the MVP to individual students only. Section 1 records my decisions and what is still open.

**The client.** Slate is a tutor connector for AKU-EB students. Each student signs up, pays and studies alone. No tutor manages them. Students start from the SLO list (Student Learning Outcomes), ask a chatbot, and then have to cut its answer down into exam points themselves. Their complaint is depth, not marking. So the core of Slate is one thing: **the approved points for one SLO, at the depth its command word asks for, with book, chapter and page.** Everything else supports that.

**Scope now:** SSC-II (Class X) Chemistry, Topic 11 Organic Chemistry, 17 SLOs, 2025 syllabus. **End goal:** every AKU-EB subject from SSC-I to HSSC-II (Classes 9 to 12).

Slate is not affiliated with or endorsed by AKU-EB, and its pages and listings must say so.

## 1. Decisions

### Made

| Question | My decision |
| --- | --- |
| Who holds the chat account? | Users are 18 or over and manage their own Claude or ChatGPT accounts. There is no age step at sign-up. |
| Which content may Slate use? | The books and the syllabus are approved sources for the product. |
| Who uses the MVP? | Individual students. Each one registers alone. No tutor manages them, and there are no groups or invitations. |
| Who can pay? | Each student, for themselves only. There is a free plan with daily limits. |
| What does it cost? | Rs 499 a month, and no other pass for the MVP. The price is config, not code (section 10). My group discounts (10% for 3 to 6 students, 20% for 7 or more) wait until groups exist. |
| How do students find Slate? | By word of mouth, including older students who tutor juniors. A tutor can recommend Slate but has no account over the student. |

### Still open

The design uses the recommended answer until I say otherwise.

| Question | What I found | Recommended |
| --- | --- | --- |
| What should practice and mock papers cover? | Topic 11 has five MCQs and one 3-mark CRQ, 8 marks in all, and **no ERQ**. A full paper needs all eight Class X topics. | `practice_question` supports ERQs but says Topic 11 has none. `mock_paper` gives a Topic 11 test (8 marks, about 22 minutes) until every topic is loaded. |
| Keep "Reference data and starter prompts"? | It repeats `list_slos` and the widgets (section 9). | **Drop it.** Two justified extras meet the requirement. |
| Add a tool, `delete_my_data`? | The other tools can add a student's data but not remove it. None of them is destructive, so there would be nothing to show for the Core row on confirming destructive actions. | **Add it**, with a confirmation. It replaces the earlier `remove_student` idea. |

**Files I still need to supply:** the books, with the edition and year of each one.

## 2. What I checked

| Fact | Source |
| --- | --- |
| 17 SLOs in Topic 11, their levels, and the exam specification | AKU-EB SSC Chemistry syllabus 2025, pages 33, 34, 51 and 52, read from a [third-party copy](https://files.akuebresources.com/2025/07/Chemistry-IX-X-Syllabus-2025.pdf). TODO(me): compare with AKU-EB's own copy |
| Paper I: 40 MCQs, 40 marks, 1 hour 10 minutes. Five of them (questions 16 to 20) are on Topic 11 | AKU-EB Model Examination Paper 2027 and onwards, Chemistry Paper I, which I supplied |
| Paper II: six questions, 25 marks, 1 hour 50 minutes, with Q5 and Q6 as either/or. Q2 is the Topic 11 question, in two parts (1 and 2 marks) | AKU-EB Model Examination Paper 2027 and onwards, Chemistry Paper II, which I supplied |
| The source list for Topic 11 (section 5) | AKU-EB Resource Guide SSC Chemistry 2025, pages 7 and 8, which I supplied. The guide calls its list suggestions and says AKU-EB doesn't endorse the books or websites |
| Age rules | [Anthropic consumer terms](https://www.anthropic.com/legal/consumer-terms), [OpenAI terms](https://openai.com/policies/terms-of-use/) |
| Custom servers in ChatGPT | [OpenAI help](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) |
| Stripe does not list Pakistan | [stripe.com/global](https://stripe.com/global) |
| Safepay's sandbox, webhooks and fees | [Docs](https://safepay-docs.netlify.app/), [pricing](https://safepay.com.pk/pricing) |

## 3. Architecture

```mermaid
flowchart LR
  subgraph Offline["Offline, on my PC"]
    B["Books, website pages, syllabus<br/>(git-ignored)"] --> I["scripts/ingest"]
    I --> M["scripts/map-slos<br/>draft and check"]
    M --> A{"I approve"}
    A --> L["Load"]
  end
  U["Claude or ChatGPT"] -->|"OAuth, /mcp"| W
  subgraph W["One Cloudflare Worker"]
    T["Tenant module:<br/>org, user, role"] --> K["Tools"]
    K --> G["Widgets"]
  end
  W --> D[("D1: sign-in,<br/>name and email")]
  W -->|"Hyperdrive"| N[("Neon")]
  L --> N
  K -->|"search_books only"| E["Workers AI: bge-m3"]
  P["Safepay sandbox"] -->|"signed webhook"| W
```

Neon holds two kinds of table:

- **Shared content:** subjects, SLOs, packets, questions and book passages. It is the same for every student, and the server can only read it.
- **Tenant data:** attempts, mock papers, plans, usage and the audit log. It is kept apart by row-level security.

The parts are one Worker, D1, Neon through Hyperdrive, and Workers AI for search. There is no KV, Durable Object, Queue or Workflow. Step 20's rate limits and usage counters lived in Durable Objects. Here they become one Neon counter table, because every tool call already opens a Neon transaction.

**What the server can and can't promise.** The server never returns an answer without an approved source. It can't stop a chatbot from adding something of its own. So every content result repeats a short rule ("use only these points; if the status is `not_covered`, say so"), the skill repeats it, and the evaluation set measures how often each client obeys.

## 4. Accounts and isolation

**One student, one private space.** A student signs up with a name, email and password, and connects Slate to their own Claude or ChatGPT account. They never see the word "organization".

Behind the scenes, sign-up creates a one-person org for them. This is the tenant that the capstone's Core rows ask for, and step 20's sign-in code already creates one for each new user. It keeps three things simple:

- **Isolation.** Every row has an `org_id`, and row-level security shows a student only their own. The tests use two students as the two tenants.
- **Payment.** Paying changes the plan of that one org. Nobody else is affected, and the student doesn't reconnect.
- **Growth.** If tutors ask for groups later, more people can join an org without changing the tables.

There is **one role**, the student who owns the account. The org and user come only from the verified token, and membership is checked again on every request. No tool takes an org or user ID.

**Capstone risk.** The Core row "Sign-in, many companies" describes companies with staff and roles. One-person orgs with a single role keep the isolation but don't show roles. I should ask a bootcamp maintainer whether that is enough. If it isn't, the smallest addition is a second role, not tutor groups for students.

This replaces the shared self-study org and the owner, tutor and student roles in my first brief.

### Personal data

- **Identity:** name and email only, held in D1. There is no phone number, school, birth date or photo. The password is stored only as a hash.
- Better Auth also saves an IP address and browser name with each session by default. We blank both when the session is created. The sign-in rate limiter still uses the IP address for a short time.
- **Learning records:** which question, which marks and when. `my_progress` can't work without these, so they are the one addition to "name and email".
- **Answer text is never stored.** We keep a hash of it between the two marking calls, then clear it.
- Neon holds user IDs, never names. Logs and audit rows hold argument names, never values.
- `delete_my_data` deletes the student's own learning records.

## 5. Content: the same path for every subject

| | Class 9 | Class 10 | Class 11 | Class 12 |
| --- | --- | --- | --- | --- |
| AKU-EB name | SSC-I | SSC-II | HSSC-I | HSSC-II |
| Folder | `content/ssc/9/` | `content/ssc/10/` | `content/hssc/11/` | `content/hssc/12/` |

```text
content/ssc/10/chemistry/
  subject.json              the config
  syllabus/slos.json        SLO codes, our wording, command word, level, syllabus page
  syllabus/*.pdf            git-ignored
  books/  ocr/              git-ignored
  topics/11/map.json        which source and pages cover each SLO, with my approval
  topics/11/packets.json    the approved packet for each SLO
  topics/11/questions.json  practice questions and mark points
  topics/11/retrieval.json  the search test questions
  topics/11/figures/*.svg   our own drawings
```

### subject.json

This is a shortened example. A Zod schema checks the whole file before anything loads.

```json
{
  "level": "ssc", "grade": 10, "subject": "chemistry", "language": "en",
  "syllabus": { "edition": "2025", "first_exam": "2027 annual" },
  "packet_max_chars": 3600,
  "papers": [
    { "id": "paper-1", "minutes": 70, "marks": 40,
      "sections": [{ "type": "mcq", "topics": [9, 10, 11, 12, 13, 14, 15, 16], "per_topic": 5, "marks_each": 1 }] },
    { "id": "paper-2", "minutes": 110, "marks": 25,
      "sections": [
        { "q": 1, "type": "crq", "marks": 4, "topics": [9] },
        { "q": 2, "type": "crq", "marks": 3, "topics": [11] },
        { "q": 3, "type": "crq", "marks": 3, "topics": [13] },
        { "q": 4, "type": "crq", "marks": 3, "topics": [15] },
        { "q": 5, "type": "erq", "marks": 6, "either_or": [[10], [12]] },
        { "q": 6, "type": "erq", "marks": 6, "either_or": [[14], [16]] }
      ] }
  ],
  "sources": [
    { "id": "nbf-10", "rank": 1, "kind": "book", "title": "Chemistry Grade 10 (NBF)" },
    { "id": "stbb-12", "rank": 2, "kind": "book", "title": "Chemistry XII (Sindh Textbook Board)" },
    { "id": "caravan-10", "rank": 2, "kind": "book", "title": "Caravan Chemistry 10" },
    { "id": "teachoo-isomers", "rank": 3, "kind": "website", "title": "Teachoo: What are isomers?" }
  ],
  "command_words": { "define": { "shape": "one formal statement", "avoid": "examples" } },
  "marking": { "marks_per_point": 1, "contradiction_cancels": true, "error_carried_forward": true }
}
```

The command-word and marking rules are examples. The real ones come from AKU-EB's Command Word Guide and marking notes, with the source written beside each rule.

### Adding a subject without new code

Three things hold this true:

1. Tools take a `subject` value such as `ssc-10-chemistry` and look it up. An unknown one gets an error that lists what is available.
2. An architecture check fails if the name of any subject or topic in `content/` appears in `src/`, `widgets/` or `scripts/`.
3. The tests load a small made-up HSSC-II subject with a different paper pattern and run every tool on it.

**Where the promise stops.** Config can combine the parts we have built: MCQ, CRQ, ERQ, either/or, text and drawings. A kind of question we have never built, such as an English listening task, needs code once, for every subject. So do equations for Physics and Mathematics, and right-to-left text for Urdu. I will build each one when the first subject needs it, not now.

### The offline map build

1. **Ingest.** Read each approved source and save its text by page. Use OCR only where a page has no text layer.
2. **Draft.** Claude reads only the ingested pages for one SLO, starting with the rank 1 source, and drafts the points in our own words. It goes to a lower rank only for what is missing. If sources disagree, the higher rank wins and the map records the conflict.
3. **Check.** A script fails the draft if a point has no citation, if the supporting words aren't on the cited page, or if the packet is over the limit. An SLO with no source gets `not_covered`.
4. **Approve.** I read each SLO's points beside the pages and run the approve command myself. It records my name, the date and a hash of the content.
5. **Load.** The loader refuses anything unapproved, or changed since I approved it.

All of it is TypeScript, and every script takes the subject and topic as arguments.

**Citations.** Books cite title, chapter and page. Websites have neither chapters nor pages, so they cite the site, page title, address and the date we read it.

**Sources for Topic 11**, from the 2025 resource guide:

| Rank | Source | Where |
| --- | --- | --- |
| 1 | Chemistry for Grade 10, National Book Foundation | Key textbook. The guide names no chapter |
| 2 | Chemistry 10, Caravan Book House | Unit 11, Organic Chemistry |
| 2 | Chemistry for Class XII, Sindh Textbook Board | Chapter 3, Organic Compounds, and Chapter 4, Nomenclature of Organic Compounds |
| 3 | [Teachoo page on isomers](https://www.teachoo.com/17724/3507/What-are-isomers-/category/Concepts/) | Isomerism only |
| Not used for points | [YouTube video on functional groups](https://www.youtube.com/watch?v=nMTQKBn2Iss) | A video has no page to cite |

The guide also lists *Complete Chemistry* (Gallagher and Ingram, Oxford, fourth edition), Unit 16. It wasn't in my brief, so Slate doesn't use it. I would add it only if the map build finds a gap.

**Depth.** The Sindh Textbook Board book is for Class XII, so it goes deeper than Class X needs. It may fill a gap, but the SLO's command word still sets the depth.

### Content rules

- The repo is public. PDFs, OCR text and book passages stay git-ignored, and SLOs are written in our own words with their code and page.
- Packets and questions are our own wording. We copy no past-paper or model-paper questions. The model papers set the format only.
- `search_books` returns the location and at most 25 words from the page.
- Each source row has an on/off switch.

### Topic 11 at a glance

| SLO | About | Command word | Level |
| --- | --- | --- | --- |
| 11.1.1 | General characteristics | explain | Understand |
| 11.1.2 | Why there are so many compounds | explain | Understand |
| 11.1.3 | Sources | identify | Understand |
| 11.1.4 | Everyday uses | identify | **Not examined** (formative only) |
| 11.2.1 | Cyclic and acyclic compounds | classify | Understand |
| 11.2.2 | Homologous series | describe | Understand |
| 11.2.3 | Functional group | define | Remember |
| 11.2.4 | Families by functional group | classify | Understand |
| 11.2.5 | Find a molecule's functional group | determine | Apply |
| 11.2.6 | Formulae up to seven carbons | draw | Apply |
| 11.2.7 | Chemical tests for four families | determine | Apply |
| 11.3.1 | Forming alkyl groups | illustrate | Apply |
| 11.4.1 | Isomerism | define | Remember |
| 11.4.2 | Types of structural isomerism | describe | Understand |
| 11.4.3 | Chain isomers of alkanes | draw | Apply |
| 11.5.1 | IUPAC naming rules | explain | Understand |
| 11.5.2 | Name compounds up to seven carbons | apply | Apply |

So 16 of the 17 can be examined. Two things to watch:

- 11.2.7 names the sodium **bicarbonate** test, but the practical list uses sodium **carbonate**. The packet follows the SLO.
- Several SLOs ask for drawings, which can't be typed. Those questions accept a condensed formula or a described structure, and the SLO card shows our own drawing.

## 6. Neon tables

**Shared content.** These tables have no `org_id`, because they belong to Slate, not to any student. The app role has `SELECT` only.

| Table | Holds |
| --- | --- |
| `subjects` | Level, grade, subject, language, syllabus edition, the checked config |
| `topics` | Number, title, whether it is published |
| `slos` | Code, our wording, command word, level, whether it is examined, syllabus page |
| `sources` | Rank, book or website, title, edition, on or off |
| `slo_packets` | `covered` or `not_covered`, the concept, what to leave out, a drawing, approval hash and date |
| `packet_points` | The exam points, in order of importance |
| `point_citations` | Source, chapter and page, or web page and date |
| `questions` | SLO, type, marks, the shared question text |
| `question_parts` | Part letter, marks, command word and text. The 2027 paper splits 3-mark CRQs into parts |
| `question_options` | MCQ options, which one is right, and why the others are wrong |
| `mark_points` | What earns each mark in a part, linked to a packet point |
| `passages` | Page text and its bge-m3 embedding, for `search_books` |
| `plans` | Prices and limits, loaded from `config/plans.json` |

**Tenant data.** Every row has `org_id` in its key, with row-level security forced.

| Table | Holds |
| --- | --- |
| `orgs` | One private space per student |
| `attempts`, `attempt_points` | Marks per question and per mark point |
| `mock_papers`, `mock_paper_items` | Which questions a paper contains |
| `usage_counters` | Calls per day |
| `org_passes` | Paid periods: start, end, Safepay or manual, reference |
| `checkouts`, `payment_events` | Payments started with the price quoted, and webhooks already handled |
| `audit_log` | Which tool was called, and the outcome |

## 7. Tools

Every tool that reads content takes `subject`, and `topic` or `slo` where it needs them. Every tool acts only for the student who calls it. None is destructive except `delete_my_data`.

| Tool | What it does | Read-only | Open world |
| --- | --- | --- | --- |
| `list_slos` | Lists subjects, or the SLOs of a topic with command word, level and coverage | Yes | No |
| `explain_slo` | Returns one approved packet. With `marks`, only the points for that many marks | Yes | No |
| `search_books` | Finds up to three passages by meaning, or says nothing was found | Yes | No |
| `practice_question` | Gives one MCQ, CRQ or ERQ the student hasn't seen, without its answer | Yes | No |
| `check_answer` | Marks an answer and saves the result | No | No |
| `mock_paper` | Builds a paper, or a topic test, from the subject's blueprint | No | No |
| `revision_plan` | Orders SLOs by weakness and exam marks, up to the exam date | Yes | No |
| `my_progress` | The caller's own marks by SLO | Yes | No |
| `delete_my_data` (recommended) | Deletes the student's own learning records, after a confirmation | No, **destructive** | No |
| `get_my_plan` | Plan, limits and today's usage | Yes | No |
| `upgrade_plan` | Shows the price, then returns a Safepay checkout link | No | Yes |

### `explain_slo`

It runs one database read and makes no search or AI call. The packet holds the command word and what it demands, the points in order of importance with their citations, a short concept note, and what to leave out. The student gets three points for a 3-mark question, not the whole topic.

The packet limit is 3,600 characters for the whole result. That is a safe stand-in for 1,200 tokens in English, and the evaluation run will measure the real number. Urdu uses more tokens per character, so the limit is set per subject.

### `check_answer`

The server has no AI model of its own, so the two kinds of question work differently:

- **MCQ:** one call. The server knows the answer.
- **CRQ and ERQ:** two calls. The first sends the student's answer and gets the mark points and marking rules back. The chatbot then sends the points it would award, each with the student's words that earned it. The server checks that the answer hasn't changed, that each point belongs to the question and that the quoted words are in the answer. The server adds up the marks.

The quote check stops invented marks, but it doesn't prove the marking is right. Results are labelled "practice estimate", never a grade. A server-side model would be more consistent, but it would add a cost per answer and send students' answers to another service.

### `search_books`

Search by meaning is Core here, because the product answers from documents. But it is not how SLO questions are answered: `explain_slo` reads the approved packet. Search is for checking a source, or for a question that fits no single SLO. Its results are marked "from the book, not an approved exam answer". Below the score threshold it returns `not_covered`.

The retrieval test set has 30 questions: 20 with a known page and 10 that must find nothing. The passages can't be in the public repo, so CI runs this set against a private Neon branch.

## 8. Widgets

| Widget | Opened by | Shows |
| --- | --- | --- |
| SLO card | `explain_slo` | Command word, points with citations, what to leave out, a drawing, a "Practise this" button |
| Practice card | `practice_question`, `check_answer` | The question, options or an answer box, then marks by point |
| Mock paper | `mock_paper` | Sections, a timer, either/or choices |
| Progress view | `my_progress`, `revision_plan` | SLOs by strength, and what to do next |

They are React and take their labels, marks and timings from the data. Every tool also returns a complete text answer, so Slate works in a client that shows no widgets.

## 9. Extras

### Chosen

**Know-how: an examiner marking skill**

- **Need.** Good marking takes several steps in order: read the command word, mark point by point, name the missing point, then suggest the next SLO.
- **Why something simpler isn't enough.** A tool description covers one tool. This procedure runs across four, and would make each description long.
- **My challenge.** The skill earns its place. The per-org playbook from my first brief doesn't: it held a tutor's house notes, and the MVP has no tutors. It is dropped.
- **One skill for every subject.** `akueb-examiner` has no subject in it. Its marking rules come from `subject.json`.
- **Running cost.** Nothing to host. It uses some of the student's own chat allowance when it loads.
- **Fallback.** The official support matrix shows nothing for Claude and "partial" for ChatGPT, though other reports say Claude now supports skills. So Slate assumes no support. `check_answer` returns the marking rules with every answer.

**Self-serve plans and billing, with Safepay**

- **Need.** Slate is sold to many individual students at Rs 499 a month. Invoicing each one by hand would cost more than it earns.
- **Why something simpler isn't enough.** The manual path below is simpler and is enough for the first few customers. It stops working when I'm asleep and a student wants to pay.
- **Why Safepay and not the step's Stripe test mode.** Stripe doesn't list Pakistan among its countries, so Stripe test mode would be a demo I could never switch on. Safepay takes payments in rupees and has a sandbox. AGENTS.md names Stripe, so this is a deliberate exception for this client, and I should tell the grader so.
- **Simpler than step 20.** A month is a **30-day pass**, not a subscription. There is no renewal, card retry or cancellation to handle. The same `org_passes` row records a Safepay payment and a manual one.
- **How it stays safe.** The price comes from the server. Only a signed webhook grants a pass, never the return page. The server checks the signature, then asks Safepay whether that payment succeeded, for the right amount. Each event counts once.
- **Running cost.** No monthly fee. Safepay's listed fees are 2.9% plus Rs 30 for a local card, 1.5% for a wallet and 1% for Raast.
- **Test this first.** Safepay's docs disagree on what the webhook signature covers and what the event ID is called, and they show the checkout link only through their SDK. I will try one sandbox payment before building the rest.
- **Going live** needs a separate Safepay account with ID, bank and tax (NTN) documents. The capstone stays in the sandbox.
- **In ChatGPT,** the plugin directory forbids selling subscriptions, so this version can only be used there as a custom server.

**Manual JazzCash path, for real users**

1. The student asks to upgrade. I send the price, my JazzCash details and a reference code outside the chat.
2. They pay and send me the transaction ID.
3. I check that the money arrived in my JazzCash account. A screenshot is not proof.
4. I run a script that adds a 30-day pass with the transaction ID. The ID must be unique, so one payment can't be used twice.
5. They see the new plan in `get_my_plan`.

Slate stores the transaction ID, never a phone number. No tool can grant a pass.

### Challenged and dropped

**Reference data and starter prompts.** The need is real: a student doesn't know what to ask first. But `list_slos` is already the starting point, and the "Practise this" button is the next step. A resource holding the SLO list would be a second copy of the same data. If the interview shows that students want ready-made prompts, three of them ("Start a topic", "Practise my weak SLOs", "Mark my answer") would cost nothing to run.

### Left out

| Extra | Why Slate doesn't need it |
| --- | --- |
| Company sign-in (SSO) | Students have no identity provider |
| Enterprise tier | No customer has asked for a database of their own |
| Fast, slightly stale data (KV) | A packet is one quick read from Neon |
| Consistent per-user state (Durable Objects) | Nothing is drafted over several messages, and Neon can count usage |
| Background work (Queues) | Content loads offline, not from the server |
| Multi-step jobs (Workflows) | Nothing waits for a person at run time. My approval happens offline |
| Long-running work (Tasks) | Every call finishes in one request |
| Events | Nobody has asked to be alerted |
| Directory listing | Students come by word of mouth, and ChatGPT's directory doesn't allow an app that sells subscriptions |

### Later, not in the MVP

Tutor groups, invitations, a class progress view, a per-group playbook and group discounts. I will add them if tutors ask.

## 10. Price and running cost

| Plan | Price | Study calls a day |
| --- | --- | --- |
| Free | Rs 0 | 20 |
| Paid | Rs 499 for 30 days | 100 |

Rs 499 is my decision. The daily limits are proposals. When a pass ends, the student goes back to Free and keeps their progress.

**The price is config.** It lives in `config/plans.json`, and a script checks the file and loads it into Neon. Changing a price or a limit needs no code and no deploy. A checkout keeps the price it was quoted.

```json
{
  "currency": "PKR",
  "plans": [
    { "id": "free", "price": 0, "calls_per_day": 20 },
    { "id": "paid", "price": 499, "days": 30, "calls_per_day": 100 }
  ]
}
```

| Cost | Now | When it grows |
| --- | --- | --- |
| Cloudflare Workers | $0 (100,000 requests a day) | $5 a month |
| Neon | $0 (100 compute hours and 1 GB per project) | Pay for use, $0.106 per compute hour |
| Search embeddings | $0 (inside the daily free allowance) | $0.012 per million tokens |
| Payment fee on Rs 499 | About Rs 44 by local card, Rs 7 by wallet | The same |

At about Rs 280 to the dollar, four paying students cover the first $5. The chatbot's own cost falls on the user's Claude or ChatGPT plan, and I must say that before anyone buys.

## 11. Safety and tests

The threats to cover in `SECURITY.md`:

- One student reading another's records.
- One person's payment changing the plan of anyone else.
- An answer key leaking before the student answers.
- Text in a book page or a student's answer that tries to instruct the model.
- A fake, repeated or underpaid payment message.

The tests that matter most:

- Cross-tenant tests, one student against another, for every tenant table and tool.
- Every published point has a citation, and every packet is within its limit.
- `not_covered` when there is no source, in the server and in both clients.
- The made-up HSSC-II subject runs through every tool.
- A payment that arrives twice, a payment for the wrong amount, and one student's payment leaving everyone else on Free.
- 25 realistic prompts in Claude and ChatGPT, including questions from outside the syllabus.

`ARCHITECTURE.md` changes first, in its own commit: Safepay replaces Stripe in the secrets rule, and no subject name may appear in code.

## 12. Build order

1. **Clean base.** Remove the sales code, Durable Objects, queues and Workflow. Create a new Neon project with staging and production branches, and a D1 database for each. Keep the one-person org that sign-up creates, and remove invitations and extra roles.
2. **One SLO, end to end.** Take 11.2.3 (define, one point) from book page to approval to `explain_slo` in Claude. If this is wrong, nothing else matters.
3. **Content.** The other 16 SLOs, then the questions.
4. **Practice and progress tools,** then the widgets.
5. **Extras.** The skill, one Safepay sandbox payment, then billing.
6. **Ship.** `SECURITY.md`, tests, staging, production and the evaluation.
7. **Client.** Interview a student who is preparing for the exam. This can start today. It tests the price and the daily limits, and shows whether students want starter prompts.
