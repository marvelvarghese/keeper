import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Y from "yjs";
import {
  BLOCKS_SCHEMA_VERSION,
  KEEPER_BLOCK_TYPES,
  KEEPER_INLINE_TYPES,
  KEEPER_STYLE_TYPES,
  keeperSchemaMismatches,
  schemaShape,
  type SchemaLike,
} from "@saas/blocks/schema";
import { keeperServerSchema } from "@saas/blocks/server";
import { createDocEditor, getEditor } from "@pages-worker/doc/editor";

// KB-1: one schema. The browser editor (web-console-next's
// `components/editor/schema.tsx`) and pages-worker's server editor are both
// built from `@saas/blocks`; this suite loads BOTH real schemas and fails
// when a block, inline content or style type is in one and not the other.
//
// The app's module is imported through a specifier held in a variable, so
// this package's `tsc` does not follow it into the app (TSX, its own path
// aliases); jest resolves it at run time through `moduleNameMapper`.

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_SCHEMA_MODULE = "@web-console-next/components/editor/schema";

interface EditorLike {
  editor: { schema: SchemaLike; pmSchema: { nodes: Record<string, unknown>; marks: Record<string, unknown> } };
}

async function loadAppSchema(): Promise<SchemaLike> {
  const mod = (await import(APP_SCHEMA_MODULE)) as { keeperAppSchema: SchemaLike };
  return mod.keeperAppSchema;
}

async function serverEditorFor(schema: unknown): Promise<EditorLike> {
  return (await createDocEditor(schema)) as unknown as EditorLike;
}

function names(obj: Record<string, unknown>): string[] {
  return Object.keys(obj).sort();
}

