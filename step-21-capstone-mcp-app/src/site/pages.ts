import { page } from "../auth/page-shell";
import { CONTACT_EMAIL, siteFooter, siteHeader } from "../auth/layout";

// The public website, published to Cloudflare Pages by scripts/build-site.ts:
// what Slate is, how to connect it, and the documents the
// Claude and ChatGPT directories ask for (guide, privacy policy, terms,
// support). Every claim here has to stay true of the code: when a tool is
// added, or what is stored changes, change these words in the same edit.

const UPDATED = "28 December 2026";
const mail = `<a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>`;

// `hero` is full width, above the centred column.
function site(title: string, main: string, hero = ""): Response {
  return page(title, `${siteHeader()}\n${hero}<main class="site">\n${main}\n</main>\n${siteFooter()}`);
}

// A long document: a title, a line under it, then sections.
function doc(title: string, lead: string, sections: string): Response {
  const links: string[] = [];
  const text = sections.replace(/<h2(?: id="([^"]+)")?>([^<]+)<\/h2>/g, (_, given: string | undefined, heading: string) => {
    const id = given ?? heading.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    links.push(`<a href="#${id}">${heading}</a>`);
    return `<h2 id="${id}">${heading}</h2>`;
  });
  return site(
    `Slate ${title.toLowerCase()}`,
    `<article class="doc"><header><h1>${title}</h1><p class="lede">${lead}</p></header>
<nav class="toc" aria-label="On this page">${links.join("")}</nav>
<div class="text">\n${text}\n</div></article>`,
  );
}

// One example in the product demo: the question and what Slate sends back.
const demoCase = (id: string, question: string, answer: string) => `<div class="case c-${id}">
  <p class="you">${question}</p><div>${answer}</div>
</div>`;

const caseTab = (id: string, label: string, checked = "") =>
  `<label><input type="radio" name="case" id="c-${id}"${checked}><span>${label}</span></label>`;

export function homePage(): Response {
  return site(
    "Slate: study for AKU-EB from your own textbooks",
    `<section class="name" id="name">
  <div>
    <h2>Why we're called Slate</h2>
    <p>A slate is a small writing board in a wooden frame. Schoolchildren once practised their letters and sums on one: write, check, wipe it clean and try again.</p>
    <p>Slate works the same way. Answer a question, see which marks you missed, then have another go.</p>
  </div>
  <div class="chalk" role="img" aria-label="A school slate with a practice answer chalked on it">
    <p>Define isomerism.</p>
    <p>Same formula, different structure.</p>
    <p>1 of 2 marks. Try again!</p>
  </div>
</section>

<section class="subjects">
  <h2>Subjects for SSC and HSSC</h2>
  <ul>
    <li><b>Chemistry</b><span>SSC Part II organic chemistry is ready</span></li>
    <li><b>Physics</b><span>Coming later</span></li>
    <li><b>Biology</b><span>Coming later</span></li>
    <li><b>Mathematics</b><span>Coming later</span></li>
  </ul>
</section>

<section class="how" id="how">
  <h2>How it works</h2>
  <ol>
    <li><h3>Connect once</h3><p>Add Slate to Claude or ChatGPT and sign in.</p></li>
    <li><h3>Ask by syllabus number</h3><p>Such as “Explain Chemistry SLO 11.4.1”.</p></li>
    <li><h3>Check the page</h3><p>Open your book at the page named and read it yourself.</p></li>
  </ol>
</section>

<section class="faq">
  <h2>Questions</h2>
  <div>
  <details open><summary>What do I need?</summary><p>A Claude or ChatGPT account that allows connectors, and a free Slate account.</p></details>
  <details><summary>What does Slate keep?</summary><p>Your name, email address and study records, not your chat. See the <a href="/privacy">privacy policy</a>.</p></details>
  <details><summary>Is Slate from AKU-EB?</summary><p>No, it is independent.</p></details>
  </div>
</section>`,
    `<div class="board"><div class="bar hero">
<div>
  <h1>Your <span class="nowrap">AKU-EB</span> syllabus, explained from your own books</h1>
  <p class="lede">Ask in Claude or ChatGPT. Every answer names the book and page.</p>
  <a class="button primary" href="/docs#connect">Connect Slate</a>
  <p class="hand">Check the page yourself!</p>
</div>
<div>
<div class="window">
  <fieldset class="tabs"><legend>Example</legend>${caseTab("cited", "A cited answer", " checked")}${caseTab("mistake", "A mistake in a book")}${caseTab("missing", "Not in your books")}</fieldset>
  ${demoCase("cited", "Define isomerism. SLO 11.4.1",
    "<p><mark>Compounds with the same molecular formula but different structures are isomers.</mark></p><p>Butane and 2-methylpropane are both C₄H₁₀, joined in a different order.</p><p class=\"cite\">Textbook, chapter 11, page 48</p>")}
  ${demoCase("mistake", "Show me the formula of n-butane from my book.",
    "<p>n-butane is CH₃CH₂CH₂CH₃.</p><p><mark>This page prints the end of the formula as CH5.</mark> It should be CH₃.</p><p class=\"cite\">Reference book, page 117</p>")}
  ${demoCase("missing", "Explain nitro compounds. SLO 11.2.4",
    "<p><mark>Your approved books do not cover nitro compounds.</mark></p><p>Slate tells you this, so you can ask your teacher instead of learning a guess. It searches only approved textbooks, not the web.</p><p class=\"cite\">Partly covered</p>")}
</div>
<p class="note">Example answers.</p>
</div>
</div></div>\n`,
  );
}

