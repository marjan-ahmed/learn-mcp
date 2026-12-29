// Free and Monthly side by side, then the price: on the home page
// (plans.ts) and on the payment page (src/billing/page.ts). The order is on purpose: what
// a student gets comes before what it costs, and what they might fear about
// paying is answered beside the button. The prices and limits are rows in Neon's `plans`
// table and the topics are what is loaded, so when either changes, change this
// file in the same edit.

// SSC Chemistry, in syllabus order. Topic 11 is the free one.
export const TOPICS = [
  "Fundamentals of Chemistry", "Stoichiometry", "Atomic Structure", "Periodic Table and Periodicity",
  "Structure of Molecules", "States of Matter", "Solutions", "Electrochemistry",
  "Chemical Equilibrium", "Acids, Bases and Salts", "Organic Chemistry", "Hydrocarbons",
  "Natural and Synthetic Polymers", "Environmental Chemistry I: Atmosphere", "Environmental Chemistry II: Water", "Chemical Industries",
] as const;
export const FREE_TOPIC = 11;

export const PLAN_STYLE = `
  .plan { position: relative; padding: 1.5rem 1.25rem; border-radius: 1.5rem; background: var(--white); color: var(--ink); }
  .plan :is(h2, h3) { font-size: 1.375rem; }
  .plan .price { margin-block: 0.75rem 1.25rem; }
  .plan .price b { display: block; font: 600 clamp(2.75rem, 15vw, 4rem)/1 var(--head); letter-spacing: -0.06em; white-space: nowrap; }
  .plan .price span { display: block; margin-top: 0.5rem; }
  .plan .button { width: 100%; margin-top: 1.25rem; text-align: center; }
  .plan .button + p { margin-top: 0.75rem; }
  /* Monthly is the slate itself, in its wooden frame. */
  .plan.monthly { --rule: #454b52; background: linear-gradient(165deg, #30353b, #1d2024); border: 0.75rem solid var(--wood); border-radius: 2rem; }
  .plan.monthly, .plan.monthly h2, .plan.monthly h3 { color: var(--page); }
  .plan.monthly .price b { color: var(--lime); }
  .plan .facts { list-style: none; display: grid; gap: 0.625rem; margin-top: 1.25rem; }
  .plan .facts li { padding-left: 1.5rem; position: relative; }
  .plan .facts li::before { content: ""; position: absolute; left: 0; top: 0.55em; width: 0.625rem; height: 0.625rem; border-radius: 0.2rem; background: var(--lime); }
  /* The comparison: a table, so it stays side by side on a phone. */
  .vs { width: 100%; border-collapse: separate; border-spacing: 0; table-layout: fixed; border-radius: 1.5rem; overflow: hidden; background: var(--white); color: var(--ink); }
  .vs :is(th, td) { padding: 0.75rem 0.625rem; text-align: left; vertical-align: top; border-top: 1px solid var(--rule); font-weight: 400; line-height: 1.35; }
  .vs thead :is(th, td) { border-top: 0; padding-block: 1rem; font: 600 1.0625rem/1.2 var(--head); letter-spacing: -0.04em; }
  .vs tbody th { width: 30%; color: var(--soft); }
  .vs tr > :last-child { background: var(--ink); color: var(--page); border-color: #454b52; font-weight: 600; }
  .vs thead tr > :last-child { color: var(--lime); }
  .price-card { max-width: 40rem; margin: 2.5rem auto 0; }
  @media (min-width: 40rem) { .plan { padding: 2rem; } .vs :is(th, td) { padding: 1rem 1.5rem; } }
  @media (min-width: 54rem) { .plan.monthly { padding: 2.5rem 2rem; } }
`;


// What a student can finish, before any price. Of Part II's 153 points, 121 have a
// book page, and 121 / 30 is 4.03.
export const OUTCOME = {
  title: "Study SSC Part II Chemistry in 30 days",
  text: "121 syllabus points have a book page in Slate. At about four a day, you can learn each one from the book and test yourself on it in a month.",
} as const;

// What someone about to pay most needs to know. The home page and the payment
// page show the same list, so they can't disagree. Marjan decided on 29 December
// 2026 that there are no refunds; the terms (pages.ts) say the same.
export const PASS_FACTS = [
  "It is a 30-day pass, not a subscription.",
  "It does not renew by itself.",
  "No money is taken again unless you pay again.",
  "There are no refunds, so try the free topic first.",
] as const;
export const passFacts = () => `<ul class="facts">${PASS_FACTS.map((f) => `<li>${f}</li>`).join("")}</ul>`;

// 499 / 30 is 16.63.
const A_DAY = "About Rs&nbsp;17 a day for 30&nbsp;days";

export const PRICE = `<p class="price"><b>Rs&nbsp;499</b><span>${A_DAY}</span></p>`;

const COMPARED: [what: string, free: string, monthly: string][] = [
  ["Topics", "1 of 16: organic chemistry", "All 16, Part I and Part II"],
  ["Points with a book page", "17", "Over 200"],
  ["Short tests", "On Topic 11", "On covered points, SSC Part II"],
  ["Marks saved", "Topic 11 questions", "Topic 11 questions only, for now"],
  ["Requests a day", "20", "100"],
  ["Lasts", "No time limit", "30 days, then back to Free. Your progress stays"],
];

export const comparePlans = () => `<table class="vs">
  <thead><tr><td><span class="sr">What you get</span></td><th scope="col">Free</th><th scope="col">Monthly</th></tr></thead>
  <tbody>${COMPARED.map(([what, free, monthly]) => `<tr><th scope="row">${what}</th><td>${free}</td><td>${monthly}</td></tr>`).join("")}</tbody>
</table>`;

// The price, once, after the comparison. The button says what it is for, and the
// line under it says what a tap does, because the paying itself starts in the chat.
export const priceCard = () => `<article class="plan monthly dark price-card" id="price">
  <h3>The 30-day pass</h3>
  ${PRICE}
  ${passFacts()}
  <a class="button primary" href="#buy">Get the 30-day pass for Rs&nbsp;499</a>
  <p>This shows you the three steps. You pay from a link Slate gives you in your chat.</p>
  <p class="soft">Payments are in test mode. No real money is taken yet.</p>
  <a class="button" href="#connect">Start with the free topic</a>
</article>`;
