import guide from "../../src/skills/concept-drawings/SKILL.md?raw";
import type { Visual } from "../../widgets/shared/visual/types";

// Drawings of the kind an assistant writes, for tests only. The server never
// sends these: they show that one tool can draw for several subjects.

export const EXAMPLES: Record<string, Visual> = {
  energy: {
    title: "Energy profile of a reaction",
    try_this: "Drag the orange point below the reactants, then above. Watch where the energy goes.",
    predict: { ask: "The products have less energy than the reactants. What happened to the rest?", options: ["It was given out", "It was taken in", "It was destroyed"], answer: 0, why: "Energy can't disappear, so it went to the surroundings. That is an exothermic reaction." },
    controls: [
      { name: "P", label: "Energy of the products", min: 10, max: 75, start: 30, step: 1 },
      { name: "cat", label: "Catalyst", choices: ["No catalyst", "With a catalyst"] },
    ],
    values: [{ name: "low", formula: "max(50, P) + (95 - max(50, P)) / 2" }],
    scene: {
      x: [0, 10], y: [0, 105], axes: "lines", x_label: "Progress of the reaction", y_label: "Energy",
      shapes: [
        { kind: "line", points: [[0, 50], [10, 50]], dashed: true, color: "grey" },
        { kind: "curve", fx: "x < 5 ? 50 + 45 * exp(-(x - 5)^2 / 1.6) : P + (95 - P) * exp(-(x - 5)^2 / 1.6)" },
        { kind: "curve", fx: "x < 5 ? 50 + (low - 50) * exp(-(x - 5)^2 / 1.6) : P + (low - P) * exp(-(x - 5)^2 / 1.6)", color: "green", dashed: true, show: "cat == 1" },
        { kind: "line", points: [[5, 50], [5, "cat == 1 ? low : 95"]], arrow: true, color: "ink" },
        { kind: "text", x: 3.7, y: 57, text: "Eₐ" },
        { kind: "text", x: 1.2, y: 43, text: "Reactants" },
        { kind: "line", points: [[7.6, 50], [7.6, "P"]], arrow: true, color: "orange", show: "abs(P - 50) > 5" },
        { kind: "point", x: 9, drag_y: "P", color: "orange", text: "Products" },
      ],
    },
    readouts: [{ label: "Energy change", formula: "P - 50" }, { label: "Activation energy", formula: "(cat == 1 ? low : 95) - 50" }],
  },
  titration: {
    title: "Add acid to an alkali",
    try_this: "Run in the acid and stop when the pink goes. Read the burette there.",
    controls: [{ name: "V", label: "0.1 M HCl added", min: 0, max: 40, step: 0.1, start: 5, unit: "cm³", play: true }],
    values: [{ name: "d", formula: "(0.1 * V - 0.08 * 25) / (V + 25)" }, { name: "H", formula: "(abs(d) + sqrt(d^2 + 4e-14)) / 2" }, { name: "pH", formula: "d >= 0 ? -log(H) : 14 + log(H)" }],
    scene: {
      x: [0, 40], y: [0, 14], axes: "numbers", x_label: "Acid added, cm³", y_label: "pH in the flask",
      shapes: [
        { kind: "box", x: 0, y: 8.2, w: 40, h: 1.8, fill: true, color: "pink" },
        { kind: "text", x: 32, y: 9.1, text: "colour changes" },
        { kind: "curve", fx: "0.1 * x - 2 >= 0 ? -log(((0.1 * x - 2) / (x + 25) + sqrt(((0.1 * x - 2) / (x + 25))^2 + 4e-14)) / 2) : 14 + log(((2 - 0.1 * x) / (x + 25) + sqrt(((2 - 0.1 * x) / (x + 25))^2 + 4e-14)) / 2)", to: "V" },
        { kind: "point", x: "V", y: "pH" },
        { kind: "polygon", points: [[2, 0.5], [9, 0.5], [6.5, 3.5], [4.5, 3.5]], fill: true, color: "pink", show: "pH > 9" },
        { kind: "polygon", points: [[2, 0.5], [9, 0.5], [6.5, 3.5], [4.5, 3.5]], color: "grey" },
      ],
    },
    readouts: [{ label: "pH", formula: "pH", decimals: 1 }],
    sum: { ask: "At the endpoint, 20 cm³ of 0.1 M HCl has neutralised 25 cm³ of NaOH. What is the molarity of the NaOH?", answer: "0.1 * 20 / 25", unit: "M", working: ["M₁V₁ ÷ n₁ = M₂V₂ ÷ n₂", "0.1 × 20 ÷ 1 = M₂ × 25 ÷ 1", "M₂ = 0.08 M"] },
  },
  haber: {
    title: "The Haber process",
    try_this: "Tap the steps in the right order.",
    steps: [
      { name: "Mix the gases", detail: "N₂ and H₂, 1 : 3 by volume" },
      { name: "Compress", detail: "to about 200 atm" },
      { name: "Converter", detail: "N₂ + 3H₂ ⇌ 2NH₃, iron catalyst, about 450 °C" },
      { name: "Cool", detail: "The ammonia turns to a liquid and is run off." },
    ],
    loop: { from: 3, to: 2, what: "Unused N₂ and H₂ go round again" },
  },
  momentum: {
    title: "Two trolleys stick together",
    try_this: "Change the masses, then play the crash. Compare the momentum before and after.",
    controls: [
      { name: "t2", label: "Time", min: 0, max: 4, step: 0.02, start: 0, unit: "s", play: true },
      { name: "m1", label: "Mass of the blue trolley", min: 1, max: 5, step: 1, start: 2, unit: "kg" },
      { name: "m2", label: "Mass of the orange trolley", min: 1, max: 5, step: 1, start: 1, unit: "kg" },
    ],
    values: [{ name: "v", formula: "m1 * 3 / (m1 + m2)" }, { name: "a", formula: "t2 < 1 ? 3 * t2 : 3 + v * (t2 - 1)" }, { name: "b", formula: "t2 < 1 ? 5 : 5 + v * (t2 - 1)" }],
    scene: {
      x: [0, 16], y: [0, 5], same_scale: true,
      shapes: [
        { kind: "line", points: [[0, 0.6], [16, 0.6]], color: "grey" },
        { kind: "box", x: "a", y: 1, w: 2, h: "0.7 + m1 * 0.3", fill: true, text: "{m1} kg" },
        { kind: "box", x: "b", y: 1, w: 2, h: "0.7 + m2 * 0.3", fill: true, color: "orange", text: "{m2} kg" },
        { kind: "circle", x: "a + 0.5 + i", y: 0.8, r: 0.2, repeat: 2, color: "ink" },
        { kind: "circle", x: "b + 0.5 + i", y: 0.8, r: 0.2, repeat: 2, color: "ink" },
        { kind: "line", points: [["a + 1", 4], ["a + 1 + (t2 < 1 ? 3 : v) * 0.8", 4]], arrow: true, color: "green", text: "{t2 < 1 ? 3 : v|1} m/s" },
      ],
    },
    readouts: [{ label: "Momentum before", formula: "m1 * 3", unit: "kg m/s" }, { label: "Momentum after", formula: "(m1 + m2) * v", unit: "kg m/s" }],
    sum: { ask: "A {m1} kg trolley at 3 m/s hits a {m2} kg trolley at rest, and they stick. How fast do they move?", answer: "v", unit: "m/s", working: ["Momentum before = {m1} × 3 = {m1 * 3} kg m/s", "Total mass = {m1 + m2} kg", "Speed = {m1 * 3} ÷ {m1 + m2} = {v} m/s"] },
  },
  pythagoras: {
    title: "Squares on a right-angled triangle",
    try_this: "Drag the corner. Add the two small areas and compare them with the big one.",
    controls: [{ name: "a", label: "Side a", min: 1, max: 4, step: 0.5, start: 3 }, { name: "b", label: "Side b", min: 1, max: 4, step: 0.5, start: 4 }],
    scene: {
      x: [-4.5, 8.5], y: [-4.5, 8.5], same_scale: true,
      shapes: [
        { kind: "polygon", points: [[0, 0], ["b", 0], ["b", "-b"], [0, "-b"]], fill: true, text: "b² = {b^2}" },
        { kind: "polygon", points: [[0, 0], [0, "a"], ["-a", "a"], ["-a", 0]], fill: true, color: "orange", text: "a² = {a^2}" },
        { kind: "polygon", points: [["b", 0], [0, "a"], ["a", "a + b"], ["a + b", "b"]], fill: true, color: "green", text: "c² = {a^2 + b^2}" },
        { kind: "polygon", points: [[0, 0], ["b", 0], [0, "a"]], color: "ink" },
        { kind: "point", x: 0, drag_y: "a", color: "orange" },
        { kind: "point", drag_x: "b", y: 0 },
      ],
    },
    readouts: [{ label: "a² + b²", formula: "a^2 + b^2" }, { label: "c", formula: "sqrt(a^2 + b^2)", decimals: 2 }],
  },
  pie: {
    title: "What air is made of",
    try_this: "Add water vapour and see every other share shrink.",
    controls: [{ name: "w", label: "Water vapour", min: 0, max: 4, step: 0.5, start: 0, unit: "%" }],
    values: [{ name: "n", formula: "78 * (1 - w / 100) * 3.6" }, { name: "o", formula: "21 * (1 - w / 100) * 3.6" }],
    scene: {
      x: [-1.6, 1.6], y: [-1.1, 1.1], same_scale: true,
      shapes: [
        { kind: "sector", x: 0, y: 0, r: 1, from: 0, to: "n", fill: true, text: "Nitrogen {n / 3.6|1}%" },
        { kind: "sector", x: 0, y: 0, r: 1, from: "n", to: "n + o", fill: true, color: "orange", text: "Oxygen {o / 3.6|1}%" },
        { kind: "sector", x: 0, y: 0, r: 1, from: "n + o", to: 360, fill: true, color: "green" },
        { kind: "text", x: 1.3, y: -0.06, text: "The rest" },
      ],
    },
  },
  // Four written by following the drawing guide: one for each of four subjects.
  wire: JSON.parse(/```json\n([\s\S]*?)```/.exec(guide)![1]!) as Visual,
  square: {
    title: "Why (a + b)² is not a² + b²",
    try_this: "Change a and b. The two orange rectangles are the part people forget. Tap each piece.",
    predict: { ask: "Is (a + b)² the same as a² + b²?", options: ["Yes, always", "No, something is missing"], answer: 1, why: "The big square also holds two rectangles, each a times b." },
    controls: [{ name: "a", label: "a", min: 2, max: 6, start: 4, step: 0.5 }, { name: "b", label: "b", min: 1.5, max: 4, start: 2, step: 0.5 }],
    scene: {
      x: [-1.5, 10.5], y: [-1.5, 10.5], same_scale: true,
      shapes: [
        { kind: "box", x: 0, y: 0, w: "a", h: "a", fill: true, color: "blue", text: "a²", about: "A square with sides a, so its area is a times a." },
        { kind: "box", x: "a", y: "a", w: "b", h: "b", fill: true, color: "blue", text: "b²", about: "A square with sides b, so its area is b times b." },
        { kind: "box", x: "a", y: 0, w: "b", h: "a", fill: true, color: "orange", text: "ab", about: "A rectangle a tall and b wide. Its area is ab." },
        { kind: "box", x: 0, y: "a", w: "a", h: "b", fill: true, color: "orange", text: "ab", about: "The same rectangle on its side. Together they make 2ab." },
        { kind: "text", x: "a / 2", y: -0.7, text: "a" },
        { kind: "text", x: "a + b / 2", y: -0.7, text: "b" },
      ],
    },
    readouts: [{ label: "(a + b)²", formula: "(a + b)^2" }, { label: "a² + b²", formula: "a^2 + b^2" }, { label: "2ab", formula: "2 * a * b" }],
  },
  photosynthesis: {
    title: "What a leaf takes in and gives out",
    try_this: "Follow the moving dots into and out of the leaf. Tap each part.",
    scene: {
      x: [0, 34], y: [0, 23],
      shapes: [
        { kind: "icon", icon: "leaf", x: 17, y: 11, w: 11, about: "Chlorophyll in the leaf traps light and uses it to join carbon dioxide and water into glucose." },
        { kind: "icon", icon: "sun", x: 5, y: 18.5, w: 6, about: "Light is the energy for the reaction. It is not a raw material." },
        { kind: "line", points: [[8.5, 17], [13.5, 13.5]], flow: true, arrow: true, color: "orange" },
        { kind: "text", x: 13.5, y: 17.5, text: "Light" },
        { kind: "box", x: 1, y: 9.5, w: 8, h: 3, fill: true, color: "blue", text: "CO₂", about: "Carbon dioxide enters from the air through tiny holes called stomata." },
        { kind: "line", points: [[9, 11], [11, 11]], arrow: true, color: "ink" },
        { kind: "box", x: 13, y: 1, w: 8, h: 3, fill: true, color: "blue", text: "Water", about: "Water comes up from the roots." },
        { kind: "line", points: [[17, 4], [17, 7.5]], flow: true, arrow: true, color: "blue" },
        { kind: "box", x: 25, y: 14, w: 8, h: 3, fill: true, color: "green", text: "Oxygen", about: "Oxygen is given out through the stomata." },
        { kind: "line", points: [[22, 13], [25, 14.5]], flow: true, arrow: true, color: "green" },
        { kind: "box", x: 25, y: 5, w: 8, h: 3, fill: true, color: "green", text: "Glucose", about: "Glucose is the food the plant uses or stores as starch." },
        { kind: "line", points: [[22, 9], [25, 7]], arrow: true, color: "ink" },
      ],
    },
  },
  concentration: {
    title: "Why a more concentrated acid reacts faster",
    try_this: "Add more acid particles and see how crowded they get around the metal. Not to scale.",
    predict: { ask: "Twice as many acid particles in the same volume. What happens to the rate?", options: ["It rises", "It stays the same", "It falls"], answer: 0, why: "The particles meet the metal more often each second, so there are more successful collisions." },
    controls: [{ name: "n", label: "Acid particles in the beaker", min: 6, max: 48, start: 12, step: 6 }],
    scene: {
      x: [0, 34], y: [0, 23],
      shapes: [
        { kind: "line", points: [[2, 21], [2, 2], [24, 2], [24, 21]], color: "grey" },
        { kind: "box", x: 2, y: 2, w: 22, h: 16, fill: true, color: "blue", about: "The same volume of solution every time. Only the number of particles changes." },
        { kind: "box", x: 10, y: 2, w: 6, h: 6, fill: true, color: "grey", text: "Metal", about: "Acid particles must hit this surface to react." },
        { kind: "circle", x: "3.5 + 19 * mod(i * 0.755, 1)", y: "9.5 + 7.5 * mod(i * 0.57, 1)", r: 0.5, fill: true, color: "red", repeat: "n" },
        { kind: "point", x: 26.5, y: 14, color: "red" },
        { kind: "text", x: 30.2, y: 14, text: "Acid" },
      ],
    },
    readouts: [{ label: "Crowding compared with 12 particles", formula: "n / 12", unit: "times", decimals: 1 }],
  },
};
