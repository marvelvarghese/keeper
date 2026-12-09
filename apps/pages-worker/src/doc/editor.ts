import type * as Y from "yjs";

// BlockNote's server editor turns a Yjs fragment into blocks and back with no
// DOM. (Its Markdown and HTML helpers DO need a DOM and are never called here.)
//
// It is imported lazily and built once per isolate: BlockNote, ProseMirror and
// React are most of this worker's bundle, and only the document routes need
// them, so the tree, trash and favorites routes do not pay to evaluate them.

/**
 * The two conversions this worker uses, typed structurally. BlockNote's own
 * signatures are generic over a block schema; blocks are handled here as plain
 * JSON so a block type this worker has never seen still round-trips.
 */
export interface DocEditor {
  /** The fragment's document as BlockNote blocks (`[]` for an empty fragment). */
  yXmlFragmentToBlocks(fragment: Y.XmlFragment): unknown[];
  /**
   * Write `blocks` into `fragment` as the minimal change from what it holds:
   * blocks that are already there keep their Yjs identity. Partial blocks are
   * accepted and get an id when they lack one.
   */
  blocksToYXmlFragment(blocks: unknown[], fragment?: Y.XmlFragment): Y.XmlFragment;
}

let editorPromise: Promise<DocEditor> | null = null;

export function getEditor(): Promise<DocEditor> {
  if (!editorPromise) {
    const loading: Promise<DocEditor> = import("@blocknote/server-util")
      .then((module) => module.ServerBlockNoteEditor.create() as unknown as DocEditor)
      .catch((err: unknown) => {
        // Do not cache a failed load for the life of the isolate.
        editorPromise = null;
        throw err;
      });
    editorPromise = loading;
  }
  return editorPromise;
}
