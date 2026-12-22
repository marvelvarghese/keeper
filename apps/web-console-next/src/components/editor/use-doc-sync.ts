"use client";

import * as React from "react";
import type * as Y from "yjs";
import type { Awareness } from "y-protocols/awareness";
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
import { RoomSync, type RoomSocket } from "@/lib/room-sync";

/** After the room was given up (no ticket, no open, drops), how long until it is tried again (KC-3). */
export const ROOM_RETRY_MS = 60_000;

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
 *
 * The live room (KC-3): with an `awareness`, the page joins its room
 * (lib/room-sync.ts) beside the HTTP loop. While the room is live it carries
 * every edit both ways and the HTTP loop only backs it up every minute; when
 * the room cannot be had (no ticket, no open in 5 s, three drops a minute)
 * saves go over HTTP as before and the room is tried again after a minute.
 * Both converge by state vector, so switching loses nothing.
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
  /** Presence and cursors; with it the page joins its live room (KC-3). */
  awareness?: Awareness | null;
}): { refresh: () => Promise<void> } {
  const { client, target } = useSession();
  const qc = useQueryClient();
  const current = React.useRef<DocSync | null>(null);
  const { orgId, pageId, doc, enabled, local = null, pending = null, userId, awareness = null } = args;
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
        onStatus: (s) => {
          // While the room is live, its "Saved" stands over the backstop's own words.
          if (s !== "saving" && s !== "saved" && s !== "retrying") onStatus.current(s);
          else if (current.current?.isRoomLive) onStatus.current("saved");
          else onStatus.current(s);
        },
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

    // KC-3: the live room, beside the HTTP loop.
    let room: RoomSync | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const statusWhileLive = () => {
      // The room stored every edit before relaying it: the page reads Saved.
      if (sync.isRoomLive && ["saving", "saved", "retrying"].includes(sync.currentStatus)) onStatus.current("saved");
      else onStatus.current(sync.currentStatus);
    };
    if (awareness && typeof WebSocket !== "undefined") {
      const apiBase = target.url.replace(/\/+$/, "");
      room = new RoomSync(doc, awareness, {
        getTicket: async () => {
          await awaitPageCreated(orgId, pageId, { failOffline: true });
          return client.pages.createRoomTicket(orgId, pageId, { schemaVersion: APP_SCHEMA_VERSION });
        },
        openSocket: (ticket) => {
          const url = `${apiBase.replace(/^http/, "ws")}${ticket.url}?ticket=${encodeURIComponent(ticket.ticket)}`;
          return new WebSocket(url) as unknown as RoomSocket;
        },
        onLive: () => {
          sync.setRoomLive(true);
          statusWhileLive();
        },
        onDown: () => {
          sync.setRoomLive(false);
          onStatus.current(sync.currentStatus);
        },
        onFallback: () => {
          sync.setRoomLive(false);
          onStatus.current(sync.currentStatus);
          if (retryTimer) clearTimeout(retryTimer);
          retryTimer = setTimeout(() => {
            retryTimer = null;
            room?.start();
          }, ROOM_RETRY_MS);
        },
        onEnd: (reason) => {
          sync.setRoomLive(false);
          if (reason === "forbidden") onReadOnly.current("forbidden");
          else if (reason === "schema") onReadOnly.current("schema");
          // "refused": the HTTP loop meets the same refusal and says why.
          onStatus.current(sync.currentStatus);
        },
      });
      room.start();
    }

    const onVisibility = () => {
      const visible = document.visibilityState === "visible";
      sync.setVisible(visible);
      if (!visible) void sync.flush();
    };
    const onPageHide = () => void sync.flush({ keepalive: true });
    const onOnline = () => {
      sync.retryNow();
      // Back online: try the room now rather than waiting out its minute.
      if (room && room.state === "fallback") room.start();
    };
    sync.setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("online", onOnline);
      if (retryTimer) clearTimeout(retryTimer);
      room?.dispose();
      sync.setRoomLive(false);
      // Leaving the page: what is queued goes now; the request outlives us.
      // Offline it stays on the device, listed as unsent.
      void sync.flush({ keepalive: true });
      sync.dispose();
      syncStatus.removeDoc(pageId);
      if (current.current === sync) current.current = null;
    };
    // `pending` is read once, when the loop starts for this document.
  }, [client, target, qc, orgId, pageId, doc, enabled, local, userId, awareness]);

  // Pull what the server has now (after Enhance wrote to the page).
  const refresh = React.useCallback(() => current.current?.refresh() ?? Promise.resolve(), []);
  return React.useMemo(() => ({ refresh }), [refresh]);
}
