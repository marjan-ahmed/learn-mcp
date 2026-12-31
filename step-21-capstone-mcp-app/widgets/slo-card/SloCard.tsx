import { useEffect, useRef, useState } from "react";
import { FormActions, Formula, Notice, Panel, Passage, Structure } from "../shared/components";
import { callForResult, say } from "../shared/host";
import { textOf } from "../shared/tool-result";
import { plain } from "../shared/untrusted";
import { useSlateApp } from "../shared/use-slate-app";
import { safeIcons } from "../shared/visual/safe-icons";
import type { Icon, Visual } from "../shared/visual/types";
import { VisualBody } from "../shared/visual/VisualBody";

// One syllabus point (explain_slo): what its command word asks for, what to draw
// and what the books say, page by page. The assistant's drawing appears here too, and
// it writes its explanation in the chat beside this, from the same passages.

type Data = {
  status: "full" | "partial" | "not_covered";
  slo: { code: string; text: string; command_word: string; command_word_rule: string; depth_note: string | null; examined: boolean };
  passages: { book: string; chapter: string; pdf_pages: string; text: string }[];
  structures: { name: string; smiles: string; note: string | null }[];
  known_errors: string[];
  practice_questions: string[];
  // Missing on a card made before this was counted.
  asked?: { line: string } | null;
  opened_at: string | null;
  nearest_source: { title: string; publisher: string; pdf_pages: string | null } | null;
};

// Some books already number the title as "Chapter 9: ...".
const chapterName = (name: string) => (/^chapter\b/i.test(name) ? name : `chapter ${name}`);

const isData = (d: unknown): d is Data => typeof d === "object" && d !== null && "slo" in d && Array.isArray((d as Data).passages);

type Drawing = { visual: Visual; icons: Record<string, Icon> };

// How many more times the card looks for the assistant's drawing after Slate's own try.
const LATE_LOOKS = 3;

export function SloCard() {
  const { app, connectError, input, result, cancelled } = useSlateApp("Slate SLO card");
  const [asked, setAsked] = useState<{ what: "practice" | "drawing"; how: "sent" | "typed" } | null>(null);

  // The assistant sends its drawing after this card has opened, so the card asks for
  // it. If none has come in time, Slate makes a small one from the passages. A card in
  // an old chat finds its drawing again, or shows the button: it never draws a new one.
  const [drawing, setDrawing] = useState<Drawing | "waiting" | null>(null);
  const typed = useRef<Record<string, unknown> | undefined>(undefined);
  typed.current = input?.arguments;
  useEffect(() => {
    const data = result?.structuredContent;
    if (!app || result?.isError || !isData(data) || !data.opened_at) return;
    const { subject, level } = typed.current ?? {};
    const about = { subject, slo: data.slo.code, ...(level ? { level } : {}), opened_at: data.opened_at };
    let gone = false;
    const look = async (tool: string): Promise<{ drawing: Drawing | null; phase?: string } | null> => {
      try {
        const r = await callForResult(app, tool, about);
        const d = r.structuredContent as { visual?: Visual | null; phase?: string } | undefined;
        if (r.isError || !d) return null;
        return { drawing: d.visual ? { visual: d.visual, icons: safeIcons(r._meta?.["slate/icons"]) } : null, phase: d.phase };
      } catch {
        return null;
      }
    };
    (async () => {
      setDrawing("waiting");
      let failed = 0;
      let backup = false;
      // After Slate's own try, a few more looks for a late drawing from the assistant,
      // then stop: checking until the card is three minutes old cost about 25 calls.
      let lateLooks = 0;
      while (!gone) {
        let got = await look("slo_drawing");
        if (got?.phase === "draw" && !got.drawing && !backup) {
          backup = true;
          if (data.status !== "not_covered") got = (await look("draw_slo")) ?? got;
          // Nothing to show yet, so offer the button. A late drawing can still come.
          if (!gone && !got.drawing) setDrawing(null);
        }
        if (gone) return;
        if (got?.drawing) return setDrawing(got.drawing);
        if (got?.phase === "old" || (got === null && ++failed === 3)) return setDrawing(null);
        if (backup && ++lateLooks > LATE_LOOKS) return setDrawing(null);
        await new Promise((r) => setTimeout(r, backup ? 15_000 : 4_000));
      }
    })();
    return () => {
      gone = true;
    };
  }, [app, result]);

  if (connectError) return <Notice kind="error">{connectError.message}</Notice>;
  if (cancelled) return <Notice kind="note">The SLO wasn't opened.</Notice>;
  if (!result) return <Notice kind="loading">Finding the pages for this SLO…</Notice>;
  if (result.isError) return <Notice kind="error">{textOf(result)}</Notice>;
  const data = result.structuredContent;
  if (!isData(data)) return <Notice kind="error">This SLO couldn't be read.</Notice>;

  const { slo, passages, structures, nearest_source: nearest } = data;
  const subject = plain(input?.arguments?.subject ?? "");
  const name = `${subject ? `${subject} ` : ""}SLO ${plain(slo.code)}`;
  const requests = {
    practice: `Give me a practice question on ${name}.`,
    // For when the card has no drawing of its own: one tap asks the assistant.
    // Its drawing goes on a card, so an SLO that has one is opened again.
    drawing: data.opened_at ? `Open ${name} again with Slate's explain_slo, and draw it on the card with draw_for_slo.` : `Use Slate's draw_visual to draw ${name} as something I can move.`,
  };
  const ask = async (what: keyof typeof requests) => setAsked({ what, how: (await say(app, requests[what])) ? "sent" : "typed" });

  return (
    <Panel title={`SLO ${plain(slo.code)}`} scope={slo.examined ? null : "Not in the board paper"}>
      <p className="sr-lead">{plain(slo.text, 600)}</p>
      {data.asked && (
        <p className="sr-asked">
          <strong>{plain(data.asked.line, 300)}</strong>
          <br />
          <span className="sr-quiet">Counted from the past papers Slate has. It doesn't tell you what will come next.</span>
        </p>
      )}
      <div className="sr-rule-box">
        <p>
          <strong>{plain(slo.command_word).replace(/^./, (c) => c.toUpperCase())}:</strong> {plain(slo.command_word_rule, 400)}
        </p>
        {slo.depth_note && <p>{plain(slo.depth_note, 600)}</p>}
      </div>

      {drawing === "waiting" && <Notice kind="loading">Drawing this for you…</Notice>}
      {drawing && drawing !== "waiting" && (
        <>
          <h2 className="sr-subhead">
            <Formula text={drawing.visual.title} max={80} />
          </h2>
          <VisualBody visual={drawing.visual} icons={drawing.icons} />
        </>
      )}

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

      {(data.practice_questions?.length > 0 || drawing === null) && (
        <FormActions>
          {data.practice_questions?.length > 0 && (
            <button type="button" className="sr-button sr-button--solid" disabled={asked?.what === "practice" && asked.how === "sent"} onClick={() => ask("practice")}>
              Practise this SLO
            </button>
          )}
          {drawing === null && (
            <button type="button" className="sr-button" disabled={asked?.what === "drawing" && asked.how === "sent"} onClick={() => ask("drawing")}>
              Draw it for me
            </button>
          )}
        </FormActions>
      )}
      <div role="status">
        {asked?.how === "typed" && (
          <Notice kind="note" inline>
            Type this in the chat: {requests[asked.what]}
          </Notice>
        )}
      </div>
    </Panel>
  );
}
