import { useEffect, useRef, useState } from "react";
import { FormActions, Formula, isAnswered, Notice, Panel, QuestionFields } from "../shared/components";
import { callForResult, tellModel, say } from "../shared/host";
import { textOf } from "../shared/tool-result";
import { plain } from "../shared/untrusted";
import { useSlateApp } from "../shared/use-slate-app";

// A test or practice question the assistant wrote for this student (show_test,
// practice_question). Its key arrives sealed: the card opens it with reveal_answers
// only once the student has finished, then marks the MCQs itself. Written answers
// go to the chat. Answers live only in this page.

type Question = {
  number: number;
  type: "mcq" | "crq" | "erq";
  marks: number;
  slo: string;
  slo_text: string;
  stem: string;
  // why_wrong, correct, working, points and quote arrive only when the sealed key
  // is opened (or straight away, in a test made before keys were sealed).
  options: { label: string; text: string; why_wrong?: string | null }[];
  parts: { part: string; marks: number; text: string }[];
  correct?: string | null;
  working?: string | null;
  points?: string[];
  quote?: string;
  // Missing in a test made before this was counted.
  asked?: { line: string } | null;
};
// A test made before results were kept has no test_id.
export type Test = { test_id?: string; sealed?: string; subject?: string; grade?: number; kind: "practice" | "short" | "specimen"; title: string; minutes: number; marks: number; part: number; parts: number; questions: Question[] };

export const isTest = (d: unknown): d is Test => typeof d === "object" && d !== null && Array.isArray((d as Test).questions) && typeof (d as Test).title === "string";

export function LivePaper() {
  const { app, connectError, input, writing, result, cancelled } = useSlateApp("Slate test");

  if (connectError) return <Notice kind="error">{connectError.message}</Notice>;
  if (cancelled) return <Notice kind="note">The test was cancelled.</Notice>;
  if (!result) return <Writing args={(input ?? writing)?.arguments} all={input !== null} />;
  // A test with a mistake in it goes back to the assistant, who sends a new card.
  if (result.isError) return <Notice kind="note">{textOf(result).startsWith("The student has not seen") ? "Fixing a question. The test opens in a new card." : textOf(result)}</Notice>;
  const data = result.structuredContent;
  if (!isTest(data)) return <Notice kind="error">The test couldn't be read.</Notice>;
  return <Sitting app={app} test={data} />;
}

