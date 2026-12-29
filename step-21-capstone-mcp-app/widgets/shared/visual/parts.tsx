import { Formula } from "../components/Formula";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

// The small pieces of a visual that the student taps, slides or types in.

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// Plays a slider from one end to the other: `onAt` gets 0 to 1. A student who
// asked their device for less movement goes to the end at once.
export function useRun(ms: number, onAt: (at: number) => void) {
  const frame = useRef(0);
  const tell = useRef(onAt);
  tell.current = onAt;
  const stop = () => cancelAnimationFrame(frame.current);
  useEffect(() => stop, []);
  const play = () => {
    stop();
    if (still()) return tell.current(1);
    const began = performance.now();
    const next = (now: number) => {
      const done = Math.min(1, Math.max(0, (now - began) / ms));
      tell.current(done);
      if (done < 1) frame.current = requestAnimationFrame(next);
    };
    frame.current = requestAnimationFrame(next);
  };
  return { play, stop };
}

// One question with a right answer. The first tap counts, then the reason shows.
export function Pick({ ask, options, answer, why, onPick }: { ask: string; options: string[]; answer: number; why: string; onPick?: () => void }) {
  const [picked, setPicked] = useState<number | null>(null);
  const id = useId();
  const mark = (i: number) => (picked === null ? "" : i === answer ? " sr-pick--right" : i === picked ? " sr-pick--wrong" : "");
  return (
    <div className="sr-ask">
      <p className="sr-ask-text" id={id}>
        <Formula text={ask} max={400} />
      </p>
      <div className="sr-picks" role="group" aria-labelledby={id}>
        {options.map((o, i) => (
          // aria-disabled, not disabled, so the keyboard doesn't lose its place.
          <button
            type="button"
            key={o}
            className={`sr-pick${mark(i)}`}
            aria-disabled={picked !== null}
            onClick={() => {
              if (picked !== null) return;
              setPicked(i);
              onPick?.();
            }}
          >
            <Formula text={o} max={120} />
          </button>
        ))}
      </div>
      <p className="sr-verdict" role="status">
        {picked !== null && (
          <>
            <Verdict right={picked === answer} /> <Formula text={why} max={400} />
          </>
        )}
      </p>
    </div>
  );
}

export const Verdict = ({ right }: { right: boolean }) => <strong className={right ? "sr-got" : "sr-lost"}>{right ? "✓ Right." : "✗ Not quite."}</strong>;

// A slider with its name and its value, big enough for a thumb.
export function Slider({ label, value, min, max, step = 1, text, onChange }: { label: string; value: number; min: number; max: number; step?: number; text: string; onChange: (value: number) => void }) {
  return (
    <label className="sr-slider">
      <span>
        <Formula text={label} max={120} />
      </span>
      <output>
        <Formula text={text} max={120} />
      </output>
      <input type="range" min={min} max={max} step={step} value={value} aria-valuetext={text} onChange={(e) => onChange(Number(e.currentTarget.value))} />
    </label>
  );
}

// A row of choices where one is always on.
export function Tabs<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; name: string }[]; onChange: (value: T) => void }) {
  return (
    <div className="sr-tabs" role="group" aria-label={label}>
      {options.map((o) => (
        <button type="button" className="sr-button" key={o.value} aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          <Formula text={o.name} max={120} />
        </button>
      ))}
    </div>
  );
}

// A number the student types. Enter checks it, like the button beside it.
export function NumberBox({ label, value, onChange, onEnter }: { label: ReactNode; value: string; onChange: (value: string) => void; onEnter: () => void }) {
  return (
    <label className="sr-number">
      <span>{label}</span>
      <input type="text" inputMode="decimal" autoComplete="off" maxLength={12} value={value} onChange={(e) => onChange(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && onEnter()} />
    </label>
  );
}

export const Working = ({ lines }: { lines: string[] }) => (
  <ol className="sr-working">
    {lines.map((l) => (
      <li key={l}>
        <Formula text={l} max={200} />
      </li>
    ))}
  </ol>
);
