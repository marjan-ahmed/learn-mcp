import { DataTable, Notice, Panel, WeightBar } from "../shared/components";
import { formatDate } from "../shared/format";
import { textOf } from "../shared/tool-result";
import { plain } from "../shared/untrusted";
import { useSlateApp } from "../shared/use-slate-app";
import { isSloList, SloList } from "./SloList";

// The caller's own marks by SLO, weakest first (my_progress), or what to revise
// each week (revision_plan), or a topic's SLOs (list_slos). It only draws the tool's result: it calls nothing
// and holds no ID.

type Slo = { grade: number; subject: string; topic: string; slo: string; attempts: number; marks_awarded: number; marks_total: number; percent: number };
type Practice = { subject: string; grade: number; topic: number; slo: string; state: "learning" | "passed" | "weak"; weak_results: number };
// practice is missing in a result made before short tests were kept.
type Data = { slos: Slo[]; more: boolean; practice?: Practice[]; elsewhere?: { subject: string; grade: number; slos: number }[] };

type Week = { week: number; starts: string; periods: number | null; slos: { slo: string; text: string; command_word: string; why: string }[] };
type Plan = { weeks: Week[]; paced: boolean; spare_weeks?: number; topics_without_content?: number[] };

// Classes 9 to 12, as the board names them.
const part = (grade: number) => `${grade > 10 ? "HSSC" : "SSC"} Part ${grade % 2 ? "I" : "II"}`;

const isPlan = (d: unknown): d is Plan => typeof d === "object" && d !== null && Array.isArray((d as Plan).weeks);
const isData = (d: unknown): d is Data => typeof d === "object" && d !== null && Array.isArray((d as Data).slos);

export function Progress() {
  const { connectError, result, cancelled, hostContext } = useSlateApp("Slate progress");

  if (connectError) return <Notice kind="error">{connectError.message}</Notice>;
  if (cancelled) return <Notice kind="note">The progress check was cancelled.</Notice>;
  if (!result) return <Notice kind="loading">Reading…</Notice>;
  if (result.isError) return <Notice kind="error">{textOf(result)}</Notice>;
  const data = result.structuredContent;
  if (isPlan(data)) return <RevisionPlan plan={data} locale={hostContext?.locale} />;
  if (isSloList(data)) return <SloList data={data} />;
  if (!isData(data)) return <Notice kind="error">Your progress couldn't be read.</Notice>;

  return (
    <Panel title="My progress" scope="Weakest first. Practice estimates, not AKU-EB grades.">
      {data.slos.length === 0 ? (
        <Notice kind="empty" inline>
          No marked answers yet.
        </Notice>
      ) : (
        <DataTable
          caption="Practice marks for each SLO"
          rows={data.slos}
          rowKey={(s) => `${s.grade}-${s.subject}-${s.topic}-${s.slo}`}
          columns={[
            { key: "slo", header: "SLO", rowHeader: true, cell: (s) => plain(s.slo) },
            { key: "subject", header: "Subject", cell: (s) => `${plain(s.subject)}, ${part(s.grade)}` },
            { key: "attempts", header: "Attempts", align: "end", optional: true, cell: (s) => s.attempts },
            {
              key: "marks",
              header: "Marks",
              align: "end",
              cell: (s) => (
                <>
                  {s.marks_awarded}/{s.marks_total} ({s.percent}%)
                  <WeightBar share={s.percent} />
                </>
              ),
            },
          ]}
        />
      )}
      {data.practice && data.practice.length > 0 && (
        <section>
          <h2 className="sr-subhead">Short tests: practice, not marks</h2>
          <p className="sr-quiet">The AI wrote these questions and no teacher checked them, so they never count in the marks above.</p>
          <DataTable
            caption="How each SLO went in short tests"
            rows={data.practice}
            rowKey={(p) => `${p.grade}-${p.subject}-${p.slo}`}
            columns={[
              { key: "slo", header: "SLO", rowHeader: true, cell: (p) => plain(p.slo) },
              { key: "subject", header: "Subject", optional: true, cell: (p) => `${plain(p.subject)}, ${part(p.grade)}` },
              { key: "state", header: "Practice", align: "end", cell: (p) => `${{ learning: "Learning", passed: "Passed", weak: "Weak" }[p.state] ?? ""}${p.weak_results > 1 ? `, ${p.weak_results} times` : ""}` },
            ]}
          />
        </section>
      )}
      {data.elsewhere && data.elsewhere.length > 0 && (
        <Notice kind="note" inline>
          Also saved: {data.elsewhere.map((e) => `${plain(e.subject)}, ${part(e.grade)}`).join("; ")}. Ask for that part to see it.
        </Notice>
      )}
      {data.more && (
        <Notice kind="note" inline>
          There are more SLOs. Ask for one subject or topic to see them.
        </Notice>
      )}
    </Panel>
  );
}

function RevisionPlan({ plan, locale }: { plan: Plan; locale: string | undefined }) {
  return (
    <Panel title="My revision plan" scope={plan.paced ? "Sized by AKU-EB's pacing guide" : "SLOs shared out evenly"}>
      {plan.topics_without_content?.length ? (
        <Notice kind="note" inline>
          Slate doesn't have topics {plan.topics_without_content.join(", ")} yet, so they aren't in this plan. Study those from your textbook too.
        </Notice>
      ) : null}
      {plan.weeks.map((w) => (
        <section key={w.week}>
          <h2 className="sr-subhead">
            Week {w.week}, from {formatDate(w.starts, locale)}
            {w.periods !== null && <span className="sr-quiet"> (about {w.periods} class periods)</span>}
          </h2>
          <DataTable
            caption={`SLOs for week ${w.week}`}
            rows={w.slos}
            rowKey={(s) => s.slo}
            columns={[
              { key: "slo", header: "SLO", rowHeader: true, cell: (s) => plain(s.slo) },
              { key: "text", header: "What to do", cell: (s) => `${plain(s.command_word).replace(/^./, (c) => c.toUpperCase())}: ${plain(s.text, 300)}` },
              { key: "why", header: "So far", align: "end", optional: true, cell: (s) => plain(s.why) },
            ]}
          />
        </section>
      ))}
      {plan.spare_weeks ? <p className="sr-quiet">The last {plan.spare_weeks === 1 ? "week is" : `${plan.spare_weeks} weeks are`} free for mock papers and weak SLOs.</p> : null}
    </Panel>
  );
}
