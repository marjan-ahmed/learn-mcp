import { RESERVED, type Env } from "./formula";
import { MOST_REPEATS, model, start, type Box, type Item, type Model } from "./scene";
import type { Ratios, Shape, Visual } from "./types";

// Reads a visual before a student sees it, and says what is wrong in words the
// assistant can act on. It tries every control at both ends, because a picture
// that works at the start can still break when a slider moves. Pure.
//
// It checks that the picture works. It can't check that the science is right.

const MOST = 6;

// `ratios` are the icons there are. `flowchart`: the SLO itself asks for one, so steps
// and names in boxes are allowed.
export function problems(v: Visual, ratios: Ratios = {}, flowchart = false): string[] {
  const found: string[] = [];
  const say = (text: string) => void (found.includes(text) || found.push(text));

  if (!v.scene && !v.steps) return ["Give a scene to draw, or steps to put in order."];
  if (v.scene && v.steps) say("Give a scene or steps, not both.");
  if (v.predict && !v.predict.options[v.predict.answer]) say(`predict answer: ${v.predict.answer} is not one of its options, counted from 0.`);
  if (v.steps && !flowchart) say("This is only a list of steps, which says no more than the words of your answer. Draw what happens in them, or don't draw and write them as text.");
  if (v.steps && new Set(v.steps.map((s) => s.name)).size < v.steps.length) say("steps: each needs its own name.");
  if (v.loop && !(v.steps && v.loop.to < v.loop.from && v.steps[v.loop.from])) say("loop: it goes from a later step back to an earlier one, counted from 0.");

  // The student reads the title, so h_plus_slider won't do.
  if (/^\S*_\S*$/.test(v.title)) say("title: write it as words for the student, such as How pH changes with H⁺.");

  const controls = v.controls ?? [];
  const names = [...controls, ...(v.values ?? [])].map((c) => c.name);
  for (const name of names) if (RESERVED.has(name)) say(`The name ${name} is taken. Choose another.`);
  if (new Set(names).size < names.length) say("Two controls or values share a name.");
  for (const c of controls) {
    if (c.choices) {
      if (!c.choices[start(c)]) say(`controls ${c.name}: start is not one of its choices, counted from 0.`);
    } else if (c.min === undefined || c.max === undefined || c.min >= c.max) say(`controls ${c.name}: give a min below its max, or choices.`);
    else if (start(c) < c.min || start(c) > c.max) say(`controls ${c.name}: start is outside min and max.`);
  }
  const sliders = new Set(controls.filter((c) => !c.choices).map((c) => c.name));
  if (v.scene) {
    const { x, y, shapes } = v.scene;
    if (!(x[0]! < x[1]!) || !(y[0]! < y[1]!)) say("scene: x and y are each [smallest, largest].");
    shapes.forEach((s, i) => {
      for (const name of [s.drag_x, s.drag_y]) if (name !== undefined && !sliders.has(name)) say(`shapes[${i}] (${s.kind}): ${name} is not a slider.`);
    });
    shapes.forEach((s, i) => {
      if (s.icon !== undefined && !Object.hasOwn(ratios, s.icon)) say(`shapes[${i}] (${s.kind}): there is no icon called ${s.icon}. Use one from the list, or draw it from boxes, circles and lines.`);
      if (s.about && s.repeat !== undefined) say(`shapes[${i}] (${s.kind}): about can't go on a repeated shape. Put it on one shape.`);
    });
    if (controls.length === 0 && !shapes.some((s) => s.about)) say("There is nothing to move or tap. Add a control and use its name in a formula, or give the parts an about.");
    if (!flowchart && onlyNames(shapes)) say("This is only names in boxes, which says no more than the words of your answer. Draw the thing itself, such as its particles, a flask, a hill of energy or an organ, from circles, curves, polygons or icons, and let a slider or choice change it. If there is nothing like that to show, don't draw: write it as text.");
    for (const text of leftBehind(v)) say(text);
  }
  for (const r of v.readouts ?? []) if (controls.some((c) => c.name === r.formula.trim())) say(`The readout "${r.label}" only repeats its slider. Show what changes because of it, or leave it out.`);
  if (found.length) return found.slice(0, MOST);

  let m: Model;
  try {
    m = model(v, ratios);
  } catch (err) {
    return [(err as Error).message];
  }

  const first: Env = Object.fromEntries(controls.map((c) => [c.name, start(c)]));
  const settings: { set: Env; when: string }[] = [{ set: first, when: "At the start" }];
  for (const c of controls) {
    const ends = c.choices ? c.choices.map((_, i) => i) : [c.min!, (c.min! + c.max!) / 2, c.max!];
    for (const value of ends) settings.push({ set: { ...first, [c.name]: value }, when: `When ${c.name} is ${value}` });
  }

  const before = JSON.stringify(m.draw(m.env(first)));
  const moves = new Set<string>();
  for (const { set, when } of settings) {
    const env = m.env(set);
    (v.values ?? []).forEach((value) => Number.isFinite(env[value.name]) || say(`${when}, ${value.name} is not a number.`));
    m.readouts.forEach((r, i) => Number.isFinite(r(env)) || say(`${when}, the readout "${v.readouts![i]!.label}" is not a number.`));
    if (!v.scene) continue;
    const items = m.draw(env);
    if (JSON.stringify(items) !== before) for (const c of controls) if (set[c.name] !== first[c.name]) moves.add(c.name);
    look(items, m, v, when, say);
  }
  // A control that changes only a readout is fine; one that changes nothing isn't.
  for (const c of controls) {
    if (!v.scene || moves.has(c.name)) continue;
    const reads = settings.filter((s) => s.set[c.name] !== first[c.name]).some((s) => m.readouts.some((r) => r(m.env(s.set)) !== r(m.env(first))));
    if (!reads) say(`controls ${c.name}: moving it changes nothing.`);
  }
  if (m.sum && !Number.isFinite(m.sum.answer(m.env(first)))) say("sum answer: it is not a number.");
  return found.slice(0, MOST);
}

