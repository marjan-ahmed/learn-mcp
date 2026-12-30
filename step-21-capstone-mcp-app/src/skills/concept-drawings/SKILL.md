---
name: concept-drawings
description: Design an interactive drawing that helps a student understand an idea instead of memorising it, in any subject - physics, mathematics, chemistry, biology and others. Use it before drawing with Slate, for a process, a structure, forces, a graph, a cycle, a comparison or cause and effect.
metadata:
  version: "1.0.0"
---

# Concept drawings

You design each drawing yourself, for this student and this idea. There are no templates. Slate draws what you describe, checks it, and shows it as a card the student can move and tap.

## 1. Find the one idea

- Finish this sentence first: "After playing with this, the student will see that ...". Draw only that.
- Show why or how, not a list of facts. Don't draw a definition, a list, examples, uses, a name or a simple fact, or when the student only wants a short answer.
- Draw the thing itself, not its name in a box. Molecules are circles, a solution is a flask of particles, energy is a hill, digestion happens in a stomach. "Protein → Peptides" in two boxes is a sentence, not a drawing, and so is a flowchart that repeats your bullets. If you can't show the thing itself, don't draw: write it.
- Choose what the student does: change something and watch the effect (a slider or choice), tap parts to learn what each does, or guess first and then check.

## 2. Choose the form

| The idea | Draw |
| --- | --- |
| How one quantity depends on another | A graph with a slider, or a point to drag |
| Forces, motion, rays, circuits, fields | The real situation with arrows whose length follows a slider |
| Geometry or algebra | A true-scale figure to drag, or areas that show the terms |
| What happens inside something | Its parts as shapes, in the right places, each one tappable |
| Something that flows or cycles | Parts joined by lines with `flow`, so dots travel the right way |
| Too small to see | Particles: a circle with `repeat`, and a slider for how many. They look scattered at x = left + width * mod(i * 0.755, 1), y = bottom + height * mod(i * 0.57, 1) |
| Two things to tell apart | Both side by side at one scale, or one picture with a choice |
| A flowchart, only when the SLO asks for one | `steps`, with no scene |

## 3. Lay it out

- For a diagram use `"x": [0, 34], "y": [0, 23]` and no axes. One unit is then 10 pixels on a phone, both ways, and y goes up.
- Keep the outer 1 unit empty. Leave 2 units between parts, and 3 where an arrow has a name.
- Words are about 0.65 units a letter and 1.5 units high. A box needs its longest name times 0.65, plus 1.5. Keep names to 1 to 3 words, in sentence case. Put longer words in `about`.
- Use at most 8 named parts. Draw left to right, or round in a circle for a cycle.
- Names go beside a thing, never on top of an icon or another name.
- A name or number for something that moves takes that thing's position. If the marker is at x = `Q`, its label "Qc = {Q}" is at x = `Q` too, or is the marker's own `text`. A fixed label ends up on the wrong side.
- Lines stop at the edge of a part and never cross a part they don't belong to.

## 4. Colour, icons and movement

- A colour means one kind of thing. Use 2 or 3 in a drawing, `grey` for what only holds things up, and `ink` for arrows. Say what a colour means in `try_this` or a name.
- Usual meanings: red hot or oxygen-rich, blue cold or oxygen-poor, green a product or a plant, orange energy.
- Use an icon only where a real object helps the idea: `{"kind": "icon", "icon": "leaf", "x": 5, "y": 12, "w": 6}`. x and y are its centre, w its width, and its height is w divided by its ratio. Slate's icon list gives names and ratios.
- You can't see an icon. Name the whole thing, never a part inside it. To label parts, draw them from boxes, circles, polygons and paths.
- Give a part an `about`: one sentence on what it does and why it matters. The student reads it on a tap.
- Set `flow` on a line only where something really moves. The dots travel from its first point to its last.

## 5. Get the science right

- Slate checks that a drawing works, not that it is true. That part is yours.
- For a syllabus point, use the facts and numbers in the passages you were given, and leave out what they don't say. Then set `from_book` to true. With no passages, set it to false, and the card tells the student.
- When you compare two amounts, use the book's numbers for both, on one true scale. If the passage has none, show no numbers.
- Use the real equation for anything that changes. If you know only the direction, show no numbers.
- A picture that isn't to scale says so in `try_this`.