export function docsPage(mcpUrl: string): Response {
  return doc(
    "Guide",
    "Connect Slate to your AI app, then ask about your syllabus.",
    `<h2 id="connect">Connect in Claude</h2>
<ol><li>Open <b>Settings</b>, then <b>Connectors</b>.</li><li>Choose <b>Add custom connector</b>.</li><li>Paste the server address: <code>${mcpUrl}</code></li><li>Choose <b>Connect</b>, sign in to Slate and choose <b>Allow</b>.</li></ol>
<h2>Connect in ChatGPT</h2>
<ol><li>Open <b>Settings</b> and find where custom MCP servers are added (under Plugins, or developer mode).</li><li>Paste the server address above and pick sign-in with OAuth.</li><li>Sign in to Slate and choose <b>Allow</b>.</li></ol>
<p>Menu names change as these apps are updated, and some need a particular plan.</p>
<h2>Ask your first question</h2>
<ul><li>“Use Slate to explain SLO 11.2.3 from my SSC Part II Chemistry syllabus.”</li><li>“Explain Chemistry SLO 11.4.1 for a 3-mark answer.”</li><li>“Give me a question on Chemistry topic 11 and mark my answer.”</li><li>“Show me my Slate progress.”</li></ul>
<p>An SLO (student learning outcome) is one numbered line of your AKU-EB syllabus.</p>
<h2>What Slate can do</h2>
<table><thead><tr><th>Tool</th><th>What it does</th><th>Changes anything?</th></tr></thead><tbody>
<tr><td><code>list_slos</code></td><td>Lists the syllabus points of a topic.</td><td>No</td></tr>
<tr><td><code>explain_slo</code></td><td>Gives the textbook passages for one syllabus point, with book, chapter and page.</td><td>No</td></tr>
<tr><td><code>search_books</code></td><td>Finds where the approved books talk about something, with the page.</td><td>No</td></tr>
<tr><td><code>practice_question</code></td><td>Gives you one question, without its answer.</td><td>No</td></tr>
<tr><td><code>check_answer</code></td><td>Marks your answer point by point. The mark is an estimate, not a grade.</td><td>Saves the mark, not your words</td></tr>
<tr><td><code>mock_paper</code></td><td>Builds a timed paper or topic test. Only organic chemistry (Topic 11) has questions so far.</td><td>No. Its screen saves your marks</td></tr>
<tr><td><code>my_progress</code></td><td>Shows your saved marks by syllabus point.</td><td>No</td></tr>
<tr><td><code>revision_plan</code></td><td>Makes a week-by-week plan up to your exam.</td><td>No</td></tr>
<tr><td><code>get_my_profile</code>, <code>set_my_profile</code></td><td>Shows or changes your part and subjects.</td><td>Only when you change them</td></tr>
<tr><td><code>delete_my_data</code></td><td>Deletes your saved attempts, marks, part and subjects, after you confirm. Your account stays.</td><td>Yes, permanently</td></tr>
</tbody></table>
<h2>If something goes wrong</h2>
<ul><li><b>Sign-in does not finish:</b> start the connection again from your AI app.</li><li><b>Slate is not used:</b> start your question with “Use Slate”.</li><li><b>“Not covered”:</b> the approved books loaded so far do not teach that point.</li><li><b>Forgotten password:</b> it can't be reset yet. Write to ${mail}.</li></ul>
<h2>Disconnect</h2>
<p>Remove Slate in your AI app's connector settings. To delete your account too, write to ${mail}.</p>`,
  );
}

