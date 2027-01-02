"use client";

import { createReactBlockSpec } from "@blocknote/react";
import { PIECE_BLOCK_CONFIG } from "@saas/blocks/schema";
import { parsePiece } from "@saas/contracts/pieces";

/**
 * A piece of a page that works like an app (KQ-2). In both schemas first, so
 * that no open tab is older than a page that holds one; the deploy after this
 * one draws them and offers them.
 */
export const PieceBlock = createReactBlockSpec(PIECE_BLOCK_CONFIG, {
  render: function PieceRender({ block }) {
    const parsed = parsePiece(block.props.kind, block.props.spec);
    return (
      <p contentEditable={false} className="w-full py-1 text-sm text-faint">
        {(parsed.ok && parsed.piece.label) || "This block can\u2019t be drawn here yet."} Its data is safe.
      </p>
    );
  },
});
