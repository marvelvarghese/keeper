// The native apps' copy of a page (keeper-phones KZ-5). native/keeper-doc, in
// Rust, reads and changes the same Yjs document as the website's editor. Two
// files in native/keeper-doc/fixtures hold the two sides to each other:
//
//   documents.json  written HERE, by the schema: a page with every block, every
//                   inline thing and every style, and what is in it as blocks.
//   edits.json      written by THAT crate's own test: the change it sends for
//                   each edit.
//
// Here each change is taken in as the server takes it, and the page is read
// back by BlockNote: it must be what it was but for that one edit. Both files
// are committed, so neither side needs the other's toolchain to be held to it.
//
//   UPDATE_FIXTURES=1 pnpm --filter @saas/blocks-tests test native-document
//   cd native/keeper-doc && UPDATE_FIXTURES=1 cargo test

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BlockNoteEditor } from "@blocknote/core";
import { blocksToYXmlFragment, yXmlFragmentToBlocks } from "@blocknote/core/yjs";
import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { BLOCKS_SCHEMA_VERSION, KEEPER_BLOCK_TYPES, KEEPER_INLINE_TYPES, KEEPER_STYLE_TYPES } from "@saas/blocks/schema";
import { keeperServerSchema } from "@saas/blocks/server";

const DIR = path.resolve(process.cwd(), "../../native/keeper-doc/fixtures");
const DOCUMENTS = path.join(DIR, "documents.json");
const EDITS = path.join(DIR, "edits.json");

type Loose = { id: string; type: string; props: Record<string, unknown>; content: unknown; children: Loose[] };
interface Documents {
  schemaVersion: number;
  documents: Array<{ name: string; state: string; blocks: Loose[] }>;
}
interface Edits {
  edits: Array<{ name: string; document: string; block: string; replace?: { at: number; remove: number; text: string }; checked?: boolean; touched?: string[]; after?: Array<[string, string, number]>; focus?: [string, number]; update: string }>;
}

// BlockNote's generic schema signature does not survive exactOptionalPropertyTypes.
const editor = BlockNoteEditor.create({ schema: keeperServerSchema as never }) as never;
const read = (doc: Y.Doc) => JSON.parse(JSON.stringify(yXmlFragmentToBlocks(editor, doc.getXmlFragment(PAGE_DOC_FRAGMENT)))) as Loose[];
const text = (words: string, styles: Record<string, unknown> = {}) => ({ type: "text", text: words, styles });
const p = (id: string, words: string) => ({ id, type: "paragraph", content: [text(words)] });

const EVERY: unknown[] = [
  { id: "title", type: "heading", props: { level: 1 }, content: [text("Onboarding, third version")] },
  {
    id: "styled",
    type: "paragraph",
    content: [
      text("Plain, "),
      text("bold", { bold: true }),
      text(" and "),
      text("all at once", { bold: true, italic: true, underline: true, strike: true, textColor: "red", backgroundColor: "yellow" }),
      text(", "),
      text("code()", { code: true }),
      text(", "),
      { type: "link", href: "https://example.com/a?b=c", content: [text("a link", { bold: true })] },
      text("."),
    ],
  },
  {
    id: "atoms",
    type: "paragraph",
    content: [
      text("Ask "),
      { type: "mention", props: { userId: "usr_00000000000000000000000000000001", label: "Ada" } },
      text(" by "),
      { type: "dateMention", props: {} },
      text(" about "),
      { type: "pageLink", props: {} },
      text(" and "),
      { type: "inlineEquation", props: {} },
      text(" soon"),
    ],
  },
  { id: "scripts", type: "paragraph", content: [text("നമസ്കാരം, नमस्ते, こんにちは, 👩‍👩‍👧 end")] },
  { id: "empty", type: "paragraph", content: [] },
  { id: "h2", type: "heading", props: { level: 2 }, content: [text("What they do first")] },
  { id: "bullet", type: "bulletListItem", content: [text("One")], children: [{ ...p("bullet-in", "Inside one"), children: [p("bullet-in-in", "Inside that")] }] },
  { id: "number", type: "numberedListItem", content: [text("First")] },
  { id: "todo", type: "checkListItem", props: { checked: false }, content: [text("Send the export")] },
  { id: "done", type: "checkListItem", props: { checked: true }, content: [text("Read the notes")] },
  { id: "toggle", type: "toggleListItem", content: [text("More")], children: [p("toggle-in", "Hidden words")] },
  { id: "quote", type: "quote", content: [text("They said it was easy.")] },
  { id: "callout", type: "callout", props: { emoji: "⚠️", backgroundColor: "yellow" }, content: [text("Check this first")] },
  { id: "code", type: "codeBlock", props: { language: "javascript" }, content: [text("const a = 1;\nconst b = 2;")] },
  { id: "divider", type: "divider" },
  { id: "image", type: "image", props: { url: "keeper://file/file_00000000000000000000000000000001", caption: "The first screen" } },
  { id: "video", type: "video" },
  { id: "audio", type: "audio" },
  { id: "file", type: "file" },
  { id: "bookmark", type: "bookmark", props: { url: "https://example.com", title: "Example" } },
  { id: "database", type: "database" },
  { id: "toc", type: "tableOfContents" },
  { id: "equation", type: "equation" },
  { id: "synced", type: "syncedBlock" },
  { id: "embed", type: "embed" },
  { id: "button", type: "button" },
  { id: "piece", type: "piece", props: { kind: "goal", spec: "{}" } },
  { id: "table", type: "table", content: { type: "tableContent", rows: [{ cells: ["Plan", "Price"] }, { cells: ["Team", "12"] }] } },
  {
    id: "columns",
    type: "columnList",
    children: [
      { id: "column-1", type: "column", props: { width: 0.8 }, children: [p("in-column", "Left side")] },
      { id: "column-2", type: "column", props: { width: 1.2 }, children: [p("in-column-2", "Right side")] },
    ],
  },
  p("last", "The end"),
];

