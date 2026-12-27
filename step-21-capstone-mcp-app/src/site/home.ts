import { siteFooter, siteHeader } from "../auth/layout";
import { page } from "../auth/page-shell";
import { connect, COPY_SCRIPT } from "./connect";
import { PLAN_STYLE, planCards } from "./plan-cards";
import { homeData, seoHead } from "./seo";

// The home page. Phone first: what Slate does, what is ready for you, how to
// connect it, how marking works, what it costs, what a parent should know.
// Every claim here has to stay true of the code and of what is loaded.

const TITLE = "AKU-EB SLOs explained from your book, then practice | Slate";
const DESCRIPTION = "Ask about an AKU-EB syllabus point in Claude or ChatGPT. Slate explains it from the textbook, names the page, then you try and see what you missed.";

const STYLE = `${PLAN_STYLE}
  .band { padding-block: 4.5rem; }
  .band h2 + * { margin-top: 1.5rem; }
  .hero { padding-block: 2rem 4rem; }
  .hero .w { display: grid; gap: 1.25rem; }
  .hero h1 { font-size: clamp(1.9rem, 11.4vw, 4rem); line-height: 1.04; }
  .hero h1 span, .hero h1 i { display: block; }
  .hero h1 i { font-style: normal; }
  .hero h1 .u { position: relative; width: max-content; }
  .u svg { position: absolute; left: 0; bottom: -0.14em; width: 100%; height: 0.2em; color: var(--lime); }
  .go { display: grid; gap: 1rem; }

  /* A question, the book page that explains it, and the slate where you try. */
  .stage { display: grid; min-width: 0; margin-top: 1rem; }
  .stage > * { min-width: 0; }
  .ask { justify-self: end; margin-bottom: 0.75rem; padding: 0.6rem 1rem; border-radius: 1.25rem 1.25rem 0.375rem 1.25rem; background: var(--white); color: var(--ink); font-weight: 600; }
  .leaf { position: relative; padding: 1.75rem 1rem 5.25rem 2.75rem; border-radius: 1rem; color: var(--ink); line-height: 1.75rem; background: linear-gradient(90deg, transparent 1.94rem, #dc8ba3 1.94rem 2rem, transparent 2rem), repeating-linear-gradient(var(--white) 0 1.69rem, #d9e1e6 1.69rem 1.75rem); }
  .leaf sub { line-height: 0; }
  .leaf .src { color: var(--red); }
  .sticker { position: absolute; z-index: 1; padding: 0.7rem 1rem; border-radius: 999px; color: var(--ink); font-weight: 600; line-height: 1; }
  .leaf .sticker { right: 0.9rem; bottom: 2.75rem; background: var(--lime); transform: rotate(4deg); }
  .board .sticker { right: 1rem; bottom: -0.9rem; background: var(--pink); transform: rotate(-5deg); }
  .board { position: relative; margin: -2rem 0 0 1.5rem; padding: 0.75rem; border-radius: 1.5rem; background: linear-gradient(#d79a5c, #b9783f); box-shadow: inset 0 2px 0 rgba(255, 240, 215, 0.6); }
  .face { padding: 1.25rem 1rem 1.75rem; border-radius: 0.75rem; background: linear-gradient(165deg, #343a41, #262b30); box-shadow: inset 0 2px 5px rgba(0, 0, 0, 0.4); }
  .chalk { font: 700 1.5rem/1.2 var(--chalk); }
  .face .chalk { font-size: min(5.9vw, 1.5rem); white-space: nowrap; }
  .face .chalk:first-child { color: var(--lime); }
  .face .chalk:last-child { margin-top: 0.75rem; }
  .cursor { display: inline-block; width: 0.6rem; height: 0.2rem; margin-left: 0.3rem; border-radius: 1px; background: var(--page); }
  /* The page's one moving moment: the student starts writing, once. */
  @media (prefers-reduced-motion: no-preference) { .writes { display: inline-block; animation: write 1.4s 0.5s steps(22) both; } }
  @keyframes write { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0 -1rem 0 0); } }
  /* The hero arrives in order: headline, question, book page, then the slate. The
     headline only moves, so it is readable from the first frame. */
  @keyframes lift { from { translate: 0 1.25rem; } }
  @keyframes land { from { opacity: 0; translate: 0 2rem; scale: 0.96; } }
  @keyframes pop { from { opacity: 0; scale: 0.4; } }
  @keyframes draw { from { stroke-dashoffset: 1; } }
  @keyframes blink { 50% { opacity: 0; } }
  @media (prefers-reduced-motion: no-preference) {
    .hero h1 > span { animation: lift 500ms cubic-bezier(0.2, 0.8, 0.2, 1) both; }
    .hero h1 > span + span { animation-delay: 90ms; }
    .u path { stroke-dasharray: 1; animation: draw 700ms 450ms ease-out both; }
    .ask { animation: land 420ms 150ms cubic-bezier(0.2, 0.8, 0.2, 1) both; }
    .leaf { animation: land 480ms 280ms cubic-bezier(0.2, 0.8, 0.2, 1) both; }
    .board { animation: land 520ms 420ms cubic-bezier(0.2, 0.8, 0.2, 1) both; }
    .leaf .sticker { animation: pop 380ms 850ms cubic-bezier(0.34, 1.56, 0.64, 1) both; }
    .board .sticker { animation: pop 380ms 1000ms cubic-bezier(0.34, 1.56, 0.64, 1) both; }
    .cursor { animation: blink 900ms 1.9s steps(1) 4; }
  }

  .pick { display: grid; gap: 1.25rem; }
  .results { display: grid; gap: 1.5rem; margin-top: 1.5rem; padding: 1.5rem; border-radius: 1.5rem; background: var(--white); }
  .results h3 { font-size: 1.375rem; }
  .results p { margin-top: 0.75rem; }
  @supports selector(:has(*)) {
    .results > div { display: none; }
    #class:not(:has(#l-hssc:checked, #s-other:checked)):has(#p-1:checked) .r-one,
    #class:not(:has(#l-hssc:checked, #s-other:checked)):has(#p-2:checked) .r-two,
    #class:has(#l-ssc:checked):has(#s-other:checked) .r-other,
    #class:has(#l-hssc:checked) .r-hssc { display: block; }
  }

  .try h2 { font-size: clamp(2rem, 6vw, 4rem); }
  .try .q { margin-top: 2rem; }
  .try .chalk { font-size: clamp(1.75rem, 5vw, 3.5rem); line-height: 1.15; }
  .try s { text-decoration-color: var(--lime); text-decoration-thickness: 3px; }
  .try .state { margin-block: 1rem; }
  .try .note { margin-top: 1rem; }
  .try .marks { color: var(--lime); font-weight: 600; }
  .try .wiped .chalk { opacity: 0.2; }
  .try .seg { max-width: 32rem; margin-top: 1.5rem; }
  @supports selector(:has(*)) {
    .states { display: grid; }
    .state { grid-area: 1 / 1; visibility: hidden; opacity: 0; transition: opacity var(--ease); }
    .try:has(#t-write:checked) .written, .try:has(#t-check:checked) .checked, .try:has(#t-wipe:checked) .wiped { visibility: visible; opacity: 1; }
  }

  .plans .head { display: grid; gap: 1rem; margin-bottom: 3.5rem; }
  .plans .head h2 + p { margin-top: 0; }
  .plans .note { margin-top: 2rem; font-weight: 600; }
  .plans .note + p { margin-top: 0.5rem; }
  .pair { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4rem; }
  .pair p + p { margin-top: 0.75rem; }

  @media (min-width: 43.75rem) {
    .hero h1 { font-size: clamp(2.6rem, 6.3vw, 4.1rem); }
    .hero h1 i { display: inline; }
    .hero h1 .u { display: inline-block; }
    .go .button { justify-self: start; }
  }
  @media (min-width: 54rem) {
    .band { padding-block: 6.5rem; }
    .hero { padding-block: 3rem 5rem; }
    .stage { grid-template-columns: repeat(12, minmax(0, 1fr)); align-items: start; margin-top: 1rem; }
    .ask { grid-column: 1 / 6; }
    .leaf { grid-column: 1 / 7; grid-row: 2; min-height: 16.75rem; padding: 1.75rem 6.5rem 3.5rem 3.5rem; background: linear-gradient(90deg, transparent 2.44rem, #dc8ba3 2.44rem 2.5rem, transparent 2.5rem), repeating-linear-gradient(var(--white) 0 1.69rem, #d9e1e6 1.69rem 1.75rem); }
    .leaf .sticker { right: auto; left: 3.5rem; bottom: -1.1rem; }
    .board { grid-column: 6 / 13; grid-row: 1 / 4; margin: 0; padding: 1.1rem; border-radius: 1.75rem; }
    .face { min-height: 19.5rem; padding: 2rem; }
    .face .chalk { font-size: 2.125rem; }
    .pick { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 1.5rem; }
    .results { padding: 2rem; margin-top: 2rem; }
    .two { display: grid; grid-template-columns: 5fr 7fr; gap: 4rem; align-items: start; }
    .two h2 + * { margin-top: 0; }
    .try .head { display: grid; grid-template-columns: 7fr 5fr; gap: 4rem; align-items: end; }
    .plans .head { grid-template-columns: 7fr 5fr; gap: 4rem; align-items: end; }
    .pair { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
    .results h3 { font-size: 1.75rem; }
  }
  @media (min-width: 74rem) {
    .hero .w { grid-template-columns: minmax(0, 1fr) 18.5rem; gap: 2rem 2.5rem; align-items: end; }
    .hero h1 { font-size: 3.45rem; white-space: nowrap; }
    .stage { grid-column: 1 / -1; margin-top: 0; }
  }
`;