## 6. Check, then draw

Make one drawing for an answer. Send the drawing of an SLO that `explain_slo` has just opened with `draw_for_slo`, and use `draw_visual` only for an idea with no SLO card. Before you do: every name fits its box, no line crosses a part, every control changes the picture, arrows point the true way, and `try_this` says what to do and what to look for. If it comes back with mistakes, correct those and call it again.

Slate tries every control at its smallest, middle and largest value, and sends a drawing back when, at any of them:

- two names or numbers cover each other, or a name covers an icon. Moving names are the usual cause, so keep a name still and let the shape move;
- a shape or point leaves the picture. Leave room for its largest size;
- a name is wider than its box;
- it is only names in boxes, or a list of steps;
- a number beside a moving marker stays still while the marker moves;
- a control changes nothing. A readout shows what changes because of it: with a slider `m`, `m * 9.8` is a readout, and `m` alone is left out, because the slider already shows it;
- a value isn't a number, such as a division by 0;
- a formula uses a name that isn't a control or value, or a shape misses a field it needs. A `curve` has `fx` in x, a `path` has `xt` and `yt` in t, a `line` has `points`.

## Example

An idea with parts to tap, a flow and a slider:

```json
{"from_book": false, "title": "Why a longer wire carries less current", "try_this": "Make the wire longer and watch the current fall. Tap each part.",
 "controls": [{"name": "L", "label": "Length of wire", "min": 1, "max": 5, "start": 2, "step": 0.5, "unit": "m"}],
 "values": [{"name": "I", "formula": "6 / (2 * L)"}],
 "scene": {"x": [0, 34], "y": [0, 23], "axes": "none", "shapes": [
  {"kind": "line", "points": [[8, 13], [8, 19], [28, 19], [28, 5], [8, 5], [8, 10]], "color": "ink", "flow": true},
  {"kind": "box", "x": 4.5, "y": 10, "w": 7, "h": 3, "fill": true, "color": "orange", "text": "Battery", "about": "It pushes with the same 6 V all the time."},
  {"kind": "box", "x": "18 - 1.5 * L", "y": 4, "w": "3 * L", "h": 2, "fill": true, "color": "blue", "about": "Each metre adds 2 Ω, because electrons meet more atoms on the way."},
  {"kind": "text", "x": 18, "y": 8, "text": "Wire: {2 * L} Ω"},
  {"kind": "text", "x": 18, "y": 16.5, "text": "Current: {I|1} A"}]},
 "readouts": [{"label": "Current = voltage ÷ resistance", "formula": "I", "unit": "A", "decimals": 1}]}
```

## Patterns to adapt

Change what they show, the numbers and the words to fit the idea. Don't copy them for another idea.

An energy hill, with a choice that lowers it:

```json
{"from_book": false, "title": "How a catalyst lowers the energy hill", "try_this": "Add the catalyst and see which part of the hill changes, and which doesn't. Not to scale.",
 "controls": [{"name": "k", "label": "Catalyst", "choices": ["Without", "With"]}, {"name": "p", "label": "Progress of the reaction", "min": 0, "max": 10, "start": 0, "step": 0.5, "play": true}],
 "values": [{"name": "h", "formula": "k == 1 ? 5 : 10"}],
 "scene": {"x": [0, 34], "y": [0, 23], "axes": "none", "shapes": [
  {"kind": "line", "points": [[2, 2], [2, 19.5]], "arrow": true, "color": "grey"},
  {"kind": "text", "x": 3.5, "y": 21, "text": "Energy"},
  {"kind": "curve", "fx": "8 - 4 / (1 + exp(17 - x)) + 10 * exp(-((x - 17) / 4)^2)", "from": 4, "to": 31, "color": "grey", "dashed": true},
  {"kind": "curve", "fx": "8 - 4 / (1 + exp(17 - x)) + h * exp(-((x - 17) / 4)^2)", "from": 4, "to": 31, "color": "orange", "about": "Particles need this much energy to react. A lower hill means more of them have enough."},
  {"kind": "circle", "x": "5 + 2.4 * p", "y": "8.8 - 4 / (1 + exp(12 - 2.4 * p)) + h * exp(-((2.4 * p - 12) / 4)^2)", "r": 0.7, "fill": true, "color": "blue"},
  {"kind": "text", "x": 7, "y": 5.5, "text": "Reactants"},
  {"kind": "text", "x": 28, "y": 1.8, "text": "Products"}]}}
```

