// A new page's first document, the same bytes wherever it is made (KN-1).
//
// WHY A PAGE IS SEEDED. A BlockNote document has one root node, and whoever
// first writes to an empty Yjs fragment creates it. Two writers that each
// start from nothing would each create their OWN root, and Yjs would keep
// both. So every page starts from a seed: one empty paragraph.
//
// WHY THE SEED IS DETERMINISTIC. keeper-offline lets a browser create a page
// (with an id it chose) and its document while offline; the server seeds the
// same page when the create reaches it. If the two seeds were different Yjs
// inserts, the page would end with two root paragraphs. Here they are the
// SAME insert — the same Yjs client id (0), the same clock, the same block id
// (derived from the page id), the same schema — so Yjs merges them as one.
//
// THE BYTES ARE A CONTRACT. A browser that seeded a page offline weeks ago
// and a server deployed today must still produce identical bytes, or the two
// seeds collide on the same Yjs ids with different content. A test pins them
// (`tests/blocks/src/seed.test.ts`); anything that changes them (a paragraph
// prop added to the schema, a BlockNote upgrade that converts differently) is
// a breaking change to be handled deliberately, never by updating the pin.
//
// Pure of the DOM and of React: it runs in workerd (pages-worker), in the
// browser (the app) and in Node (tests). It builds a headless BlockNote editor
// from the server schema once, on first use.

import { BlockNoteEditor } from "@blocknote/core";
import { blocksToYXmlFragment } from "@blocknote/core/yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import * as Y from "yjs";
import { keeperServerSchema } from "./server.js";

/** The Yjs client id every seed is written with. No other writer uses it. */
export const SEED_CLIENT_ID = 0;

const PAGE_ID_RE = /^pg_([0-9a-f]{32})$/;

/** The seed paragraph's block id for a page: `seed-<first 12 hex of the page id>`. */
export function seedBlockIdForPage(pageId: string): string {
  const match = PAGE_ID_RE.exec(pageId);
  if (!match) throw new Error(`Not a page id: ${JSON.stringify(pageId)}`);
  return `seed-${match[1]!.slice(0, 12)}`;
}

let editor: BlockNoteEditor<never, never, never> | null = null;

function seedEditor(): BlockNoteEditor<never, never, never> {
  if (!editor) {
    // Never mounted: only its ProseMirror schema is used, to build the nodes.
    // BlockNote's generic schema signature does not survive exactOptionalPropertyTypes.
    editor = BlockNoteEditor.create({ schema: keeperServerSchema as never }) as never;
  }
  return editor!;
}

/**
 * The Yjs update (v1 encoding) that seeds page `pageId` (`pg_<32 hex>`): the
 * fragment `PAGE_DOC_FRAGMENT` holding one empty paragraph whose block id is
 * `seedBlockIdForPage(pageId)`, written by Yjs client `SEED_CLIENT_ID`.
 *
 * Calling it twice, or on the server and in the browser, gives the same bytes;
 * applying it to a document that already has it changes nothing.
 */
export function seedUpdateForPage(pageId: string): Uint8Array {
  const blockId = seedBlockIdForPage(pageId);
  const doc = new Y.Doc();
  doc.clientID = SEED_CLIENT_ID;
  try {
    blocksToYXmlFragment(
      seedEditor(),
      [{ id: blockId, type: "paragraph" } as never],
      doc.getXmlFragment(PAGE_DOC_FRAGMENT),
    );
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}
