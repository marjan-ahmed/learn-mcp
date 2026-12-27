import { siteFooter, siteHeader } from "../auth/layout";
import { page } from "../auth/page-shell";
import { FREE_TOPIC, PLAN_STYLE, planCards, TOPICS } from "./plan-cards";
import { faqData, seoHead } from "./seo";

// /plans: what each plan opens, how to pay, and what to know before paying.

const TITLE = "AKU-EB SSC Chemistry: free topic or all 16 for Rs 499 | Slate";
const DESCRIPTION = "Compare Slate's plans. Study AKU-EB organic chemistry free, or open all 16 SSC Chemistry topics for Rs 499 for 30 days. It never renews by itself.";

const STYLE = `${PLAN_STYLE}
  .band { padding-block: 4rem; }
  .band h2 + * { margin-top: 1.5rem; }
  .note { margin-top: 2rem; font-weight: 600; }
  .note + p { margin-top: 0.5rem; }
  .parts { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2.5rem; }
  .parts ol { list-style: none; margin-top: 0.75rem; }
  .parts li { display: flex; gap: 0.75rem; align-items: center; min-height: 3rem; padding-block: 0.5rem; border-bottom: 1px solid var(--rule); }
  .parts li > b { flex: none; width: 1.75rem; }
  .parts li em { margin-left: auto; padding: 0.25rem 0.75rem; border-radius: 999px; background: var(--lime); font-style: normal; font-weight: 600; }
  .buy .steps { gap: 1.25rem; }
  .buy .steps li::before { color: var(--ink); }
  .buy .steps span { display: block; }
  .buy q { font-weight: 600; }
  @media (min-width: 54rem) {
    .band { padding-block: 6rem; }
    .parts { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 4rem; }
    .two { display: grid; grid-template-columns: 5fr 7fr; gap: 4rem; align-items: start; }
    .two h2 + * { margin-top: 0; }
  }
`;

const FAQ = [
  ["Should I pay for Monthly?", "Try Topic 11 first, because it is free and works the same way. If you only need organic chemistry, stay on Free. Monthly is for studying the other 15 SSC Chemistry topics."],
  ["Does it renew by itself?", "No. You pay once for 30 days. When they end you go back to Free, and your progress stays."],
  ["Can a parent pay?", "Yes. The payment page is a link, so you can send it to a parent. They don't need a Slate account, and the page shows no name or marks. The link lasts one hour."],
  ["Does every topic have practice questions?", "Not yet. Only Topic 11 has questions with marking. The other 15 topics have explanations with book pages."],
  ["Is every syllabus point covered?", "No. Over 200 of the 284 SSC Chemistry points have an approved book page. For the rest, Slate tells you it has no approved source."],
  ["Is real money taken now?", "No. Payments are in test mode, so no real money is taken yet."],
  ["I'm a teacher. Can I pay for my students?", "Yes. A seat is Rs 499 for one student for 30 days. You get a code to give to each student, and you can't see their marks."],
] as const;

const part = (title: string, from: number) =>
  `<section><h3>${title}</h3><ol>${TOPICS.slice(from, from + 8)
    .map((name, i) => `<li><b>${from + i + 1}</b>${name}${from + i + 1 === FREE_TOPIC ? "<em>Free</em>" : ""}</li>`)
    .join("")}</ol></section>`;

const MAIN = `<main id="main">
<header class="doc-top dark"><div class="w"><h1>One topic free. All 16 for Rs&nbsp;499</h1><p class="lede">Learn SSC Chemistry from your textbook, inside Claude or ChatGPT. Start with organic chemistry, and pay only if it helps you.</p></div></header>
<section class="band pink" aria-label="Compare the plans"><div class="w">
  ${planCards()}
  <p class="note">Payments are in test mode. No real money is taken yet.</p>
</div></section>
<section class="band" id="topics"><div class="w">
  <h2>What Monthly opens</h2>
  <div class="parts">${part("SSC Part I", 0)}${part("SSC Part II", 8)}</div>
</div></section>
<section class="band lime buy" id="buy"><div class="w two">
  <h2>How to get Monthly</h2>
  <ol class="steps">
    <li><span><b>Connect Slate and sign in</b><br>It's free. <a href="/#connect">See the three steps</a></span></li>
    <li><span><b>Ask in your chat</b><br><q>Use Slate to upgrade my plan</q></span></li>
    <li><span><b>Open the link and pay</b><br>You can do it yourself or send the link to a parent. Your next question uses the new plan.</span></li>
  </ol>
</div></section>
<section class="band" id="questions"><div class="w two">
  <h2>Before you pay</h2>
  <div>${FAQ.map(([q, a], i) => `<details${i === 0 ? " open" : ""}><summary>${q}</summary><p>${a}</p></details>`).join("\n    ")}</div>
</div></section>
</main>`;

export function plansPage(): Response {
  return page(TITLE, `${siteHeader()}\n${MAIN}\n${siteFooter()}`, "", 200, { head: seoHead("/plans", TITLE, DESCRIPTION, [faqData(FAQ)]), style: STYLE });
}
