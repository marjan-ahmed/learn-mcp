import drawing from "./drawing.json";
import pictures from "./pictures.json";

// One real piece of Slate, shown before any price: an explanation, its drawing
// and one question of its short test, for SLO 11.4.2 in the free topic.
//
// Nothing here is staged. On 29 December 2026 Claude, connected to the live Slate
// server, called explain_slo, draw_for_slo and show_test for this SLO. The words
// were written from the passages explain_slo returned, the drawing is the one
// draw_for_slo accepted (drawing.json, drawn by Slate's own card code:
// scripts/build-demo.ts), and the question is number 2 of the 5 that show_test
// accepted. If Slate changes so that it can't do this, change the demo.

export const DEMO_STYLE = `
  .demo { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.25rem; }
  .demo > * { min-width: 0; }
  .demo .said { justify-self: end; padding: 0.6rem 1rem; border-radius: 1.25rem 1.25rem 0.375rem 1.25rem; background: var(--ink); color: var(--page); font-weight: 600; }
  .sheet { padding: 1.25rem; border-radius: 1.5rem; background: var(--white); }
  .sheet > * + * { margin-top: 0.875rem; }
  .sheet ul { list-style: none; display: grid; gap: 0.625rem; }
  .sheet li { padding-left: 1rem; border-left: 3px solid var(--lime); }
  .sheet .from { color: var(--red); }
  .sheet .q { font-weight: 600; }
  .demo .sr-plot { display: block; width: 100%; max-width: 28rem; height: auto; margin-inline: auto; }
  .sr-plot text { font: 600 12px "Onest", "Onest fallback", sans-serif; fill: var(--ink); paint-order: stroke; stroke: var(--white); stroke-width: 3px; }
  .sr-line { fill: none; stroke: var(--now); stroke-width: 2; }
  .sr-line.sr-fill { fill: color-mix(in srgb, var(--now) 22%, var(--white)); }
  .sr-ink-blue { --now: #257de0; } .sr-ink-orange { --now: #f47230; } .sr-ink-green { --now: #00b894; } .sr-ink-ink { --now: var(--ink); }
  @supports selector(:has(*)) {
    .sheet figure { display: none; }
    .sheet:has(#d-0:checked) .d-0, .sheet:has(#d-1:checked) .d-1, .sheet:has(#d-2:checked) .d-2 { display: block; }
    .sheet figcaption { display: none; }
  }
  .sheet figure { margin-inline: 0; }
  .opt { position: relative; margin-top: 0.5rem; border: 2px solid var(--edge); border-radius: 1rem; }
  .opt input { position: absolute; left: 0.875rem; top: 1rem; width: 1.125rem; height: 1.125rem; margin: 0; accent-color: var(--ink); }
  .opt label { display: block; min-height: 2.75rem; padding: 0.75rem 1rem 0.75rem 2.75rem; cursor: pointer; }
  .opt p { display: none; padding: 0 1rem 0.875rem 2.75rem; }
  .opt input:checked ~ p { display: block; }
  .opt:has(input:checked) { border-color: var(--red); }
  .opt.right:has(input:checked) { border-color: var(--ink); background: var(--lime); }
  @media (min-width: 54rem) { .demo { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); align-items: start; } .demo .said { grid-column: 1 / -1; } .sheet { padding: 1.75rem; } .sheet.words { grid-row: span 2; } }
`;

const formula = (text: string) => text.replace(/([A-Za-z])(\d+)/g, "$1<sub>$2</sub>");

const OPTIONS: [text: string, why: string, right?: true][] = [
  ["chain isomers", "Not this one. The three-carbon chain has not changed."],
  ["position isomers", "Correct. The chain and the group stay the same, and only the place of the chlorine changes. That is position isomerism.", true],
  ["functional group isomers", "Not this one. Both compounds still have the same group, chlorine."],
  ["metamers", "Not this one. Metamers differ in the alkyl groups on each side of a group."],
];

export const demo = () => `<div class="demo">
  <p class="said"><span class="sr">You ask: </span>Explain SLO 11.4.2 from my Chemistry book</p>
  <div class="sheet">
    <h3>${drawing.title}</h3>
    <p>${drawing.try_this}</p>
    <fieldset class="seg"><legend class="sr">${drawing.controls[0]!.label}</legend><div>${pictures.map((p, i) => `<label><input type="radio" name="demo-kind" id="d-${i}"${i === 0 ? " checked" : ""}><span>${p.name}</span></label>`).join("")}</div></fieldset>
    ${pictures.map((p, i) => `<figure class="d-${i}"><figcaption>${p.name}</figcaption>${p.svg}</figure>`).join("\n    ")}
    <p class="hint">Drawn by AI, so it can be wrong. Check it against your book.</p>
  </div>
  <div class="sheet words">
    <p>${formula("Structural isomers have the same molecular formula, but their atoms are joined in a different way. There are three kinds to know.")}</p>
    <ul>
      <li><b>Chain isomers</b> have a different carbon skeleton. ${formula("C4H10")} can be n-butane, a straight chain, or isobutane, a branched one.</li>
      <li><b>Position isomers</b> have the same functional group in a different place. ${formula("C3H7Cl")} can be 1-chloropropane or 2-chloropropane.</li>
      <li><b>Functional group isomers</b> have different functional groups. ${formula("C2H6O")} can be ethyl alcohol or dimethyl ether.</li>
    </ul>
    <p><b>In the exam:</b> “describe” asks for a full account of what each kind is.</p>
    <p><b>Misprints in the book:</b> on page 117, n-butane ends in ${formula("CH3")}, not ${formula("CH5")}, and “isobutene” should be isobutane. On page 118, ${formula("CH3")}–O–${formula("CH3")} is dimethyl ether, not diethyl ether.</p>
    <p class="from">Source: Chemistry XII, chapter 5, Hydrocarbons, PDF pages 124 to 129</p>
  </div>
  <div class="sheet">
    <h3>Then a short test. Try question 2 of 5</h3>
    <fieldset><legend class="q">A student moves the chlorine atom in ${formula("C3H7Cl")} from the first carbon to the second. The two compounds are</legend>
    ${OPTIONS.map(([text, why, right], i) => `<div class="opt${right ? " right" : ""}"><input type="radio" name="demo-test" id="o-${i}"><label for="o-${i}">${text}</label><p role="status">${why}</p></div>`).join("\n    ")}
    </fieldset>
  </div>
</div>
<p class="made">This is real output from 29 December 2026, for a syllabus point in the free topic. Slate gave the book passages, then checked the drawing and the test. Claude wrote the words, the drawing and the question, and no teacher has checked them. Yours will be worded differently.</p>`;
