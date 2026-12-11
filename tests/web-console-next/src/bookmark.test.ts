import { isEmptyParagraphBlock, parseBareHttpUrl } from "@/lib/bookmark";

describe("lib/bookmark", () => {
  it("accepts bare http/https URLs and rejects text, whitespace, or non-http schemes", () => {
    expect(parseBareHttpUrl("https://example.com/docs")).toBe("https://example.com/docs");
    expect(parseBareHttpUrl("  http://example.com  ")).toBe("http://example.com/");
    expect(parseBareHttpUrl("check https://example.com")).toBeNull();
    expect(parseBareHttpUrl("javascript:alert(1)")).toBeNull();
    expect(parseBareHttpUrl("not a url")).toBeNull();
    expect(parseBareHttpUrl("")).toBeNull();
  });

  it("identifies empty paragraph blocks", () => {
    expect(isEmptyParagraphBlock({ type: "paragraph", content: [] })).toBe(true);
    expect(isEmptyParagraphBlock({ type: "paragraph", content: [{ text: "   " }] })).toBe(true);
    expect(isEmptyParagraphBlock({ type: "paragraph", content: [{ text: "hello" }] })).toBe(false);
    expect(isEmptyParagraphBlock({ type: "heading", content: [] })).toBe(false);
    expect(isEmptyParagraphBlock(null)).toBe(false);
  });
});
