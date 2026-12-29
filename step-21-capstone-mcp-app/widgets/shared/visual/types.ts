// What draw_visual takes: a picture described in words and formulas, written by
// the assistant for this student. Nothing here is a ready-made diagram. The page
// draws whatever the description says, and check.ts reads it first.

// A number, or a formula in the names of the controls and values: "m * v".
export type Num = number | string;

export type Control = {
  name: string;
  label: string;
  // A slider has min and max. A choice has a list, and its value is the place in it, from 0.
  min?: number;
  max?: number;
  step?: number;
  start?: number;
  unit?: string;
  choices?: string[];
  // A slider the student can also play, such as time.
  play?: boolean;
};

export const KINDS = ["curve", "path", "line", "polygon", "circle", "box", "sector", "text", "point", "icon"] as const;
export const COLOURS = ["blue", "orange", "green", "red", "yellow", "purple", "pink", "grey", "ink"] as const;

export type Shape = {
  kind: (typeof KINDS)[number];
  // curve: y against x.
  fx?: string;
  // path: x and y against t.
  xt?: string;
  yt?: string;
  from?: Num;
  to?: Num;
  // line and polygon.
  points?: Num[][];
  arrow?: boolean;
  // line, curve, path and arc: dots that travel along it, the way it was drawn.
  flow?: boolean;
  // circle, box (its lower left corner), sector, text, point and icon (its centre).
  x?: Num;
  y?: Num;
  r?: Num;
  w?: Num;
  h?: Num;
  // icon: its name in Slate's set. w is its width, and its height follows.
  icon?: string;
  // point: the slider that moves when it is dragged that way.
  drag_x?: string;
  drag_y?: string;
  // text: the words. Any other shape: its name, written beside it.
  text?: string;
  // What the student reads when they tap it.
  about?: string;
  color?: (typeof COLOURS)[number];
  fill?: boolean;
  dashed?: boolean;
  // Drawn only while this is not 0.
  show?: string;
  // Drawn this many times, with `i` counting from 0.
  repeat?: Num;
};

// An icon as the page needs it. The server sends it beside the result, not in the
// answer the assistant reads. credit is set when its licence asks for one.
export type Icon = { ratio: number; src: string; credit?: string };
// All the picture has to know to place one: its width over its height.
export type Ratios = Record<string, number>;

export type Scene = {
  x: number[];
  y: number[];
  axes?: "none" | "lines" | "numbers";
  x_label?: string;
  y_label?: string;
  // One unit is the same length both ways, so circles and angles are true.
  same_scale?: boolean;
  shapes: Shape[];
};

export type Visual = {
  // false: the facts are the assistant's own, so the card says so.
  from_book?: boolean;
  title: string;
  try_this: string;
  predict?: { ask: string; options: string[]; answer: number; why: string };
  controls?: Control[];
  values?: { name: string; formula: string }[];
  scene?: Scene;
  readouts?: { label: string; formula: string; unit?: string; decimals?: number }[];
  steps?: { name: string; detail: string }[];
  loop?: { from: number; to: number; what: string };
  sum?: { ask: string; answer: string; unit?: string; working: string[] };
};