const radio = (name: string, id: string, label: string, checked = "") => `<label><input type="radio" name="${name}" id="${id}"${checked}><span>${label}</span></label>`;
const choice = (legend: string, ...options: string[]) => `<fieldset class="seg"><legend>${legend}</legend><div>${options.join("")}</div></fieldset>`;

const FAQ = [
  ["Why is it called Slate?", "A slate is a small writing board in a wooden frame. Schoolchildren once practised on one: write, check, wipe it clean and try again. Slate works the same way."],
  ["What do I need?", "A Claude or ChatGPT account that can add Slate, and a free Slate account. You make the Slate account while you connect."],
  ["Is Slate free?", "Organic chemistry (SSC Part II, Topic 11) is free, with 20 requests a day. Monthly opens all 16 SSC Chemistry topics for Rs 499 for 30 days, and it never renews by itself. Payments are in test mode for now."],
  ["Will it do my homework?", "No. It explains from the book, then you write your own try. After that it says which marks you got and which points are missing."],
  ["Can Slate be wrong?", "Yes. Your AI app writes the explanations from textbook passages, and books can have mistakes too. Open the page Slate names and check it yourself."],
  ["Is Slate from AKU-EB?", "No, it is independent."],
] as const;

const ANSWER = (word: string) => `Isomers have the same ${word} formula. Structural isomers have atoms joined in a different order.`;

