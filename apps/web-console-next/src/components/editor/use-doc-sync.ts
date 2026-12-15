"use client";

import * as React from "react";
import type * as Y from "yjs";
import { useQueryClient } from "@tanstack/react-query";
import { unsyncedListFor } from "@/lib/offline-runtime";
import { findCached } from "@/lib/page-cache";
import { refusalReason } from "@/lib/unsynced";
import { markUnsent, unsentRegistry } from "@/components/app/use-device-sync";
import { DocSync, createDocSyncClient, type DocSyncClient, type DocSyncStatus, type ReadOnlyReason } from "@/lib/doc-sync";
import { awaitPageCreated } from "@/lib/outbox-runtime";
import type { LocalDoc } from "@/lib/local-doc";
import { APP_SCHEMA_VERSION } from "@/lib/schema-version";
import { useSession } from "@/lib/session";
import { syncStatus } from "@/lib/sync-status";

/**
 * Run the autosave loop (lib/doc-sync.ts) for a page's document while the
 * editor is mounted and the page may be edited. Saves a last time, best
 * effort, when the tab is hidden, the page is closed, or the person leaves
 * the page.
 *
 * Offline (KN-2): `pending` (what the device's copy held beyond the server's
 * acknowledgement when the page opened) is sent first; the browser's
 * `online` event sends at once instead of waiting out the back-off; the top
 * bar's indicator follows the loop; and while edits wait, the page is listed
 * as unsent on this device, so it is sent after reconnecting even if it was
 * closed meanwhile.
 */
export function useDocSync(args: {
  orgId: string;
  pageId: string;
  doc: Y.Doc;
  enabled: boolean;
  onStatus: (status: DocSyncStatus) => void;
  onReadOnly: (reason: ReadOnlyReason) => void;
  /** The device's copy of the document, when there is one (KN-2). */
  local?: LocalDoc | null;
  /** What the server lacks of the device's copy, sent first (KN-2). */
  pending?: Uint8Array | null;
  /** The signed-in person, for the device's list of unsent pages. */
  userId?: string | undefined;
}): { refresh: () => Promise<void> } {
  const { client } = useSession();
  const qc = useQueryClient();
  const current = React.useRef<DocSync | null>(null);
  const { orgId, pageId, doc, enabled, local = null, pending = null, userId } = args;
  // The callbacks change every render; the loop reads the latest.
  const onStatus = React.useRef(args.onStatus);
  const onReadOnly = React.useRef(args.onReadOnly);
  onStatus.current = args.onStatus;
  onReadOnly.current = args.onReadOnly;

  React.useEffect(() => {
    if (!enabled) return;
    const registry = userId && local ? unsentRegistry(userId, orgId) : null;
    // A page made on this device: its saves wait for its create to land
    // (KN-3), and offline they fail at once like any request without a network.
    const base = createDocSyncClient(client.pages, orgId, pageId, APP_SCHEMA_VERSION);
    const unsynced = userId && local ? unsyncedListFor(userId, orgId) : null;
    const gated: DocSyncClient = {
      save: async (input, opts) => {
        await awaitPageCreated(orgId, pageId, { failOffline: true });
        try {
          return await base.save(input, opts);
        } catch (err) {
          // Refused for good (KN-4, design §5): the edits stay on the device,
          // listed under Unsynced changes; never retried as someone else.
          const reason = refusalReason(err);
          if (reason && unsynced) {
            void unsynced.add(pageId, findCached(qc, orgId, pageId)?.title ?? "", reason);
          }
          throw err;
        }
      },
      pull: async (stateVector) => {
        await awaitPageCreated(orgId, pageId, { failOffline: true });
        return base.pull(stateVector);
      },
    };
    const sync = new DocSync(
      doc,
      gated,
      {
        onStatus: (s) => onStatus.current(s),
        onReadOnly: (r) => onReadOnly.current(r),
        onSyncState: (state) => {
          syncStatus.setDoc(pageId, state);
          if (registry && state.pending > 0) markUnsent(registry, pageId, true);
        },
        onAcknowledged: (stateVector) => {
          if (!local) return;
          void local.setAcked(stateVector);
          if (registry) markUnsent(registry, pageId, false);
          // The server holds everything now (access came back): nothing is unsynced.
          if (unsynced?.has(pageId)) void unsynced.resolved(pageId);
        },
      },
    );
    syncStatus.setDoc(pageId, { pending: 0, networkError: false });
    if (pending) sync.queueUpdate(pending);
    onStatus.current(sync.currentStatus);
    current.current = sync;

    const onVisibility = () => {
      const visible = document.visibilityState === "visible";
      sync.setVisible(visible);
      if (!visible) void sync.flush();
    };
    const onPageHide = () => void sync.flush({ keepalive: true });
    const onOnline = () => sync.retryNow();
    sync.setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("online", onOnline);
      // Leaving the page: what is queued goes now; the request outlives us.
      // Offline it stays on the device, listed as unsent.
      void sync.flush({ keepalive: true });
      sync.dispose();
      syncStatus.removeDoc(pageId);
      if (current.current === sync) current.current = null;
    };
    // `pending` is read once, when the loop starts for this document.
  }, [client, qc, orgId, pageId, doc, enabled, local, userId]);

  // Pull what the server has now (after Enhance wrote to the page).
  const refresh = React.useCallback(() => current.current?.refresh() ?? Promise.resolve(), []);
  return React.useMemo(() => ({ refresh }), [refresh]);
}
