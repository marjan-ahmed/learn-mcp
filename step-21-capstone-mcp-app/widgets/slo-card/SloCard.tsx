import { useState } from "react";
import { FormActions, Notice, Panel, Passage, Structure } from "../shared/components";
import { say } from "../shared/host";
import { textOf } from "../shared/tool-result";
import { plain } from "../shared/untrusted";
import { useSlateApp } from "../shared/use-slate-app";

// One syllabus point (explain_slo): what its command word asks for, what to draw
// and what the books say, page by page. The assistant writes its explanation in
// the chat beside this, from the same passages.

type Data = {
  status: "full" | "partial" | "not_covered";
  slo: { code: string; text: string; command_word: string; command_word_rule: string; depth_note: string | null; examined: boolean };
  passages: { book: string; chapter: string; pdf_pages: string; text: string }[];
  structures: { name: string; smiles: string; note: string | null }[];
  known_errors: string[];
  practice_questions: string[];
  nearest_source: { title: string; publisher: string; pdf_pages: string | null } | null;
};

// Some books already number the title as "Chapter 9: ...".
const chapterName = (name: string) => (/^chapter\b/i.test(name) ? name : `chapter ${name}`);

const isData = (d: unknown): d is Data => typeof d === "object" && d !== null && "slo" in d && Array.isArray((d as Data).passages);

export function SloCard() {
  const { app, connectError, input, result, cancelled } = useSlateApp("Slate SLO card");
  const [asked, setAsked] = useState<"no" | "sent" | "typed">("no");

  if (connectError) return <Notice kind="error">{connectError.message}</Notice>;
  if (cancelled) return <Notice kind="note">The SLO wasn't opened.</Notice>;
  if (!result) return <Notice kind="loading">Finding the pages for this SLO…</Notice>;
  if (result.isError) return <Notice kind="error">{textOf(result)}</Notice>;
  const data = result.structuredContent;
  if (!isData(data)) return <Notice kind="error">This SLO couldn't be read.</Notice>;

  const { slo, passages, structures, nearest_source: nearest } = data;
  const subject = plain(input?.arguments?.subject ?? "");
  const request = `Give me a practice question on ${subject ? `${subject} ` : ""}SLO ${plain(slo.code)}.`;

  return (
    <Panel title={`SLO ${plain(slo.code)}`} scope={slo.examined ? null : "Not in the board paper"}>
      <p className="sr-lead">{plain(slo.text, 600)}</p>
      <div className="sr-rule-box">
        <p>
          <strong>{plain(slo.command_word).replace(/^./, (c) => c.toUpperCase())}:</strong> {plain(slo.command_word_rule, 400)}
        </p>
        {slo.depth_note && <p>{plain(slo.depth_note, 600)}</p>}
      </div>

      {structures.length > 0 && (
        <>
          <h2 className="sr-subhead">Structures</h2>
          <div className="sr-structures">
            {structures.map((s) => (
              <Structure key={s.name} {...s} />
            ))}
          </div>
          <Notice kind="note" inline>
            Drawn by Slate as examples, not taken from the books.
          </Notice>
        </>
      )}

      {data.status === "not_covered" ? (
        <Notice kind="note" inline>
          Slate has no approved pages for this SLO yet.
          {nearest && ` Check ${plain(nearest.title)} (${plain(nearest.publisher)})${nearest.pdf_pages ? `, near PDF pages ${plain(nearest.pdf_pages)}` : ""}.`}
        </Notice>
      ) : (
        <>
          <h2 className="sr-subhead">What the books say</h2>
          {data.status === "partial" && (
            <Notice kind="note" inline>
              These pages teach only part of this SLO.
            </Notice>
          )}
          {passages.map((p, i) => (
            <details className="sr-passage" key={i}>
              <summary>
                {plain(p.book)}, {chapterName(plain(p.chapter))}, PDF pages {plain(p.pdf_pages)}
              </summary>
              <Passage text={p.text} />
            </details>
          ))}
        </>
      )}

      {data.known_errors.length > 0 && (
        <>
          <h2 className="sr-subhead">Mistakes in the books</h2>
          <ul>
            {data.known_errors.map((e) => (
              <li key={e}>{plain(e, 500)}</li>
            ))}
          </ul>
        </>
      )}

      {data.practice_questions?.length > 0 && (
        <FormActions>
          <button type="button" className="sr-button sr-button--solid" disabled={asked === "sent"} onClick={async () => setAsked((await say(app, request)) ? "sent" : "typed")}>
            Practise this SLO
          </button>
        </FormActions>
      )}
      <div role="status">
        {asked === "typed" && (
          <Notice kind="note" inline>
            Type this in the chat: {request}
          </Notice>
        )}
      </div>
    </Panel>
  );
}
