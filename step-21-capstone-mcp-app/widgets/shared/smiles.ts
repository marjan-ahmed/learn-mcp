// Turns a stored SMILES string into a drawing the way a school textbook prints
// it: every carbon written with its hydrogens, the longest chain in a straight
// line, branches up and down, and a ring as a polygon.
//
// It covers what the syllabus needs: single, double and triple bonds, branches
// and one ring. Anything else throws, and the content loader
// (scripts/ingest/structures.ts) runs this same code, so a string that can't be
// drawn is refused before it is stored. Pure: no page, no React.

export type Atom = { element: string; aromatic: boolean; hydrogens: number | null; free: number };
export type Bond = { a: number; b: number; order: number };
export type Molecule = { atoms: Atom[]; bonds: Bond[] };

const VALENCE: Record<string, number> = { C: 4, N: 3, O: 2, S: 2, F: 1, Cl: 1, Br: 1, I: 1 };

export function parseSmiles(smiles: string): Molecule {
  const atoms: Atom[] = [];
  const bonds: Bond[] = [];
  const open = new Map<string, { atom: number; order: number }>();
  const branches: number[] = [];
  let last = -1;
  let order = 0;
  const token = /\[(\d*)([A-Z][a-z]?)(H(\d?))?\]|(Cl|Br|[CNOSFI])|([cnos])|([=#-])|(\()|(\))|(\d)/y;

  const add = (atom: Atom) => {
    atoms.push(atom);
    const now = atoms.length - 1;
    // 0 means "not written": single, or alternating inside an aromatic ring.
    if (last >= 0) bonds.push({ a: last, b: now, order: order || 1 });
    last = now;
    order = 0;
  };

  while (token.lastIndex < smiles.length) {
    const at = token.lastIndex;
    const m = token.exec(smiles);
    if (!m) throw new Error(`can't read "${smiles}" at character ${at + 1}`);
    if (m[2]) add({ element: m[2], aromatic: false, hydrogens: m[3] ? Number(m[4] || 1) : 0, free: 0 });
    else if (m[5]) add({ element: m[5], aromatic: false, hydrogens: null, free: 0 });
    else if (m[6]) add({ element: m[6].toUpperCase(), aromatic: true, hydrogens: null, free: 0 });
    else if (m[7]) order = { "-": 1, "=": 2, "#": 3 }[m[7]]!;
    else if (m[8]) branches.push(last);
    else if (m[9]) last = branches.pop() ?? -1;
    else if (m[10]) {
      const start = open.get(m[10]);
      if (start) {
        bonds.push({ a: start.atom, b: last, order: order || start.order || 1 });
        open.delete(m[10]);
      } else open.set(m[10], { atom: last, order });
      order = 0;
    }
  }
  if (atoms.length === 0 || open.size > 0 || branches.length > 0) throw new Error(`"${smiles}" is not complete`);

  // Aromatic rings are drawn with alternating double bonds.
  const ring = findRing({ atoms, bonds });
  if (ring && ring.every((i) => atoms[i]!.aromatic)) {
    if (ring.length % 2) throw new Error(`"${smiles}" has an aromatic ring this can't draw`);
    ring.forEach((atom, i) => {
      if (i % 2 === 0) bondBetween(bonds, atom, ring[(i + 1) % ring.length]!)!.order = 2;
    });
  } else if (atoms.some((a) => a.aromatic)) throw new Error(`"${smiles}" has an aromatic atom outside a ring`);

  for (const [i, atom] of atoms.entries()) {
    const valence = VALENCE[atom.element];
    if (!valence) throw new Error(`"${smiles}" has ${atom.element}, which this can't draw`);
    const used = bonds.reduce((n, b) => n + (b.a === i || b.b === i ? b.order : 0), 0);
    const spare = valence - used - (atom.hydrogens ?? 0);
    if (spare < 0) throw new Error(`"${smiles}" gives ${atom.element} too many bonds`);
    // Written in brackets, an atom keeps its own count, and what is left over is
    // a free bond: C[CH2] is the ethyl group.
    if (atom.hydrogens === null) atom.hydrogens = spare;
    else atom.free = spare;
  }
  return { atoms, bonds };
}

const bondBetween = (bonds: Bond[], a: number, b: number) => bonds.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));

function neighbours(m: Molecule, i: number): number[] {
  return m.bonds.flatMap((b) => (b.a === i ? [b.b] : b.b === i ? [b.a] : []));
}

