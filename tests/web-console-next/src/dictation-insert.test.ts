// KY-4: what was dictated, in a ProseMirror document: where it goes, and that
// it is an undo step of its own.

import { createRequire } from "node:module";
import { insertDictated, type Editor } from "@web-console-next/lib/dictation-insert";

/* eslint-disable @typescript-eslint/no-explicit-any -- the app's own copies of ProseMirror; the tests have none */
const app = createRequire(new URL("../../../apps/web-console-next/package.json", import.meta.url));
const { EditorState, NodeSelection, Plugin, TextSelection } = app("prosemirror-state") as any;
const { Schema } = createRequire(app.resolve("prosemirror-state"))("prosemirror-model") as any;
const { yUndoPluginKey } = app("y-prosemirror") as any;

const schema = new Schema({
  nodes: { doc: { content: "block+" }, paragraph: { group: "block", content: "text*" }, image: { group: "block", atom: true }, text: {} },
});
const p = (text = "") => schema.node("paragraph", null, text ? [schema.text(text)] : []);
const image = () => schema.node("image");

/** An editor's face over a real document; `did` is what the undo manager and the document were asked, in order. */
function page(blocks: any[], select: (doc: any) => any) {
  const did: string[] = [];
  const undo = new Plugin({ key: yUndoPluginKey, state: { init: () => ({ undoManager: { stopCapturing: () => did.push("step") } }), apply: (_: unknown, v: unknown) => v } });
  let state = EditorState.create({ doc: schema.node("doc", null, blocks), plugins: [undo] });
  state = state.apply(state.tr.setSelection(select(state.doc)));
  let open: any = null;
  const face = {
    get prosemirrorState() {
      return state;
    },
    transact: (run: (tr: any) => void) => {
      open = state.tr;
      run(open);
      state = state.apply(open);
      did.push("write");
    },
    get document() {
      return open.doc.content.content.map((_: unknown, index: number) => ({ index }));
    },
    getTextCursorPosition: () => ({ block: { index: open.selection.$from.index(0) } }),
    insertBlocks: ([made]: [{ content: string }], after: { index: number }) => {
      let at = 0;
      for (let i = 0; i <= after.index; i += 1) at += open.doc.child(i).nodeSize;
      open.insert(at, p(made.content));
      return [{ index: after.index + 1 }];
    },
    setTextCursorPosition: () => undefined,
  };
  return { editor: face as unknown as Editor, did, lines: () => state.doc.content.content.map((n: any) => (n.type.name === "image" ? "[image]" : n.textContent)) as string[] };
}
const cursor = (at: number, to = at) => (doc: any) => TextSelection.create(doc, at, to);

it("goes to the cursor, as one undo step of its own", () => {
  const { editor, did, lines } = page([p("Hello two")], cursor(7));
  insertDictated(editor, "and one", true);
  expect(lines()).toEqual(["Hello and one two"]);
  expect(did).toEqual(["step", "write", "step"]);
});

it("takes the place of the text that is selected, also across blocks", () => {
  const { editor, lines } = page([p("one two three"), p("four five")], cursor(5, 20));
  insertDictated(editor, "Said.", true);
  expect(lines()).toEqual(["one Said. five"]);
});

it("leaves a picture where it is", () => {
  const { editor, did, lines } = page([p("a"), image(), p("b")], (doc) => NodeSelection.create(doc, 3));
  insertDictated(editor, "Said.", true);
  expect(lines()).toEqual(["a", "[image]", "Said.", "b"]);
  expect(did).toEqual(["step", "write", "step"]);
});

it("in a page nobody put the cursor in, goes to its end", () => {
  const text = page([p("first"), p("last")], cursor(1));
  insertDictated(text.editor, "Said.", false);
  expect(text.lines()).toEqual(["first", "last Said."]);
  const picture = page([p("first"), image()], cursor(1));
  insertDictated(picture.editor, "Said.", false);
  expect(picture.lines()).toEqual(["first", "[image]", "Said."]);
});
