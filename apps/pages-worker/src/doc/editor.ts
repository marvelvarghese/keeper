import type * as Y from "yjs";

// BlockNote's server editor turns a Yjs fragment into blocks and back with no
// DOM. (Its Markdown and HTML helpers DO need a DOM and are never called here.)
//
// It is imported lazily and built once per isolate: BlockNote, ProseMirror and
// React are most of this worker's bundle, and only the document routes need
// them, so the tree, trash and favorites routes do not pay to evaluate them.

/**
 * The two conversions this worker uses, typed structurally: BlockNote's own
 * signatures are generic over a block schema, and blocks are handled here as
 * plain JSON.
 *
 * NEITHER CONVERSION ROUND-TRIPS WHAT THE SCHEMA DOES NOT KNOW. Both go
 * through y-prosemirror, which, on meeting a Yjs node it cannot build a
 * ProseMirror node for, DELETES that node from the Yjs document it is reading.
 * So a node type from a newer editor is dropped, and reading is a write. The
 * rule that follows, kept by merge.ts: never hand either conversion a page's
 * real document, only a throwaway copy or a scratch document.
 */
export interface DocEditor {
  /**
   * The fragment's document as BlockNote blocks (`[]` for an empty fragment).
   * MUTATES the fragment's document when it holds a node the schema does not
   * know (see above); call it on a copy.
   */
  yXmlFragmentToBlocks(fragment: Y.XmlFragment): unknown[];
  /**
   * Write `blocks` into `fragment` as the minimal change from what it holds:
   * blocks that are already there keep their Yjs identity. Partial blocks are
   * accepted and get an id when they lack one.
   */
  blocksToYXmlFragment(blocks: unknown[], fragment?: Y.XmlFragment): Y.XmlFragment;
}

/**
 * A server editor for `schema`. pages-worker builds its one editor from
 * `@saas/blocks/server` (`getEditor`); the schema parity test also builds one
 * from the app's schema, to compare the ProseMirror types the two produce.
 */
export async function createDocEditor(schema: unknown): Promise<DocEditor> {
  const serverUtil = await import("@blocknote/server-util");
  return serverUtil.ServerBlockNoteEditor.create({
    // BlockNote's generic schema signature does not survive exactOptionalPropertyTypes.
    schema: schema as never,
  }) as unknown as DocEditor;
}

let editorPromise: Promise<DocEditor> | null = null;

export function getEditor(): Promise<DocEditor> {
  if (!editorPromise) {
    // Load sequentially so Node/Jest's ESM linker does not race on the shared
    // `@blocknote/core` module graph when both imports start together.
    const loading: Promise<DocEditor> = (async () => {
      // The one Keeper schema (KB-1): the same declarations the app's editor
      // is built from, checked against them when the module is evaluated.
      const blocks = await import("@saas/blocks/server");
      return createDocEditor(blocks.keeperServerSchema);
    })().catch((err: unknown) => {
      // Do not cache a failed load for the life of the isolate.
      editorPromise = null;
      throw err;
    });
    editorPromise = loading;
  }
  return editorPromise;
}
