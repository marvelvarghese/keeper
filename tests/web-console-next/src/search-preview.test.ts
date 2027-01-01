import type { SketchLine } from "@web-console-next/lib/page-sketch";
import { headingOf, lineOfMatch, markWords, searchWords } from "@web-console-next/lib/search-preview";

const line = (id: string, text: string, kind: SketchLine["kind"] = "text"): SketchLine => ({ id, kind, text, level: kind === "heading" ? 2 : 0, depth: 0, done: false });
const page = [line("a", "Before we start"), line("h1", "Prices", "heading"), line("b", "The middle plan is the one to show."), line("h2", "Later", "heading"), line("c", "Show the middle price first.")];

describe("the page beside a search (KL-4)", () => {
  it("takes the words of a search, without signs and single letters", () => {
    expect(searchWords('  "Middle plan", a  plan? ')).toEqual(["middle", "plan"]);
    expect(searchWords("…")).toEqual([]);
    expect(searchWords("part 9")).toEqual(["part", "9"]);
  });

  it("marks a word where one begins with it, whatever its case, and takes signs as they are", () => {
    expect(markWords("Plan B, replan, plans", ["plan"])).toEqual([
      { text: "Plan", match: true },
      { text: " B, replan, ", match: false },
      { text: "plan", match: true },
      { text: "s", match: false },
    ]);
    expect(markWords("C++ and c", ["c++"])[0]).toEqual({ text: "C++", match: true });
    expect(markWords("Été", ["ét"])[0]).toEqual({ text: "Ét", match: true });
    expect(markWords("", ["plan"])).toEqual([]);
    expect(markWords("As it is", [])).toEqual([{ text: "As it is", match: false }]);
  });

  it("goes to the block the server named, or to the line with the most of the words", () => {
    expect(lineOfMatch(page, "c", ["middle"])).toBe(4);
    expect(lineOfMatch(page, null, ["middle", "price"])).toBe(4);
    expect(lineOfMatch(page, "gone", ["plan"])).toBe(2);
    expect(lineOfMatch(page, null, ["nothing"])).toBe(-1);
  });

  it("names the heading a block is under", () => {
    expect(headingOf(page, "b")).toBe("Prices");
    expect(headingOf(page, "h2")).toBe("Later");
    expect(headingOf(page, "a")).toBeNull();
    expect(headingOf(page, "gone")).toBeNull();
    expect(headingOf(page, null)).toBeNull();
  });
});
