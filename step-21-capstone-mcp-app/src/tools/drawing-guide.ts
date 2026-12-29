import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { findIcons, ICONS } from "../drawing/icons";
import { findInLibrary } from "../drawing/library";
import { readScope } from "../scope";
import { subjectInput } from "./inputs";
import skill from "../skills/concept-drawings/SKILL.md?raw";

// The concept-drawings skill as a tool. Many chat apps don't show a server's skills
// to their assistant, so the same text comes from here, with the icons that fit the
// idea. One text in one file, so the two can't differ. It reads and saves nothing.

const guide = skill.replace(/^---\n[\s\S]*?\n---\n+/, "");

// What to read before drawing: the guide, and the icons that fit. explain_slo adds it
// to an SLO that asks for understanding.
export function guideFor(asked: string): string {
  const list = findIcons(asked).map((n) => `${n} ${ICONS[n]!.ratio}`).join(", ") || "none, so draw the parts from shapes";
  const more = findInLibrary(asked).map((i) => `${i.name} ${i.ratio}`).join(", ") || "none";
  return `${guide}\n## Icons\n\nEach name is followed by its ratio, width divided by height.\n\nClosest to this idea: ${list}.\n\nFrom the wider library, not checked by a person: ${more}. Use one only when nothing above fits and its name is plain, and at most 6 in a drawing. For different matches, call drawing_guide with other things.`;
}

const inputSchema = z.strictObject({
  subject: subjectInput,
  idea: z.string().trim().min(1).max(200).describe("The idea to be understood, in a few words, such as how a longer wire changes the current."),
  things: z.array(z.string().trim().min(1).max(40)).max(12).optional().describe("Real objects the drawing could show, such as leaf, sun or beaker. Matching icons come back first."),
});

const outputSchema = z.object({
  guide: z.string().describe("How to design the drawing."),
  icons: z.array(z.object({ name: z.string(), ratio: z.number().describe("Its width divided by its height.") })).describe("Icons that match the idea, closest first."),
  library_icons: z.array(z.object({ name: z.string(), ratio: z.number() })).describe("More icons that match by name, from a library no person has checked for Slate. A picture may not show what its name says."),
  other_icons: z.array(z.string()).describe("The rest of the set, each with its ratio."),
});

export function registerDrawingGuide(server: McpServer): void {
  server.registerTool(
    "drawing_guide",
    {
      title: "Get the drawing guide and icons",
      description:
        "Returns the concept-drawings design guide and the icons that match an idea, for making an interactive picture of a concept in any subject, such as physics, mathematics, chemistry or biology. The guide covers choosing what to show, layout on a phone, colour, labels, movement and accuracy, with an example.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      scopeChallenge: readScope(),
    },
    async ({ idea, things = [] }) => {
      const asked = [idea, ...things].join(" ");
      const found = findIcons(asked);
      const icons = found.map((name) => ({ name, ratio: ICONS[name]!.ratio }));
      const other_icons = Object.keys(ICONS).filter((n) => !found.includes(n)).map((n) => `${n} ${ICONS[n]!.ratio}`);
      const library_icons = findInLibrary(asked);
      const text = `${guideFor(asked)}\n\nThe rest of Slate's checked icons: ${other_icons.join(", ")}.\n\nNow design one drawing. Send it with draw_for_slo if explain_slo has just opened the card of its SLO, and with draw_visual only for an idea with no such card.`;
      return { content: [{ type: "text", text }], structuredContent: { guide, icons, library_icons, other_icons } };
    },
  );
}