// The atoms of the one ring in order, or null. Two rings are refused.
function findRing(m: Molecule): number[] | null {
  const extra = m.bonds.length - m.atoms.length + 1;
  if (extra === 0) return null;
  if (extra > 1) throw new Error("more than one ring can't be drawn");
  // Cut the ends off until only the ring is left.
  const left = new Set(m.atoms.keys());
  for (let cut = true; cut; ) {
    cut = false;
    for (const i of left) {
      if (neighbours(m, i).filter((n) => left.has(n)).length < 2) {
        left.delete(i);
        cut = true;
      }
    }
  }
  const ring = [Math.min(...left)];
  for (;;) {
    const next = neighbours(m, ring.at(-1)!).find((n) => left.has(n) && !ring.includes(n));
    if (next === undefined) return ring;
    ring.push(next);
  }
}

function longestChain(m: Molecule): number[] {
  let best: number[] = [];
  let bestScore = -1;
  const walk = (path: number[]) => {
    const next = neighbours(m, path.at(-1)!).filter((n) => !path.includes(n));
    if (next.length === 0) {
      // Longest first; then the one that leaves a double-bonded O to a branch.
      const single = path.slice(1).filter((p, i) => bondBetween(m.bonds, path[i]!, p)!.order === 1 || (m.atoms[p]!.element === "C" && m.atoms[path[i]!]!.element === "C")).length;
      const score = path.length * 100 + single;
      if (score > bestScore) [best, bestScore] = [path, score];
    }
    for (const n of next) walk([...path, n]);
  };
  for (const i of m.atoms.keys()) walk([i]);
  return best;
}

export type Placed = { x: number; y: number };
export const GAP = 62; // between two atoms in a chain, in drawing units

export function layout(m: Molecule): Placed[] {
  const at: (Placed | undefined)[] = m.atoms.map(() => undefined);
  const taken = (p: Placed) => at.some((q) => q && Math.hypot(q.x - p.x, q.y - p.y) < GAP * 0.7);
  const step = (from: Placed, angle: number): Placed => ({
    x: Math.round((from.x + GAP * Math.cos(angle)) * 100) / 100,
    y: Math.round((from.y + GAP * Math.sin(angle)) * 100) / 100,
  });
  const DEG = Math.PI / 180;

  // Places what hangs off an atom. The first free direction wins.
  const grow = (i: number, angles: (came: number) => number[], came: number) => {
    for (const n of neighbours(m, i)) {
      if (at[n]) continue;
      const angle = angles(came).find((a) => !taken(step(at[i]!, a)));
      if (angle === undefined) throw new Error("the branches overlap");
      at[n] = step(at[i]!, angle);
      grow(n, angles, angle);
    }
  };

  const ring = findRing(m);
  if (ring) {
    const radius = GAP / 2 / Math.sin(Math.PI / ring.length);
    ring.forEach((atom, i) => {
      const angle = (-90 + (360 / ring.length) * i) * DEG;
      at[atom] = { x: radius * Math.cos(angle), y: radius * Math.sin(angle) };
    });
    ring.forEach((atom, i) => {
      const out = (-90 + (360 / ring.length) * i) * DEG;
      const branches = neighbours(m, atom).filter((n) => !at[n]).length;
      const angles = (came: number) => (branches > 1 && came === out ? [out - 30 * DEG, out + 30 * DEG] : [came, came - 60 * DEG, came + 60 * DEG]);
      grow(atom, angles, out);
    });
  } else {
    const chain = longestChain(m);
    chain.forEach((atom, i) => (at[atom] = { x: i * GAP, y: 0 }));
    const turn = (came: number) => [came, came - 90 * DEG, came + 90 * DEG];
    for (const atom of chain) grow(atom, (came) => (came === 0 ? [-90 * DEG, 90 * DEG] : turn(came)), 0);
  }
  return at as Placed[];
}

// "CH3" as pieces, so the page can set the number low.
export function label(atom: Atom): { text: string; low?: boolean }[] {
  const h = atom.hydrogens ?? 0;
  return [{ text: atom.element }, ...(h > 0 ? [{ text: "H" }] : []), ...(h > 1 ? [{ text: String(h), low: true }] : [])];
}

// "C4H10", for checking a string against the formula written beside it.
export function formula(m: Molecule): string {
  const count: Record<string, number> = {};
  for (const a of m.atoms) {
    count[a.element] = (count[a.element] ?? 0) + 1;
    if (a.hydrogens) count.H = (count.H ?? 0) + a.hydrogens;
  }
  const rest = Object.keys(count).filter((e) => e !== "C" && e !== "H").sort();
  return ["C", "H", ...rest].filter((e) => count[e]).map((e) => `${e}${count[e]! > 1 ? count[e] : ""}`).join("");
}
