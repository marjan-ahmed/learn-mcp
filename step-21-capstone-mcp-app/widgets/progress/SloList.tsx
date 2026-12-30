import { DataTable, Panel } from "../shared/components";
import { plain } from "../shared/untrusted";

// The SLOs of a topic, word for word (show_slos). It shares the progress page,
// because every page counts toward the directory's 2 MB limit.

type Slo = { slo: string; text: string; grade: number; topic: number; topic_title: string; examined: boolean; asked: string };
export type SloListData = { subject: string; part: string; total: number; wording: "official" | "slate_short"; slos: Slo[]; papers_counted: number[] };

export const isSloList = (d: unknown): d is SloListData => typeof d === "object" && d !== null && Array.isArray((d as SloListData).slos) && "total" in d;

export function SloList({ data }: { data: SloListData }) {
  const topicOf = (s: Slo) => `${s.grade}-${s.topic}`;
  const topics = [...new Set(data.slos.map(topicOf))].map((key) => [key, data.slos.filter((s) => topicOf(s) === key)] as const);
  const subject = plain(data.subject).replace(/^./, (c) => c.toUpperCase());
  return (
    <Panel
      title={`${subject} SLOs`}
      scope={`${plain(data.part)}, ${data.total} SLOs. ${data.wording === "official" ? "AKU-EB's own words." : "In Slate's words, not AKU-EB's. The numbers match the syllabus."}`}
    >
      {topics.map(([key, slos]) => (
        <section key={key}>
          <h2 className="sr-subhead">
            Topic {slos[0]!.topic}: {plain(slos[0]!.topic_title)}
          </h2>
          <DataTable
            caption={`SLOs of topic ${slos[0]!.topic}`}
            rows={slos}
            rowKey={(s) => s.slo}
            columns={[
              { key: "slo", header: "SLO", rowHeader: true, cell: (s) => plain(s.slo) },
              {
                key: "text",
                header: "What to be able to do",
                cell: (s) => (
                  <>
                    {plain(s.text, 600)}
                    {s.asked && <div className="sr-quiet">{plain(s.asked).replace(/^./, (c) => c.toUpperCase())}</div>}
                    {!s.examined && <div className="sr-quiet">Not in the board paper</div>}
                  </>
                ),
              },
            ]}
          />
        </section>
      ))}
      {data.papers_counted.length > 0 && <p className="sr-quiet">Counted from the {data.papers_counted.join(", ")} papers. It doesn't tell you what will come next.</p>}
    </Panel>
  );
}
