"use client";

import * as React from "react";
import { createReactBlockSpec } from "@blocknote/react";
import { SYNCED_BLOCK_CONFIG } from "@saas/blocks/schema";
import { isSyncedId } from "@/lib/synced";

// A synced block (KB-4): the page holds only a reference (`syncedId`); the
// content is a document of its own, edited in a nested editor loaded on
// demand (./synced-editor.tsx, which imports the app's schema: loading it
// lazily keeps this module free of that cycle).
const SyncedEditor = React.lazy(() => import("./synced-editor"));

export const SyncedBlock = createReactBlockSpec(SYNCED_BLOCK_CONFIG, {
  render: function SyncedBlockRender({ block, editor }) {
    const syncedId = block.props.syncedId;
    if (!isSyncedId(syncedId)) {
      return (
        <p contentEditable={false} className="w-full text-sm text-faint">
          An empty synced block
        </p>
      );
    }
    return (
      <React.Suspense fallback={<p className="w-full text-sm text-faint">Loading the synced block…</p>}>
        <SyncedEditor syncedId={syncedId} blockId={block.id} outer={editor as never} />
      </React.Suspense>
    );
  },
});
