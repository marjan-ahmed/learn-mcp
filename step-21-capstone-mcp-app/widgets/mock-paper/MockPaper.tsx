import { useEffect, useRef, useState } from "react";
import { DataTable, FormActions, FormAlert, Formula, isAnswered, Notice, Panel, QuestionFields, WeightBar, type Question } from "../shared/components";
import { callTool, say } from "../shared/host";
import { textOf } from "../shared/tool-result";
import { plain } from "../shared/untrusted";
import { useSlateApp } from "../shared/use-slate-app";

// A timed paper (mock_paper). MCQs are marked together when it ends; written
// answers go to the chat to be marked, and "Update my score" adds their marks.
// Answers live only in this page until then.

type Section = { paper: number; type: "mcq" | "crq" | "erq"; either_or: boolean; questions: Question[] };
type Paper = { complete: boolean; built_at: string; edition: string; minutes: number; marks: number; sections: Section[]; missing: string[];
  // Not in papers made before specimen exams, which a chat may still hold.
  topics?: { number: number; title: string }[];
  mix?: { board: number; slate: number };
  often_asked?: { topic: number; title: string; years: number[] }[];
  papers_counted?: number[];
  // Not in papers made before short tests.
  short?: boolean;
  slo?: { code: string; text: string; own: number } | null;
};
type Score = {
  marks_awarded: number;
  marks_total: number;
  waiting: number;
  questions: { question_id: number; slo: string; type: Section["type"]; marks_awarded: number | null; marks_total: number; correct_option: string | null; explanation: string | null;
    origin?: "slate" | "board";
    source?: string;
    idea?: { title: string; trap: string | null; years: number[] } | null;
  }[];
  papers_counted?: number;
  weak_slos: { slo: string; text: string; marks_awarded: number; marks_total: number }[];
};

const isPaper = (d: unknown): d is Paper => typeof d === "object" && d !== null && Array.isArray((d as Paper).sections);
const isScore = (d: unknown): d is Score => typeof d === "object" && d !== null && Array.isArray((d as Score).weak_slos);
// "Asked in 4 of 5 past papers": always a count of the past.
const times = (years: number[], of: number) => `${years.length} of ${of}`;
const KINDS = { mcq: "Multiple choice", crq: "Short answers", erq: "Long answer" };

export function MockPaper() {
  const { app, connectError, result, cancelled } = useSlateApp("Slate mock paper");

  if (connectError) return <Notice kind="error">{connectError.message}</Notice>;
  if (cancelled) return <Notice kind="note">The paper was cancelled.</Notice>;
  if (!result) return <Notice kind="loading">Setting your paper…</Notice>;
  if (result.isError) return <Notice kind="error">{textOf(result)}</Notice>;
  const data = result.structuredContent;
  // An app with an older tool list still opens this page for mock_paper, which now
  // returns a plan. The test itself comes in its own card.
  if (typeof data === "object" && data !== null && "next_step" in data) return <Notice kind="note">Your questions are being written. The test opens in its own card.</Notice>;
  if (!isPaper(data)) return <Notice kind="error">The paper couldn't be read.</Notice>;
  return <Sitting app={app} paper={data} />;
}

