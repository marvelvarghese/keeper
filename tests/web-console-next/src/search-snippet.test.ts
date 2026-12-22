// KS-3: a search snippet's marked runs, and where a result opens (lib/search-snippet.ts).

import { resultHref, snippetRuns } from "@/lib/search-snippet";

describe("snippet runs", () => {
  it("splits on the markers, matched runs flagged", () => {
    expect(snippetRuns("the \uE000zeppelin\uE001 launch")).toEqual([
      { text: "the ", match: false },
      { text: "zeppelin", match: true },
      { text: " launch", match: false },
    ]);
  });
  it("keeps HTML as text and drops stray or foreign private-use characters", () => {
    expect(snippetRuns("<b>x</b>\uE001 y\uE123")).toEqual([
      { text: "<b>x</b>", match: false },
      { text: " y", match: false },
    ]);
  });
  it("folds line breaks into spaces", () => {
    expect(snippetRuns("a\n\nb")).toEqual([{ text: "a b", match: false }]);
  });
});

describe("where a result opens", () => {
  it("opens at the block when there is one", () => {
    expect(resultHref("/w/acme/p/pg_1", "b1")).toBe("/w/acme/p/pg_1#block-b1");
    expect(resultHref("/w/acme/p/pg_1", null)).toBe("/w/acme/p/pg_1");
  });
});
