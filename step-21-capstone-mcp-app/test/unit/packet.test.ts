import { describe, expect, it } from "vitest";
import { answerRule, packetText, sloWording, sloWordingRule, wantsDrawing, wantsFlowchart, type PacketRow } from "../../src/packet";

const row: PacketRow = {
  code: "1.1.1", text: "Made up", official_text: null, command_word: "define", level: "remember", depth_note: null, examined: true, level_code: "ssc", rule: null,
  coverage: "full", body: { passages: [{ text: "Made up.", citation: { book: "Made-up Book", chapter: "One", pages: "1" } }] },
  errors: [], questions: [], asked: null, can_test: false, ends_topic: null, structures: [], nearest: null,
};

describe("answerRule", () => {
  it("rules out extras, and says when there is no practice question", () => {
    expect(answerRule(row)).toContain("no quiz, question or mark scheme of your own");
    expect(answerRule(row)).toContain("Slate has no practice question for this SLO yet");
    expect(answerRule({ ...row, questions: ["MCQ (1)"] })).toContain("Slate has: MCQ (1). Get one with practice_question");
  });

  it("labels what it explains when an SLO has no approved passage, and still sets no test on it", () => {
    const rule = answerRule({ ...row, coverage: "not_covered", body: null, can_test: true });
    expect(rule).toContain("Begin the answer by saying that, and name the source in nearest_source");
    expect(rule).toContain("Start that part with 'Not from your book', give no Source line");
    // Asked to draw first, as an SLO with pages is. Told it "may", it drew neither in the live try.
    const understand = answerRule({ ...row, level: "understand", coverage: "not_covered", body: null });
    expect(understand).toMatch(/^This SLO asks for understanding.*First, before you write anything, call draw_for_slo.*from_book false/);
    expect(rule).not.toContain("draw_for_slo");
    expect(rule).toContain("Don't write a quiz, question or mark scheme");
    expect(rule).not.toContain("mock_paper");
    // With passages, they are all there is.
    expect(answerRule(row)).toContain("Use only these passages");
    expect(answerRule(row)).not.toContain("Not from your book");
  });

  it("gives the count and its years for the first line, as the past only, and says nothing without a record", () => {
    const rule = answerRule({ ...row, asked: { times: 4, years: [2026, 2025, 2023], paper1: 3, paper2: 1, papers: 5 } });
    expect(rule).toContain('"Came in 3 of the 5 past papers counted (2026, 2025, 2023): 3 MCQs in Paper I, 1 written question or part in Paper II."');
    expect(rule).toContain("never a prediction");
    expect(answerRule(row)).not.toContain("past papers");
  });

  it("sends the next question to Slate too, with pages or without", () => {
    for (const r of [row, { ...row, coverage: "not_covered" as const, body: null }]) expect(answerRule(r)).toContain("another study question in this chat, in any subject, call Slate again before you answer");
  });

  it("offers one or two questions after a single SLO, never a test, and only on what the board examines", () => {
    expect(answerRule(row)).not.toContain("one or two questions");
    const rule = answerRule({ ...row, can_test: true });
    expect(rule).toContain("one or two questions on this SLO, never a full test");
    // Practice is written fresh with the specimen-formula skill, and offered once.
    expect(rule).toContain("call practice_question with slo 1.1.1 and the kind they want");
    expect(rule).toContain("specimen-formula skill");
    expect(rule.match(/practice_question/g)).toHaveLength(1);
    expect(rule).not.toContain("short test");
    expect(answerRule({ ...row, can_test: true, questions: ["MCQ (1)"] })).toContain("call practice_question with slo 1.1.1");
    expect(answerRule({ ...row, can_test: true, coverage: "not_covered", body: null })).not.toContain("one or two questions");
  });

  it("makes the short test the next step after a topic's last SLO, unless the student skipped one", () => {
    const last = { ...row, can_test: true, ends_topic: 1 };
    expect(answerRule(last)).toContain("the short test on topic 1 comes next and that they can skip it");
    expect(answerRule(last)).toContain("call mock_paper with topic 1 and short");
    expect(answerRule(last)).toContain("set_my_profile with skip_topic_test true");
    expect(answerRule(last, true)).toContain("don't offer its short test");
    expect(answerRule(last, true)).not.toContain("comes next");
  });

  it("asks for notes, and for a designed drawing where the SLO asks for understanding", () => {
    expect(answerRule(row)).toContain("like good revision notes");
    expect(answerRule(row)).toContain("'Source:'");
    expect(answerRule(row)).toContain("If the student asks for a drawing, call drawing_guide");
    expect(answerRule({ ...row, level: "understand" })).toContain("First, before you write anything, call draw_for_slo");
  });

  it("draws only what has something to see, whatever level the syllabus gives it", () => {
    const wants = (text: string, level = "understand") => wantsDrawing({ text, level });
    for (const text of ["How enzymes work as the body's catalysts.", "Water's unusual behaviour and why it matters.", "How iron rusts, as an example of corrosion.", "Show how the Haber process makes ammonia."]) expect(wants(text), text).toBe(true);
    for (const text of ["Examples of enzymes used in industry.", "Why nucleic acids matter.", "Where acids and bases are used.", "How isotopes are used in dating, power and medicine.", "Ways to control air pollution."]) expect(wants(text), text).toBe(false);
    expect(wants("What a catalyst is.", "remember")).toBe(false);
    expect(wantsFlowchart({ text: "Draw a flow chart of sewage treatment.", depth_note: null })).toBe(true);
    expect(wantsFlowchart({ text: "How treating raw water is like treating sewage.", depth_note: null })).toBe(false);
  });

  it("asks for one drawing, because the card has one place for it", () => {
    const rule = answerRule({ ...row, command_word: "state" });
    expect(answerRule({ ...row, level: "understand" })).toContain("yours goes there, so don't send a second one and don't call draw_visual");
    expect(rule).not.toContain("draw_for_slo with");
    expect(rule).toContain("Lay the explanation out");
    expect(rule).not.toContain("the standard one");
    expect(answerRule({ ...row, command_word: "calculate" })).toContain("use the standard one");
  });
});

describe("SLO wording", () => {
  it("says it is Slate's short version, with the depth, until AKU-EB's own words are allowed", () => {
    const line = sloWording({ text: "The meaning of equilibrium.", depth_note: "As a dynamic state.", official_text: null });
    expect(line).toBe("The meaning of equilibrium. Depth: As a dynamic state. (Slate's short version, not AKU-EB's own words)");
    expect(sloWordingRule({ official_text: null })).toContain("Never present it as the board's wording");
    expect(sloWordingRule({ official_text: null })).toContain("quote the SLO from that file word for word");
  });

  it("shows AKU-EB's own words alone, and tells the assistant not to touch them", () => {
    const official = "define chemical equilibrium as a dynamic state in a reversible reaction;";
    expect(sloWording({ text: "Short.", depth_note: "Depth.", official_text: official })).toBe(`${official} (AKU-EB's wording)`);
    expect(sloWordingRule({ official_text: official })).toContain("word for word. Never shorten, reword or add");
    const text = packetText({ ...row, official_text: official });
    expect(text).toContain(`SLO 1.1.1: ${official} (AKU-EB's wording) (full)`);
    expect(text).not.toContain("Short.");
  });
});
