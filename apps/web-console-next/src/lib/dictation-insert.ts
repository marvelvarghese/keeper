/**
 * What was dictated, put into a page's editor (keeper-capture KY-4). Apart from
 * the control, so that it is tested on a real ProseMirror document.
 */

import type { BlockNoteEditor } from "@blocknote/core";
import { NodeSelection, TextSelection } from "prosemirror-state";
import { yUndoPluginKey } from "y-prosemirror";
import { joined } from "./dictation";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Editor = BlockNoteEditor<any, any, any>;

/**
 * Put what was said at the cursor, over the text that is selected, as one undo
 * step of its own. Where the cursor is on something that holds no text (a
 * picture, cells of a table), or was never put anywhere, it goes in a new line
 * after that, or at the end, and nothing is replaced.
 */
export function insertDictated(editor: Editor, text: string, placed: boolean): void {
  const undo = (yUndoPluginKey.getState(editor.prosemirrorState) as { undoManager?: { stopCapturing(): void } } | undefined)?.undoManager;
  undo?.stopCapturing();
  editor.transact((tr) => {
    const at = placed ? tr.selection : TextSelection.atEnd(tr.doc);
    if (!(at instanceof NodeSelection) && at.$from.parent.inlineContent && at.$to.parent.inlineContent) {
      const around = (parent: typeof at.$from.parent, from: number, to: number) => parent.textBetween(from, to, undefined, "\ufffc");
      const before = around(at.$from.parent, 0, at.$from.parentOffset);
      const after = around(at.$to.parent, at.$to.parentOffset, at.$to.parent.content.size);
      tr.setSelection(at);
      tr.insertText(joined(before, text, after), at.from, at.to);
      tr.scrollIntoView();
      return;
    }
    const block = placed ? editor.getTextCursorPosition().block : editor.document[editor.document.length - 1]!;
    const [line] = editor.insertBlocks([{ type: "paragraph", content: text }], block, "after");
    if (line) editor.setTextCursorPosition(line, "end");
  });
  undo?.stopCapturing();
}
