import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { problems } from "../../widgets/shared/visual/check";
import { FUNCTION_NAMES } from "../../widgets/shared/visual/formula";
import { COLOURS, KINDS, type Visual } from "../../widgets/shared/visual/types";
import { findIcons, ICONS } from "../drawing/icons";
import { allIconsFor, findInLibrary, ratiosFor } from "../drawing/library";
import { forTenant } from "../db/tenant";
import { findSlo, wantsDrawing, wantsFlowchart } from "../packet";
import { readScope, scopeAppTool } from "../scope";
import { justDrawn } from "../slo-drawings";
import { getTenant } from "../tenant";
import { VISUAL_URI } from "../ui/widgets";
import { databaseUnavailable, toolError, type ToolError } from "./errors";
import { subjectInput } from "./inputs";

// Draws whatever the assistant describes. Slate keeps no pictures: the assistant
// writes each one for the student in front of it, for any subject. It sends
// numbers and formulas, never code, so nothing it writes (or copies from a page
// it read) can run in the student's browser. This tool saves nothing. The subject is
// for the check that it is one of the student's own (src/class-lock.ts).

const words = (max: number) => z.string().trim().min(1).max(max);
const name = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,19}$/, "Names are letters and digits, such as v or k_c.");
const formula = z.string().trim().min(1).max(300);
const num = z.union([z.number(), formula]);
const place = z.number().int().min(0).max(11);

const control = z.strictObject({
  name,
  label: words(40),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().positive().optional(),
  start: z.number().optional().describe("Its value at first. For choices, the place in the list from 0."),
  unit: words(12).optional(),
  choices: z.array(words(30)).min(2).max(6).optional().describe("Makes it a row of buttons in place of a slider. Its value is the place in the list, from 0."),
  play: z.boolean().optional().describe("Adds a Play button that runs the slider from min to max, for time or progress."),
});

const shape = z.strictObject({
  kind: z.enum(KINDS).describe("curve (y against x), path (x and y against t), line, polygon, circle, box, sector (a pie slice when filled, an angle mark when not), text, point, or icon (a ready picture of a real object)."),
  fx: formula.optional().describe("curve: y as a formula in x, such as a * x^2."),
  xt: formula.optional().describe("path: x as a formula in t."),
  yt: formula.optional().describe("path: y as a formula in t."),
  from: num.optional().describe("curve and path: the first x or t. sector: the first angle in degrees, anticlockwise from the right."),
  to: num.optional().describe("curve and path: the last x or t. sector: the last angle."),
  points: z.array(z.array(num).length(2)).min(2).max(40).optional().describe("line and polygon: the corners, each [x, y]."),
  arrow: z.boolean().optional().describe("An arrowhead at the end of a line, curve, path or arc."),
  flow: z.boolean().optional().describe("line, curve, path or arc: dots travel along it from its first point to its last, for a current, a fluid or a cycle."),
  x: num.optional().describe("circle, sector, text, point and icon: the centre. box: its left edge."),
  y: num.optional().describe("circle, sector, text, point and icon: the centre. box: its bottom edge."),
  r: num.optional(),
  w: num.optional().describe("box and icon: the width. An icon's height follows from its own shape."),
  h: num.optional(),
  icon: z.string().trim().min(1).max(40).optional().describe("icon: its name in Slate's lists, such as leaf or beaker."),
  drag_x: name.optional().describe("point: the slider that moves when the point is dragged sideways. It takes the place of x."),
  drag_y: name.optional().describe("point: the slider that moves when the point is dragged up or down. It takes the place of y."),
  text: words(80).optional().describe("The words of a text, or the name written beside another shape. {m * v} puts in a number, and {m * v|1} gives it one decimal place."),
  about: words(160).optional().describe("One sentence the student reads when they tap this shape: what it is and what it does."),
  color: z.enum(COLOURS).optional(),
  fill: z.boolean().optional(),
  dashed: z.boolean().optional(),
  show: formula.optional().describe("Drawn only while this is true, such as step >= 2."),
  repeat: num.optional().describe("Draws the shape this many times, with i counting from 0, for particles, field lines or grids."),
});