/** A document with fixed ids, so that the file is the same each time it is made. */
function build(blocks: unknown[]): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = 7;
  blocksToYXmlFragment(editor, blocks as never, doc.getXmlFragment(PAGE_DOC_FRAGMENT));
  return doc;
}

/** The same page with a block and a prop from a version after this one. */
function fromTheFuture(): Y.Doc {
  const doc = build([p("before", "Before it"), p("after", "After it")]);
  const group = doc.getXmlFragment(PAGE_DOC_FRAGMENT).get(0) as Y.XmlElement;
  const box = new Y.XmlElement("blockContainer");
  box.setAttribute("id", "future");
  const inner = new Y.XmlElement("hologram");
  inner.setAttribute("depth", 3 as never);
  inner.insert(0, [new Y.XmlText("Words of a kind nobody knows yet")]);
  box.insert(0, [inner]);
  group.insert(1, [box]);
  ((group.get(2) as Y.XmlElement).get(0) as Y.XmlElement).setAttribute("shimmer", "slow");
  return doc;
}

const b64 = (doc: Y.Doc) => Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");

function made(): Documents {
  const every = build(EVERY);
  return {
    schemaVersion: BLOCKS_SCHEMA_VERSION,
    documents: [
      { name: "every", state: b64(every), blocks: read(every) },
      // BlockNote cannot read this one: it is what an editor that deletes the unknown would lose.
      { name: "future", state: b64(fromTheFuture()), blocks: [] },
    ],
  };
}

const documents = made();
if (process.env.UPDATE_FIXTURES) writeFileSync(DOCUMENTS, `${JSON.stringify(documents, null, 1)}\n`);

describe("the documents the native apps are tested on", () => {
  it("are what the schema makes today", () => {
    expect(JSON.parse(readFileSync(DOCUMENTS, "utf8"))).toEqual(documents);
  });

  it("hold every block, inline thing and style of this version", () => {
    const seen = { blocks: new Set<string>(), inline: new Set<string>(), styles: new Set<string>() };
    const look = (blocks: Loose[]) => {
      for (const block of blocks) {
        seen.blocks.add(block.type);
        for (const part of Array.isArray(block.content) ? (block.content as Array<{ type: string; styles?: object }>) : []) {
          seen.inline.add(part.type);
          Object.keys(part.styles ?? {}).forEach((s) => seen.styles.add(s));
        }
        look(block.children);
      }
    };
    look(documents.documents[0]!.blocks);
    expect([...seen.blocks].sort()).toEqual([...KEEPER_BLOCK_TYPES]);
    expect([...seen.inline].sort()).toEqual([...KEEPER_INLINE_TYPES]);
    expect([...seen.styles].sort()).toEqual([...KEEPER_STYLE_TYPES]);
  });
});

/** The words of a block, an inline thing standing for one character. */
type Part = { type: string; text?: string; styles?: Record<string, unknown>; content?: Part[]; href?: string };
function flat(content: unknown): Array<{ unit: string; look: string }> {
  return (content as Part[]).flatMap((part) => {
    if (part.type === "text") return part.text!.split("").map((unit) => ({ unit, look: JSON.stringify(part.styles) }));
    if (part.type === "link") return part.content!.flatMap((c) => c.text!.split("").map((unit) => ({ unit, look: JSON.stringify([part.href, c.styles]) })));
    return [{ unit: "\uFFFC", look: JSON.stringify(part) }];
  });
}

function each(blocks: Loose[], see: (block: Loose) => void) {
  for (const block of blocks) {
    see(block);
    each(block.children, see);
  }
}

