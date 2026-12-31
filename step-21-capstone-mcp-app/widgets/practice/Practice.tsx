import { useState } from "react";
import { FormActions, FormAlert, Formula, isAnswered, Notice, Panel, QuestionFields, type Question } from "../shared/components";
import { callTool, say } from "../shared/host";
import { textOf } from "../shared/tool-result";
import { plain } from "../shared/untrusted";
import { useSlateApp } from "../shared/use-slate-app";

// One practice question (practice_question) and its marks (check_answer). An MCQ
// is marked right here. A written answer goes to the chat, where the assistant
// judges it against the mark points, and its marks come back as a second card.

type Point = { point_id: number; part: string | null; marks: number; marks_awarded: number; text: string; outcome: "earned" | "lost" | "extra"; why: string };
type Marks = {
  status: "marked" | "award_points";
  marks_awarded: number | null;
  marks_total: number;
  correct_option: string | null;
  explanation: string | null;
  scheme: "approved" | "draft";
  points: Point[];
  limits: { rule: string; why: string }[];
  traps: { trap_id: string; text: string; fix: string; quote: string }[];
  model_answer: { text: string; pages: { book: string; chapter: string; pages: string }[] }[];
};
type Asked = { question: Question; seen_before: boolean };
// practice_question's usual answer: a plan the assistant writes a new question from.
// The question itself opens in show_test's card, so this one only says so.
const isPlan = (d: unknown): d is { mode: "write" } => typeof d === "object" && d !== null && (d as { mode?: string }).mode === "write";

const isMarks = (d: unknown): d is Marks => typeof d === "object" && d !== null && Array.isArray((d as Marks).points);
const isAsked = (d: unknown): d is Asked => typeof d === "object" && d !== null && typeof (d as Asked).question === "object";

export function Practice() {
  const { app, connectError, result, cancelled } = useSlateApp("Slate practice");

  if (connectError) return <Notice kind="error">{connectError.message}</Notice>;
  if (cancelled) return <Notice kind="note">The question was cancelled.</Notice>;
  if (!result) return <Notice kind="loading">Getting your question…</Notice>;
  if (result.isError) return <Notice kind="error">{textOf(result)}</Notice>;
  const data = result.structuredContent;
  if (isMarks(data)) {
    // The mark points are with the assistant now, so this shows none of them.
    if (data.status === "award_points") return <Notice kind="note">Checking your answer against the mark points…</Notice>;
    return (
      <Panel title="Your marks" scope="A practice estimate, not a grade">
        <Marked marks={data} />
      </Panel>
    );
  }
  if (isPlan(data)) return <Notice kind="loading">Writing a new question for you. It opens in the next card.</Notice>;
  if (!isAsked(data)) return <Notice kind="error">The question couldn't be read.</Notice>;
  return <Ask app={app} {...data} />;
}

function Ask({ app, question, seen_before }: Asked & { app: Parameters<typeof say>[0] }) {
  const [answer, setAnswer] = useState("");
  const [state, setState] = useState<"writing" | "busy" | "sent" | "copy">("writing");
  const [marks, setMarks] = useState<Marks | null>(null);
  const [problem, setProblem] = useState("");
  const mcq = question.type === "mcq";
  const message = `Please mark my answer to question ${question.question_id}. My answer, word for word:\n\n${answer.trim()}`;

  const submit = async () => {
    setState("busy");
    setProblem("");
    if (!mcq) return setState((await say(app, message)) ? "sent" : "copy");
    try {
      setMarks(await callTool(app, "check_answer", { question_id: question.question_id, answer }, isMarks));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Your answer wasn't marked. Try again.");
    }
    setState("writing");
  };

  return (
    <Panel title="Practice question" scope={question.approved ? null : "Not yet checked by a teacher"}>
      {seen_before && (
        <Notice kind="note" inline>
          You have tried every question here, so this one is a repeat.
        </Notice>
      )}
      <QuestionFields question={question} answer={answer} onAnswer={setAnswer} disabled={marks !== null || state === "busy" || state === "sent"} />
      {problem && <FormAlert>{problem}</FormAlert>}
      <div role="status">
        {marks && <Marked marks={marks} />}
        {state === "sent" && (
          <Notice kind="note" inline>
            Sent to the chat. Your marks will appear there.
          </Notice>
        )}
        {state === "copy" && (
          <Notice kind="note" inline>
            This app can't send your answer from here. Copy it into the chat and ask for question {question.question_id} to be marked.
          </Notice>
        )}
      </div>
      {!marks && state !== "sent" && (
        <FormActions>
          <button type="button" className="sr-button sr-button--solid" disabled={!isAnswered(answer) || state === "busy"} onClick={submit}>
            {state === "busy" ? "Checking…" : "Check my answer"}
          </button>
        </FormActions>
      )}
    </Panel>
  );
}

const OUTCOME = { earned: "✓ Earned", lost: "✗ Lost", extra: "✓ Also right" };

function Marked({ marks: m }: { marks: Marks }) {
  return (
    <>
      <p className="sr-score">
        {m.marks_awarded} out of {m.marks_total}
      </p>
      {m.scheme === "draft" && <p className="sr-quiet">This question's mark scheme is a draft. A teacher hasn't approved it yet.</p>}
      {m.correct_option && (
        <p>
          The correct option is <strong>{plain(m.correct_option)}</strong>. {m.explanation && <Formula text={m.explanation} max={600} />}
        </p>
      )}
      {m.points.length > 0 && (
        <ul className="sr-points">
          {m.points.map((p) => (
            <li key={p.point_id}>
              <span className={p.outcome === "lost" ? "sr-lost" : "sr-got"}>{OUTCOME[p.outcome]}</span>
              <span>
                {p.part && `(${plain(p.part)}) `}
                <Formula text={p.text} max={500} />
                <span className="sr-quiet sr-why"><Formula text={p.why} max={600} /></span>
              </span>
              <span className="sr-quiet">
                {p.marks_awarded}/{p.marks}
              </span>
            </li>
          ))}
        </ul>
      )}
      {m.limits.map((l, i) => (
        <p key={i}><Formula text={l.why} max={600} /></p>
      ))}
      {m.traps.length > 0 && (
        <>
          <h2>Watch out for</h2>
          <ul>
            {m.traps.map((t) => (
              <li key={t.trap_id}>
                <Formula text={t.text} max={400} /> <strong><Formula text={t.fix} max={400} /></strong>
              </li>
            ))}
          </ul>
        </>
      )}
      {m.model_answer.length > 0 && (
        <details>
          <summary>Model answer, from the books</summary>
          <ul>
            {m.model_answer.map((a, i) => (
              <li key={i}>
                <Formula text={a.text} max={500} />
                <span className="sr-quiet sr-why">{a.pages.map((p) => `${plain(p.book)}, PDF page ${plain(p.pages)}`).join("; ")}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