function Sitting({ app, paper }: { app: Parameters<typeof say>[0]; paper: Paper }) {
  const [phase, setPhase] = useState<"ready" | "running" | "over">("ready");
  const [ends, setEnds] = useState(0);
  const [at, setAt] = useState(0);
  const [left, setLeft] = useState(paper.minutes * 60);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  // Either/or sections: the question the student picked.
  const [picked, setPicked] = useState<Record<number, number>>({});
  const [score, setScore] = useState<Score | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [sent, setSent] = useState<"no" | "sent" | "copy">("no");

  const word = paper.short ? "test" : "paper";
  const count = paper.sections.reduce((n, s) => n + s.questions.length, 0);
  const title = paper.short ? `Short test: ${paper.slo ? `SLO ${plain(paper.slo.code)}` : `Topic ${paper.topics?.[0]?.number ?? ""}`}` : paper.complete || !paper.topics?.length ? "Specimen exam" : `Specimen exam: ${paper.topics.length > 1 ? "Topics" : "Topic"} ${paper.topics.map((t) => t.number).join(", ")}`;
  const chosen = paper.sections.flatMap((s, i) => (s.either_or ? s.questions.filter((q, j) => (picked[i] ?? 0) === j) : s.questions));
  const written = chosen.filter((q) => q.type !== "mcq" && isAnswered(answers[q.question_id]));
  const done = chosen.filter((q) => isAnswered(answers[q.question_id])).length;

  const mark = async () => {
    setBusy(true);
    setProblem("");
    try {
      setScore(
        await callTool(
          app,
          "mark_paper",
          {
            built_at: paper.built_at,
            question_ids: chosen.map((q) => q.question_id),
            answers: chosen.filter((q) => q.type === "mcq" && answers[q.question_id]).map((q) => ({ question_id: q.question_id, option: answers[q.question_id] })),
          },
          isScore,
        ),
      );
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "The paper wasn't marked. Try again.");
    }
    setBusy(false);
  };
  const finish = () => {
    setPhase("over");
    void mark();
  };
  // The clock calls the newest finish(), with the answers as they are then.
  const atEnd = useRef(finish);
  atEnd.current = finish;

  useEffect(() => {
    if (phase !== "running") return;
    const tick = setInterval(() => {
      // Read from the clock, so a sleeping tab doesn't give extra time.
      const now = Math.max(0, Math.round((ends - Date.now()) / 1000));
      setLeft(now);
      if (now === 0) atEnd.current();
    }, 500);
    return () => clearInterval(tick);
  }, [phase, ends]);

  if (phase === "ready") {
    // Eight sections of five MCQs read better as one line.
    const kinds = (Object.keys(KINDS) as (keyof typeof KINDS)[]).map((type) => paper.sections.filter((s) => s.type === type)).filter((list) => list.length > 0);
    return (
      <Panel title={title} scope={paper.short ? `About ${paper.minutes} minutes, ${paper.marks} marks` : `${paper.minutes} minutes, ${paper.marks} marks, ${plain(paper.edition)} pattern`}>
        {paper.slo && <p>{plain(paper.slo.text, 300)}</p>}
        {paper.short && !paper.slo && paper.topics?.[0] && <p>{plain(paper.topics[0].title, 120)}</p>}
        <DataTable
          caption={`Sections of this ${word}`}
          rows={kinds}
          rowKey={(k) => k[0]!.paper + k[0]!.type}
          columns={[
            { key: "section", header: "Section", rowHeader: true, cell: (k) => `Paper ${k[0]!.paper}: ${KINDS[k[0]!.type]}` },
            { key: "count", header: "To answer", align: "end", cell: (k) => k.reduce((n, s) => n + (s.either_or ? 1 : s.questions.length), 0) },
            { key: "marks", header: "Marks", align: "end", cell: (k) => k.reduce((n, s) => n + (s.either_or ? s.questions[0]!.marks : s.questions.reduce((m, q) => m + q.marks, 0)), 0) },
          ]}
        />
        {paper.mix && (
          <p>
            {paper.mix.board > 0
              ? `AKU-EB's own past papers: ${paper.mix.board} of these questions. Slate's, on the same patterns with a twist: ${paper.mix.slate}. You'll see which is which after marking.`
              : "Slate wrote every question here on the patterns of AKU-EB's past papers. None is copied from a past paper."}
          </p>
        )}
        {paper.slo && paper.slo.own < count && (
          <p>
            {paper.slo.own} of the {count} questions {paper.slo.own === 1 ? "is" : "are"} on this SLO. The rest are on the SLOs next to it.
          </p>
        )}
        {!!paper.often_asked?.length && !!paper.papers_counted?.length && (
          <>
            <h2 className="sr-subhead">What the board keeps asking</h2>
            <DataTable
              caption={`Counted in ${paper.papers_counted.length} past papers: ${paper.papers_counted.join(", ")}`}
              rows={paper.often_asked}
              rowKey={(o) => `${o.topic}-${o.title}`}
              columns={[
                { key: "idea", header: "Idea", rowHeader: true, cell: (o) => plain(o.title, 120) },
                { key: "topic", header: "Topic", align: "end", cell: (o) => o.topic },
                { key: "asked", header: "Papers", align: "end", cell: (o) => times(o.years, paper.papers_counted!.length) },
              ]}
            />
            <p className="sr-quiet">
              Counted in the papers of {paper.papers_counted.join(", ")}. Asked often before, so revise these first. Nobody can promise they will come again.
            </p>
          </>
        )}
        {!paper.complete && !paper.short && (
          <Notice kind="note" inline>
            This is not the full board paper.{paper.missing.length > 0 ? " Some parts have no checked questions yet." : ""}
          </Notice>
        )}
        <Notice kind="note" inline>
          The clock starts when you do. Keep this chat open, because your answers are not saved until you finish.
        </Notice>
        <FormActions>
          <button
            type="button"
            className="sr-button sr-button--solid"
            onClick={() => {
              setEnds(Date.now() + paper.minutes * 60_000);
              setPhase("running");
            }}
          >
            Start the {word}
          </button>
        </FormActions>
      </Panel>
    );
  }

  if (phase === "running") {
    const section = paper.sections[at]!;
    const before = paper.sections.slice(0, at).reduce((n, s) => n + (s.either_or ? 1 : s.questions.length), 0);
    const shown = section.questions.filter((_, j) => !section.either_or || (picked[at] ?? 0) === j);
    const last = at === paper.sections.length - 1;
    return (
      <Panel title={title} scope={`${paper.marks} marks`}>
        <div className="sr-timer">
          <span role="timer" aria-label="Time left">
            <strong>
              {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
            </strong>{" "}
            left
          </span>
          <span className="sr-quiet">
            {done} of {chosen.length} answered
          </span>
          <button type="button" className="sr-button" onClick={finish}>
            Finish the {word}
          </button>
        </div>
        <span className="sr-only" role="status">
          {left <= 300 ? "Five minutes or less left" : ""}
        </span>
        {/* One section at a time, so the clock is never far away: the page has no
            scrollbar of its own, so a fixed clock isn't possible. */}
        <div className="sr-actions" role="group" aria-label="Sections">
          {paper.sections.map((_, i) => (
            <button key={i} type="button" className="sr-button" aria-pressed={i === at} onClick={() => setAt(i)}>
              Section {i + 1}
            </button>
          ))}
        </div>
        <h2 className="sr-subhead">
          Paper {section.paper}: {KINDS[section.type]}
        </h2>
        {section.either_or && (
          <>
            <Notice kind="note" inline>
              Answer one of these.
            </Notice>
            <div className="sr-actions sr-choices" role="group" aria-label="Choose one question">
              {section.questions.map((q, j) => (
                <button key={q.question_id} type="button" className="sr-button" aria-pressed={(picked[at] ?? 0) === j} onClick={() => setPicked({ ...picked, [at]: j })}>
                  Choice {j + 1}
                </button>
              ))}
            </div>
          </>
        )}
        {shown.map((q, j) => (
          <QuestionFields
            key={q.question_id}
            question={q}
            heading={`Question ${before + j + 1}`}
            answer={answers[q.question_id] ?? ""}
            onAnswer={(value) => setAnswers((all) => ({ ...all, [q.question_id]: value }))}
          />
        ))}
        <FormActions>
          <button type="button" className="sr-button sr-button--solid" onClick={last ? finish : () => setAt(at + 1)}>
            {last ? `Finish the ${word}` : "Next section"}
          </button>
        </FormActions>
      </Panel>
    );
  }

  const request = `Please mark my written answers from this paper, one question at a time.\n\n${written.map((q) => `Question ${q.question_id}, my answer word for word:\n${answers[q.question_id]!.trim()}`).join("\n\n")}`;
  return (
    <Panel title="Your result" scope="A practice estimate, not a grade">
      {problem && (
        <FormAlert>
          <p>{problem}</p>
          <button type="button" className="sr-button" disabled={busy} onClick={mark}>
            Try again
          </button>
        </FormAlert>
      )}
      {!score && !problem && <Notice kind="loading">Marking your {word}…</Notice>}
      {score && (
        <>
          <p className="sr-score" role="status">
            {score.marks_awarded} out of {score.marks_total}
          </p>
          {score.waiting > 0 && (
            <Notice kind="note" inline>
              {written.length === 0 ? "No written answers to mark." : `${score.waiting} written ${score.waiting === 1 ? "question has" : "questions have"} no marks yet. Send your answers to the chat, then update your score.`}
            </Notice>
          )}
          {score.waiting > 0 && written.length > 0 && (
            <FormActions>
              <button type="button" className="sr-button sr-button--solid" disabled={sent === "sent"} onClick={async () => setSent((await say(app, request)) ? "sent" : "copy")}>
                Send written answers
              </button>
              <button type="button" className="sr-button" disabled={busy} onClick={mark}>
                {busy ? "Updating…" : "Update my score"}
              </button>
            </FormActions>
          )}
          {sent === "copy" && (
            <div className="sr-field" role="status">
              <label htmlFor="copy">This app can't send them from here. Copy this into the chat:</label>
              <textarea id="copy" readOnly value={request} />
            </div>
          )}
          {(["board", "slate"] as const).every((o) => score.questions.some((q) => q.origin === o)) && (
            <p>
              {(["board", "slate"] as const)
                .map((o) => {
                  const mine = score.questions.filter((q) => q.origin === o && (q.type === "mcq" || q.marks_awarded !== null));
                  return `${o === "board" ? "AKU-EB's own questions" : "Slate's questions"}: ${mine.reduce((n, q) => n + (q.marks_awarded ?? 0), 0)}/${mine.reduce((n, q) => n + q.marks_total, 0)}`;
                })
                .join(". ")}
              .
            </p>
          )}
          <h2 className="sr-subhead">Weak SLOs</h2>
          {score.weak_slos.length === 0 ? (
            <Notice kind="empty" inline>
              None under 60% on this {word}{score.waiting > 0 ? " so far" : ""}.
            </Notice>
          ) : (
            <DataTable
              caption="SLOs under 60%, weakest first"
              rows={score.weak_slos}
              rowKey={(s) => s.slo}
              columns={[
                { key: "slo", header: "SLO", rowHeader: true, cell: (s) => plain(s.slo) },
                { key: "text", header: "What to revise", cell: (s) => plain(s.text, 200) },
                {
                  key: "marks",
                  header: "Marks",
                  align: "end",
                  cell: (s) => (
                    <>
                      {s.marks_awarded}/{s.marks_total}
                      <WeightBar share={(100 * s.marks_awarded) / s.marks_total} />
                    </>
                  ),
                },
              ]}
            />
          )}
          <details className="sr-figures">
            <summary>Every question</summary>
            <DataTable
              caption="Marks for each question"
              rows={score.questions}
              rowKey={(q) => q.question_id}
              columns={[
                { key: "n", header: "Question", rowHeader: true, cell: (q) => score.questions.indexOf(q) + 1 },
                {
                  key: "why",
                  header: "Answer",
                  cell: (q) => (
                    <>
                      {q.correct_option ? (
                        <>
                          Right answer: {plain(q.correct_option)}.{q.explanation && <> You chose {answers[q.question_id]}. <Formula text={q.explanation} max={400} /></>}
                        </>
                      ) : isAnswered(answers[q.question_id]) ? "Written" : "Not answered"}
                      {q.idea?.trap && q.marks_awarded !== null && q.marks_awarded < q.marks_total && <div>Watch for: {plain(q.idea.trap, 200)}.</div>}
                      <div className="sr-quiet">
                        {q.source ? `${plain(q.source, 120)}. ` : ""}SLO {plain(q.slo)}.
                        {q.idea && score.papers_counted ? ` ${plain(q.idea.title, 120)}: in ${times(q.idea.years, score.papers_counted)} past papers.` : ""}
                      </div>
                    </>
                  ),
                },
                { key: "marks", header: "Marks", align: "end", cell: (q) => (q.marks_awarded === null && q.type !== "mcq" ? `–/${q.marks_total}` : `${q.marks_awarded ?? 0}/${q.marks_total}`) },
              ]}
            />
          </details>
        </>
      )}
    </Panel>
  );
}
