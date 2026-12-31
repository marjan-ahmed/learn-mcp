import { page } from "../auth/page-shell";
import { CONTACT_EMAIL, siteFooter, siteHeader } from "../auth/layout";
import { connect, COPY_SCRIPT } from "./connect";
import { seoHead } from "./seo";

export { homePage } from "./home";

// The public website, published to Cloudflare Pages by scripts/build-site.ts:
// the home page with the plans (home.ts), how to connect it (connect.ts), and the documents the
// Claude and ChatGPT directories ask for (guide, privacy policy, terms,
// support). Every claim here has to stay true of the code: when a tool is
// added, or what is stored changes, change these words in the same edit.

const UPDATED = "29 December 2026";
const mail = `<a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>`;

// A long document: a title, a line under it, then sections. `search` is the
// title and description a search engine shows.
function doc(path: string, title: string, lead: string, search: [title: string, description: string], sections: string, script = ""): Response {
  const links: string[] = [];
  const text = sections.replace(/<h2(?: id="([^"]+)")?>([^<]+)<\/h2>/g, (_, given: string | undefined, heading: string) => {
    const id = given ?? heading.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    links.push(`<a href="#${id}">${heading}</a>`);
    return `<h2 id="${id}">${heading}</h2>`;
  });
  return page(
    search[0],
    `${siteHeader()}
<main id="main">
<header class="doc-top dark"><div class="w"><h1>${title}</h1><p class="lede">${lead}</p></div></header>
<div class="w doc"><nav class="toc" aria-label="On this page">${links.join("")}</nav>
<div class="text">\n${text}\n</div></div>
</main>
${siteFooter()}`,
    script,
    200,
    { head: seoHead(path, ...search) },
  );
}

export function docsPage(mcpUrl: string): Response {
  return doc(
    "/docs",
    "Guide",
    "Connect Slate to your AI app, then ask about your syllabus.",
    ["Connect Slate to Claude or ChatGPT | Slate guide", "Add Slate to Claude or ChatGPT in three steps, then ask about your AKU-EB syllabus points, practise a question and see which marks you missed."],
    `<h2 id="connect">Connect in three steps</h2>
${connect(mcpUrl)}
<p>Menu names change as these apps are updated, and some need a particular plan.</p>
<h2>What you can ask</h2>
<p>An SLO (student learning outcome) is one numbered line of your AKU-EB syllabus.</p>
<ul class="says">
<li>Use Slate to explain SLO 11.4.1 from my Chemistry syllabus</li>
<li>Which SLOs are in Chemistry topic 11?</li>
<li>Give me a question on topic 11, then mark what I write</li>
<li>Make me a timed test on organic chemistry</li>
<li>What should I study today?</li>
<li>Show me my weak SLOs</li>
<li>My exam is on 5 May. Make a revision plan</li>
<li>What plan am I on?</li>
</ul>
<p>Explanations cover SSC Chemistry. Slate's own practice questions are only for SSC Part II organic chemistry (Topic 11) so far. Short tests, written by your AI app from Slate's plan, work on any SSC Part II point a book page covers.</p>
<h2>If something goes wrong</h2>
<ul><li><b>Sign-in does not finish:</b> start the connection again from your AI app.</li><li><b>Slate is not used:</b> start your question with “Use Slate”.</li><li><b>“Not covered”:</b> the approved books loaded so far do not teach that point.</li><li><b>Forgotten password:</b> it can't be reset yet. Write to ${mail}.</li></ul>
<h2>Disconnect</h2>
<p>Remove Slate in your AI app's connector settings. To delete your account too, write to ${mail}.</p>
<h2>For reviewers</h2>
<details class="tech"><summary>Technical list of tools</summary>
<table><thead><tr><th>Tool</th><th>What it does</th><th>Changes anything?</th></tr></thead><tbody>
<tr><td><code>find_slo</code></td><td>Finds the number of a syllabus point, for your AI app.</td><td>No</td></tr>
<tr><td><code>list_slos</code></td><td>Opens a card with the syllabus points of a topic, word for word.</td><td>No</td></tr>
<tr><td><code>explain_slo</code></td><td>Gives the textbook passages for one syllabus point, with book, chapter and page.</td><td>No</td></tr>
<tr><td><code>search_books</code></td><td>Finds where the approved books talk about something, with the page.</td><td>No</td></tr>
<tr><td><code>drawing_guide</code></td><td>Gives your AI app Slate's guide to designing a drawing, and the names of matching icons.</td><td>No</td></tr>
<tr><td><code>draw_visual</code></td><td>Shows an interactive drawing the AI wrote for your question. Slate checks that it works, not that its facts are right.</td><td>No</td></tr>
<tr><td><code>draw_for_slo</code></td><td>Puts the AI's drawing on the syllabus point card, in place of a second card.</td><td>Keeps the drawing for a week</td></tr>
<tr><td><code>slo_drawing</code></td><td>Used by the syllabus point card, not by your AI app, to get that drawing.</td><td>No</td></tr>
<tr><td><code>draw_slo</code></td><td>Used by the syllabus point card, not by your AI app. Slate's own AI draws a small picture from the book passages. Nothing about you is sent to it.</td><td>Counts the drawing and keeps it for a week</td></tr>
<tr><td><code>practice_question</code></td><td>Gives you one question, without its answer.</td><td>No</td></tr>
<tr><td><code>check_answer</code></td><td>Marks your answer point by point. The mark is an estimate, not a grade.</td><td>Saves the mark and your answer, for 12 months</td></tr>
<tr><td><code>mock_paper</code></td><td>Plans a specimen exam in the board's pattern, a short test on one topic, or two questions on one SLO, for your AI app to write new questions from.</td><td>No</td></tr>
<tr><td><code>show_test</code></td><td>Checks the questions your AI app wrote against the book and opens them as a timed test. No teacher has checked them.</td><td>No</td></tr>
<tr><td><code>reveal_answers</code></td><td>Used by the test card, not by your AI app. Opens the sealed answers of a question your AI app wrote, only after you finish it, so the answer never shows in the chat first.</td><td>Reads nothing new; the answers travel sealed</td></tr>
<tr><td><code>save_practice</code></td><td>Used by the test card, not by your AI app. Keeps whether each syllabus point in a short test is learning, passed or weak. This is practice, not marks.</td><td>Saves the state, not your answers</td></tr>
<tr><td><code>my_progress</code></td><td>Shows your saved marks by syllabus point, and your short test results apart, as practice.</td><td>No</td></tr>
<tr><td><code>my_mistakes</code></td><td>Shows the answers you got wrong in the last 12 months, with the right answer and why.</td><td>No</td></tr>
<tr><td><code>revision_plan</code></td><td>Makes a week-by-week plan up to your exam.</td><td>No</td></tr>
<tr><td><code>today</code></td><td>Shows what to do next: days to your exam, weak syllabus points and calls left.</td><td>No</td></tr>
<tr><td><code>get_my_profile</code>, <code>set_my_profile</code></td><td>Shows or changes your part and subjects.</td><td>Only when you change them</td></tr>
<tr><td><code>delete_my_data</code></td><td>Deletes your saved attempts, marks, short test results, drawings, part and subjects, after you confirm. Your account stays.</td><td>Yes, permanently</td></tr>
<tr><td><code>get_my_plan</code></td><td>Shows your plan, calls left today, and any seat codes you bought.</td><td>No</td></tr>
<tr><td><code>upgrade_plan</code></td><td>Makes a link to a payment page outside the chat. Payments are in test mode.</td><td>Makes the link. The plan changes only once Safepay confirms</td></tr>
<tr><td><code>redeem_seat_code</code></td><td>Uses a seat code from your teacher for 30 days of the paid plan.</td><td>Yes, your plan</td></tr>
</tbody></table></details>`,
    COPY_SCRIPT,
  );
}

