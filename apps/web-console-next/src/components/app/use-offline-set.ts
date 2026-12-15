"use client";

import * as React from "react";
import * as Y from "yjs";
import { useQueryClient } from "@tanstack/react-query";
import { bindLocalDoc, deleteLocalDoc, localDocName, openPageDoc } from "@/lib/local-doc";
import { heldPagesFor, offlineStoreFor } from "@/lib/offline-runtime";
import { browserSaveData, browserWhenIdle, OfflineSetRunner } from "@/lib/offline-set";
import { seedPageRecords } from "@/lib/page-cache";
import { useSession } from "@/lib/session";
import { syncStatus } from "@/lib/sync-status";
import { markUnsent, unsentRegistry } from "./use-device-sync";

/**
 * Keep the workspace's offline set on the device (keeper-offline KN-4,
 * lib/offline-set.ts) while the frame is mounted: after the app has settled,
 * and again every ten minutes and on `online`, fetch the documents of recent
 * and favourite pages one at a time when the browser is idle, and keep their
 * records for the sidebar, Home, quick find and the page screen offline.
 */
export function useOfflineSet(orgId: string | undefined, userId: string | undefined): void {
  const { client } = useSession();
  const qc = useQueryClient();

  React.useEffect(() => {
    if (!orgId || !userId || typeof indexedDB === "undefined") return;
    const registry = unsentRegistry(userId, orgId);
    const held = heldPagesFor(userId, orgId);
    const runner = new OfflineSetRunner({
      store: offlineStoreFor(userId, orgId),
      candidates: async () => {
        const [recents, favorites] = await Promise.all([
          client.pages.listRecents(orgId, { limit: 100 }),
          client.pages.listFavorites(orgId),
        ]);
        seedPageRecords(qc, orgId, [...recents.recents.map((r) => r.page), ...favorites.favorites.map((f) => f.page)]);
        return {
          recents: recents.recents
            .filter((r) => !r.page.trashedAt)
            .map((r) => ({ pageId: r.page.id, updatedAt: r.page.updatedAt, visitedAt: Date.parse(r.visitedAt) })),
          favorites: favorites.favorites
            .filter((f) => !f.page.trashedAt)
            .map((f) => ({ pageId: f.page.id, updatedAt: f.page.updatedAt })),
        };
      },
      fetchDoc: async (pageId) => {
        const doc = new Y.Doc();
        const local = bindLocalDoc(localDocName(userId, orgId, pageId), doc);
        try {
          const opened = await openPageDoc({ doc, local, load: () => client.pages.getDoc(orgId, pageId) });
          // No server after all: a network error, so the pass pauses.
          if (opened.kind === "unavailable") throw new TypeError("offline");
          // The device held edits the server lacks: the frame sends them.
          if (opened.pending) markUnsent(registry, pageId, true);
          return { bytes: Y.encodeStateAsUpdate(doc).byteLength };
        } finally {
          await local.destroy();
          doc.destroy();
        }
      },
      deleteDoc: (pageId) => deleteLocalDoc(localDocName(userId, orgId, pageId)),
      unsent: () => new Set(registry.list()),
      open: () => syncStatus.openDocs(),
      online: () => navigator.onLine !== false,
      saveData: browserSaveData,
      whenIdle: () => browserWhenIdle(),
      now: () => Date.now(),
      onChange: () => void held.refresh(),
    });
    runner.start();
    const onOnline = () => runner.poke();
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("online", onOnline);
      runner.dispose();
    };
  }, [client, qc, orgId, userId]);
}

/**
 * Offline, whether a page can be opened from this device: null while online
 * (everything can), else a test for one page id.
 */
export function useHeldOffline(orgId: string, userId: string | undefined): ((pageId: string) => boolean) | null {
  const online = React.useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine !== false,
    () => true,
  );
  const held = userId ? heldPagesFor(userId, orgId) : null;
  const ids = React.useSyncExternalStore(
    held?.subscribe ?? noopSubscribe,
    held?.getSnapshot ?? emptySet,
    emptySet,
  );
  return React.useMemo(() => (online ? null : (pageId: string) => ids.has(pageId)), [online, ids]);
}

const EMPTY = new Set<string>();
const emptySet = () => EMPTY;
const noopSubscribe = () => () => undefined;

function subscribeOnline(cb: () => void): () => void {
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
}
