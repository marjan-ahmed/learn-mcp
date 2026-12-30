import { compile, template, type Env, type Formula } from "./formula";
import type { Control, Num, Ratios, Shape, Visual } from "./types";

// Turns a visual's description into things to draw, in pixels. The page draws
// them and check.ts looks at the same ones, so what was checked is what is seen.
// Pure: no page and no React.

export type Item = {
  shape: number;
  colour: string;
  dashed: boolean;
  filled: boolean;
} & (
  | { type: "path"; d: string; arrow: boolean; flow: boolean; seen: boolean }
  | { type: "dot"; x: number; y: number; drag: boolean }
  | { type: "icon"; icon: string; box: Box }
  // room: the width of the box it is written in.
  | { type: "text"; x: number; y: number; text: string; box: Box; room?: number }
);
export type Box = { left: number; right: number; top: number; bottom: number };
export type Frame = { width: number; height: number; left: number; right: number; top: number; bottom: number };

export const WIDTH = 360;
const SAMPLES = 160;
export const MOST_REPEATS = 150;

export const start = (c: Control) => c.start ?? (c.choices ? 0 : c.min ?? 0);

const wrap = (what: string, make: () => Formula): Formula => {
  try {
    return make();
  } catch (err) {
    throw new Error(`${what}: ${(err as Error).message}.`);
  }
};

export type Model = {
  // The controls' numbers and everything worked out from them.
  env: (set: Env) => Env;
  draw: (env: Env) => Item[];
  readouts: ((env: Env) => number)[];
  // Its words can hold the controls' numbers, so one sum becomes many.
  sum: { ask: (env: Env) => string; answer: Formula; working: ((env: Env) => string)[] } | null;
  frame: Frame;
  px: (x: number) => number;
  py: (y: number) => number;
  // Back from pixels, for dragging.
  ux: (px: number) => number;
  uy: (py: number) => number;
};

// A number that only repeats its slider says nothing new. The card leaves it out,
// because sending the drawing back for it showed the student a red error.
export const repeats = (v: Visual, formula: string): boolean => (v.controls ?? []).some((c) => c.name === formula.trim());

// Throws an Error that says which part can't be read.
export function model(v: Visual, ratios: Ratios = {}): Model {
  const known = (v.controls ?? []).map((c) => c.name);
  const values = (v.values ?? []).map((value) => {
    const formula = wrap(`values ${value.name}`, () => compile(value.formula, known));
    known.push(value.name);
    return { name: value.name, formula };
  });
  const readouts = (v.readouts ?? []).map((r) => wrap(`readouts "${r.label}"`, () => compile(r.formula, known)));
  const words = (what: string, text: string) => {
    try {
      return template(text, known);
    } catch (err) {
      throw new Error(`${what}: ${(err as Error).message}.`);
    }
  };
  const sum = v.sum
    ? {
        ask: words("sum ask", v.sum.ask),
        answer: wrap("sum answer", () => compile(v.sum!.answer, known)),
        working: v.sum.working.map((line, i) => words(`sum working[${i}]`, line)),
      }
    : null;

  const scene = v.scene;
  const [x0, x1, y0, y1] = [scene?.x[0] ?? 0, scene?.x[1] ?? 1, scene?.y[0] ?? 0, scene?.y[1] ?? 1];
  const axes = scene?.axes ?? "none";
  const f: Frame = { width: WIDTH, height: 250, left: axes === "none" ? 8 : axes === "numbers" ? 44 : 26, right: WIDTH - 10, top: 12, bottom: 0 };
  const below = axes === "none" ? 8 : axes === "numbers" ? 38 : 24;
  if (scene?.same_scale) {
    // As tall as the units ask for, within reason; then narrower if it must be.
    const tall = Math.min(340, Math.max(90, ((f.right - f.left) * (y1 - y0)) / (x1 - x0)));
    const wide = Math.min(f.right - f.left, (tall * (x1 - x0)) / (y1 - y0));
    const spare = (f.right - f.left - wide) / 2;
    f.left += spare;
    f.right -= spare;
    f.height = f.top + (wide * (y1 - y0)) / (x1 - x0) + below;
  }
  f.bottom = f.height - below;
  const px = (x: number) => f.left + ((x - x0) / (x1 - x0)) * (f.right - f.left);
  const py = (y: number) => f.bottom - ((y - y0) / (y1 - y0)) * (f.bottom - f.top);

  const shapes = (scene?.shapes ?? []).map((s, i) => shapeMaker(s, i, known, { x0, x1 }, f, px, py, ratios));
  return {
    env: (set) => {
      const env = { ...set };
      for (const value of values) env[value.name] = value.formula(env);
      return env;
    },
    draw: (env) => {
      const items = shapes.flatMap((make) => make(env));
      // Icons at the back, then lines, dots and words, so nothing covers a name.
      return [...items.filter((i) => i.type === "icon"), ...items.filter((i) => i.type === "path"), ...items.filter((i) => i.type === "dot"), ...items.filter((i) => i.type === "text")];
    },
    readouts,
    sum,
    frame: f,
    px,
    py,
    ux: (p) => x0 + ((p - f.left) / (f.right - f.left)) * (x1 - x0),
    uy: (p) => y0 + ((f.bottom - p) / (f.bottom - f.top)) * (y1 - y0),
  };
}

