// Reads and works out the formulas in a visual. A small reader of its own,
// because the text comes from a model: it is never run as code (no eval), it can
// only do sums on named numbers, and it can't loop. Pure: no page and no React.

export type Env = Record<string, number>;
export type Formula = (env: Env) => number;

const RAD = Math.PI / 180;
const FUNCTIONS: Record<string, { args: [number, number]; run: (...a: number[]) => number }> = {
  // Angles are in degrees, the way they are taught at school.
  sin: { args: [1, 1], run: (a) => Math.sin(a! * RAD) },
  cos: { args: [1, 1], run: (a) => Math.cos(a! * RAD) },
  tan: { args: [1, 1], run: (a) => Math.tan(a! * RAD) },
  asin: { args: [1, 1], run: (a) => Math.asin(a!) / RAD },
  acos: { args: [1, 1], run: (a) => Math.acos(a!) / RAD },
  atan: { args: [1, 1], run: (a) => Math.atan(a!) / RAD },
  atan2: { args: [2, 2], run: (y, x) => Math.atan2(y!, x!) / RAD },
  sqrt: { args: [1, 1], run: Math.sqrt },
  abs: { args: [1, 1], run: Math.abs },
  exp: { args: [1, 1], run: Math.exp },
  ln: { args: [1, 1], run: Math.log },
  log: { args: [1, 1], run: Math.log10 },
  floor: { args: [1, 1], run: Math.floor },
  ceil: { args: [1, 1], run: Math.ceil },
  sign: { args: [1, 1], run: Math.sign },
  round: { args: [1, 2], run: (a, places = 0) => Math.round(a! * 10 ** places) / 10 ** places },
  mod: { args: [2, 2], run: (a, b) => ((a! % b!) + b!) % b! },
  min: { args: [2, 9], run: Math.min },
  max: { args: [2, 9], run: Math.max },
  if: { args: [3, 3], run: (test, yes, no) => (test ? yes! : no!) },
};
const CONSTANTS: Env = { pi: Math.PI, e: Math.E };

export const RESERVED = new Set([...Object.keys(FUNCTIONS), ...Object.keys(CONSTANTS), "x", "t", "i"]);
export const FUNCTION_NAMES = Object.keys(FUNCTIONS).join(", ");

type Token = { kind: "number" | "name" | "sign"; text: string };

function tokens(text: string): Token[] {
  const clean = text.replace(/[−–]/g, "-").replace(/[×·]/g, "*").replace(/÷/g, "/");
  const found: Token[] = [];
  const next = /\s*(?:(\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+)|([A-Za-z_]\w*)|(<=|>=|==|!=|&&|\|\||[-+*/^()<>,?:]))/y;
  while (next.lastIndex < clean.trimEnd().length) {
    const at = next.lastIndex;
    const m = next.exec(clean);
    if (!m) throw new Error(`can't read "${clean.slice(at).trim().slice(0, 12)}"`);
    found.push(m[1] ? { kind: "number", text: m[1] } : m[2] ? { kind: "name", text: m[2] } : { kind: "sign", text: m[3]! });
  }
  return found;
}

const yes = (test: boolean) => (test ? 1 : 0);
// Each level binds tighter than the one before it.
const LEVELS: Record<string, (a: number, b: number) => number>[] = [
  { "||": (a, b) => yes(Boolean(a || b)) },
  { "&&": (a, b) => yes(Boolean(a && b)) },
  { "<": (a, b) => yes(a < b), ">": (a, b) => yes(a > b), "<=": (a, b) => yes(a <= b), ">=": (a, b) => yes(a >= b), "==": (a, b) => yes(Math.abs(a - b) < 1e-9), "!=": (a, b) => yes(Math.abs(a - b) >= 1e-9) },
  { "+": (a, b) => a + b, "-": (a, b) => a - b },
  { "*": (a, b) => a * b, "/": (a, b) => a / b },
];

const MOST_DEEP = 40;

