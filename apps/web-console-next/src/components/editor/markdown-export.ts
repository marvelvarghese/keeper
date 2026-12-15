"use client";

import type * as Y from "yjs";
import { BlockNoteEditor } from "@blocknote/core";
import { yXmlFragmentToBlocks } from "@blocknote/core/yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { keeperAppSchema } from "./schema";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LooseEditor = BlockNoteEditor<any, any, any>;

let editor: LooseEditor | null = null;

/**
 * A page's Yjs document as Markdown, in the browser (KN-4: Export as Markdown
 * of unsynced changes). BlockNote's Markdown helper needs a DOM, which the
 * browser has; the editor is never mounted, only its schema is used. Loaded
 * on demand, so Settings does not carry BlockNote until an export.
 */
export async function docToMarkdown(doc: Y.Doc): Promise<string> {
  if (!editor) editor = BlockNoteEditor.create({ schema: keeperAppSchema as never }) as unknown as LooseEditor;
  const blocks = yXmlFragmentToBlocks(editor, doc.getXmlFragment(PAGE_DOC_FRAGMENT));
  return editor.blocksToMarkdownLossy(blocks);
}