// Apart from words and arrows, is there anything but boxes with names in them? A
// name can be the box's own or a text on top of it. One named box pushed by arrows
// that change is a real picture of forces.
const fixed = (n: unknown) => n === undefined || Number.isFinite(Number(n));
function onlyNames(shapes: Shape[]): boolean {
  const inside = (s: Shape, t: Shape) => t.kind === "text" && Number(t.x) > Number(s.x) && Number(t.x) < Number(s.x) + Number(s.w) && Number(t.y) > Number(s.y) && Number(t.y) < Number(s.y) + Number(s.h);
  const named = (s: Shape) => s.kind === "box" && [s.x, s.y, s.w, s.h].every(fixed) && (s.text !== undefined || shapes.some((t) => inside(s, t)));
  const arrow = (s: Shape) => s.kind === "line" || ((s.kind === "path" || s.kind === "curve") && s.arrow === true);
  const boxes = shapes.filter(named).length;
  if (boxes === 0 || !shapes.every((s) => s.kind === "text" || arrow(s) || named(s))) return false;
  return boxes > 1 || shapes.every((s) => (s.points ?? []).flat().every(fixed));
}

// A number written beside a scale names the marker that moves along it, so it has to
// move too. In a live drawing "Qc = 71" stayed left of Kc while its marker was on the
// right. A number well away from the marker's track is a readout, and may stay still.
function leftBehind(v: Visual): string[] {
  const { x, y, shapes } = v.scene!;
  const from = new Map<string, Set<string>>((v.controls ?? []).map((c) => [c.name, new Set([c.name])]));
  const uses = (text: unknown) => new Set([...String(text ?? "").matchAll(/[A-Za-z][A-Za-z0-9_]*/g)].flatMap(([n]) => [...(from.get(n) ?? [])]));
  for (const { name, formula } of v.values ?? []) from.set(name, uses(formula));
  const found: string[] = [];
  const near = { x: 0.2 * Math.abs(x[1]! - x[0]!), y: 0.2 * Math.abs(y[1]! - y[0]!) };
  shapes.forEach((t, i) => {
    if (t.kind !== "text" || !fixed(t.x) || !fixed(t.y)) return;
    const names = uses([...(t.text ?? "").matchAll(/\{([^}]*)\}/g)].map((m) => m[1]).join(" "));
    if (names.size === 0) return;
    for (const m of shapes) {
      if (m.kind !== "point" && (m.kind !== "circle" || m.repeat !== undefined)) continue;
      for (const [along, across, drag, other] of [["x", "y", m.drag_x, m.drag_y], ["y", "x", m.drag_y, m.drag_x]] as const) {
        const moves = uses(drag ?? m[along]);
        if (other !== undefined || !fixed(m[across]) || ![...moves].some((n) => names.has(n))) continue;
        if (Math.abs(Number(t[across]) - Number(m[across])) >= near[across]) continue;
        found.push(`shapes[${i}] (text): "${t.text}" stays still while the ${m.kind} it names moves. Give it the same ${along} as that ${m.kind}, ${drag ?? String(m[along])}, or make it the text of the ${m.kind}.`);
        return;
      }
    }
  });
  return found;
}

function look(items: Item[], m: Model, v: Visual, when: string, say: (text: string) => void): void {
  const { frame: f } = m;
  const name = (i: Item) => `shapes[${i.shape}] (${v.scene!.shapes[i.shape]!.kind})`;
  if (items.length === 0) return say(`${when}, nothing is drawn.`);
  const outside = (x: number, y: number) => !(x >= f.left - 6 && x <= f.right + 6 && y >= f.top - 6 && y <= f.bottom + 6);
  const repeated = (i: Item) => v.scene!.shapes[i.shape]!.repeat !== undefined;
  for (const i of items) {
    if (i.type === "path" && (i.d === "" || i.d.includes("NaN"))) say(`${when}, ${name(i)} has no numbers to draw.`);
    else if (i.type === "path" && !i.seen && !repeated(i)) say(`${when}, ${name(i)} is outside the picture. Change its numbers, or scene x and y.`);
    else if (i.type === "icon" && (outside(i.box.left, i.box.top) || outside(i.box.right, i.box.bottom))) say(`${when}, ${name(i)} ${i.icon} goes past the edge. Make w smaller or move it.`);
    else if (i.type === "dot" && outside(i.x, i.y)) say(`${when}, ${name(i)} is outside the picture. Change its numbers, or scene x and y.`);
  }
  // Words on words can't be read. A small overlap of the guessed sizes is let go.
  const words = items.filter((i) => i.type === "text").slice(0, MOST_REPEATS);
  for (const a of words) {
    for (const i of items) if (i.type === "icon" && i.shape !== a.shape && over(a.box, i.box)) return say(`${when}, the words "${a.text}" cover the icon ${i.icon}. Put them beside it, with a line to it.`);
    // A little longer than its box is let go: the width of the words is a guess.
    if (a.room !== undefined && a.box.right - a.box.left > a.room + 14) say(`${when}, "${a.text}" is wider than its box. Shorten it, or widen the box.`);
  }
  words.forEach((a, n) => {
    for (const b of words.slice(n + 1)) {
      if (over(a.box, b.box)) return say(`${when}, the words "${a.text}" and "${b.text}" cover each other. Move one.`);
    }
  });
}

const over = (a: Box, b: Box) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 6 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 4;