const present = existsSync(EDITS);
describe("a change made by a native app", () => {
  it("is there to be checked", () => expect(present).toBe(true));
  const { edits } = present ? (JSON.parse(readFileSync(EDITS, "utf8")) as Edits) : { edits: [] };

  it.each(edits.filter((e) => e.document === "every" && !e.after).map((e) => [e.name, e] as const))("%s: only that is different", (_name, edit) => {
    const before = documents.documents.find((d) => d.name === edit.document)!;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Buffer.from(before.state, "base64"));
    Y.applyUpdate(doc, Buffer.from(edit.update, "base64"));
    const after = read(doc);

    // Every other block to the letter, and the edited one but for its words or its tick.
    const strip = (blocks: Loose[]) => {
      const copy = structuredClone(blocks);
      each(copy, (block) => {
        if (block.id !== edit.block) return;
        if (edit.replace) block.content = null;
        else delete block.props.checked;
      });
      return copy;
    };
    expect(strip(after)).toEqual(strip(before.blocks));

    const find = (blocks: Loose[]) => {
      let found: Loose | null = null;
      each(blocks, (block) => (found = block.id === edit.block ? block : found));
      return found as unknown as Loose;
    };
    if (edit.replace) {
      const { at, remove, text: words } = edit.replace;
      const was = flat(find(before.blocks).content);
      const now = flat(find(after).content);
      expect(now.map((c) => c.unit).join("")).toBe([...was.slice(0, at).map((c) => c.unit), words, ...was.slice(at + remove).map((c) => c.unit)].join(""));
      // What was there before and after keeps its look.
      expect(now.slice(0, at)).toEqual(was.slice(0, at));
      expect(now.slice(at + words.length)).toEqual(was.slice(at + remove));
      // And what was typed has one look.
      expect(new Set(now.slice(at, at + words.length).map((c) => c.look)).size).toBeLessThanOrEqual(1);
    } else expect(find(after).props.checked).toBe(edit.checked);
  });

  // Blocks made, joined, turned and taken out.
  it.each(edits.filter((e) => e.after).map((e) => [e.name, e] as const))("%s: the blocks are where they should be, and nothing is lost", (_name, edit) => {
    const before = documents.documents.find((d) => d.name === edit.document)!.blocks;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Buffer.from(documents.documents.find((d) => d.name === edit.document)!.state, "base64"));
    Y.applyUpdate(doc, Buffer.from(edit.update, "base64"));
    const after = read(doc);

    // BlockNote sees the same blocks, in the same order and as deep, as the app does.
    const list = (blocks: Loose[], depth = 0): Array<[string, string, number]> => blocks.flatMap((b) => [[b.id, b.type, depth], ...list(b.children, depth + 1)] as Array<[string, string, number]>);
    expect(list(after)).toEqual(edit.after);

    // The others are to the letter what they were.
    const own = (blocks: Loose[]) => {
      const found = new Map<string, unknown>();
      each(blocks, ({ id, type, props, content }) => {
        if (!edit.touched!.includes(id)) found.set(id, { type, props, content });
      });
      return found;
    };
    expect(own(after)).toEqual(own(before));

    // And the words of the ones it was about are all there, in order, each with its look:
    // but for what was taken out, and the one style that was put on or taken off.
    const line = (blocks: Loose[]) => {
      const units: Array<{ unit: string; look: string }> = [];
      each(blocks, (b) => edit.touched!.includes(b.id) && Array.isArray(b.content) && units.push(...flat(b.content)));
      return units;
    };
    const words = (units: Array<{ unit: string }>) => units.map((u) => u.unit).join("");
    if (edit.name.startsWith("a block taken out")) return;
    expect(words(line(after))).toBe(words(line(before)));
    if (!/bold|a link|a colour/.test(edit.name)) expect(line(after)).toEqual(line(before));
  });

  it("puts a style where it was asked for, and nowhere else", () => {
    const looks = (name: string) => {
      const edit = edits.find((e) => e.name === name)!;
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Buffer.from(documents.documents[0]!.state, "base64"));
      Y.applyUpdate(doc, Buffer.from(edit.update, "base64"));
      let line: ReturnType<typeof flat> = [];
      each(read(doc), (b) => b.id === edit.block && (line = flat(b.content)));
      return line;
    };
    const bold = (units: ReturnType<typeof flat>) => units.map((u) => (u.look.includes('"bold":true') ? "b" : ".")).join("");
    expect(bold(looks("bold over several styles")).slice(0, 24)).toBe("b".repeat(20) + bold(looks("bold taken off")).slice(20, 24));
    expect(bold(looks("bold taken off")).slice(0, 16)).toBe("................");
    expect(looks("a link").map((u) => (u.look.includes("https://example.com") ? "l" : ".")).join("")).toBe("....lll");
    expect(looks("a colour over a mention").slice(0, 10).map((u) => (u.unit === "\uFFFC" ? "@" : u.look.includes('"textColor":"red"') ? "r" : ".")).join("")).toBe("..rr@rrr.@");
  });

  it.each(edits.filter((e) => e.document === "future").map((e) => [e.name, e] as const))("%s: what nobody knows yet is still there", (_name, edit) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Buffer.from(documents.documents.find((d) => d.name === "future")!.state, "base64"));
    const was = doc.getXmlFragment(PAGE_DOC_FRAGMENT).toString();
    Y.applyUpdate(doc, Buffer.from(edit.update, "base64"));
    const now = doc.getXmlFragment(PAGE_DOC_FRAGMENT).toString();
    expect(now).toContain('<hologram depth="3">Words of a kind nobody knows yet</hologram>');
    expect(now).toContain('shimmer="slow"');
    expect(now).toBe(was.replace("After it", "After it all"));
  });
});
