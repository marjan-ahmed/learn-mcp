import { describe, expect, it } from "vitest";
import subject from "../../content/ssc/chemistry/subject.json";
import trends from "../../content/ssc/chemistry/trends-10.json";
import { mostAsked, yearsText } from "../../src/site/most-asked";
import shown from "../../src/site/most-asked.json";
import { topIdeas } from "../../src/site/top-ideas";

const titles = new Map(subject.grades["10"].topics.map((t) => [t.number, t.title]));

describe("the website's most asked list", () => {
  it("is what the trends file counts today", () => {
    expect(shown.parts).toEqual([topIdeas("SSC Part II Chemistry", titles, trends)]);
  });

  it("takes the three asked most, counts each asking, and leaves out what isn't in the syllabus", () => {
    const idea = (name: string, years: number[], slos = ["1.1.1"]) => ({ idea: name, topic: 1, slos, title: name, asked: years.map((year) => ({ year })) });
    const { topics } = topIdeas("x", new Map([[1, "One"]]), { papers: [2023, 2024, 2025], ideas: [idea("b", [2023]), idea("a", [2023]), idea("top", [2024, 2025, 2024]), idea("spread", [2023, 2024]), idea("twice", [2023, 2023]), idea("gone", [2023, 2024, 2025, 2025], []), idea("never", [])] });
    expect(topics[0]!.ideas.map((i) => i.idea)).toEqual(["top", "spread", "twice"]);
    expect(topics[0]!.ideas[0]).toMatchObject({ times: 3, years: [2025, 2024] });
  });

  it("holds no question number and none of the usual mistakes", () => {
    for (const i of shown.parts.flatMap((p) => p.topics.flatMap((t) => t.ideas))) expect(Object.keys(i).sort()).toEqual(["idea", "slos", "times", "title", "years"]);
    for (const { trap } of trends.ideas) if (trap) expect(mostAsked()).not.toContain(trap);
  });

  it("names the papers counted, with the gap", () => {
    expect(yearsText([2026, 2019, 2024, 2023, 2025])).toBe("2019 and 2023 to 2026");
  });
});
