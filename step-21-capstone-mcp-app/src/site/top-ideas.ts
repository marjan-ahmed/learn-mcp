// The website's "Most asked" list, from the same trends file the ingest loads into
// exam_ideas and exam_idea_papers, by the same rules: one row is one time asked, and
// an idea with no SLO is outside the syllabus, so it is left out.

export type Trends = { papers: number[]; ideas: { idea: string; topic: number; slos: string[]; title: string; asked: { year: number }[] }[] };
export type TopIdea = { idea: string; title: string; slos: string[]; times: number; years: number[] };
export type Part = { name: string; papers: number[]; topics: { topic: number; title: string; ideas: TopIdea[] }[] };

const PER_TOPIC = 3;

// Equal counts go to the idea asked in more years, then by name, so the list never
// shuffles. A topic nobody has a record for isn't listed.
export function topIdeas(name: string, titles: Map<number, string>, trends: Trends): Part {
  const all = trends.ideas
    .filter((i) => i.slos.length > 0 && i.asked.length > 0)
    .map((i) => ({ topic: i.topic, idea: { idea: i.idea, title: i.title, slos: i.slos, times: i.asked.length, years: [...new Set(i.asked.map((a) => a.year))].sort((a, b) => b - a) } }))
    .sort((a, b) => b.idea.times - a.idea.times || b.idea.years.length - a.idea.years.length || a.idea.idea.localeCompare(b.idea.idea));
  const topics = [...new Set(all.map((x) => x.topic))].sort((a, b) => a - b).map((topic) => {
    const title = titles.get(topic);
    if (!title) throw new Error(`${name}: topic ${topic} has no title.`);
    return { topic, title, ideas: all.filter((x) => x.topic === topic).slice(0, PER_TOPIC).map((x) => x.idea) };
  });
  return { name, papers: trends.papers, topics };
}