export function privacyPage(): Response {
  return doc(
    "/privacy",
    "Privacy policy",
    `What Slate collects, why, who handles it and how to remove it. Last updated ${UPDATED}.`,
    ["Privacy policy | Slate", "What Slate collects from students, why, who handles it, how long it is kept and how to have it deleted."],
    `<h2>What we collect</h2>
<ul>
<li><b>Account:</b> your name and email address. If you use a password, only a scrambled form of it (a hash). If you use Google, only your name and email address are taken; the photo and Google's access tokens are not kept.</li>
<li><b>Your part, subjects and exam date:</b> what you choose when you connect or tell the assistant, so answers fit you. The exam date is optional. If you skip the short test after a topic, the time you skipped it is saved, so you are not asked again for a week.</li>
<li><b>Study records:</b> for each marked answer, the subject, syllabus point, question type, marks and time. </li>
<li><b>Your answers:</b> what you wrote in a practice question or a test, with the question, the right answer and why, so you can look at your mistakes later (ask Slate for "my mistakes"). They are kept for 12 months, then deleted. Nobody else sees them, and they are not used for anything else. Delete them any time with the delete tool below.</li>
<li><b>Short test results:</b> for each syllabus point in a short test, whether you are learning it, passed it or are weak on it, and when. These questions are unchecked, so this is never counted as marks. The questions and your answers in the result itself are not stored, but see Your answers above.</li>
<li><b>Drawings:</b> the drawing on a syllabus point's card, written by the AI, so an old chat still shows it. It stops being used after 7 days and is deleted the next time a drawing is saved for you.</li>
<li><b>Use records:</b> which tool was called, when, how it ended and the names of the inputs (not their values), plus counts used to limit how often tools are called.</li>
<li><b>Plan and payments:</b> what was bought, the price, the time and the payment's ID, plus any seat codes. Card details are typed on Safepay's page and never reach Slate. A mobile number or IBAN typed for a Raast request is passed to Safepay and not kept.</li>
<li><b>Security:</b> your IP address is used briefly to limit repeated sign-in attempts. A session cookie keeps you signed in during connection.</li>
<li><b>Views of the plans:</b> how many times the plans on the home page were seen each day, and nothing about who visited. Your browser remembers the date so that it is counted once a day.</li>
<li><b>Server logs:</b> technical records of requests and errors, with emails and secrets removed from error messages.</li>
</ul>
<h2>What we do not collect</h2>
<p>Slate does not read your conversation with Claude or ChatGPT. It receives only the inputs of the tool being called. We do not keep a phone number, or ask for your school, birth date or photo. We do not sell your data or use it for advertising.</p>
<h2>Why we use it</h2>
<p>To sign you in, answer your requests, show your progress, count how many people try and buy a pass, keep the service secure and fix faults.</p>
<h2>Who handles it</h2>
<ul><li><b>Cloudflare</b> runs the server and holds sign-in data and server logs.</li><li><b>Neon</b> holds study and use records.</li><li><b>Safepay</b> takes payments, only if you choose to pay.</li><li><b>Google</b>, only if you choose to sign in with Google.</li><li><b>Your AI app</b> (Anthropic or OpenAI) receives Slate's answers and handles them under its own privacy policy.</li></ul>
<p>These services may process data outside your country.</p>
<h2>How long we keep it</h2>
<p>Account, study and use records are kept until you ask us to delete them or delete your study records yourself. Payment records are not removed with study records. Server logs expire after a few days.</p>
<h2>Your choices</h2>
<ul><li>Delete your study records at any time by asking Slate to delete them, then confirming.</li><li>Ask for a copy, a correction or deletion of your account and all records by writing to ${mail}. We will act within 30 days.</li></ul>
<h2>Age</h2>
<p>Slate is not for children under 13. If you are under 18, ask a parent or guardian before creating an account, and follow your AI app's age rules.</p>
<h2>Changes and contact</h2>
<p>If this policy changes, the date above changes with it. Questions go to ${mail}.</p>`,
  );
}

