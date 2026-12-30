import { useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Formula } from "../components/Formula";
import { SvgFormula } from "./SvgFormula";
import { plain } from "../untrusted";
import { show, typed, type Env } from "./formula";
import { NumberBox, Slider, Tabs, useRun, Verdict, Working } from "./parts";
import { model, repeats, start, type Item, type Model } from "./scene";
import type { Control, Icon, Visual } from "./types";

// The picture and what moves it. Every frame is worked out again from the
// description, so a slider, a dragged point and the play button are one thing:
// each only changes a number.
export function Picture({ visual: v, icons }: { visual: Visual; icons: Record<string, Icon> }) {
  const m = useMemo(() => model(v, Object.fromEntries(Object.entries(icons).map(([name, icon]) => [name, icon.ratio]))), [v, icons]);
  // The part the student tapped last, by its place in the list.
  const [tapped, setTapped] = useState<number | null>(null);
  const [moving, setMoving] = useState(true);
  const shapes = v.scene?.shapes ?? [];
  const part = tapped === null ? undefined : shapes[tapped];
  const controls = v.controls ?? [];
  const [set, setSet] = useState<Env>(() => Object.fromEntries(controls.map((c) => [c.name, start(c)])));
  const change = (name: string, value: number) => setSet((now) => ({ ...now, [name]: value }));
  const env = m.env(set);
  const readouts = (v.readouts ?? []).flatMap((r, i) => (repeats(v, r.formula) ? [] : [{ label: plain(r.label), text: `${show(m.readouts[i]!(env), r.decimals)}${r.unit ? ` ${plain(r.unit)}` : ""}` }]));

  return (
    <div className="sr-stage">
      {v.scene && <Drawing v={v} m={m} env={env} label={`${plain(v.title)}. ${readouts.map((r) => `${r.label}: ${r.text}`).join(". ")}`} onDrag={change} icons={icons} tapped={tapped} onTap={setTapped} moving={moving} />}
      {shapes.some((s) => s.about) && (
        <p className="sr-about" role="status">
          {part?.about ? <Formula text={part.about} max={240} /> : "Tap a part of the picture to see what it does."}
        </p>
      )}
      {shapes.some((s) => s.flow) && (
        <button type="button" className="sr-link sr-motion" onClick={() => setMoving(!moving)}>
          {moving ? "Pause the movement" : "Start the movement"}
        </button>
      )}
      {controls.map((c) => (
        <Mover key={c.name} control={c} value={set[c.name]!} onChange={(value) => change(c.name, value)} />
      ))}
      {readouts.length > 0 && (
        <dl className="sr-readout">
          {readouts.map((r) => (
            <div key={r.label}>
              <dt>
                <Formula text={r.label} max={120} />
              </dt>
              <dd>
                <Formula text={r.text} max={120} />
              </dd>
            </div>
          ))}
        </dl>
      )}
      {m.sum && <Sum key={`${m.sum.ask(env)} ${m.sum.answer(env)}`} m={m} env={env} unit={plain(v.sum!.unit ?? "")} />}
    </div>
  );
}

const PLAY_MS = 6000;

function Mover({ control: c, value, onChange }: { control: Control; value: number; onChange: (value: number) => void }) {
  if (c.choices) return <Tabs label={plain(c.label)} value={value} options={c.choices.map((name, i) => ({ value: i, name: plain(name) }))} onChange={onChange} />;
  return <Slide control={c} value={value} onChange={onChange} />;
}

const stepOf = (c: Control) => c.step ?? (c.max! - c.min!) / 100;

function Slide({ control: c, value, onChange }: { control: Control; value: number; onChange: (value: number) => void }) {
  const [min, max] = [c.min!, c.max!];
  const { play, stop } = useRun(PLAY_MS, (at) => onChange(min + (max - min) * at));
  const slider = <Slider label={plain(c.label)} value={value} min={min} max={max} step={stepOf(c)} text={`${show(value)}${c.unit ? ` ${plain(c.unit)}` : ""}`} onChange={(n) => (stop(), onChange(n))} />;
  if (!c.play) return slider;
  return (
    <div className="sr-play">
      <button type="button" className="sr-button" aria-label={`Play ${plain(c.label)}`} onClick={play}>
        ▶ Play
      </button>
      {slider}
    </div>
  );
}