const MAIN = `<main id="main">
<section class="hero dark"><div class="w">
  <h1><span><i>Learn it from</i> <i>your book.</i></span> <span><i>Then try it</i> <i class="u">yourself<svg viewBox="0 0 300 16" preserveAspectRatio="none" aria-hidden="true"><path pathLength="1" d="M4 10C60 3 120 13 180 7S270 5 296 9" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round"/></svg></i></span></h1>
  <div class="go"><p class="lede">Slate works inside Claude or ChatGPT, for AKU-EB students.</p><a class="button primary big" href="#connect">Connect Slate</a></div>
  <div class="stage" role="group" aria-label="An example of studying with Slate">
    <p class="ask"><span class="sr">You ask: </span>Explain isomerism, SLO 11.4.1</p>
    <div class="leaf"><p>Isomers have the same molecular formula but different structures. Butane and 2&#8209;methylpropane are both C<sub>4</sub>H<sub>10</sub>.</p><p class="src">Chemistry 10, National Book Foundation</p><span class="sticker">Page 48</span></div>
    <div class="board"><div class="face"><p class="chalk">Your turn</p><p class="soft">Define isomerism and structural isomerism</p><p class="chalk"><span class="writes">Isomers have the same<i class="cursor"></i></span></p></div><span class="sticker">2 marks</span></div>
  </div>
</div></section>

<section class="band lime" id="class"><div class="w">
  <h2>Pick your class</h2>
  <div class="pick">
    ${choice("Level", radio("level", "l-ssc", "SSC", " checked"), radio("level", "l-hssc", "HSSC"))}
    ${choice("Part", radio("part", "p-1", "Part I"), radio("part", "p-2", "Part II", " checked"))}
    ${choice("Subject", radio("subject", "s-chem", "Chemistry", " checked"), radio("subject", "s-other", "Other"))}
  </div>
  <div class="results" aria-live="polite">
    <div class="r-two"><h3>SSC Part II: organic chemistry is ready, and free</h3><p>Topic 11 has explanations with book pages, and practice questions with marking.</p><p>The other seven Chemistry topics are on the Monthly plan. They have explanations, but no practice questions yet. <a href="/plans">Compare the plans</a></p></div>
    <div class="r-one"><h3>SSC Part I: Chemistry explanations are ready</h3><p>All eight topics are loaded, with book pages. They are on the Monthly plan, and no topic is free yet.</p><p>There are no practice questions for Part I yet. <a href="/plans">Compare the plans</a></p></div>
    <div class="r-other"><h3>SSC: only Chemistry is ready</h3><p>Physics, Biology and Mathematics are coming later. There is nothing to study for them in Slate today.</p></div>
    <div class="r-hssc"><h3>HSSC is not ready yet</h3><p>No HSSC subject is loaded, so there is nothing to study for HSSC in Slate today.</p></div>
  </div>
  <p style="margin-top:1rem">When the approved books don't cover a syllabus point, Slate tells you.</p>
</div></section>

<section class="band" id="connect"><div class="w two">
  <h2>Connect in three steps</h2>
  ${connect()}
</div></section>

<section class="band dark try" id="marking"><div class="w">
  <div class="head"><h2>Every try is a clean slate</h2><div class="soft"><p>You write first. Slate checks each point and says what is missing. Wipe it and try again.</p><p style="margin-top:.75rem">Marks are estimates. A teacher has not checked the questions.</p></div></div>
  <p class="q">Define isomerism and structural isomerism (2&nbsp;marks)</p>
  <div class="states" aria-live="polite">
    <div class="state written"><p class="chalk">${ANSWER("general")}</p><p class="note">A student's first try</p></div>
    <div class="state checked"><p class="chalk">${ANSWER("<s>general</s>")}</p><p class="note marks">1 of 2 marks. Which formula do isomers share?</p></div>
    <div class="state wiped"><p class="chalk" aria-hidden="true">${ANSWER("general")}</p><p class="note marks">Wiped clean. Write it again with the right formula</p></div>
  </div>
  <fieldset class="seg"><legend class="sr">See each step</legend><div>${radio("try", "t-write", "Write")}${radio("try", "t-check", "Check", " checked")}${radio("try", "t-wipe", "Wipe")}</div></fieldset>
</div></section>

<section class="band pink plans" id="plans"><div class="w">
  <div class="head"><h2>Try one topic free, then open all 16</h2><p>Topic 11 shows you how Slate teaches. Monthly opens the other 15 SSC Chemistry topics, with five times the requests each day.</p></div>
  ${planCards()}
  <p class="note">Payments are in test mode. No real money is taken yet.</p>
  <p>A parent can pay from a link, with no account. Teachers can buy seats for students. <a href="/plans">See every topic and how to pay</a></p>
</div></section>

<div class="band"><div class="w pair">
  <section id="parents"><h2>For parents</h2><div>
    <p>Slate keeps your child's name, email, class, subjects and marks. It does not keep the text of what they write.</p>
    <p>Students must be 13 or older, and anyone under 18 needs your permission. Claude is only for people 18 or older.</p>
    <p>Slate is not from AKU-EB. <a href="/privacy">Read the privacy policy</a></p>
  </div></section>
  <section id="questions"><h2>Questions</h2><div>
    ${FAQ.map(([q, a], i) => `<details${i === 0 ? " open" : ""}><summary>${q}</summary><p>${a}</p></details>`).join("\n    ")}
  </div></section>
</div></div>
</main>`;

// Marks the section being read in the header, on screens wide enough to show it.
const SECTION_SCRIPT = `
  const links = [...document.querySelectorAll(".top nav a.wide")];
  const seen = new IntersectionObserver((entries) => entries.forEach((e) => {
    const link = links.find((a) => a.hash === "#" + e.target.id);
    if (e.isIntersecting) link.setAttribute("aria-current", "true"); else link.removeAttribute("aria-current");
  }), { rootMargin: "-45% 0px -55% 0px" });
  links.forEach((a) => seen.observe(document.querySelector(a.hash)));
`;

export function homePage(): Response {
  return page(TITLE, `${siteHeader()}\n${MAIN}\n${siteFooter()}`, COPY_SCRIPT + SECTION_SCRIPT, 200, {
    head: seoHead("/", TITLE, DESCRIPTION, homeData(DESCRIPTION, FAQ)),
    style: STYLE,
  });
}
