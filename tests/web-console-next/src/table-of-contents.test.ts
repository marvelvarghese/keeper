import { tableOfContents, tocIndent } from "@/lib/table-of-contents";

describe("lib/table-of-contents", () => {
  const doc = [
    { id: "h1", type: "heading", props: { level: 1 }, content: [{ type: "text", text: "Plan " }], children: [] },
    { id: "p1", type: "paragraph", props: {}, content: [{ type: "text", text: "Body" }], children: [] },
    {
      id: "cl",
      type: "columnList",
      props: {},
      children: [
        {
          id: "c1",
          type: "column",
          props: { width: 1 },
          children: [
            { id: "h2", type: "heading", props: { level: 2 }, content: [{ type: "text", text: "Left" }], children: [] },
          ],
        },
        {
          id: "c2",
          type: "column",
          props: { width: 1 },
          children: [
            {
              id: "h3",
              type: "heading",
              props: { level: 3 },
              content: [{ type: "link", href: "https://x.test", content: [{ type: "text", text: "Right" }] }],
              children: [],
            },
          ],
        },
      ],
    },
    { id: "h4", type: "heading", props: { level: 4 }, content: "Deep", children: [] },
    { id: "h5", type: "heading", props: { level: 2 }, content: [{ type: "text", text: "   " }], children: [] },
  ];

  it("lists headings 1 to 3 in reading order, columns included, skipping empty and deeper ones", () => {
    expect(tableOfContents(doc)).toEqual([
      { id: "h1", level: 1, text: "Plan" },
      { id: "h2", level: 2, text: "Left" },
      { id: "h3", level: 3, text: "Right" },
    ]);
  });

  it("is empty for a page with no headings or a bad document", () => {
    expect(tableOfContents([])).toEqual([]);
    expect(tableOfContents(null)).toEqual([]);
  });

  it("indents 12px per level below the top heading level used", () => {
    const entries = tableOfContents(doc);
    expect(entries.map((e) => tocIndent(e, entries))).toEqual([0, 12, 24]);
    const onlyTwos = [{ id: "a", level: 2 as const, text: "A" }, { id: "b", level: 3 as const, text: "B" }];
    expect(onlyTwos.map((e) => tocIndent(e, onlyTwos))).toEqual([0, 12]);
  });
});
