"use client";

import * as React from "react";
import type * as Y from "yjs";
import { DocSync, createDocSyncClient, type DocSyncStatus, type ReadOnlyReason } from "@/lib/doc-sync";
import { APP_SCHEMA_VERSION } from "@/lib/schema-version";
import { useSession } from "@/lib/session";

/**
 * Run the autosave loop (lib/doc-sync.ts) for a page's document while the
 * editor is mounted and the page may be edited. Saves a last time, best
 * effort, when the tab is hidden, the page is closed, or the person leaves
 * the page.
 */
export function useDocSync(args: {
  orgId: string;
  pageId: string;
  doc: Y.Doc;
  enabled: boolean;
  onStatus: (status: DocSyncStatus) => void;
  onReadOnly: (reason: ReadOnlyReason) => void;
}): { refresh: () => Promise<void> } {
  const { client } = useSession();
  const current = React.useRef<DocSync | null>(null);
  const { orgId, pageId, doc, enabled } = args;
  // The callbacks change every render; the loop reads the latest.
  const onStatus = React.useRef(args.onStatus);
  const onReadOnly = React.useRef(args.onReadOnly);
  onStatus.current = args.onStatus;
  onReadOnly.current = args.onReadOnly;

  React.useEffect(() => {
    if (!enabled) return;
    const sync = new DocSync(
      doc,
      createDocSyncClient(client.pages, orgId, pageId, APP_SCHEMA_VERSION),
      {
        onStatus: (s) => onStatus.current(s),
        onReadOnly: (r) => onReadOnly.current(r),
      },
    );
    onStatus.current(sync.currentStatus);
    current.current = sync;

    const onVisibility = () => {
      const visible = document.visibilityState === "visible";
      sync.setVisible(visible);
      if (!visible) void sync.flush();
    };
    const onPageHide = () => void sync.flush({ keepalive: true });
    sync.setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      // Leaving the page: what is queued goes now; the request outlives us.
      void sync.flush({ keepalive: true });
      sync.dispose();
      if (current.current === sync) current.current = null;
    };
  }, [client, orgId, pageId, doc, enabled]);

  // Pull what the server has now (after Enhance wrote to the page).
  const refresh = React.useCallback(() => current.current?.refresh() ?? Promise.resolve(), []);
  return React.useMemo(() => ({ refresh }), [refresh]);
}