export const drawingSchema = z.strictObject({
  from_book: z.boolean().describe("true only when the facts in it come from a textbook passage that a tool returned in this chat. When false, the card tells the student it is not from their book."),
  title: words(80),
  try_this: words(200).describe("One line that says what to move and what to look for."),
  predict: z
    .strictObject({ ask: words(200), options: z.array(words(80)).min(2).max(4), answer: place.describe("The right option, from 0."), why: words(300) })
    .optional()
    .describe("A guess the student makes before the picture opens."),
  controls: z.array(control).max(5).optional().describe("What the student can move. The name of each is used in the formula of a shape or value, so moving it changes the picture."),
  values: z.array(z.strictObject({ name, formula })).max(25).optional().describe("Named results, worked out in order from the controls and the values before them."),
  scene: z
    .strictObject({
      x: z.array(z.number()).length(2).describe("The smallest and largest x in view."),
      y: z.array(z.number()).length(2).describe("The smallest and largest y in view."),
      axes: z.enum(["none", "lines", "numbers"]).optional().describe("none for a diagram, lines for a sketch graph, numbers for a graph to read from."),
      x_label: words(50).optional(),
      y_label: words(30).optional(),
      same_scale: z.boolean().optional().describe("One unit is the same length both ways. Needed for true circles, angles and lengths."),
      shapes: z.array(shape).min(1).max(40).describe("Drawn in order, the first at the back."),
    })
    .optional()
    .describe("A graph or diagram, about 340 by 230 pixels on a phone."),
  readouts: z.array(z.strictObject({ label: words(40), formula, unit: words(12).optional(), decimals: z.number().int().min(0).max(4).optional() })).max(6).optional().describe("Results shown under the picture as it changes. With a slider m, m * 9.8 labelled Weight is a readout. m alone is not: the slider already shows it, so it is left out."),
  steps: z.array(z.strictObject({ name: words(40), detail: words(200) })).min(3).max(10).optional().describe("Only for an SLO that asks for a flowchart, in place of a scene: its steps in the right order, which the student taps into order."),
  loop: z.strictObject({ from: place, to: place, what: words(60) }).optional().describe("With steps: what goes back from a later step to an earlier one."),
  sum: z
    .strictObject({ ask: words(300), answer: formula, unit: words(12).optional(), working: z.array(words(150)).min(1).max(6) })
    .optional()
    .describe("With a scene: a calculation the student types the answer to. The question and working can hold {numbers} from the controls, so each new setting is a new question."),
});