// The fields each kind can't do without.
const NEEDS: Record<Shape["kind"], (keyof Shape)[]> = {
  curve: ["fx"],
  path: ["xt", "yt", "from", "to"],
  line: ["points"],
  polygon: ["points"],
  circle: ["x", "y", "r"],
  box: ["x", "y", "w", "h"],
  sector: ["x", "y", "r", "from", "to"],
  text: ["x", "y", "text"],
  point: [],
  icon: ["icon", "x", "y", "w"],
};

function shapeMaker(s: Shape, index: number, outer: string[], range: { x0: number; x1: number }, f: Frame, px: (x: number) => number, py: (y: number) => number, ratios: Ratios): (env: Env) => Item[] {
  const where = `shapes[${index}] (${s.kind})`;
  for (const field of NEEDS[s.kind]) if (s[field] === undefined) throw new Error(`${where}: it needs ${NEEDS[s.kind].join(", ")}.`);
  if (s.kind === "point" && ((s.x === undefined) === (s.drag_x === undefined) || (s.y === undefined) === (s.drag_y === undefined)))
    throw new Error(`${where}: give x or drag_x, not both, and y or drag_y, not both.`);

  const known = s.repeat === undefined ? outer : [...outer, "i"];
  const num = (field: string, value: Num, extra: string[] = []): Formula => (typeof value === "number" ? () => value : wrap(`${where} ${field}`, () => compile(value, [...known, ...extra])));
  const maybe = (field: "x" | "y" | "r" | "w" | "h" | "from" | "to") => (s[field] === undefined ? null : num(field, s[field]!));

  const [x, y, r, w, h, from, to] = (["x", "y", "r", "w", "h", "from", "to"] as const).map(maybe);
  const show = s.show === undefined ? null : num("show", s.show);
  const times = s.repeat === undefined ? null : num("repeat", s.repeat);
  let words: ((env: Env) => string) | null = null;
  if (s.text !== undefined) {
    try {
      words = template(s.text, known);
    } catch (err) {
      throw new Error(`${where} text: ${(err as Error).message}.`);
    }
  }
  const points = (s.points ?? []).map((p, i) => {
    if (p.length !== 2) throw new Error(`${where} points[${i}]: each point is [x, y].`);
    return [num(`points[${i}]`, p[0]!), num(`points[${i}]`, p[1]!)] as const;
  });
  const fx = s.fx === undefined ? null : num("fx", s.fx, ["x"]);
  const [xt, yt] = [s.xt === undefined ? null : num("xt", s.xt, ["t"]), s.yt === undefined ? null : num("yt", s.yt, ["t"])];
  const look = { shape: index, colour: s.color ?? (s.kind === "text" ? "ink" : "blue"), dashed: s.dashed ?? false, filled: s.fill ?? false };

  const one = (env: Env): Item[] => {
    if (show && !show(env)) return [];
    // Where the name goes, in pixels, and the corners in pixels.
    let name: [number, number] | null = null;
    let room: number | undefined;
    const items: Item[] = [];
    const path = (dots: [number, number][], close: boolean, arrow = false) => {
      const seen = dots.some(([a, b]) => a >= f.left - 1 && a <= f.right + 1 && b >= f.top - 1 && b <= f.bottom + 1);
      items.push({ ...look, type: "path", d: trace(dots, f, close), arrow, flow: s.flow ?? false, seen });
    };
    const sampled = (at: (n: number) => [number, number], a: number, b: number) => Array.from({ length: SAMPLES + 1 }, (_, i) => at(a + ((b - a) * i) / SAMPLES));

    switch (s.kind) {
      case "curve": {
        const [a, b] = [from ? from(env) : range.x0, to ? to(env) : range.x1];
        const dots = sampled((n) => [px(n), py(fx!({ ...env, x: n }))], a, b);
        path(dots, false, s.arrow);
        name = last(dots, f);
        break;
      }
      case "path": {
        const dots = sampled((n) => [px(xt!({ ...env, t: n })), py(yt!({ ...env, t: n }))], from!(env), to!(env));
        path(dots, s.fill ?? false, s.arrow);
        name = last(dots, f);
        break;
      }
      case "line":
      case "polygon": {
        const dots = points.map(([a, b]) => [px(a(env)), py(b(env))] as [number, number]);
        path(dots, s.kind === "polygon", s.arrow);
        // A line is named at its middle, a polygon at its centre.
        const pair = s.kind === "line" ? dots.slice(Math.ceil(dots.length / 2) - 1, Math.ceil(dots.length / 2) + 1) : dots;
        name = [mean(pair.map((p) => p[0])), mean(pair.map((p) => p[1])) - (s.kind === "line" ? 9 : 0)];
        break;
      }
      case "circle": {
        const [cx, cy, size] = [x!(env), y!(env), Math.abs(r!(env))];
        const across = px(size) - px(0);
        path(Array.from({ length: 49 }, (_, i) => [px(cx) + across * Math.cos((i * Math.PI) / 24), py(cy) + across * Math.sin((i * Math.PI) / 24)] as [number, number]), true);
        name = [px(cx), py(cy)];
        break;
      }
      case "sector": {
        const [cx, cy, across, a, b] = [px(x!(env)), py(y!(env)), px(Math.abs(r!(env))) - px(0), from!(env), to!(env)];
        const arc = Array.from({ length: 49 }, (_, i) => ((a + ((b - a) * i) / 48) * Math.PI) / 180).map((n) => [cx + across * Math.cos(n), cy - across * Math.sin(n)] as [number, number]);
        // Filled it is a slice; empty it is only the arc, which marks an angle.
        path(s.fill ? [[cx, cy], ...arc] : arc, s.fill ?? false, s.arrow);
        const half = (((a + b) / 2) * Math.PI) / 180;
        const out = s.fill ? across * 0.62 : across + 13;
        if (Math.abs(b - a) > 0.5) name = [cx + out * Math.cos(half), cy - out * Math.sin(half)];
        break;
      }
      case "box": {
        const [a, b, c, d] = [x!(env), y!(env), w!(env), h!(env)];
        path([[px(a), py(b)], [px(a + c), py(b)], [px(a + c), py(b + d)], [px(a), py(b + d)]], true);
        name = [px(a + c / 2), py(b + d / 2)];
        room = Math.abs(px(c) - px(0));
        break;
      }
      case "icon": {
        const [cx, cy, across] = [px(x!(env)), py(y!(env)), Math.abs(px(w!(env)) - px(0))];
        const tall = across / (ratios[s.icon!] ?? 1);
        items.push({ ...look, type: "icon", icon: s.icon!, box: { left: cx - across / 2, right: cx + across / 2, top: cy - tall / 2, bottom: cy + tall / 2 } });
        // Its name goes under it.
        name = [cx, cy + tall / 2 + 10];
        break;
      }
      case "text":
        name = [px(x!(env)), py(y!(env))];
        break;
      case "point": {
        const at: [number, number] = [px(x ? x(env) : env[s.drag_x!]!), py(y ? y(env) : env[s.drag_y!]!)];
        items.push({ ...look, type: "dot", x: at[0], y: at[1], drag: Boolean(s.drag_x || s.drag_y) });
        name = [at[0], at[1] - 16];
        break;
      }
    }
    if (words && name) items.push({ ...look, type: "text", ...placed(words(env), name, f), ...(room === undefined ? {} : { room }) });
    return items;
  };

  return (env) => {
    if (!times) return one(env);
    const count = Math.min(MOST_REPEATS, Math.max(0, Math.round(times(env)) || 0));
    return Array.from({ length: count }, (_, i) => one({ ...env, i })).flat();
  };
}