// Throws an Error with a plain reason when the formula can't be read, or uses a
// name that isn't in `known`.
export function compile(text: string, known: Iterable<string>): Formula {
  const names = new Set(known);
  const list = tokens(text);
  let at = 0;
  let deep = 0;
  const is = (s: string) => list[at]?.kind === "sign" && list[at]!.text === s;
  const take = (s: string) => {
    if (!is(s)) throw new Error(`expected "${s}"${list[at] ? ` before "${list[at]!.text}"` : " at the end"}`);
    at++;
  };

  const whole = (): Formula => {
    if (++deep > MOST_DEEP) throw new Error("too many brackets inside each other");
    const test = level(0);
    let result = test;
    if (is("?")) {
      at++;
      const a = whole();
      take(":");
      const b = whole();
      result = (env) => (test(env) ? a(env) : b(env));
    }
    deep--;
    return result;
  };
  const level = (n: number): Formula => {
    if (n === LEVELS.length) return minus();
    let left = level(n + 1);
    for (let op = list[at]; op?.kind === "sign" && Object.hasOwn(LEVELS[n]!, op.text); op = list[at]) {
      at++;
      const [a, b, run] = [left, level(n + 1), LEVELS[n]![op.text]!];
      left = (env) => run(a(env), b(env));
    }
    return left;
  };
  // -x^2 is -(x^2), as in maths.
  const minus = (): Formula => {
    if (is("+")) return at++, minus();
    if (!is("-")) return power();
    if (++deep > MOST_DEEP) throw new Error("too many signs in a row");
    at++;
    const a = minus();
    deep--;
    return (env) => -a(env);
  };
  const power = (): Formula => {
    const a = atom();
    if (!is("^")) return a;
    at++;
    const b = minus();
    return (env) => a(env) ** b(env);
  };
  const atom = (): Formula => {
    const token = list[at++];
    if (!token) throw new Error("it stops too early");
    if (token.kind === "number") {
      const n = Number(token.text);
      return () => n;
    }
    if (token.kind === "sign") {
      if (token.text !== "(") throw new Error(`"${token.text}" is out of place`);
      const inside = whole();
      take(")");
      return inside;
    }
    const name = token.text;
    if (is("(")) {
      const f = Object.hasOwn(FUNCTIONS, name) ? FUNCTIONS[name] : undefined;
      if (!f) throw new Error(names.has(name) ? `write ${name} * (...) to multiply` : `there is no function ${name}. There are: ${FUNCTION_NAMES}`);
      const args: Formula[] = [];
      do {
        at++;
        args.push(whole());
      } while (is(","));
      take(")");
      if (args.length < f.args[0] || args.length > f.args[1]) throw new Error(`${name} takes ${f.args[0] === f.args[1] ? f.args[0] : `${f.args[0]} to ${f.args[1]}`} numbers`);
      return (env) => f.run(...args.map((a) => a(env)));
    }
    if (names.has(name)) return (env) => env[name]!;
    if (Object.hasOwn(CONSTANTS, name)) return () => CONSTANTS[name]!;
    throw new Error(`nothing is called ${name}`);
  };

  const formula = whole();
  if (at < list.length) throw new Error(`"${list[at]!.text}" is out of place. Multiplying needs a *`);
  return formula;
}

/* ---- Numbers in words ---------------------------------------------------------- */

const HIGH = "⁰¹²³⁴⁵⁶⁷⁸⁹";

// 0.5, 1,250 or 3 × 10⁻⁸: never a long tail of digits.
export function show(value: number, decimals?: number): string {
  if (!Number.isFinite(value)) return "–";
  const size = Math.abs(value);
  if (size !== 0 && (size >= 1e6 || size < (decimals === undefined ? 1e-2 : 10 ** -decimals / 2))) {
    let power = Math.floor(Math.log10(size));
    let front = Math.round((value / 10 ** power) * 100) / 100;
    if (Math.abs(front) >= 10) [front, power] = [front / 10, power + 1];
    if (power < -30) return "0";
    return `${front} × 10${power < 0 ? "⁻" : ""}${String(Math.abs(power)).replace(/\d/g, (d) => HIGH[Number(d)]!)}`.replace("-", "−");
  }
  return value.toLocaleString("en", decimals === undefined ? { maximumFractionDigits: 2 } : { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).replace("-", "−");
}

// Text with sums in it: "F = {m * a} N", or "{v|1}" for one decimal place.
export function template(text: string, known: Iterable<string>): (env: Env) => string {
  const names = [...known];
  const parts = text.split(/\{([^{}]*)\}/).map((part, i) => {
    if (i % 2 === 0) return () => part;
    const m = part.match(/^(.*[^|])\|(\d)$/);
    const formula = compile(m ? m[1]! : part, names);
    return (env: Env) => show(formula(env), m ? Number(m[2]) : undefined);
  });
  return (env) => parts.map((p) => p(env)).join("");
}

// What a student types: "0,1" and " .1 " are both 0.1. Null when it isn't a number.
export function typed(text: string): number | null {
  const clean = text.trim().replace(",", ".").replace("−", "-");
  return /^-?(\d+\.?\d*|\.\d+)(e-?\d+)?$/i.test(clean) ? Number(clean) : null;
}
