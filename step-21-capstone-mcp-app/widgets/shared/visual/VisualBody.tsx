import { useState } from "react";
import { Formula } from "../components/Formula";
import { plain } from "../untrusted";
import { Flow } from "./Flow";
import { Pick } from "./parts";
import { Picture } from "./Picture";
import type { Icon, Visual } from "./types";

// One object, so a card with no icons doesn't build its picture again each time.
const NONE: Record<string, Icon> = {};

// A checked drawing without its title: the whole of the visual card, and one part
// of the SLO card.
export function VisualBody({ visual: v, icons = NONE }: { visual: Visual; icons?: Record<string, Icon> }) {
  const credits = [...new Set(Object.values(icons).flatMap((i) => (i.credit ? [plain(i.credit, 200)] : [])))];
  const [open, setOpen] = useState(!v.predict);
  return (
    <>
      {v.from_book === false && <p className="sr-not-book">Not from your book</p>}
      {v.predict && <Pick ask={plain(v.predict.ask, 300)} options={v.predict.options.map((o) => plain(o))} answer={v.predict.answer} why={plain(v.predict.why, 400)} onPick={() => setOpen(true)} />}
      {open ? (
        <>
          <p className="sr-todo">
            <Formula text={v.try_this} max={300} />
          </p>
          {v.steps ? <Flow steps={v.steps} loop={v.loop} /> : <Picture visual={v} icons={icons} />}
        </>
      ) : (
        <button type="button" className="sr-link" onClick={() => setOpen(true)}>
          Skip the guess and show me
        </button>
      )}
      <p className="sr-help sr-made">Drawn by AI for this chat, so it can be wrong. Check it against your book.</p>
      {credits.length > 0 && <p className="sr-help">Icons: {credits.join("; ")}. Sizes changed.</p>}
    </>
  );
}
