import { expect, it } from "vitest";
import { nameChapters, type Passage } from "../../scripts/ingest/text";

const at = (page: number): Passage => ({ chapter: "Self-Assessment", section: "", page_from: page, page_to: page + 1, text: "x", tokens: 1 });

it("names the chapter of each passage, and both when it crosses into the next", () => {
  const chapters = [{ page: 5, title: "1. First" }, { page: 9, title: "2. Second" }];
  expect(nameChapters([at(2), at(5), at(8), at(9), at(40)], chapters).map((p) => p.chapter)).toEqual(["", "1. First", "1. First / 2. Second", "2. Second", "2. Second"]);
});

it("keeps the headings' names for a book with no list", () => {
  expect(nameChapters([at(2)], [])[0]!.chapter).toBe("Self-Assessment");
});
