"use client";

import * as React from "react";
import type { UnsyncedEntry } from "@/lib/offline-store";
import { unsyncedListFor } from "@/lib/offline-runtime";
import { noUnsynced, type UnsyncedList } from "@/lib/unsynced";

const noopSubscribe = () => () => undefined;

/** The person's unsynced changes in a workspace (KN-4), kept current. */
export function useUnsynced(
  orgId: string | undefined,
  userId: string | undefined,
): { entries: readonly UnsyncedEntry[]; list: UnsyncedList | null } {
  const list = React.useMemo(
    () => (orgId && userId && typeof indexedDB !== "undefined" ? unsyncedListFor(userId, orgId) : null),
    [orgId, userId],
  );
  const entries = React.useSyncExternalStore(
    list?.subscribe ?? noopSubscribe,
    list?.getSnapshot ?? noUnsynced,
    noUnsynced,
  );
  return { entries, list };
}