// What the student sees while the questions are written, in an app that streams
// them. Only questions that are finished, and never an option or an answer: the
// server hasn't checked them yet.
function Writing({ args, all }: { args: Record<string, unknown> | undefined; all: boolean }) {
  const list = Array.isArray(args?.questions) ? (args.questions as { stem?: unknown }[]) : [];
  const stems = (all ? list : list.slice(0, -1)).flatMap((q) => (typeof q?.stem === "string" ? [q.stem] : []));
  return (
    <>
      <Notice kind="loading">{all ? "Checking your questions…" : stems.length ? `Writing question ${stems.length + 1}…` : "Writing your questions…"}</Notice>
      {stems.length > 0 && (
        <ol className="sr-coming">
          {stems.map((s, i) => (
            <li key={i}>
              <Formula text={s} max={900} />
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

type Opened = { correct: string | null; working: string | null; why_wrong: (string | null)[]; points: string[]; quote: string };
const isOpened = (d: unknown): d is { questions: Opened[] } => typeof d === "object" && d !== null && Array.isArray((d as { questions?: unknown }).questions);

// The test with its opened key put back on each question.
function withKeys(test: Test, keys: Opened[]): Test {
  return {
    ...test,
    questions: test.questions.map((q, i) => {
      const k = keys[i];
      if (!k) return q;
      return { ...q, correct: k.correct, working: k.working, points: k.points, quote: k.quote, options: q.options.map((o, n) => ({ ...o, why_wrong: k.why_wrong[n] ?? null })) };
    }),
  };
}

export function Sitting({ app, test: asked }: { app: Parameters<typeof say>[0]; test: Test }) {
  const [phase, setPhase] = useState<"ready" | "running" | "over">("ready");
  const [ends, setEnds] = useState(0);
  const [left, setLeft] = useState(asked.minutes * 60);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [sent, setSent] = useState<"no" | "sent" | "copy">("no");
  const [kept, setKept] = useState<"no" | "kept" | "failed">("no");
  const [wrote, setWrote] = useState<"no" | "kept" | "failed">("no");
  // The key, once the student has finished. A test made before keys were sealed
  // has it already.
  const [opened, setOpened] = useState<Test | null>(asked.sealed ? null : asked);
  const [openFailed, setOpenFailed] = useState(false);
  const test = opened ?? asked;

  const mcqs = test.questions.filter((q) => q.type === "mcq");
  const written = test.questions.filter((q) => q.type !== "mcq");
  const tried = written.filter((q) => isAnswered(answers[q.number]));
  const right = mcqs.filter((q) => answers[q.number] === q.correct).length;
  const done = test.questions.filter((q) => isAnswered(answers[q.number])).length;
  const scope = `${test.parts > 1 ? `Part ${test.part} of ${test.parts}. ` : ""}About ${test.minutes} minutes, ${test.marks} marks`;

  useEffect(() => {
    if (phase !== "running") return;
    const tick = setInterval(() => {
      // Read from the clock, so a sleeping tab doesn't give extra time.
      const now = Math.max(0, Math.round((ends - Date.now()) / 1000));
      setLeft(now);
      if (now === 0) setPhase("over");
    }, 500);
    return () => clearInterval(tick);
  }, [phase, ends]);

  // A short test's multiple choice is kept once, when it ends, as learning, passed or
  // weak for each SLO. Blank ones say nothing, so they are left out.
  const results = [...new Set(mcqs.map((q) => q.slo))].flatMap((slo) => {
    const mine = mcqs.filter((q) => q.slo === slo && isAnswered(answers[q.number]));
    return mine.length ? [{ slo, right: mine.filter((q) => answers[q.number] === q.correct).length, answered: mine.length }] : [];
  });
  const over = phase === "over";
  const opening = useRef(false);
  useEffect(() => {
    if (!over || opened || opening.current) return;
    opening.current = true;
    if (!asked.sealed || !asked.test_id) return setOpenFailed(true);
    callForResult(app, "reveal_answers", { test_id: asked.test_id, sealed: asked.sealed })
      .then((r) => {
        if (r.isError || !isOpened(r.structuredContent)) throw new Error("not opened");
        setOpened(withKeys(asked, r.structuredContent.questions));
      })
      .catch(() => setOpenFailed(true));
  });

  const saving = useRef(false);
  useEffect(() => {
    if (!over || !opened || saving.current || test.kind === "specimen" || !test.test_id || results.length === 0) return;
    saving.current = true;
    callForResult(app, "save_practice", { test_id: test.test_id, subject: test.subject, grade: test.grade, results })
      .then((r) => setKept(r.isError ? "failed" : "kept"))
      .catch(() => setKept("failed"));
  });

  // Once the student has finished, the assistant hears what they chose, so "why was I
  // wrong?" is answered about this question. Nothing goes before they finish, so
  // the card never gives the assistant a reason to talk about a key early.
  const told = useRef(false);
  useEffect(() => {
    if (!over || !opened || told.current) return;
    told.current = true;
    const lines = test.questions.map((q) => {
      const mine = answers[q.number] ?? "";
      if (q.type !== "mcq") return `Q${q.number} (SLO ${q.slo}, ${q.type.toUpperCase()}): ${mine.trim() ? `wrote: ${mine.trim().slice(0, 600)}` : "left blank"}`;
      const chosen = q.options.find((o) => o.label === mine);
      const key = q.options.find((o) => o.label === q.correct);
      if (!chosen) return `Q${q.number} (SLO ${q.slo}, MCQ): left blank. Right answer ${q.correct}.`;
      if (chosen === key) return `Q${q.number} (SLO ${q.slo}, MCQ): chose ${chosen.label}, right.`;
      return `Q${q.number} (SLO ${q.slo}, MCQ): chose ${chosen.label} (${chosen.text.slice(0, 200)}), wrong. Right answer ${q.correct}${key ? ` (${key.text.slice(0, 200)})` : ""}. Why ${chosen.label} is wrong: ${chosen.why_wrong ?? "not given"}.`;
    });
    void tellModel(app, `The student finished "${test.title}" on the card. Their answers:\n${lines.join("\n")}\nUse these when they ask why an answer was wrong. Don't repeat the whole list unless asked.`);
  });

  // What the student wrote is kept for 12 months, for any test, so they can look at their
  // mistakes later (my_mistakes). Blank questions are left out.
  const wroteAsked = useRef(false);
  useEffect(() => {
    if (!over || !opened || wroteAsked.current || !test.test_id || !test.subject || !test.grade) return;
    wroteAsked.current = true;
    const items = test.questions.map((q) => {
      const mine = answers[q.number] ?? "";
      const chosen = q.options.find((o) => o.label === mine);
      const key = q.options.find((o) => o.label === q.correct);
      const mcq = q.type === "mcq";
      const options = mcq ? `\n${q.options.map((o) => `${o.label}. ${o.text}`).join("\n")}` : "";
      return {
        number: q.number,
        slo: q.slo,
        type: q.type,
        marks: mcq ? 1 : q.marks,
        stem: `${q.stem}${options}`.slice(0, 1500),
        answer: mcq ? (chosen ? `${chosen.label}. ${chosen.text}` : "") : mine,
        right_answer: (mcq ? (key ? `${key.label}. ${key.text}` : null) : (q.points ?? []).join("; ") || null)?.slice(0, 1500) ?? null,
        explanation: (mcq ? (chosen && chosen !== key ? chosen.why_wrong : q.working) : null)?.slice(0, 1500) ?? null,
        marks_awarded: mcq ? (mine === q.correct ? 1 : 0) : null,
      };
    }).filter((i) => i.answer.trim() !== "");
    if (items.length === 0) return;
    callForResult(app, "save_answers", { test_id: test.test_id, subject: test.subject, grade: test.grade, answers: items })
      .then((r) => setWrote(r.isError ? "failed" : "kept"))
      .catch(() => setWrote("failed"));
  });

  if (phase === "ready") {
    return (
      <Panel title={plain(test.title, 200)} scope={scope}>
        <p>
          {mcqs.length > 0 && `${mcqs.length} multiple choice`}
          {mcqs.length > 0 && written.length > 0 && " and "}
          {written.length > 0 && `${written.length} written`}
          , new for you.
        </p>
        <Notice kind="note" inline>
          Written just now for you, the way AKU-EB builds its papers. None is from a past paper. If an answer looks wrong, ask in the chat.
        </Notice>
        <Notice kind="note" inline>
          The clock starts when you do. Your answers are kept for 12 months when you finish, so you can look at your mistakes later. Ask Slate for "my mistakes".
        </Notice>
        <FormActions>
          <button
            type="button"
            className="sr-button sr-button--solid"
            onClick={() => {
              setEnds(Date.now() + test.minutes * 60_000);
              setPhase("running");
            }}
          >
            Start the test
          </button>
        </FormActions>
      </Panel>
    );
  }

  if (phase === "running") {
    return (
      <Panel title={plain(test.title, 200)} scope={scope}>
        <div className="sr-timer">
          <span role="timer" aria-label="Time left">
            <strong>
              {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
            </strong>{" "}
            left
          </span>
          <span className="sr-quiet">
            {done} of {test.questions.length} answered
          </span>
        </div>
        <span className="sr-only" role="status">
          {left <= 60 ? "One minute or less left" : ""}
        </span>
        {test.questions.map((q) => (
          <QuestionFields
            key={q.number}
            question={{ ...q, question_id: q.number, approved: false, command_word: "", parts: q.parts.map((p) => ({ ...p, command_word: "" })) }}
            heading={`Question ${q.number}`}
            answer={answers[q.number] ?? ""}
            onAnswer={(value) => setAnswers((all) => ({ ...all, [q.number]: value }))}
          />
        ))}
        <FormActions>
          <button type="button" className="sr-button sr-button--solid" onClick={() => setPhase("over")}>
            Finish the test
          </button>
        </FormActions>
      </Panel>
    );
  }

  if (!opened) {
    const mine = test.questions.map((q) => `Question ${q.number}: ${q.type === "mcq" ? answers[q.number] || "left blank" : (answers[q.number] ?? "").trim() || "left blank"}`).join("\n");
    const plea = `I've finished "${plain(test.title, 200)}" but the card couldn't open the answers. Please mark mine:\n\n${mine}`;
    return (
      <Panel title="Your result" scope="A practice estimate, not a grade. It never counts as marks.">
        {openFailed ? (
          <>
            <Notice kind="note" inline>
              The answers couldn't be opened here. Send your answers to the chat to have them marked.
            </Notice>
            <FormActions>
              <button type="button" className="sr-button sr-button--solid" disabled={sent === "sent"} onClick={async () => setSent((await say(app, plea)) ? "sent" : "copy")}>
                Send my answers
              </button>
            </FormActions>
            {sent === "copy" && (
              <div className="sr-field" role="status">
                <label htmlFor="copy">This app can't send it from here. Copy this into the chat:</label>
                <textarea id="copy" readOnly value={plea} />
              </div>
            )}
          </>
        ) : (
          <Notice kind="loading">Marking your answers…</Notice>
        )}
      </Panel>
    );
  }

  const request = `I've finished the test "${plain(test.title, 200)}". MCQs: ${right} out of ${mcqs.length}.${tried.length ? ` Please mark my written answers, one at a time, against your mark points.\n\n${tried.map((q) => `Question ${q.number} (${q.marks} marks), my answer word for word:\n${answers[q.number]!.trim()}`).join("\n\n")}` : ""}`;
  return (
    <Panel title="Your result" scope="A practice estimate, not a grade. It never counts as marks.">
      {mcqs.length > 0 && (
        <p className="sr-score" role="status">
          {right} out of {mcqs.length}
        </p>
      )}
      {written.length > 0 && (
        <Notice kind="note" inline>
          {tried.length === 0 ? "No written answers to mark." : "The multiple choice is marked. Send your written answers to the chat for their marks."}
        </Notice>
      )}
      {wrote !== "no" && (
        <Notice kind="note" inline>
          {wrote === "kept" ? "Your answers are kept for 12 months. Ask Slate for \"my mistakes\" to read them again." : "Your answers couldn't be kept. Your marks here are still right."}
        </Notice>
      )}
      {kept !== "no" && (
        <Notice kind="note" inline>
          {kept === "kept" ? "Kept as practice for each SLO. Ask for your progress to see it." : "This result couldn't be kept. Your marks here are still right."}
        </Notice>
      )}
      <FormActions>
        <button type="button" className="sr-button sr-button--solid" disabled={sent === "sent"} onClick={async () => setSent((await say(app, request)) ? "sent" : "copy")}>
          {tried.length ? "Send written answers" : "Send my result"}
        </button>
      </FormActions>
      {sent === "copy" && (
        <div className="sr-field" role="status">
          <label htmlFor="copy">This app can't send it from here. Copy this into the chat:</label>
          <textarea id="copy" readOnly value={request} />
        </div>
      )}
      <h2 className="sr-subhead">Every question</h2>
      {test.questions.map((q) => {
        const mine = answers[q.number];
        const chosen = q.options.find((o) => o.label === mine);
        const key = q.options.find((o) => o.label === q.correct);
        return (
          <section className="sr-question" key={q.number} aria-label={`Question ${q.number}`}>
            <p className="sr-question-head">
              <span>
                Question {q.number}, SLO {plain(q.slo)}
              </span>
              <span>{q.type === "mcq" ? `${mine === q.correct ? 1 : 0}/1` : `–/${q.marks}`}</span>
            </p>
            <p>
              <Formula text={q.stem} max={900} />
            </p>
            {key && (
              <p>
                <strong>
                  Right answer: {key.label}. <Formula text={key.text} max={200} />
                </strong>
              </p>
            )}
            {key && !chosen && <p>You left this one blank.</p>}
            {chosen && chosen !== key && (
              <p>
                You chose {chosen.label}. <Formula text={chosen.why_wrong ?? null} max={300} />
              </p>
            )}
            {q.working && (
              <p>
                <Formula text={q.working} max={600} />
              </p>
            )}
            {!key && isAnswered(mine) && (q.points ?? []).length > 0 && (
              <details className="sr-figures">
                <summary>Mark points</summary>
                <ul>
                  {(q.points ?? []).map((p, i) => (
                    <li key={i}>
                      <Formula text={p} max={300} />
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {q.asked && (
              <p className="sr-quiet">
                This idea: {plain(q.asked.line, 300)}. Counted from past papers, not a forecast.
              </p>
            )}
            {q.quote && <p className="sr-quiet">From the book: “<Formula text={q.quote.replace(/\*\*/g, "")} max={400} />”</p>}
          </section>
        );
      })}
    </Panel>
  );
}