const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / (list.length || 1);

// The end of a line that is still inside the picture, a little above it.
function last(dots: [number, number][], f: Frame): [number, number] | null {
  const inside = dots.filter(([a, b]) => a >= f.left && a <= f.right && b >= f.top && b <= f.bottom).at(-1);
  return inside ? [inside[0], inside[1] - 10] : null;
}

// Joins the dots, and lifts the pen where a number is missing or far outside, so
// 1/x doesn't draw a wall at 0.
function trace(dots: [number, number][], f: Frame, close: boolean): string {
  let d = "";
  let down = false;
  for (const [a, b] of dots) {
    if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(b) > 40 * f.height || Math.abs(a) > 40 * f.width) {
      down = false;
      continue;
    }
    d += `${down ? "L" : "M"}${a.toFixed(1)} ${b.toFixed(1)}`;
    down = true;
  }
  return d && close ? `${d}Z` : d;
}

// Words centred on a spot, then moved in far enough to be whole.
function placed(text: string, [x, y]: [number, number], f: Frame): { x: number; y: number; text: string; box: Box } {
  const half = text.length * 3.2 + 2;
  const at = Math.min(f.width - half - 2, Math.max(half + 2, x));
  const up = Math.min(f.height - 6, Math.max(9, y));
  return { x: at, y: up, text, box: { left: at - half, right: at + half, top: up - 7, bottom: up + 7 } };
}
