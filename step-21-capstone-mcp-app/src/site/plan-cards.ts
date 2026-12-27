// Free and Monthly side by side: on the home page, on /plans, and (Monthly only)
// beside the payment form. The prices and limits are rows in Neon's `plans`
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
  .cards { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2.5rem; align-items: center; }
  .plan { position: relative; padding: 1.5rem 1.25rem; border-radius: 1.5rem; background: var(--white); color: var(--ink); }
  .plan :is(h2, h3) { font-size: 1.375rem; }
  .plan .price { margin-block: 0.75rem 1.25rem; }
  .plan .price b { display: block; font: 600 clamp(2.75rem, 15vw, 4rem)/1 var(--head); letter-spacing: -0.06em; white-space: nowrap; }
  .plan .price span { display: block; margin-top: 0.5rem; }
  /* Sixteen topics, drawn the same size in both cards: the difference you buy. */
  .map { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 0.25rem; }
  .map i { display: grid; place-items: center; aspect-ratio: 1; border: 1.5px dashed var(--edge); border-radius: 0.5rem; font: 600 0.8125rem/1 "Onest", "Onest fallback", sans-serif; color: var(--soft); }
  .map .on { border: 0; background: var(--lime); color: var(--ink); }
  .map + p { margin-top: 0.75rem; font-weight: 600; }
  .plan dl { margin: 1.25rem 0 0; }
  .plan dl div { display: grid; grid-template-columns: 6.5rem minmax(0, 1fr); gap: 0.75rem; padding-block: 0.625rem; border-top: 1px solid var(--rule); }
  .plan dt { color: var(--muted); }
  .plan dd { margin: 0; font-weight: 600; }
  .plan .button { width: 100%; margin-top: 1.25rem; }
  .plan .button + p { margin-top: 0.75rem; text-align: center; }
  /* Monthly is the slate itself, in its wooden frame. */
  .plan.monthly { --rule: #454b52; background: linear-gradient(165deg, #30353b, #1d2024); border: 0.75rem solid var(--wood); border-radius: 2rem; }
  .plan.monthly, .plan.monthly h2, .plan.monthly h3 { color: var(--page); }
  .plan.monthly .price b { color: var(--lime); }
  .plan .tag { position: absolute; right: 0.25rem; top: -1.75rem; padding: 0.7rem 1rem; border-radius: 999px; background: var(--lime); color: var(--ink); font-weight: 600; line-height: 1; transform: rotate(4deg); }
  /* The topic tiles light up one after another as a card comes into view. */
  @keyframes tile { from { opacity: 0; scale: 0.4; } }
  @media (prefers-reduced-motion: no-preference) {
    @supports (animation-timeline: view()) {
      .map .on { animation: tile linear both; animation-timeline: view(); animation-range: entry calc(20% + var(--i) * 25%) entry calc(140% + var(--i) * 25%); }
    }
  }
  @media (min-width: 40rem) { .plan { padding: 2rem; } }
  @media (min-width: 54rem) { .cards { grid-template-columns: 5fr 6fr; gap: 2rem; } .plan.monthly { padding: 2.5rem 2rem; } }
`;

const map = (open: (n: number) => boolean) => `<div class="map" aria-hidden="true">${TOPICS.map((_, i) => `<i${open(i + 1) ? ' class="on"' : ""} style="--i:${i}">${i + 1}</i>`).join("")}</div>`;
const rows = (...list: [string, string][]) => `<dl>${list.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>`;

const FREE = `<article class="plan free">
  <h3>Free</h3>
  <p class="price"><b>Rs&nbsp;0</b><span>No card and no time limit</span></p>
  ${map((n) => n === FREE_TOPIC)}
  <p>1 of 16 SSC Chemistry topics: organic chemistry</p>
  ${rows(["Explained", "17 syllabus points, with the book page"], ["Practice", "Questions with marking, Topic 11"], ["Each day", "20 requests"])}
  <a class="button" href="/#connect">Start free</a>
</article>`;

// `heading` is h2 where the card stands alone; `action` is the button under it.
export const monthlyCard = (heading: "h2" | "h3" = "h3", action = "") => `<article class="plan monthly dark">
  <span class="tag">About Rs 17 a day</span>
  <${heading}>Monthly</${heading}>
  <p class="price"><b>Rs&nbsp;499</b><span>Paid once for 30 days. It never renews by itself</span></p>
  ${map(() => true)}
  <p>All 16 SSC Chemistry topics, Part I and Part II</p>
  ${rows(["Explained", "Over 200 syllabus points, with the book page"], ["Practice", "Questions with marking, Topic 11 only for now"], ["Each day", "100 requests"], ["After 30 days", "You go back to Free, and your progress stays"])}
  ${action}
</article>`;

export const planCards = () => `<div class="cards">
${FREE}
${monthlyCard("h3", `<a class="button primary" href="/plans#buy">Get Monthly</a>`)}
</div>`;
