import { MCP_URL } from "../auth/layout";
import { comparePlans, FREE_TOPIC, OUTCOME, priceCard, TOPICS } from "./plan-cards";

// The home page's plans section, and the only place on the website with a price.
// In this order: what a student can finish, what each plan opens, the price, how
// to pay and what to know first. The demo (demo/index.ts) comes just before it.
// The payment page (src/billing/page.ts) repeats the same facts.

export const PLANS_STYLE = `
  .plans > .w > * + * { margin-top: 1.5rem; }
  .plans h3 { font-size: 1.375rem; }
  .plans .plan h3 + * { margin-top: 0.75rem; }
  .plans details { border-color: var(--ink); }
  .plans .pay { display: grid; grid-template-columns: minmax(0, 1fr); gap: 3rem; margin-top: 3rem; }
  .plans .pay h3 { margin-bottom: 1rem; }
  .plans .steps { gap: 1.25rem; }
  .plans .steps li::before { color: var(--ink); }
  .plans .steps span { display: block; }
  .plans q { font-weight: 600; }
  .parts { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.5rem; padding-bottom: 1.5rem; }
  .parts ol { list-style: none; margin-top: 0.5rem; }
  .parts li { display: flex; gap: 0.75rem; align-items: center; min-height: 2.5rem; padding-block: 0.375rem; }
  .parts li > b { flex: none; width: 1.75rem; }
  .parts li em { margin-left: auto; padding: 0.25rem 0.75rem; border-radius: 999px; background: var(--lime); font-style: normal; font-weight: 600; }
  @media (min-width: 54rem) { .parts, .plans .pay { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 4rem; } }
`;

export const PLANS_FAQ = [
  ["Should I pay for Monthly?", "Try Topic 11 first, because it is free and works the same way. If you only need organic chemistry, stay on Free. Monthly is for studying the other 15 SSC Chemistry topics."],
  ["Does it renew by itself?", "No. It is a 30-day pass. When it ends you go back to Free, your progress stays, and no money is taken again unless you pay again."],
  ["Can I get a refund?", "No. There are no refunds once you have paid. Topic 11 is free with no time limit, so you can see how Slate works before you decide."],
  ["Can a parent pay?", "Yes. The payment page is a link, so you can send it to a parent. They don't need a Slate account, and the page shows no name or marks. The link lasts one hour."],
  ["What else do I need?", "A Claude or ChatGPT account that can add Slate. The Rs 499 is for Slate only. It doesn't pay for Claude or ChatGPT."],
  ["Does every topic have practice questions?", "Only Topic 11 has Slate's own questions, with marks saved to your progress. In SSC Part II, Slate also plans a short test on any covered point and your AI app writes the questions. No teacher has checked them."],
  ["Is every syllabus point covered?", "No. Over 200 of the 284 SSC Chemistry points have an approved book page: 121 of the 153 in Part II. For the rest, Slate tells you it has no approved source."],
  ["I'm a teacher. Can I pay for my students?", "Yes. A seat is Rs 499 for one student for 30 days, with no refunds. You get a code to give to each student, and you can't see their marks."],
] as const;

const part = (title: string, from: number) =>
  `<section><p><b>${title}</b></p><ol>${TOPICS.slice(from, from + 8)
    .map((name, i) => `<li><b>${from + i + 1}</b>${name}${from + i + 1 === FREE_TOPIC ? "<em>Free</em>" : ""}</li>`)
    .join("")}</ol></section>`;

export const plansSection = () => `<section class="band pink plans" id="plans"><div class="w">
  <h2>${OUTCOME.title}</h2>
  <p>${OUTCOME.text}</p>
  ${comparePlans()}
  <details id="topics"><summary>See all 16 topics</summary><div class="parts">${part("SSC Part I", 0)}${part("SSC Part II", 8)}</div></details>
  ${priceCard()}
  <div class="pay">
  <div id="buy"><h3>How to get the 30-day pass</h3>
  <ol class="steps">
    <li><span><b>Connect Slate and sign in</b><br>It's free. <a href="#connect">See the three steps</a></span></li>
    <li><span><b>Ask in your chat</b><br><q>Use Slate to get the 30-day pass</q></span></li>
    <li><span><b>Open the link and pay</b><br>You can do it yourself or send the link to a parent. The page repeats the price and the no-refund rule before you pay. Your next question uses the new plan.</span></li>
  </ol></div>
  <div><h3>Before you pay</h3>
    ${PLANS_FAQ.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join("\n    ")}</div>
  </div>
</div></section>`;

// Counts a visit when the plans come into view, at most once a day in each
// browser. Only "one more" is sent: the date stays in the browser, and the server
// keeps a number for the day.
export const COUNTER = new URL("/count/plans", MCP_URL);
export const COUNT_SCRIPT = `
  new IntersectionObserver((entries, watch) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    watch.disconnect();
    try {
      const day = new Date().toDateString();
      if (localStorage.getItem("plans-counted") === day) return;
      fetch(${JSON.stringify(COUNTER.href)}, { method: "POST", keepalive: true }).then((r) => { if (r.ok) localStorage.setItem("plans-counted", day); }).catch(() => {});
    } catch {}
  }).observe(document.querySelector("#plans .vs"));
`;