export function privacyPage(): Response {
  return doc(
    "Privacy policy",
    `What Slate collects, why, who handles it and how to remove it. Last updated ${UPDATED}.`,
    `<h2>What we collect</h2>
<ul>
<li><b>Account:</b> your name and email address. If you use a password, only a scrambled form of it (a hash). If you use Google, only your name and email address are taken; the photo and Google's access tokens are not kept.</li>
<li><b>Your part, subjects and exam date:</b> what you choose when you connect or tell the assistant, so answers fit you. The exam date is optional.</li>
<li><b>Study records:</b> for each marked answer, the subject, syllabus point, question type, marks and time. The text of your answer is not stored.</li>
<li><b>Use records:</b> which tool was called, when, how it ended and the names of the inputs (not their values), plus counts used to limit how often tools are called.</li>
<li><b>Plan and payments:</b> what was bought, the price, the time and the payment's ID, plus any seat codes. Card details are typed on Safepay's page and never reach Slate. A mobile number or IBAN typed for a Raast request is passed to Safepay and not kept.</li>
<li><b>Security:</b> your IP address is used briefly to limit repeated sign-in attempts. A session cookie keeps you signed in during connection.</li>
<li><b>Server logs:</b> technical records of requests and errors, with emails and secrets removed from error messages.</li>
</ul>
<h2>What we do not collect</h2>
<p>Slate does not read your conversation with Claude or ChatGPT. It receives only the inputs of the tool being called. We do not keep a phone number, or ask for your school, birth date or photo. We do not sell your data or use it for advertising.</p>
<h2>Why we use it</h2>
<p>To sign you in, answer your requests, show your progress, keep the service secure and fix faults.</p>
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
    "Terms of use",
    `The rules for using Slate. Last updated ${UPDATED}.`,
    `<h2>The service</h2><p>Slate is a study aid that works inside an AI app. It is still being built, and parts of it may change or be unavailable. The free plan has a daily limit and covers the first chapter of each subject. Paying is in test mode, so no real money is taken yet.</p>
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
    "Support",
    "Tell us what happened and we will help.",
    `<h2>Write to us</h2><p>${mail}</p><p>Say which app you used (Claude or ChatGPT), what you asked, and what you saw. Do not send your password.</p>
<h2>Report a mistake</h2><p>If an explanation or a cited page looks wrong, send the syllabus number and the book and page.</p>
<h2>Delete your data</h2><p>Ask Slate in your chat to delete your study records. To delete the account itself, email us from its address.</p>
<h2>Security problems</h2><p>Email the details privately and give us time to fix them before sharing them.</p>`,
  );
}

export function notFoundPage(): Response {
  return site("Page not found", `<article class="doc"><header><h1>Page not found</h1><p class="lede">Go to the <a href="/">home page</a> or the <a href="/docs">guide</a>.</p></header></article>`);
}
