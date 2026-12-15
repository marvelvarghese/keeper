"use client";

import * as React from "react";
import * as Y from "yjs";
import { appConfig } from "@/lib/app-config";
import { bindLocalDoc, flushLocalDoc, isUnreachable, localDocName, UnsentRegistry } from "@/lib/local-doc";
import { writeOfflineAccount } from "@/lib/offline-cache";
import { awaitPageCreated } from "@/lib/outbox-runtime";
import { APP_SCHEMA_VERSION } from "@/lib/schema-version";
import { useSession } from "@/lib/session";
import { syncStatus } from "@/lib/sync-status";

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** The registry of one person's pages with unsent changes in one workspace. */
export function unsentRegistry(userId: string, orgId: string): UnsentRegistry {
  return new UnsentRegistry(storage(), UnsentRegistry.keyFor(appConfig().storagePrefix, userId, orgId));
}

/** Mark a page as holding unsent changes on this device, or not, and tell the indicator. */
export function markUnsent(registry: UnsentRegistry, pageId: string, unsent: boolean): void {
  if (unsent) registry.add(pageId);
  else registry.remove(pageId);
  syncStatus.setUnsent(registry.list());
}

/**
 * Remember which person the stored token belongs to, so a reload restores
 * their cached records (lib/offline-cache.ts) and nobody else's.
 */
export function useRememberOfflineAccount(userId: string | undefined): void {
  const { token } = useSession();
  React.useEffect(() => {
    if (token && userId) writeOfflineAccount(storage(), appConfig().storagePrefix, token, userId);
  }, [token, userId]);
}

/**
 * Send the pages left with unsent changes on this device (a page edited
 * offline and then closed), now and whenever the browser is online again.
 * A page open in an editor is left to its own doc-sync. A refusal (gone, not
 * the person's, written by a newer app) takes the page off the list; its
 * copy stays on the device until sign-out (KN-4 lists such changes).
 */
export function useSendUnsentDocs(orgId: string | undefined, userId: string | undefined): void {
  const { client } = useSession();
  React.useEffect(() => {
    if (!orgId || !userId || typeof indexedDB === "undefined") return;
    const registry = unsentRegistry(userId, orgId);
    syncStatus.setUnsent(registry.list());
    let alive = true;
    let running = false;
    const run = async () => {
      if (running || !navigator.onLine) return;
      running = true;
      try {
        for (const pageId of registry.list()) {
          if (!alive) break;
          if (syncStatus.hasDoc(pageId)) continue;
          const doc = new Y.Doc();
          const local = bindLocalDoc(localDocName(userId, orgId, pageId), doc);
          try {
            await flushLocalDoc({
              doc,
              local,
              // A page made on this device is sent once its create has landed (KN-3).
              save: async (update, stateVector) => {
                await awaitPageCreated(orgId, pageId);
                return client.pages.saveDoc(orgId, pageId, { update, stateVector, schemaVersion: APP_SCHEMA_VERSION });
              },
            });
            markUnsent(registry, pageId, false);
          } catch (err) {
            if (isUnreachable(err)) break; // again on the next `online`
            markUnsent(registry, pageId, false);
          } finally {
            await local.destroy();
            doc.destroy();
          }
        }
      } finally {
        running = false;
      }
    };
    void run();
    const onOnline = () => void run();
    window.addEventListener("online", onOnline);
    return () => {
      alive = false;
      window.removeEventListener("online", onOnline);
      syncStatus.setUnsent([]);
    };
  }, [client, orgId, userId]);
}
