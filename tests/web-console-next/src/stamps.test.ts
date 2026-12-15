import { segmentAt, stampFromHref } from "@web-console-next/lib/meetings/stamps";

describe("KG-26: times in the notes", () => {
  it("reads #t=mm:ss links, and nothing else", () => {
    expect(stampFromHref("#t=00:41")).toBe(41_000);
    expect(stampFromHref("#t=112:03")).toBe(6_723_000);
    expect(stampFromHref("#t=1:99")).toBeNull();
    expect(stampFromHref("https://x.dev/#t=00:41")).toBeNull();
    expect(stampFromHref(null)).toBeNull();
  });

  it("finds the line that holds the moment", () => {
    const segments = [
      { seq: 0, startMs: 0 },
      { seq: 1, startMs: 30_000 },
      { seq: 2, startMs: 41_400 },
      { seq: 3, startMs: 65_000 },
    ];
    expect(segmentAt(segments, 41_000)).toBe(2); // within its second
    expect(segmentAt(segments, 50_000)).toBe(2);
    expect(segmentAt(segments, 0)).toBe(0);
    expect(segmentAt(segments, 999_000)).toBe(3);
    expect(segmentAt([], 1000)).toBeNull();
  });
});
