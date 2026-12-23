"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/components/ui/toast";
import {
  InProcessLocks,
  MemoryOutboxStore,
  Outbox,
  idbOutboxStore,
  outboxDbName,
  outboxLockName,
  webLocks,
  withMemoryFallback,
  type OutboxEntry,
  type OutboxStore,
} from "@/lib/outbox";
import * as Y from "yjs";
import { bindLocalDoc, localDocName } from "@/lib/local-doc";
import { unsyncedListFor } from "@/lib/offline-runtime";
import { docHasText } from "@/lib/unsynced";
import { registerOutbox } from "@/lib/outbox-runtime";
import { reapplyPending, refusalMessage, settleApplied, undoRefused } from "@/lib/page-cache";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { syncStatus } from "@/lib/sync-status";

/** List refused page creates whose device copy holds text under Unsynced changes. */
async function keepRefusedCreates(userId: string, orgId: string, entries: readonly OutboxEntry[]): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  for (const { op } of entries) {
    if (op.kind !== "page.create") continue;
    const doc = new Y.Doc();
    const local = bindLocalDoc(localDocName(userId, orgId, op.id), doc);
    try {
      await local.whenSynced;
      if (docHasText(doc)) await unsyncedListFor(userId, orgId).add(op.id, op.title, "create_refused");
    } catch {
      /* nothing kept to list */
    } finally {
      await local.destroy();
      doc.destroy();
    }
  }
}

/** Without the Web Locks API: one lock per page (the Idempotency-Key covers two tabs). */
const fallbackLocks = new InProcessLocks();

/** Ops made before the person was known, kept until their database can take them. */
const earlyStores = new Map<string, MemoryOutboxStore>();

/**
 * Run the workspace's outbox (keeper-offline KN-3) while the frame is
 * mounted: send what earlier sessions and other tabs left, show every op
 * still waiting over whatever the server answers, settle each answer into the
 * cache, and on a refusal take the change back with one toast.
 */
export function useOutbox(orgId: string | undefined, userId: string | undefined): void {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();

  React.useEffect(() => {
    if (!orgId) return;
    const persistent = Boolean(userId) && typeof indexedDB !== "undefined";
    let store: OutboxStore;
    if (persistent) {
      store = withMemoryFallback(idbOutboxStore(outboxDbName(userId!, orgId)));
    } else {
      let early = earlyStores.get(orgId);
      if (!early) {
        early = new MemoryOutboxStore();
        earlyStores.set(orgId, early);
      }
      store = early;
    }
    const lockName = userId ? outboxLockName(userId, orgId) : `keeper:outbox:anonymous:${orgId}`;
    const outbox = new Outbox({
      orgId,
      store,
      client: client.pages,
      locks: webLocks(typeof navigator === "undefined" ? null : navigator.locks) ?? fallbackLocks,
      lockName,
      online: () => typeof navigator === "undefined" || navigator.onLine !== false,
      onApplied: (entry, result) => {
        settleApplied(qc, orgId, entry.op, result);
        // The answer holds none of the later ops (a create answered before
        // its rename): lay them over it again.
        reapplyPending(qc, orgId, outbox.waiting);
      },
      onRefused: (failed, _error, dropped) => {
        undoRefused(qc, orgId, [failed, ...dropped]);
        toast(refusalMessage(failed, dropped));
        // A page made here and refused keeps what was written in it, for
        // export: listed under Unsynced changes when it holds text (KN-4).
        if (userId) void keepRefusedCreates(userId, orgId, [failed, ...dropped]);
      },
      onState: (state) => syncStatus.setOutbox(state),
    });
    const unregister = registerOutbox(orgId, outbox);

    // Whenever the server's answer for a pages query lands (or a stored
    // cache is restored), lay the ops still waiting over it again.
    let queued = false;
    const relay = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (outbox.waiting.length > 0) reapplyPending(qc, orgId, outbox.waiting);
      });
    };
    const unsubscribe = qc.getQueryCache().subscribe((event) => {
      if (event.type !== "updated") return;
      const action = event.action as { type: string; manual?: boolean };
      const fromServer = (action.type === "success" && !action.manual) || action.type === "setState";
      if (!fromServer) return;
      const key = event.query.queryKey;
      if (key[0] === qk.pages(orgId)[0] && key[1] === orgId) relay();
    });

    let alive = true;
    void (async () => {
      // Ops made before the person was known move into their database.
      const early = earlyStores.get(orgId);
      if (persistent && early) {
        earlyStores.delete(orgId);
        try {
          for (const e of await early.list()) {
            await store.add({
              op: e.op,
              idempotencyKey: e.idempotencyKey,
              createdAt: e.createdAt,
              attempts: e.attempts,
              lastError: e.lastError,
              context: e.context,
            });
          }
        } catch {
          // IndexedDB refused them: load() below fails the same way.
        }
      }
      try {
        await outbox.load();
      } catch {
        return; // IndexedDB refused: nothing stored to resume.
      }
      if (!alive) return;
      reapplyPending(qc, orgId, outbox.waiting);
      void outbox.flush();
    })();

    const onOnline = () => {
      syncStatus.setOnline(true);
      outbox.retryNow();
    };
    window.addEventListener("online", onOnline);
    return () => {
      alive = false;
      window.removeEventListener("online", onOnline);
      unsubscribe();
      unregister();
      outbox.dispose();
      syncStatus.setOutbox({ pageIds: [], networkError: false });
    };
  }, [orgId, userId, client, qc, toast]);
}
