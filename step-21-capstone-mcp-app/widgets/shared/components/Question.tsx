import { Fragment, type ReactNode } from "react";
import { plain } from "../untrusted";
import { Formula } from "./Formula";

// One question as the server sends it (never with its key or mark points), with
// somewhere to answer. The practice card and the mock paper both use it.
export type Question = {
  question_id: number;
  type: "mcq" | "crq" | "erq";
  marks: number;
  approved: boolean;
  stem: string;
  slo: string;
  command_word: string;
  options: { label: string; text: string }[];
  parts: { part: string; marks: number; command_word: string; text: string }[];
};

export const isAnswered = (answer: string | undefined): answer is string => Boolean(answer?.trim());

// An equation or a list item keeps its own line; plain() would join them up.
const lines = (text: string, max: number) =>
  text.split("\n").map((line, i) => (
    <Fragment key={i}>
      {i > 0 && <br />}
      <Formula text={line} max={max} />
    </Fragment>
  ));

type Props = { question: Question; answer: string; onAnswer: (value: string) => void; disabled?: boolean; heading?: ReactNode; children?: ReactNode };

export function QuestionFields({ question: q, answer, onAnswer, disabled, heading, children }: Props) {
  const stem = `q${q.question_id}`;
  const marks = (n: number) => `${n} mark${n === 1 ? "" : "s"}`;
  return (
    <section className="sr-question" aria-labelledby={stem}>
      <p className="sr-question-head">
        <span>{heading ?? `SLO ${plain(q.slo)}`}</span>
        <span>{marks(q.marks)}</span>
      </p>
      <p className="sr-stem" id={stem}>
        {lines(q.stem, 2000)}
      </p>
      {q.parts.length > 0 && (
        <ol className="sr-parts">
          {q.parts.map((p) => (
            <li key={p.part}>
              ({plain(p.part)}) {lines(p.text, 1000)} <span className="sr-quiet">[{p.marks}]</span>
            </li>
          ))}
        </ol>
      )}
      {q.type === "mcq" ? (
        <div className="sr-options" role="radiogroup" aria-labelledby={stem}>
          {q.options.map((o) => (
            <label className="sr-option" key={o.label}>
              <input type="radio" name={stem} value={o.label} checked={answer === o.label} disabled={disabled} onChange={() => onAnswer(o.label)} />
              <strong>{plain(o.label)}</strong>
              <span>
                <Formula text={o.text} max={500} />
              </span>
            </label>
          ))}
        </div>
      ) : (
        <textarea
          aria-labelledby={stem}
          value={answer}
          disabled={disabled}
          maxLength={4000}
          placeholder={q.parts.length ? "Answer each part, starting with its letter" : "Write your answer"}
          onChange={(e) => onAnswer(e.currentTarget.value)}
        />
      )}
      {children}
    </section>
  );
}