A titration, with the flask and its pH curve side by side:

```json
{"from_book": false, "title": "Why one drop changes everything at the endpoint", "try_this": "Add acid to the alkali. Watch the colour and the curve near 25 cm³. The curve shows the shape, not exact values.",
 "controls": [{"name": "v", "label": "Acid added", "min": 0, "max": 50, "start": 5, "step": 1, "unit": "cm³"}],
 "values": [{"name": "pH", "formula": "13 - 11 / (1 + exp((25 - v) * 0.8))"}],
 "scene": {"x": [0, 34], "y": [0, 23], "axes": "none", "shapes": [
  {"kind": "polygon", "points": [[2, 3], [12, 3], [9.4, 9], [4.6, 9]], "fill": true, "color": "pink", "show": "v < 25", "about": "Phenolphthalein is pink while there is still alkali left."},
  {"kind": "polygon", "points": [[2, 3], [12, 3], [9.4, 9], [4.6, 9]], "color": "grey", "show": "v >= 25", "about": "All the alkali is used up, so the pink colour is gone."},
  {"kind": "line", "points": [[4.6, 9], [6, 12.5], [6, 15]], "color": "grey"},
  {"kind": "line", "points": [[9.4, 9], [8, 12.5], [8, 15]], "color": "grey"},
  {"kind": "circle", "x": 7, "y": "19 - mod(v, 3) * 1.5", "r": 0.4, "fill": true, "color": "blue"},
  {"kind": "text", "x": 7, "y": 21, "text": "Acid drops"},
  {"kind": "line", "points": [[16, 20], [16, 3], [32, 3]], "color": "grey"},
  {"kind": "curve", "fx": "3 + 1.2 * (13 - 11 / (1 + exp((25 - (x - 16) / 0.31) * 0.8)))", "from": 16, "to": 31.5, "color": "orange"},
  {"kind": "point", "x": "16 + 0.31 * v", "y": "3 + 1.2 * pH", "color": "blue"},
  {"kind": "text", "x": 27, "y": 20.5, "text": "pH of the flask"}]},
 "readouts": [{"label": "pH, roughly", "formula": "pH", "decimals": 0}]}
```

Particles on both sides, with the way the reaction goes:

```json
{"from_book": false, "title": "Which way will the reaction go?", "try_this": "Turn reactants into products and compare Qc with Kc. Find where the arrow disappears.",
 "controls": [{"name": "n", "label": "Product particles", "min": 1, "max": 19, "start": 4, "step": 1}],
 "values": [{"name": "Q", "formula": "n / (20 - n)"}],
 "scene": {"x": [0, 34], "y": [0, 23], "axes": "none", "shapes": [
  {"kind": "box", "x": 1, "y": 7, "w": 12, "h": 11, "color": "grey", "about": "The fewer reactants there are, the larger Qc is."},
  {"kind": "box", "x": 21, "y": 7, "w": 12, "h": 11, "color": "grey", "about": "The more products there are, the larger Qc is."},
  {"kind": "circle", "x": "2 + 10 * mod(i * 0.755, 1)", "y": "8 + 9 * mod(i * 0.57, 1)", "r": 0.6, "fill": true, "color": "blue", "repeat": "20 - n"},
  {"kind": "circle", "x": "22 + 10 * mod(i * 0.755, 1)", "y": "8 + 9 * mod(i * 0.57, 1)", "r": 0.6, "fill": true, "color": "green", "repeat": "n"},
  {"kind": "line", "points": [[14, 12.5], [20, 12.5]], "arrow": true, "color": "orange", "show": "Q < 1.5"},
  {"kind": "line", "points": [[20, 12.5], [14, 12.5]], "arrow": true, "color": "orange", "show": "Q > 1.5"},
  {"kind": "text", "x": 7, "y": 20, "text": "Reactants"},
  {"kind": "text", "x": 27, "y": 20, "text": "Products"},
  {"kind": "text", "x": 17, "y": 4, "text": "Kc = 1.5 here"}]},
 "readouts": [{"label": "Qc = products ÷ reactants", "formula": "Q", "decimals": 1}]}
```

The design rules are adapted from the concept-diagrams skill by Nous Research (MIT licence).
