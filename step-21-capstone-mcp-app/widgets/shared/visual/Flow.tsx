import { useState } from "react";
import { Formula } from "../components/Formula";
import { plain } from "../untrusted";
import type { Visual } from "./types";

type Props = { steps: NonNullable<Visual["steps"]>; loop: Visual["loop"] };

// A process the student puts in order, which ends as a flowchart to revise from.
export function Flow(props: Props) {
  const [round, setRound] = useState(0);
  return <Build key={round} {...props} onAgain={() => setRound(round + 1)} />;
}

// Every step in a mixed order that is never the right one.
function mixed(count: number): number[] {
  const order = Array.from({ length: count }, (_, i) => i);
  do {
    for (let i = count - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
  } while (count > 1 && order.every((n, i) => n === i));
  return order;
}

function Build({ steps, loop, onAgain }: Props & { onAgain: () => void }) {
  const [order] = useState(() => mixed(steps.length));
  const [placed, setPlaced] = useState(0);
  const [wrong, setWrong] = useState<number | null>(null);
  const [misses, setMisses] = useState(0);
  const [shown, setShown] = useState(false);
  const name = (i: number) => plain(steps[i]!.name);
  const done = shown || placed === steps.length;

  const place = (i: number) => {
    if (i === placed) {
      setPlaced(placed + 1);
      setWrong(null);
    } else {
      setWrong(i);
      setMisses(misses + 1);
    }
  };

  return (
    <div className="sr-stage">
      {!done && (
        <>
          <p className="sr-ask-text">{placed === 0 ? "Which one comes first?" : `What comes after ${name(placed - 1)}?`}</p>
          <div className="sr-tabs" role="group" aria-label="Steps to place">
            {order
              .filter((i) => i >= placed)
              .map((i) => (
                <button type="button" className="sr-button" key={i} onClick={() => place(i)}>
                  <Formula text={name(i)} max={120} />
                </button>
              ))}
          </div>
          <p className="sr-verdict" role="status">
            {wrong !== null && (
              <>
                <strong className="sr-lost">✗ Not yet.</strong> {name(wrong)} comes later.
              </>
            )}
          </p>
        </>
      )}
      {(placed > 0 || done) && (
        <ol className="sr-flow">
          {steps.slice(0, done ? undefined : placed).map((s, i) => (
            <li key={s.name} className="sr-flow-step" style={{ gridRow: i + 1 }}>
              <strong><Formula text={s.name} max={120} /></strong>
              <span><Formula text={s.detail} max={300} /></span>
            </li>
          ))}
          {done && loop && (
            <li className="sr-flow-loop" style={{ gridRow: `${loop.to + 1} / ${loop.from + 2}` }}>
              <span><Formula text={loop.what} max={120} /></span>
            </li>
          )}
        </ol>
      )}
      <div className="sr-actions">
        {done ? (
          <button type="button" className="sr-button" onClick={onAgain}>
            Build it again
          </button>
        ) : (
          <button type="button" className="sr-link" onClick={() => setShown(true)}>
            Show me the finished one
          </button>
        )}
      </div>
      {done && !shown && <p className="sr-says">{misses === 0 ? "Every step placed right the first time." : `Finished, with ${misses} wrong ${misses === 1 ? "tap" : "taps"} on the way.`}</p>}
    </div>
  );
}
