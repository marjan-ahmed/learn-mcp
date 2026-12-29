import { describe, expect, it } from "vitest";
import { Picker, pickShort, sourceLabel, type Candidate, type Near } from "../../src/specimen";

const YEARS = [2019, 2023, 2024, 2025];
let next = 1;
const board = (year: number, idea: number): Candidate => ({ question_id: next++, origin: "board", paper_year: year, idea_id: idea, tried: 0 });
const own = (idea: number | null, tried = 0): Candidate => ({ question_id: next++, origin: "slate", paper_year: null, idea_id: idea, tried });
// Eight topics, each with a question from every year and seven of ours.
const topics = () => Array.from({ length: 8 }, (_, t) => [...YEARS.map((y, i) => board(y, t * 20 + i)), ...Array.from({ length: 7 }, (_, i) => own(t * 20 + i))]);

describe("choosing a specimen exam", () => {
  it("takes two board MCQs and three of ours in a topic, from two years, and no idea twice", () => {
    for (let run = 0; run < 50; run++) {
      const picker = new Picker();
      const perYear = new Map<number, number>();
      for (const pool of topics()) {
        const ids = picker.pick("mcq", pool, 5);
        const got = ids.map((id) => pool.find((q) => q.question_id === id)!);
        const real = got.filter((q) => q.origin === "board");
        expect(new Set(ids).size).toBe(5);
        expect(real).toHaveLength(2);
        expect(real[0]!.paper_year).not.toBe(real[1]!.paper_year);
        expect(new Set(got.map((q) => q.idea_id)).size).toBe(5);
        for (const q of real) perYear.set(q.paper_year!, (perYear.get(q.paper_year!) ?? 0) + 1);
      }
      expect(Math.max(...perYear.values())).toBeLessThanOrEqual(4);
    }
  });

  it("makes about one written question in three the board's", () => {
    for (let run = 0; run < 50; run++) {
      const picker = new Picker();
      let real = 0;
      // The MCQs have used the same ideas already, as they do in a real paper.
      picker.pick("mcq", Array.from({ length: 8 }, (_, i) => own(i)), 8);
      for (let slot = 0; slot < 8; slot++) {
        const pool = [board(2024, slot), board(2025, slot), own(slot), own(slot)];
        const [id] = picker.pick("crq", pool, 1);
        if (pool.find((q) => q.question_id === id)!.origin === "board") real++;
      }
      expect(real).toBeGreaterThanOrEqual(2);
      expect(real).toBeLessThanOrEqual(3);
    }
  });

  it("fills the paper with ours when the board's can't be shown", () => {
    const pool = Array.from({ length: 6 }, (_, i) => own(i));
    expect(new Picker().pick("mcq", pool, 5)).toHaveLength(5);
  });

  it("gives questions this student hasn't tried first, and says when there aren't enough", () => {
    const pool = [own(1, 1), own(2, 1), own(3), own(4), own(5)];
    const fresh = pool.slice(2).map((q) => q.question_id);
    expect(new Picker().pick("mcq", pool, 3).sort()).toEqual(fresh.sort());
    expect(new Picker().pick("mcq", pool, 9)).toHaveLength(5);
  });

  it("names the paper a board question came from", () => {
    expect(sourceLabel({ origin: "board", paper_year: 2024, paper_no: 1, paper_question: "4", also_in: ["2026-1-5"] })).toBe("AKU-EB 2024, Paper I, question 4, and again in 2026");
    expect(sourceLabel({ origin: "slate", paper_year: null, paper_no: null, paper_question: null, also_in: [] })).toBe("Slate's own");
  });
});

describe("choosing a short test on one SLO", () => {
  const near = (q: Candidate, distance: number): Near => ({ ...q, distance });

  it("uses every question of the SLO before any neighbour, and mixes the board's with ours", () => {
    for (let run = 0; run < 50; run++) {
      const mcq = [near(board(2023, 1), 0), near(own(1), 0), near(board(2024, 2), 1), near(own(2), 1), near(own(3), 2), near(own(4), 90)];
      const written = [near(own(1), 0), near(board(2025, 2), 1)];
      const got = pickShort({ mcq, written });
      expect(got).toHaveLength(5);
      expect(got.filter((q) => q.distance === 0)).toHaveLength(3);
      // An SLO the student hasn't reached comes last.
      expect(got.some((q) => q.distance === 90)).toBe(false);
    }
  });

  it("keeps the board's to three in five while ours last, and gives new questions first", () => {
    const mcq = [...YEARS.map((y) => near(board(y, 1), 0)), ...Array.from({ length: 4 }, () => near(own(1), 0))];
    expect(pickShort({ mcq, written: [near(board(2023, 1), 0), near(own(1), 0)] }).filter((q) => q.origin === "board")).toHaveLength(3);
    const again = [near(own(1, 2), 0), ...Array.from({ length: 4 }, () => near(own(1), 0))];
    expect(pickShort({ mcq: again, written: [] }).every((q) => q.tried === 0)).toBe(true);
  });
});