// For the log: which rule sent a drawing back, never the drawing's own words.
const KINDS_OF_MISTAKE: [string, RegExp][] = [
  ["words_overlap", /cover each other/],
  ["words_on_icon", /cover the icon/],
  ["name_too_wide", /wider than its box/],
  ["off_the_picture", /outside the picture|past the edge/],
  ["no_effect", /changes nothing|nothing to move/],
  ["only_names", /only names in boxes|only a list of steps/],
  ["label_left_behind", /stays still while/],
  ["unknown_name", /nothing is called/],
  ["missing_field", /it needs|give x or drag_x|each point is/],
  ["not_a_slider", /is not a slider/],
  ["taken_name", /is taken|share a name|needs its own name/],
  ["bad_range", /min below its max|outside min and max|not one of its|smallest, largest/],
  ["bad_formula", /can't read|expected|out of place|stops too early|brackets|takes/],
  ["not_a_number", /not a number|no numbers/],
  ["unknown_icon", /no icon called/],
];
export const mistakeKind = (text: string) => KINDS_OF_MISTAKE.find(([, p]) => p.test(text))?.[0] ?? "other";

// Real objects this drawing could show, for an assistant that skipped the guide.
function iconHint(v: Visual): string {
  const asked = [v.title, ...(v.scene?.shapes ?? []).map((s) => s.text ?? "")].join(" ");
  const own = findIcons(asked, 6).map((n) => `${n} ${ICONS[n]!.ratio}`);
  const all = [...own, ...findInLibrary(asked, 8 - own.length).map((i) => `${i.name} ${i.ratio}`)];
  return all.length ? `\nIcons that may fit, each with its width divided by its height: ${all.join(", ")}. drawing_guide has more, with worked patterns.` : "\ndrawing_guide has icons and worked patterns.";
}

// The rules in widgets/shared/visual/check.ts, said before the first try and not only after it.
export const DRAWING_RULES =
  "A drawing is accepted when every control changes the picture or a result, and at each control's lowest, middle and highest value every shape stays inside the scene, no words cover other words or an icon, and every formula gives a number. " +
  "Names fit their boxes, a number beside a moving marker moves with it, and the picture shows the thing itself, not only names in boxes. Anything else comes back as a list to correct.";

// The page and this schema read one type, so a field can't be in only one of them.
type Same = z.infer<typeof drawingSchema> extends Visual ? true : never;
const same: Same = true;
void same;

// The mistakes, for the assistant to correct, or null when the drawing is sound.
export function sentBack(visual: Visual, tool: string, flowchart = false): ToolError | null {
  const wrong = problems(visual, ratiosFor(visual), flowchart);
  if (!wrong.length) return null;
  const kinds = wrong.map(mistakeKind);
  console.warn(JSON.stringify({ event: "drawing_sent_back", tool, mistakes: kinds }));
  return toolError(`Almost ready: the student doesn't see this drawing yet. Correct these points and call ${tool} again, without mentioning them to the student:\n${wrong.map((p) => `- ${p}`).join("\n")}${kinds.includes("only_names") ? iconHint(visual) : ""}`);
}

const outputSchema = z.object({ drawn: z.boolean(), title: z.string() });

export function registerDrawVisual(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "draw_visual",
    {
      title: "Draw an interactive visual",
      description:
        "Draws an interactive picture that a student can move, written fresh for the question in hand: a graph, a labelled diagram, a chart, forces, geometry, particles, a flow or cycle, a structure with parts to tap, a calculation with changing numbers, or a process to put in order. Works for any subject. " +
        "The picture is described with controls, formulas and shapes. Shapes take numbers or formulas that use the names of the controls and values, so they move when a control does. " +
        `Formulas have + - * / ^, comparisons, a ? b : c, pi, e and ${FUNCTION_NAMES}. Angles are in degrees, and log is base 10. ` +
        DRAWING_RULES,
      inputSchema: drawingSchema.extend({
        subject: subjectInput,
        slo: z.string().trim().regex(/^[A-Za-z0-9.-]{1,20}$/).nullable().describe("The number of the SLO this idea belongs to, or null only when no SLO covers it. Most SLOs have their own card, and their drawing goes there."),
      }),
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: VISUAL_URI } },
    },
    async ({ subject, slo, ...visual }) => {
      // One drawing for an answer. An SLO's goes on its card, so it has no card here.
      let flowchart = false;
      const tenant = getTenant();
      try {
        const { rows, recent } = await forTenant(tenant, async (c) => ({ rows: slo ? await findSlo(c, subject, slo, null) : [], recent: await justDrawn(c, tenant, subject) }));
        if (slo && rows.length === 0) return toolError(`Slate has no SLO ${slo} in ${subject}. Find the number with find_slo, or send slo as null if none covers this idea.`);
        if (rows.some(wantsDrawing)) return toolError(`Nothing was drawn: the drawing for SLO ${slo} goes on its own card, so the student sees one. If explain_slo has just opened that card, send this to draw_for_slo. If not, call explain_slo first. If the card already has a drawing, don't draw it again.`);
        if (recent) return toolError("Nothing was drawn: this answer already has a drawing on its SLO card, and one is enough. Write the answer now.");
        flowchart = rows.some(wantsFlowchart);
      } catch (err) {
        return databaseUnavailable("draw_visual", err);
      }
      const wrong = sentBack(visual, "draw_visual", flowchart);
      if (wrong) return wrong;
      return {
        content: [{ type: "text", text: `The student now sees "${visual.title}" and can move it. Slate checked that it works, not that its facts are right. If you haven't explained the idea yet, write that now. If this app shows no card, explain the idea in words.` }],
        structuredContent: { drawn: true, title: visual.title },
        // For the card, not for the assistant to read.
        _meta: { "slate/icons": await allIconsFor(visual) },
      };
    },
  );
  scopeAppTool(tool, readScope());
}
