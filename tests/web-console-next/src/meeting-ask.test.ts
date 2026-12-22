import { answerParts, askFailure } from "@/lib/meetings/ask";

const source = { n: 1, meetingId: "mtg_1", pageId: "pg_1", title: "Pricing", date: "2026-12-16" };

describe("ask your meetings (KG-17)", () => {
  it("links only the numbers that name a source; everything else stays text", () => {
    expect(answerParts("Ship Friday [1]. See [2] or [x](https://evil.example).", [source])).toEqual([
      { text: "Ship Friday " },
      { source },
      { text: ". See [2] or [x](https://evil.example)." },
    ]);
    expect(answerParts("Nothing on that.", [])).toEqual([{ text: "Nothing on that." }]);
  });

  it("says when questions are not set up", () => {
    expect(askFailure({ code: "llm_not_configured" })).toContain("aren't set up");
    expect(askFailure({ code: "rate_limited" })).toContain("Too many");
    expect(askFailure(new Error("x"))).toContain("Try again");
    expect(askFailure(null)).toContain("Try again");
  });
});