describe("one editor schema (KB-1)", () => {
  it("the server editor pages-worker converts with is built from @saas/blocks", async () => {
    const editor = (await getEditor()) as unknown as EditorLike;
    const schema = editor.editor.schema;
    expect(names(schema.blockSchema)).toEqual([...KEEPER_BLOCK_TYPES]);
    expect(names(schema.inlineContentSchema)).toEqual([...KEEPER_INLINE_TYPES]);
    expect(names(schema.styleSchema)).toEqual([...KEEPER_STYLE_TYPES]);
    expect(keeperSchemaMismatches(schema)).toEqual([]);
    expect(schemaShape(schema)).toEqual(schemaShape(keeperServerSchema));
  });

  it("the browser editor's schema is the server's: same types, props and content kinds", async () => {
    const app = await loadAppSchema();
    expect(keeperSchemaMismatches(app)).toEqual([]);
    expect(names(app.blockSchema)).toEqual(names(keeperServerSchema.blockSchema));
    expect(names(app.inlineContentSchema)).toEqual(names(keeperServerSchema.inlineContentSchema));
    expect(names(app.styleSchema)).toEqual(names(keeperServerSchema.styleSchema));
    expect(schemaShape(app)).toEqual(schemaShape(keeperServerSchema));
  });

  it("both build the same ProseMirror node and mark types (what y-prosemirror keeps or deletes)", async () => {
    const server = (await getEditor()) as unknown as EditorLike;
    const app = await serverEditorFor(await loadAppSchema());
    expect(names(app.editor.pmSchema.nodes)).toEqual(names(server.editor.pmSchema.nodes));
    expect(names(app.editor.pmSchema.marks)).toEqual(names(server.editor.pmSchema.marks));
  });

  it("both give every node the same content expression and group (the columns from xl-multi-column included)", async () => {
    type Nodes = Record<string, { spec: { content?: string; group?: string } }>;
    const server = (await getEditor()) as unknown as EditorLike;
    const app = await serverEditorFor(await loadAppSchema());
    const exprs = (nodes: Nodes) =>
      Object.fromEntries(Object.keys(nodes).sort().map((n) => [n, [nodes[n]!.spec.content ?? "", nodes[n]!.spec.group ?? ""]]));
    expect(exprs(app.editor.pmSchema.nodes as Nodes)).toEqual(exprs(server.editor.pmSchema.nodes as Nodes));
  });

  it(`the shape is the one pinned for BLOCKS_SCHEMA_VERSION ${BLOCKS_SCHEMA_VERSION} (change the shape, bump the version)`, () => {
    const file = join(__dirname, "fixtures", `schema-shape-v${BLOCKS_SCHEMA_VERSION}.json`);
    const pinned = JSON.parse(readFileSync(file, "utf8")) as unknown;
    expect(schemaShape(keeperServerSchema)).toEqual(pinned);
  });

  describe("the check fails when the two differ", () => {
    const base = (): SchemaLike => ({
      blockSchema: { ...keeperServerSchema.blockSchema },
      inlineContentSchema: { ...keeperServerSchema.inlineContentSchema },
      styleSchema: { ...keeperServerSchema.styleSchema },
    });

    it("a block type in the editor that is not declared", () => {
      const s = base();
      s.blockSchema["mermaid"] = { propSchema: {}, content: "none" };
      expect(keeperSchemaMismatches(s)).toEqual([
        'block type "mermaid" is in the schema but not declared in @saas/blocks',
      ]);
    });

    it("a declared block type the editor lacks", () => {
      const s = base();
      delete s.blockSchema["callout"];
      expect(keeperSchemaMismatches(s)).toEqual([
        'block type "callout" is declared in @saas/blocks but missing from the schema',
      ]);
    });

    it("an inline content type on one side only", () => {
      const s = base();
      delete s.inlineContentSchema["pageLink"];
      s.inlineContentSchema["emoji"] = { type: "emoji", propSchema: {}, content: "none" };
      expect(keeperSchemaMismatches(s)).toEqual([
        'inline content type "pageLink" is declared in @saas/blocks but missing from the schema',
        'inline content type "emoji" is in the schema but not declared in @saas/blocks',
      ]);
    });

    it("a Keeper block whose props differ from its declaration", () => {
      const s = base();
      const callout = s.blockSchema["callout"]!;
      s.blockSchema["callout"] = { ...callout, propSchema: { ...callout.propSchema, emoji: { default: "!" } } };
      expect(keeperSchemaMismatches(s)).toHaveLength(1);
      expect(keeperSchemaMismatches(s)[0]).toMatch(/^block "callout" props/);
    });

    it("a code block with another default language", () => {
      const s = base();
      s.blockSchema["codeBlock"] = { propSchema: { language: { default: "text" } }, content: "inline" };
      expect(keeperSchemaMismatches(s)).toEqual([
        'codeBlock\'s default language is "text", declared "javascript"',
      ]);
    });
  });

  it("every block, inline and style type survives a server round trip through Yjs", async () => {
    const editor = await getEditor();
    const text = (t: string, styles: Record<string, unknown> = {}) => ({ type: "text", text: t, styles });
    const blocks: Array<Record<string, unknown>> = [
      {
        type: "paragraph",
        content: [
          text("plain "),
          text("bold", { bold: true }),
          text("italic", { italic: true }),
          text("underline", { underline: true }),
          text("strike", { strike: true }),
          text("code", { code: true }),
          text("red", { textColor: "red" }),
          text("yellow", { backgroundColor: "yellow" }),
          { type: "link", href: "https://example.com", content: [text("a link")] },
          { type: "pageLink", props: { pageId: "pg_11111111111111111111111111111111" } },
          { type: "mention", props: { userId: "usr_22222222222222222222222222222222" } },
          { type: "inlineEquation", props: { latex: "x^2" } },
          { type: "dateMention", props: { date: "2026-12-24", endDate: "", includeTime: false, reminder: "" } },
        ],
      },
      { type: "heading", props: { level: 2 }, content: "Heading" },
      { type: "quote", content: "Quote" },
      { type: "bulletListItem", content: "Bullet" },
      { type: "numberedListItem", content: "Numbered" },
      { type: "checkListItem", props: { checked: true }, content: "Done" },
      { type: "toggleListItem", content: "Toggle", children: [{ type: "paragraph", content: "Inside" }] },
      { type: "codeBlock", props: { language: "mermaid" }, content: "graph TD; A-->B" },
      { type: "divider" },
      {
        type: "table",
        content: { type: "tableContent", rows: [{ cells: [[text("a")], [text("b")]] }] },
      },
      { type: "image", props: { url: "https://example.com/a.png", name: "a.png" } },
      { type: "video", props: { url: "https://example.com/a.mp4", name: "a.mp4" } },
      { type: "audio", props: { url: "https://example.com/a.mp3", name: "a.mp3" } },
      { type: "file", props: { url: "https://example.com/a.pdf", name: "a.pdf" } },
      { type: "callout", props: { emoji: "🚀", backgroundColor: "blue" }, content: "Callout" },
      { type: "bookmark", props: { url: "https://example.com", title: "Example", siteName: "Example" } },
      { type: "database", props: { databaseId: "pg_33333333333333333333333333333333", viewId: "view_44444444444444444444444444444444" } },
      { type: "tableOfContents" },
      { type: "syncedBlock", props: { syncedId: "syn_55555555555555555555555555555555" } },
      { type: "button", props: { label: "Add task", actions: '[{"type":"open_url","url":"https://example.com/"}]' } },
      { type: "piece", props: { kind: "header", spec: '{"look":"band","tone":"orange"}' } },
      { type: "embed", props: { url: "https://youtu.be/dQw4w9WgXcQ", provider: "youtube", embedUrl: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ", height: 405, title: "A talk" } },
      { type: "equation", props: { latex: "\\int_0^1 x\\,dx" } },
      {
        type: "columnList",
        children: [
          { type: "column", props: { width: 1.5 }, children: [{ type: "heading", props: { level: 3 }, content: "Left" }] },
          { type: "column", props: { width: 0.5 }, children: [{ type: "paragraph", content: "Right" }] },
        ],
      },
    ];

    const doc = new Y.Doc();
    editor.blocksToYXmlFragment(blocks, doc.getXmlFragment("document"));
    // Read back from a copy, as merge.ts does.
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
    const out = editor.yXmlFragmentToBlocks(copy.getXmlFragment("document")) as Array<{
      type: string;
      props: Record<string, unknown>;
      content: unknown;
      children: Array<{ type: string }>;
    }>;

    const seenBlocks = new Set<string>();
    const walk = (list: typeof out) => {
      for (const b of list) {
        seenBlocks.add(b.type);
        walk(b.children as typeof out);
      }
    };
    walk(out);
    expect([...seenBlocks].sort()).toEqual([...KEEPER_BLOCK_TYPES]);
    expect(out).toHaveLength(blocks.length);

    const inline = out[0]!.content as Array<{ type: string; styles?: Record<string, unknown> }>;
    expect([...new Set(inline.map((c) => c.type))].sort()).toEqual([...KEEPER_INLINE_TYPES]);
    const styles = new Set(inline.flatMap((c) => Object.keys(c.styles ?? {})));
    expect([...styles].sort()).toEqual([...KEEPER_STYLE_TYPES]);

    const callout = out.find((b) => b.type === "callout")!;
    expect(callout.props).toMatchObject({ emoji: "🚀", backgroundColor: "blue" });
    const bookmark = out.find((b) => b.type === "bookmark")!;
    expect(bookmark.props).toMatchObject({ url: "https://example.com", title: "Example" });
    const code = out.find((b) => b.type === "codeBlock")!;
    expect(code.props.language).toBe("mermaid");
    const columns = out.find((b) => b.type === "columnList")!;
    expect(columns.children.map((c) => [c.type, (c as unknown as { props: { width: number } }).props.width])).toEqual([
      ["column", 1.5],
      ["column", 0.5],
    ]);
  });
});

// KB-3: an equation's projection text is its LaTeX, block or inline.
describe("equations in the projection (KB-3)", () => {
  it("a block equation's text is its source; an inline one's source is in its block's text, and counted", async () => {
    const { projectBlocks } = await import("@pages-worker/doc/project");
    const rows = projectBlocks([
      { id: "e", type: "equation", props: { latex: "\\frac{a}{b}" } },
      {
        id: "p",
        type: "paragraph",
        content: [
          { type: "text", text: "Energy " },
          { type: "inlineEquation", props: { latex: "E=mc^2" } },
          { type: "text", text: " and " },
          { type: "inlineEquation", props: { latex: "x" } },
        ],
      },
    ]);
    expect(rows.map((r) => r.text)).toEqual(["\\frac{a}{b}", "Energy E=mc^2 and x"]);
    expect(rows[1]!.props).toEqual({ inlineEquations: 2 });
  });
});

// KB-2: a column layout projects as rows with no text, each column's blocks
// nested under it, column by column (reading order).
describe("columns and the table of contents in the projection (KB-2)", () => {
  it("columnList and column are rows, their children nested in reading order", async () => {
    const editor = await getEditor();
    const doc = new Y.Doc();
    editor.blocksToYXmlFragment(
      [
        { id: "toc", type: "tableOfContents" },
        {
          id: "cl",
          type: "columnList",
          children: [
            { id: "c1", type: "column", children: [{ id: "a", type: "paragraph", content: "A1" }, { id: "b", type: "paragraph", content: "A2" }] },
            { id: "c2", type: "column", children: [{ id: "c", type: "paragraph", content: "B1" }] },
          ],
        },
        { id: "after", type: "paragraph", content: "After" },
      ],
      doc.getXmlFragment("document"),
    );
    const { projectBlocks } = await import("@pages-worker/doc/project");
    const rows = projectBlocks(editor.yXmlFragmentToBlocks(doc.getXmlFragment("document")));
    expect(rows.map((r) => [r.id, r.type, r.parentId, r.depth, r.text])).toEqual([
      ["toc", "tableOfContents", null, 0, ""],
      ["cl", "columnList", null, 0, ""],
      ["c1", "column", "cl", 1, ""],
      ["a", "paragraph", "c1", 2, "A1"],
      ["b", "paragraph", "c1", 2, "A2"],
      ["c2", "column", "cl", 1, ""],
      ["c", "paragraph", "c2", 2, "B1"],
      ["after", "paragraph", null, 0, "After"],
    ]);
  });
});

// KC-8: the projection keeps who a block mentions, beside the pages it links.
describe("mentions in the projection (KC-8)", () => {
  it("a block's person mentions and page links reach its row's props", async () => {
    const { projectBlocks } = await import("@pages-worker/doc/project");
    const rows = projectBlocks([
      {
        id: "b1",
        type: "paragraph",
        content: [
          { type: "text", text: "Ask " },
          { type: "mention", props: { userId: "usr_22222222222222222222222222222222" } },
          { type: "text", text: " about " },
          { type: "pageLink", props: { pageId: "pg_11111111111111111111111111111111" } },
          { type: "mention", props: { userId: "usr_22222222222222222222222222222222" } },
        ],
      },
    ]);
    expect(rows[0]!.props).toEqual({
      mentions: ["usr_22222222222222222222222222222222"],
      pageLinks: ["pg_11111111111111111111111111111111"],
    });
  });
});
