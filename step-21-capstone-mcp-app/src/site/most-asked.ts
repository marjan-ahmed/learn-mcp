import { askedLine } from "../asked";
import { escapeHtml } from "../auth/page-shell";
import data from "./most-asked.json";
import type { TopIdea } from "./top-ideas";

// "Most asked" on the home page: the ideas past papers asked most, topic by topic.
// npm run site:asked makes most-asked.json from the file the database is loaded from,
// and test/unit/most-asked.test.ts checks it, so no count is typed by hand. The titles and
// the lines below are Slate's own words. No question of the board's may go here, and
// no word that says what will come: it is a count of what came.

// How to practise each one, by its short name. An idea with no line stops the build.
const PRACTISE: Record<string, string> = {
  "le-chatelier": "Change one thing at a time: heat, pressure or an amount. Say which way it shifts, then why.",
  "heat-and-energy-profile": "Sketch both energy profiles from memory. Then sort ten everyday changes into heat given out and heat taken in.",
  "kc-expression-and-unit": "Write Kc for three equations with different coefficients, then cancel the units one step at a time.",
  "ph-and-poh": "Take an ion concentration and find both pH and pOH. Check that they add up to 14.",
  "types-of-salt": "Write one example of each type of salt, and say which hydrogen or hydroxide was left over.",
  "acid-base-theories": "Take one reaction and say who the acid is under each theory, and what it gives or accepts.",
  "iupac-names": "Draw a branched chain, find the longest run, number it from both ends, then name it.",
  "nature-of-organic": "Say in your own words what organic compounds share, then explain why carbon makes so many.",
  "alkyl-radicals": "Draw propane and butane, and mark which hydrogens give the same radical and which give a new one.",
  burning: "Balance one equation for plenty of oxygen and one for too little, and compare what forms.",
  kmno4: "List which hydrocarbons turn it colourless and which don't, and give the reason in one line.",
  "fuel-and-feedstock": "Make two lists: what is burned for energy, and what is made into something else.",
  "carbohydrate-classes": "Sort six carbohydrates into their classes, and write what each one breaks down into.",
  "protein-structure": "Draw a peptide link. Then say which bonds break when a protein unfolds, and which stay.",
  vitamins: "Sort the vitamins by what dissolves them, then add one job and one shortage disease for each.",
  "cutting-air-pollution": "For each pollutant, write one way to cut it. Check that you wrote a way and not an effect.",
  layers: "Draw the layers in order and add an arrow for whether it gets warmer or colder going up.",
  pollutants: "Make a table: the pollutant, where it comes from, and what it harms.",
  "hard-water": "Say which salts cause each kind of hardness, then match every cure to the kind it works on.",
  "water-properties": "Pick one property of water and explain it from hydrogen bonds, step by step.",
  "water-diseases": "Match each disease to its cause and one way to prevent it, then cover one column and try again.",
  "metallurgy-steps": "Write the steps from ore to metal in order, and define each term in one line.",
  copper: "Draw the process as a flow of steps and write what is removed at each one.",
  iron: "Label a blast furnace from memory, and write the equation for each zone.",
};

function item(i: TopIdea): string {
  const practise = PRACTISE[i.idea];
  if (!practise) throw new Error(`Write a line on how to practise "${i.idea}" in src/site/most-asked.ts.`);
  const count = askedLine(i).replace(/^a/, "A");
  return `<li><b>${escapeHtml(i.title)}</b><span class="count">${count}</span><span>${practise}</span><span class="soft">SLO${i.slos.length === 1 ? "" : "s"} ${i.slos.join(", ")}</span></li>`;
}

// "2019 and 2023 to 2026"
export function yearsText(years: number[]): string {
  const runs: [number, number][] = [];
  for (const y of [...years].sort((a, b) => a - b)) {
    const last = runs.at(-1);
    if (last && last[1] === y - 1) last[1] = y;
    else runs.push([y, y]);
  }
  const parts = runs.map(([a, b]) => (a === b ? `${a}` : `${a} to ${b}`));
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "");
}

export const MOST_ASKED_STYLE = `
  .asked .lede { max-width: 44rem; }
  .asked .part { margin-top: 2rem; }
  .asked ul { list-style: none; display: grid; gap: 1.5rem; padding-bottom: 1.5rem; }
  .asked li { display: grid; gap: 0.35rem; max-width: 44rem; }
  .asked .count { justify-self: start; padding: 0.15rem 0.75rem; border-radius: 999px; background: var(--lime); font-weight: 600; }
  @media (min-width: 54rem) { .asked ul { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 2rem; } }
`;

export function mostAsked(): string {
  return data.parts
    .map(
      (p) => `<section class="band asked" id="most-asked"><div class="w">
  <h2>Most asked in past papers</h2>
  <div class="lede"><p>The ideas that came up most in the ${escapeHtml(p.name)} papers of ${yearsText(p.papers)}, and how to practise each one.</p>
  <p style="margin-top:.75rem">This counts what came before. It can't tell you what comes next, so study every topic.</p></div>
  <div class="part">
  ${p.topics.map((t, n) => `<details${n === 0 ? " open" : ""}><summary>Topic ${t.topic}: ${escapeHtml(t.title)}</summary><ul>${t.ideas.map(item).join("")}</ul></details>`).join("\n  ")}
  </div>
  <p style="margin-top:1.5rem">To practise one in Slate, say its number: “Use Slate to teach me SLO 11.5.1, then ask me two questions on it.” Slate counts the questions and names the ideas in its own words. It doesn't show the papers' questions.</p>
</div></section>`,
    )
    .join("\n");
}
