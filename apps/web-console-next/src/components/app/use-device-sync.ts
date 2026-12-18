"use client";

import * as React from "react";
import * as Y from "yjs";
import { appConfig } from "@/lib/app-config";
import { bindLocalDoc, flushLocalDoc, isUnreachable, localDocName, UnsentRegistry } from "@/lib/local-doc";
import { useQueryClient } from "@tanstack/react-query";
import { writeOfflineAccount } from "@/lib/offline-cache";
import { unsyncedListFor } from "@/lib/offline-runtime";
import { findCached } from "@/lib/page-cache";
import { refusalReason } from "@/lib/unsynced";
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
 * Send one page's device copy now (KP-10: a note saved as a new page, which
 * no editor has open): after its create has landed, what the server lacks.
 * The page is listed as unsent first, so anything that stops this (offline,
 * the tab closed) leaves it to `useSendUnsentDocs`. Resolves true once sent.
 */
export async function sendUnsentPage(
  client: Pick<ReturnType<typeof useSession>["client"], "pages">,
  userId: string,
  orgId: string,
  pageId: string,
): Promise<boolean> {
  if (typeof indexedDB === "undefined") return false;
  const registry = unsentRegistry(userId, orgId);
  markUnsent(registry, pageId, true);
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  const doc = new Y.Doc();
  const local = bindLocalDoc(localDocName(userId, orgId, pageId), doc);
  try {
    await awaitPageCreated(orgId, pageId, { failOffline: true });
    await flushLocalDoc({
      doc,
      local,
      save: (update, stateVector) =>
        client.pages.saveDoc(orgId, pageId, { update, stateVector, schemaVersion: APP_SCHEMA_VERSION }),
    });
    markUnsent(registry, pageId, false);
    return true;
  } catch {
    return false;
  } finally {
    await local.destroy();
    doc.destroy();
  }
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
 * copy stays on the device, listed under Unsynced changes (KN-4). A 401
 * decides nothing: the page stays listed until the person is signed in.
 */
export function useSendUnsentDocs(orgId: string | undefined, userId: string | undefined): void {
  const { client } = useSession();
  const qc = useQueryClient();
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
            // Signed out meanwhile: nothing is decided until the person is back.
            if ((err as { code?: unknown } | null)?.code === "unauthenticated") break;
            markUnsent(registry, pageId, false);
            // Refused for good: kept on the device, listed under Unsynced changes (KN-4).
            const reason = refusalReason(err);
            if (reason) await unsyncedListFor(userId, orgId).add(pageId, findCached(qc, orgId, pageId)?.title ?? "", reason);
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
  }, [client, qc, orgId, userId]);
}
