import path from "node:path";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import * as esbuild from "esbuild";
import {
  blocksToMarkdown,
  markdownToBlocks,
  type MarkdownBlock,
  type MarkdownInlineContent,
  type MarkdownTableContent,
} from "@saas/blocks/markdown";

/** Strip ids recursively so we can compare block structure across round-trips. */
function stripIds(blocks: readonly MarkdownBlock[]): unknown[] {
  return blocks.map((b) => ({
    type: b.type,
    props: b.props ?? {},
    ...(b.content !== undefined ? { content: b.content } : {}),
    children: stripIds(b.children ?? []),
  }));
}

function text(value: string, styles: Record<string, unknown> = {}): MarkdownInlineContent {
  return { type: "text", text: value, styles };
}

describe("@saas/blocks/markdown", () => {
  describe("design §5 row-by-row round-trips", () => {
    it("round-trips paragraph and headings 1–3, clamping ####+ to level 3", () => {
      const blocks: MarkdownBlock[] = [
        { id: "h1", type: "heading", props: { level: 1 }, content: [text("Title")], children: [] },
        { id: "h2", type: "heading", props: { level: 2 }, content: [text("Section")], children: [] },
        { id: "h3", type: "heading", props: { level: 3 }, content: [text("Sub")], children: [] },
        { id: "p1", type: "paragraph", props: {}, content: [text("Body text.")], children: [] },
      ];

      const md = blocksToMarkdown(blocks);
      expect(md).toContain("<!-- id:h1 -->\n# Title");
      expect(md).toContain("<!-- id:h2 -->\n## Section");
      expect(md).toContain("<!-- id:h3 -->\n### Sub");
      expect(md).toContain("<!-- id:p1 -->\nBody text.");

      const roundTripped = markdownToBlocks(md);
      expect(stripIds(roundTripped)).toEqual(stripIds(blocks));

      // #### and ##### read as heading level 3
      const deep = markdownToBlocks("#### Level 4\n\n##### Level 5");
      expect(deep.map((b) => [b.type, b.props?.level])).toEqual([
        ["heading", 3],
        ["heading", 3],
      ]);
    });

    it("round-trips bullet, numbered, and check lists including nested indentation", () => {
      const blocks: MarkdownBlock[] = [
        {
          id: "b1",
          type: "bulletListItem",
          props: {},
          content: [text("Parent bullet")],
          children: [
            {
              id: "b1a",
              type: "bulletListItem",
              props: {},
              content: [text("Nested bullet")],
              children: [],
            },
          ],
        },
        {
          id: "n1",
          type: "numberedListItem",
          props: {},
          content: [text("First")],
          children: [],
        },
        {
          id: "n2",
          type: "numberedListItem",
          props: {},
          content: [text("Second")],
          children: [],
        },
        {
          id: "c1",
          type: "checkListItem",
          props: { checked: false },
          content: [text("Todo item")],
          children: [],
        },
        {
          id: "c2",
          type: "checkListItem",
          props: { checked: true },
          content: [text("Done item")],
          children: [],
        },
      ];

      const md = blocksToMarkdown(blocks);
      expect(md).toContain("<!-- id:b1 -->\n- Parent bullet");
      expect(md).toContain("  <!-- id:b1a -->\n  - Nested bullet");
      expect(md).toContain("<!-- id:n1 -->\n1. First");
      expect(md).toContain("<!-- id:n2 -->\n2. Second");
      expect(md).toContain("<!-- id:c1 -->\n- [ ] Todo item");
      expect(md).toContain("<!-- id:c2 -->\n- [x] Done item");

      const roundTripped = markdownToBlocks(md);
      expect(stripIds(roundTripped)).toEqual(stripIds(blocks));
    });

    it("round-trips toggleListItem as <details><summary>...</summary>...</details>", () => {
      const blocks: MarkdownBlock[] = [
        {
          id: "t1",
          type: "toggleListItem",
          props: {},
          content: [text("Click to expand")],
          children: [
            {
              id: "tp1",
              type: "paragraph",
              props: {},
              content: [text("Hidden details inside.")],
              children: [],
            },
          ],
        },
        {
          id: "t2",
          type: "toggleListItem",
          props: {},
          content: [text("Empty toggle")],
          children: [],
        },
      ];

      const md = blocksToMarkdown(blocks);
      expect(md).toContain("<!-- id:t1 -->\n<details>\n<summary>Click to expand</summary>");
      expect(md).toContain("<!-- id:tp1 -->\nHidden details inside.");
      expect(md).toContain("</details>");

      const roundTripped = markdownToBlocks(md);
      expect(stripIds(roundTripped)).toEqual(stripIds(blocks));
    });

    it("round-trips quote and callout blocks", () => {
      const blocks: MarkdownBlock[] = [
        {
          id: "q1",
          type: "quote",
          props: {},
          content: [text("Simplicity is prerequisite for reliability.")],
          children: [],
        },
        {
          id: "co1",
          type: "callout",
          props: { emoji: "💡" },
          content: [text("Remember to "), text("check", { bold: true }), text(" staging.")],
          children: [],
        },
        {
          id: "co2",
          type: "callout",
          props: { emoji: "⚠️" },
          content: [text("Destructive action.")],
          children: [],
        },
      ];

      const md = blocksToMarkdown(blocks);
      expect(md).toContain("<!-- id:q1 -->\n> Simplicity is prerequisite for reliability.");
      expect(md).toContain("<!-- id:co1 -->\n> [!CALLOUT] 💡 Remember to **check** staging.");
      expect(md).toContain("<!-- id:co2 -->\n> [!CALLOUT] ⚠️ Destructive action.");

      const roundTripped = markdownToBlocks(md);
      expect(stripIds(roundTripped)).toEqual(stripIds(blocks));
    });

    it("round-trips fenced codeBlock with language and divider", () => {
      const blocks: MarkdownBlock[] = [
        {
          id: "code1",
          type: "codeBlock",
          props: { language: "typescript" },
          content: [text("const x = 42;\nconsole.log(x);")],
          children: [],
        },
        {
          id: "div1",
          type: "divider",
          props: {},
          children: [],
        },
      ];

      const md = blocksToMarkdown(blocks);
      expect(md).toContain("<!-- id:code1 -->\n```typescript\nconst x = 42;\nconsole.log(x);\n```");
      expect(md).toContain("<!-- id:div1 -->\n---");

      const roundTripped = markdownToBlocks(md);
      expect(stripIds(roundTripped)).toEqual(stripIds(blocks));
    });

    it("round-trips GFM table (accepting both TableCell and InlineContent[] forms)", () => {
      const tableContent: MarkdownTableContent = {
        type: "tableContent",
        columnWidths: [undefined, undefined],
        headerRows: 1,
        rows: [
          { cells: [[text("Name")], [text("Status")]] },
          { cells: [[text("Keeper")], [text("Live", { bold: true })]] },
        ],
      };

      const blocks: MarkdownBlock[] = [
        { id: "tbl1", type: "table", props: {}, content: tableContent, children: [] },
      ];

      const md = blocksToMarkdown(blocks);
      expect(md).toContain("<!-- id:tbl1 -->\n| Name");
      expect(md).toContain("**Live**");

      const roundTripped = markdownToBlocks(md);
      expect(stripIds(roundTripped)).toEqual(stripIds(blocks));

      // Also verify TableCell object input renders identically
      const cellFormBlock: MarkdownBlock = {
        id: "tbl1",
        type: "table",
        props: {},
        content: {
          type: "tableContent",
          rows: [
            {
              cells: [
                { type: "tableCell", props: {}, content: [text("Name")] },
                { type: "tableCell", props: {}, content: [text("Status")] },
              ],
            },
            {
              cells: [
                { type: "tableCell", props: {}, content: [text("Keeper")] },
                { type: "tableCell", props: {}, content: [text("Live", { bold: true })] },
              ],
            },
          ],
        },
        children: [],
      };
      expect(blocksToMarkdown([cellFormBlock])).toBe(md);
    });

    it("KD-10: writes an inline database as a link to its database page", () => {
      const blocks: MarkdownBlock[] = [
        { id: "db-1", type: "database", props: { databaseId: "pg_0123456789abcdef", viewId: "view_1" }, children: [] },
        { id: "db-2", type: "database", props: { databaseId: "", viewId: "" }, children: [] },
      ];
      const md = blocksToMarkdown(blocks, { pageTitles: { pg_0123456789abcdef: "Tasks" }, includeBlockIds: false });
      expect(md).toContain("[Tasks](keeper://page/pg_0123456789abcdef)");
      expect(md).toContain("<!-- keeper:block type=database -->");
    });

    it("round-trips image, video, file, and bookmark blocks", () => {
      const blocks: MarkdownBlock[] = [
        {
          id: "img1",
          type: "image",
          props: { url: "keeper://file/file_aaa", name: "diagram.png", caption: "" },
          children: [],
        },
        {
          id: "vid1",
          type: "video",
          props: { url: "keeper://file/file_bbb", name: "demo.mp4", caption: "" },
          children: [],
        },
        {
          id: "fil1",
          type: "file",
          props: { url: "keeper://file/file_ccc", name: "spec.pdf", caption: "" },
          children: [],
        },
        {
          id: "bm1",
          type: "bookmark",
          props: { url: "https://example.com/docs", title: "", description: "", siteName: "" },
          children: [],
        },
      ];

      const md = blocksToMarkdown(blocks);
      expect(md).toContain("<!-- id:img1 -->\n![diagram.png](keeper://file/file_aaa)");
      expect(md).toContain("<!-- id:vid1 -->\n[demo.mp4](keeper://file/file_bbb)");
      expect(md).toContain("<!-- id:fil1 -->\n[spec.pdf](keeper://file/file_ccc)");
      expect(md).toContain("<!-- id:bm1 -->\n<https://example.com/docs>");

      const roundTripped = markdownToBlocks(md);
      expect(stripIds(roundTripped)).toEqual(stripIds(blocks));
    });

    it("round-trips inline styles, links, and pageLink, dropping colours and underline", () => {
      const blocks: MarkdownBlock[] = [
        {
          id: "p-inline",
          type: "paragraph",
          props: {},
          content: [
            text("bold", { bold: true }),
            text(" "),
            text("italic", { italic: true }),
            text(" "),
            text("strike", { strike: true }),
            text(" "),
            text("code", { code: true }),
            text(" "),
            {
              type: "link",
              href: "https://keeper.example",
              content: [{ type: "text", text: "site", styles: {} }],
            },
            text(" "),
            { type: "pageLink", props: { pageId: "pg_0123456789abcdef" } },
          ],
          children: [],
        },
      ];

      const md = blocksToMarkdown(blocks, {
        pageTitles: { pg_0123456789abcdef: "Roadmap" },
      });
      expect(md).toContain(
        "**bold** _italic_ ~~strike~~ `code` [site](https://keeper.example) [Roadmap](keeper://page/pg_0123456789abcdef)",
      );

      const roundTripped = markdownToBlocks(md);
      expect(stripIds(roundTripped)).toEqual(stripIds(blocks));

      // Colours and underline are dropped on output and absent on input
      const coloured: MarkdownBlock[] = [
        {
          id: "p-col",
          type: "paragraph",
          props: {},
          content: [
            text("styled", {
              bold: true,
              underline: true,
              textColor: "red",
              backgroundColor: "yellow",
            }),
          ],
          children: [],
        },
      ];
      const colMd = blocksToMarkdown(coloured);
      expect(colMd).toBe("<!-- id:p-col -->\n**styled**");
      const parsedCol = markdownToBlocks(colMd);
      expect(parsedCol[0]?.content).toEqual([text("styled", { bold: true })]);
    });

    it("emits placeholder comments for unknown block types", () => {
      const blocks: MarkdownBlock[] = [
        { id: "unk1", type: "customEmbed", props: { foo: 1 }, children: [] },
      ];
      const md = blocksToMarkdown(blocks);
      expect(md).toBe("<!-- id:unk1 -->\n<!-- keeper:block type=customEmbed -->");
      // Placeholder comment is ignored on input
      expect(markdownToBlocks(md)).toEqual([]);
    });
  });

  describe("columns and the table of contents (KB-2)", () => {
    const layout: MarkdownBlock[] = [
      { id: "toc", type: "tableOfContents", props: {}, children: [] },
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
              { id: "h", type: "heading", props: { level: 2 }, content: [text("Left")], children: [] },
              { id: "p", type: "paragraph", props: {}, content: [text("One")], children: [] },
            ],
          },
          {
            id: "c2",
            type: "column",
            props: { width: 1.5 },
            children: [{ id: "q", type: "paragraph", props: {}, content: [text("Two")], children: [] }],
          },
        ],
      },
      { id: "after", type: "paragraph", props: {}, content: [text("After")], children: [] },
    ];

    it("writes columns one after the other between markers, and [toc]", () => {
      const md = blocksToMarkdown(layout, { includeBlockIds: false });
      expect(md).toBe(
        [
          "[toc]",
          "",
          "<!-- columns -->",
          "",
          "<!-- column -->",
          "",
          "## Left",
          "",
          "One",
          "",
          "<!-- column width=1.5 -->",
          "",
          "Two",
          "",
          "<!-- /columns -->",
          "",
          "After",
        ].join("\n"),
      );
    });

    it("reads them back, with or without block ids", () => {
      expect(stripIds(markdownToBlocks(blocksToMarkdown(layout)))).toEqual(stripIds(layout));
      expect(stripIds(markdownToBlocks(blocksToMarkdown(layout, { includeBlockIds: false })))).toEqual(stripIds(layout));
    });

    it("gives an empty column a paragraph, and one column is just its blocks", () => {
      const two = markdownToBlocks("<!-- columns -->\n\n<!-- column -->\n\nA\n\n<!-- column -->\n\n<!-- /columns -->");
      expect(two[0]?.type).toBe("columnList");
      expect(two[0]?.children?.[1]?.children?.map((b) => b.type)).toEqual(["paragraph"]);
      const one = markdownToBlocks("<!-- columns -->\n\n<!-- column -->\n\nOnly\n\n<!-- /columns -->");
      expect(stripIds(one)).toEqual([{ type: "paragraph", props: {}, content: [text("Only")], children: [] }]);
    });

    it("an unclosed layout runs to the end; stray markers are ignored", () => {
      const open = markdownToBlocks("<!-- columns -->\n\n<!-- column -->\n\nA\n\n<!-- column -->\n\nB");
      expect(open.map((b) => b.type)).toEqual(["columnList"]);
      expect(markdownToBlocks("<!-- column -->\n\n<!-- /columns -->\n\nText").map((b) => b.type)).toEqual(["paragraph"]);
    });

    it("does not nest a layout in a column: an inner open marker is dropped", () => {
      const md = "<!-- columns -->\n\n<!-- column -->\n\n<!-- columns -->\n\nA\n\n<!-- column -->\n\nB\n\n<!-- /columns -->\n\nC";
      const out = markdownToBlocks(md);
      expect(out.map((b) => b.type)).toEqual(["columnList", "paragraph"]);
      expect(out[0]?.children?.map((c) => c.children?.map((b) => b.type))).toEqual([["paragraph"], ["paragraph"]]);
    });
  });

  describe("date mentions (KB-7)", () => {
    it("writes a date mention as its ISO date", () => {
      const md = blocksToMarkdown(
        [{ type: "paragraph", props: {}, content: [text("Due "), { type: "dateMention", props: { date: "2026-12-24", endDate: "", includeTime: false, reminder: "" } }], children: [] }],
        { includeBlockIds: false },
      );
      expect(md).toBe("Due 2026-12-24");
    });
  });

  describe("buttons (KB-6)", () => {
    it("writes a button as [button: label] and reads one back with no actions", () => {
      const md = blocksToMarkdown([{ type: "button", props: { label: "Add task", actions: "[]" } }], { includeBlockIds: false });
      expect(md).toBe("[button: Add task]");
      expect(stripIds(markdownToBlocks(md))).toEqual([{ type: "button", props: { label: "Add task", actions: "" }, children: [] }]);
      // A label cannot close the marker or break the line.
      expect(blocksToMarkdown([{ type: "button", props: { label: "a]\n# b" } }], { includeBlockIds: false })).toBe("[button: a  # b]");
    });
  });

  describe("pieces (KQ-2)", () => {
    const db = `pg_${"1".padStart(32, "0")}`;
    it("writes a piece as a comment that reads back as the same piece", () => {
      const props = { kind: "goal", spec: JSON.stringify({ look: "ring", label: "a -- b > c", of: { db, fn: "count" }, goal: 24 }) };
      const md = blocksToMarkdown([{ type: "piece", props }, { type: "paragraph", content: [{ type: "text", text: "After", styles: {} }] }], { includeBlockIds: false });
      expect(md.split("\n")[0]).toMatch(/^<!-- piece goal \{.*\\u003e c.*\} -->$/);
      expect(stripIds(markdownToBlocks(md))[0]).toEqual({ type: "piece", props, children: [] });
      expect(markdownToBlocks(md)).toHaveLength(2);
    });
    it("drops one whose settings are not a piece's, both ways", () => {
      expect(blocksToMarkdown([{ type: "piece", props: { kind: "goal", spec: "{}" } }], { includeBlockIds: false })).toBe("<!-- keeper:block type=piece -->");
      expect(markdownToBlocks('<!-- piece goal {"goal":1,"onclick":"x"} -->')).toEqual([]);
      expect(markdownToBlocks("<!-- piece goal {nope} -->")).toEqual([]);
    });
  });

  describe("embeds (KB-5)", () => {
    it("writes an embed as its link after a marker, and reads it back; a bare link stays a bookmark", () => {
      const embed: MarkdownBlock = {
        id: "e",
        type: "embed",
        props: { url: "https://youtu.be/dQw4w9WgXcQ", provider: "youtube", embedUrl: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ", height: 0, title: "" },
        children: [],
      };
      const md = blocksToMarkdown([embed], { includeBlockIds: false });
      expect(md).toBe("<!-- embed -->\n<https://youtu.be/dQw4w9WgXcQ>");
      expect(stripIds(markdownToBlocks(md))).toEqual(stripIds([embed]));
      expect(markdownToBlocks("<https://youtu.be/dQw4w9WgXcQ>")[0]?.type).toBe("bookmark");
    });

    it("a link carrying line breaks or angle brackets cannot write blocks into the Markdown (KB-5 review)", () => {
      const url = "https://www.youtube.com/watch?v=dQw4w9WgXcQ&x=>\n\n# Injected\n\n<!-- embed -->\n<https://evil.example/>";
      for (const type of ["embed", "bookmark"]) {
        const md = blocksToMarkdown([{ type, props: { url } }], { includeBlockIds: false });
        expect(md).not.toContain("# Injected");
        expect(markdownToBlocks(md).filter((b) => b.type === "heading")).toEqual([]);
      }
      // A clean bookmark is unchanged.
      expect(blocksToMarkdown([{ type: "bookmark", props: { url: "https://example.com/a" } }], { includeBlockIds: false })).toBe("<https://example.com/a>");
    });

    it("an agent cannot embed a link off the allow-list, nor smuggle a frame URL", () => {
      expect(markdownToBlocks("<!-- embed -->\n<https://evil.test/x>")[0]?.type).toBe("bookmark");
      const forged: MarkdownBlock = { type: "embed", props: { url: "https://evil.test/", embedUrl: "https://evil.test/" } };
      expect(blocksToMarkdown([forged], { includeBlockIds: false })).toBe("<!-- keeper:block type=embed -->");
      // The frame URL comes from the table, never from the Markdown.
      const parsed = markdownToBlocks("<!-- embed -->\n<https://www.youtube.com/watch?v=dQw4w9WgXcQ>")[0];
      expect(parsed?.props?.embedUrl).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
    });
  });

  describe("synced blocks (KB-4)", () => {
    const id = "syn_0123456789abcdef0123456789abcdef";
    it("writes a synced block's content between markers naming it, or says the reader may not see it", () => {
      const seen: MarkdownBlock = {
        id: "s",
        type: "syncedBlock",
        props: { syncedId: id },
        syncedContent: [{ id: "x", type: "paragraph", props: {}, content: [text("Shared")], children: [] }],
      };
      expect(blocksToMarkdown([seen], { includeBlockIds: false })).toBe(`<!-- synced ${id} -->\n\nShared\n\n<!-- /synced -->`);
      const hidden: MarkdownBlock = { id: "s", type: "syncedBlock", props: { syncedId: id }, syncedAccess: "none" };
      expect(blocksToMarkdown([hidden], { includeBlockIds: false })).toBe(`<!-- synced ${id} no-access -->\n\n<!-- /synced -->`);
      // A malformed id is not echoed.
      expect(blocksToMarkdown([{ type: "syncedBlock", props: { syncedId: "syn_<x>" } }], { includeBlockIds: false })).toBe(
        "<!-- keeper:block type=syncedBlock -->",
      );
    });

    it("reads a marked region back as a reference only: its content belongs to the synced block", () => {
      const md = `Before\n\n<!-- synced ${id} -->\n\nShared\n\n# Not mine\n\n<!-- /synced -->\n\nAfter`;
      expect(stripIds(markdownToBlocks(md))).toEqual([
        { type: "paragraph", props: {}, content: [text("Before")], children: [] },
        { type: "syncedBlock", props: { syncedId: id }, children: [] },
        { type: "paragraph", props: {}, content: [text("After")], children: [] },
      ]);
    });
  });

  describe("equations (KB-3)", () => {
    it("writes a block equation in $$ fences and an inline one in $…$, and reads both back", () => {
      const blocks: MarkdownBlock[] = [
        { id: "e", type: "equation", props: { latex: "\\frac{a}{b} = \\{x \\mid x_1\\}" }, children: [] },
        {
          id: "p",
          type: "paragraph",
          props: {},
          content: [text("Energy "), { type: "inlineEquation", props: { latex: "E = mc^2" } }, text(" holds.")],
          children: [],
        },
      ];
      const md = blocksToMarkdown(blocks, { includeBlockIds: false });
      expect(md).toBe("$$\n\\frac{a}{b} = \\{x \\mid x_1\\}\n$$\n\nEnergy $E = mc^2$ holds.");
      expect(stripIds(markdownToBlocks(md))).toEqual(stripIds(blocks));
      expect(stripIds(markdownToBlocks(blocksToMarkdown(blocks)))).toEqual(stripIds(blocks));
    });

    it("leaves prices as text: $…$ with a space inside its edge is not an equation", () => {
      const out = markdownToBlocks("It costs $5 and $10 today.");
      const content = out[0]?.content as MarkdownInlineContent[];
      expect(content.some((c) => c.type === "inlineEquation")).toBe(false);
      expect(content.map((c) => (c as { text?: string }).text ?? "").join("")).toBe("It costs $5 and $10 today.");
    });

    it("writes an inline equation as one trimmed line, so it cannot break the paragraph (KB-3 review)", () => {
      const blocks: MarkdownBlock[] = [
        {
          id: "p",
          type: "paragraph",
          props: {},
          content: [text("a "), { type: "inlineEquation", props: { latex: " x\n\n# h\n- list " } }, text(" b")],
          children: [],
        },
      ];
      const back = markdownToBlocks(blocksToMarkdown(blocks, { includeBlockIds: false }));
      expect(back.map((b) => b.type)).toEqual(["paragraph"]);
      expect((back[0]?.content as MarkdownInlineContent[]).find((c) => c.type === "inlineEquation")).toEqual({
        type: "inlineEquation",
        props: { latex: "x # h - list" },
      });
    });

    it("keeps a literal dollar in text through a round trip", () => {
      const blocks: MarkdownBlock[] = [{ id: "p", type: "paragraph", props: {}, content: [text("Pay $5 now")], children: [] }];
      const back = markdownToBlocks(blocksToMarkdown(blocks));
      const content = back[0]?.content as MarkdownInlineContent[];
      expect(content.map((c) => (c as { text?: string }).text ?? "").join("")).toBe("Pay $5 now");
    });
  });

  describe("block id comments", () => {
    it("precedes every block with its id comment on output and assigns fresh ids on input", () => {
      const original: MarkdownBlock[] = [
        { id: "old-1", type: "paragraph", props: {}, content: [text("Alpha")], children: [] },
        { id: "old-2", type: "paragraph", props: {}, content: [text("Beta")], children: [] },
      ];

      const md = blocksToMarkdown(original);
      expect(md).toContain("<!-- id:old-1 -->");
      expect(md).toContain("<!-- id:old-2 -->");

      let seq = 0;
      const parsed = markdownToBlocks(md, { idGenerator: () => `new-${++seq}` });
      expect(parsed.map((b) => b.id)).toEqual(["new-1", "new-2"]);
      expect(parsed.some((b) => b.id === "old-1" || b.id === "old-2")).toBe(false);
    });
  });

  describe("200-block page round-trip", () => {
    it("preserves structure across 200 mixed blocks", () => {
      const blocks: MarkdownBlock[] = [];
      for (let i = 0; i < 200; i += 1) {
        const mod = i % 10;
        const id = `blk-${i}`;
        if (mod === 0) {
          blocks.push({
            id,
            type: "heading",
            props: { level: (i % 3) + 1 },
            content: [text(`Heading ${i}`)],
            children: [],
          });
        } else if (mod === 1) {
          blocks.push({
            id,
            type: "paragraph",
            props: {},
            content: [
              text(`Paragraph ${i} with `),
              text("bold", { bold: true }),
              text(" and "),
              { type: "pageLink", props: { pageId: `pg_${i}` } },
            ],
            children: [],
          });
        } else if (mod === 2) {
          blocks.push({
            id,
            type: "bulletListItem",
            props: {},
            content: [text(`Bullet ${i}`)],
            children: [],
          });
        } else if (mod === 3) {
          blocks.push({
            id,
            type: "numberedListItem",
            props: {},
            content: [text(`Numbered ${i}`)],
            children: [],
          });
        } else if (mod === 4) {
          blocks.push({
            id,
            type: "checkListItem",
            props: { checked: i % 2 === 0 },
            content: [text(`Check ${i}`)],
            children: [],
          });
        } else if (mod === 5) {
          blocks.push({
            id,
            type: "quote",
            props: {},
            content: [text(`Quote ${i}`)],
            children: [],
          });
        } else if (mod === 6) {
          blocks.push({
            id,
            type: "callout",
            props: { emoji: "💡" },
            content: [text(`Callout ${i}`)],
            children: [],
          });
        } else if (mod === 7) {
          blocks.push({
            id,
            type: "codeBlock",
            props: { language: "ts" },
            content: [text(`const n${i} = ${i};`)],
            children: [],
          });
        } else if (mod === 8) {
          blocks.push({
            id,
            type: "divider",
            props: {},
            children: [],
          });
        } else {
          blocks.push({
            id,
            type: "bookmark",
            props: {
              url: `https://example.com/item/${i}`,
              title: "",
              description: "",
              siteName: "",
            },
            children: [],
          });
        }
      }

      const md = blocksToMarkdown(blocks);
      const roundTripped = markdownToBlocks(md);
      expect(roundTripped).toHaveLength(200);
      expect(stripIds(roundTripped)).toEqual(stripIds(blocks));
    });
  });

  describe("workerd bundle & zero-DOM / zero-BlockNote guarantee", () => {
    it("bundles for workerd without BlockNote or DOM and executes with no DOM globals", async () => {
      const entry = path.resolve(
        process.cwd(),
        "../../packages/blocks/src/markdown.ts",
      );

      const built = await esbuild.build({
        entryPoints: [entry],
        bundle: true,
        write: false,
        format: "cjs",
        platform: "neutral",
        conditions: ["workerd", "worker", "browser", "module", "import"],
        mainFields: ["module", "main"],
        target: "es2022",
      });

      expect(built.errors).toEqual([]);
      const code = built.outputFiles[0]?.text ?? "";
      expect(code.length).toBeGreaterThan(0);

      // Must not pull in BlockNote or ProseMirror
      expect(code).not.toContain("@blocknote");
      expect(code).not.toContain("prosemirror");

      // Execute inside a minimal workerd-like sandbox with NO DOM globals
      const moduleObj = { exports: {} as Record<string, unknown> };
      const sandbox = vm.createContext({
        module: moduleObj,
        exports: moduleObj.exports,
        crypto: webcrypto,
        URL,
        TextEncoder,
        TextDecoder,
      });

      vm.runInContext(code, sandbox);

      const mod = moduleObj.exports as {
        blocksToMarkdown: typeof blocksToMarkdown;
        markdownToBlocks: typeof markdownToBlocks;
      };
      expect(typeof mod.blocksToMarkdown).toBe("function");
      expect(typeof mod.markdownToBlocks).toBe("function");

      const sample: MarkdownBlock[] = [
        {
          id: "w1",
          type: "heading",
          props: { level: 2 },
          content: [text("Workerd check")],
          children: [],
        },
        {
          id: "w2",
          type: "paragraph",
          props: {},
          content: [text("Runs with "), text("zero DOM", { bold: true })],
          children: [],
        },
      ];

      const md = mod.blocksToMarkdown(sample);
      expect(md).toBe(
        "<!-- id:w1 -->\n## Workerd check\n\n<!-- id:w2 -->\nRuns with **zero DOM**",
      );
      const parsed = mod.markdownToBlocks(md);
      expect(stripIds(parsed)).toEqual(stripIds(sample));
      expect(parsed[0]?.id).toBeTruthy();
      expect(parsed[0]?.id).not.toBe("w1");
    });
  });
});