export function termsPage(): Response {
  return doc(
    "/terms",
    "Terms of use",
    `The rules for using Slate. Last updated ${UPDATED}.`,
    ["Terms of use | Slate", "The rules for using Slate: who may use it, checking what you study, fair use and how to stop."],
    `<h2>The service</h2><p>Slate is a study aid that works inside an AI app. It is still being built, and parts of it may change or be unavailable. The free plan has a daily limit and covers the first chapter of each subject. Paying is in test mode, so no real money is taken yet.</p>
<h2>Paying and refunds</h2><p>The paid plan is a 30-day pass. It does not renew by itself, and no money is taken again unless you pay again. When it ends you go back to the free plan and your progress stays. There are no refunds once a pass or a teacher's seat is paid for. This does not take away any right the law gives you.</p>
<h2>Who may use it</h2><p>You must be at least 13. If you are under 18, you need a parent's or guardian's permission. You must also meet the age rules of the AI app you use; Claude, for example, is for people 18 or older.</p>
<h2>Your account</h2><p>Use your own email address, keep your password private and do not share your account.</p>
<h2>Check what you study</h2><p>Explanations are written by your AI app from textbook passages and can be wrong. The practice questions and marking rules were written with AI and have not been checked by a teacher, so marks are estimates. Books can contain mistakes. Check the cited page, and follow your teacher and the board's notices. Slate does not promise any exam result.</p>
<h2>Fair use</h2><p>Do not try to reach other people's data, copy the books' text in bulk, overload the service or get around its limits. We may suspend an account that does.</p>
<h2>Books and marks</h2><p>Textbook passages belong to their publishers and are quoted to support your study. AKU-EB, Claude and ChatGPT are names of their owners. Slate is not affiliated with them.</p>
<h2>Liability</h2><p>Slate is provided as it is. As far as the law allows, we are not liable for losses from relying on it.</p>
<h2>Ending</h2><p>You can stop at any time by disconnecting Slate and asking us to delete your account.</p>
<h2>Contact</h2><p>${mail}</p>`,
  );
}

export function supportPage(): Response {
  return doc(
    "/support",
    "Support",
    "Tell us what happened and we will help.",
    ["Support | Slate", "Get help with Slate, report a mistake in an explanation or a page number, or ask for your data to be deleted."],
    `<h2>Write to us</h2><p>${mail}</p><p>Say which app you used (Claude or ChatGPT), what you asked, and what you saw. Do not send your password.</p>
<h2>Report a mistake</h2><p>If an explanation or a cited page looks wrong, send the syllabus number and the book and page.</p>
<h2>Delete your data</h2><p>Ask Slate in your chat to delete your study records. To delete the account itself, email us from its address.</p>
<h2>Security problems</h2><p>Email the details privately and give us time to fix them before sharing them.</p>`,
  );
}

export function notFoundPage(): Response {
  return page("Page not found | Slate", `${siteHeader()}
<main id="main"><header class="doc-top dark"><div class="w"><h1>Page not found</h1><p class="lede">Go to the <a href="/">home page</a> or the <a href="/docs">guide</a>.</p></div></header></main>
${siteFooter()}`);
}