function Drawing({ v, m, env, label, onDrag, icons, tapped, onTap, moving }: { v: Visual; m: Model; env: Env; label: string; onDrag: (name: string, value: number) => void; icons: Record<string, Icon>; tapped: number | null; onTap: (shape: number) => void; moving: boolean }) {
  const svg = useRef<SVGSVGElement>(null);
  const held = useRef<number | null>(null);
  const clip = useId();
  const { frame: f } = m;
  const scene = v.scene!;
  const axes = scene.axes ?? "none";

  const drag = (e: PointerEvent) => {
    const box = svg.current?.getBoundingClientRect();
    if (held.current === null || !box) return;
    const s = scene.shapes[held.current]!;
    const move = (name: string | undefined, to: number) => {
      const c = v.controls?.find((one) => one.name === name);
      if (!c) return;
      const step = stepOf(c);
      const near = c.min! + Math.round((to - c.min!) / step) * step;
      onDrag(c.name, Number(Math.min(c.max!, Math.max(c.min!, near)).toPrecision(10)));
    };
    move(s.drag_x, m.ux(((e.clientX - box.left) / box.width) * f.width));
    move(s.drag_y, m.uy(((e.clientY - box.top) / box.height) * f.height));
  };

  // A part with something to say is a button, by finger, mouse or keyboard.
  const part = (i: Item, key: number, drawn: ReactNode) => {
    const s = scene.shapes[i.shape]!;
    if (!s.about || (i.type === "text" && s.kind !== "text")) return drawn;
    const press = (e: KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      onTap(i.shape);
    };
    return (
      <g key={key} className={`sr-part${tapped === i.shape ? " sr-part--on" : ""}`} role="button" tabIndex={0} aria-pressed={tapped === i.shape} aria-label={plain(s.text?.replace(/\{[^}]*\}/g, "") || s.icon || s.about, 80)} onClick={() => onTap(i.shape)} onKeyDown={press}>
        {i.type === "path" && <path className="sr-reach" d={i.d} />}
        {drawn}
      </g>
    );
  };

  const draw = (i: Item, key: number) => part(i, key, drawOne(i, key));
  const drawOne = (i: Item, key: number) => {
    const look = `sr-ink-${i.colour}${i.dashed ? " sr-dash" : ""}${i.filled ? " sr-fill" : ""}`;
    if (i.type === "path")
      return (
        <g key={key}>
          <path className={`sr-line ${look}`} d={i.d} markerEnd={i.arrow ? `url(#${clip}-${i.colour})` : undefined} />
          {i.flow && <path className={`sr-flowing ${look}${moving ? "" : " sr-still"}`} d={i.d} />}
        </g>
      );
    if (i.type === "icon") {
      const { left, right, top, bottom } = i.box;
      const size = { x: left, y: top, width: right - left, height: bottom - top };
      const src = icons[i.icon]?.src;
      // Shown as an image, so nothing inside an icon can run. The plate keeps dark
      // lines readable on a dark page. An app that sent no icons gets a named box.
      return (
        <g key={key}>
          <rect className={src ? "sr-plate" : "sr-line sr-dash sr-ink-grey"} {...size} rx="6" />
          {src ? <image href={src} {...size} /> : !scene.shapes[i.shape]!.text && (
            <text x={(left + right) / 2} y={(top + bottom) / 2 + 4} textAnchor="middle">
              {plain(i.icon, 40).replaceAll("-", " ")}
            </text>
          )}
        </g>
      );
    }
    if (i.type === "text")
      return (
        <text key={key} className="sr-word" x={i.x} y={i.y + 4} textAnchor="middle">
          <SvgFormula text={i.text} max={80} />
        </text>
      );
    if (!i.drag) return <circle key={key} className={`sr-dot ${look}`} cx={i.x} cy={i.y} r="4.5" />;
    return (
      <g
        key={key}
        className={`sr-handle ${look}`}
        onPointerDown={(e) => {
          held.current = i.shape;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={drag}
        onPointerUp={() => (held.current = null)}
        onPointerCancel={() => (held.current = null)}
      >
        <circle className="sr-handle-area" cx={i.x} cy={i.y} r="22" />
        <circle className="sr-handle-dot" cx={i.x} cy={i.y} r="8" />
      </g>
    );
  };

  const items = m.draw(env);
  const arrows = [...new Set(items.flatMap((i) => (i.type === "path" && i.arrow ? [i.colour] : [])))];
  return (
    <svg ref={svg} className="sr-plot" viewBox={`0 0 ${f.width} ${f.height}`} role={scene.shapes.some((s) => s.about) ? "group" : "img"} aria-label={label}>
      <defs>
        <clipPath id={`${clip}-clip`}>
          <rect x={f.left - 1} y={f.top - 8} width={f.right - f.left + 9} height={f.bottom - f.top + 9} />
        </clipPath>
        {arrows.map((colour) => (
          <marker key={colour} id={`${clip}-${colour}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto">
            <path className={`sr-tip sr-ink-${colour}`} d="M0 0L10 5L0 10Z" />
          </marker>
        ))}
      </defs>
      {axes === "numbers" && <Ticks m={m} scene={scene} />}
      {axes !== "none" && (
        <>
          <path className="sr-axis" d={`M${f.left} ${f.top}V${f.bottom}H${f.right}`} />
          <text x={(f.left + f.right) / 2} y={f.height - 5} textAnchor="middle">
            <SvgFormula text={scene.x_label ?? ""} max={60} />
          </text>
          <text transform={`translate(${f.left - (axes === "numbers" ? 34 : 12)} ${(f.top + f.bottom) / 2}) rotate(-90)`} textAnchor="middle">
            <SvgFormula text={scene.y_label ?? ""} max={40} />
          </text>
        </>
      )}
      <g clipPath={`url(#${clip}-clip)`}>{items.map((i, n) => (i.type === "path" || i.type === "icon") && draw(i, n))}</g>
      {items.map((i, n) => i.type !== "path" && i.type !== "icon" && draw(i, n))}
    </svg>
  );
}

// About four round numbers along each side.
function rounds([from, to]: number[]): number[] {
  const rough = (to! - from!) / 4;
  const ten = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * ten).find((n) => n >= rough)!;
  const first = Math.ceil(from! / step - 1e-9);
  return Array.from({ length: Math.floor(to! / step + 1e-9) - first + 1 }, (_, i) => Number(((first + i) * step).toPrecision(10)));
}

function Ticks({ m, scene }: { m: Model; scene: NonNullable<Visual["scene"]> }) {
  const { frame: f, px, py } = m;
  return (
    <>
      {rounds(scene.x).map((n) => (
        <g key={`x${n}`}>
          <line className="sr-grid" x1={px(n)} x2={px(n)} y1={f.top} y2={f.bottom} />
          <text className="sr-small" x={px(n)} y={f.bottom + 14} textAnchor="middle">
            {show(n)}
          </text>
        </g>
      ))}
      {rounds(scene.y).map((n) => (
        <g key={`y${n}`}>
          <line className="sr-grid" x1={f.left} x2={f.right} y1={py(n)} y2={py(n)} />
          <text className="sr-small" x={f.left - 5} y={py(n) + 4} textAnchor="end">
            {show(n)}
          </text>
        </g>
      ))}
    </>
  );
}

// A numerical with the numbers the student has set. Moving a slider makes a new one.
function Sum({ m, env, unit }: { m: Model; env: Env; unit: string }) {
  const [text, setText] = useState("");
  const [state, setState] = useState<"new" | "wrong" | "right" | "shown">("new");
  const answer = m.sum!.answer(env);
  const check = () => {
    const value = typed(text);
    // Within 2%, so a rounded answer counts.
    setState(value !== null && Math.abs(value - answer) <= Math.max(Math.abs(answer) * 0.02, 1e-12) ? "right" : "wrong");
  };
  const done = state === "right" || state === "shown";
  return (
    <div className="sr-sum">
      <p className="sr-ask-text"><Formula text={m.sum!.ask(env)} max={400} /></p>
      <div className="sr-numbers">
        <NumberBox label="Answer" value={text} onChange={(t) => (setText(t), setState("new"))} onEnter={check} />
        {unit && (
          <span>
            <Formula text={unit} max={40} />
          </span>
        )}
        <button type="button" className="sr-button" onClick={check}>
          Check
        </button>
        {!done && (
          <button type="button" className="sr-link" onClick={() => setState("shown")}>
            Show the working
          </button>
        )}
      </div>
      <p className="sr-verdict" role="status">
        {(state === "right" || state === "wrong") && <Verdict right={state === "right"} />}
      </p>
      {done && <Working lines={m.sum!.working.map((line) => plain(line(env), 200))} />}
    </div>
  );
}
