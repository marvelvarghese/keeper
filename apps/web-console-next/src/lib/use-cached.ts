"use client";

import * as React from "react";
import { hashKey, useQueryClient } from "@tanstack/react-query";

/**
 * What the cache holds for a query that somebody else asks (KG-33). Not
 * `useQuery` with `enabled: false`: a query has one `queryFn`, the last
 * observer's, so an observer that only looks would answer the next refetch of
 * the screen that really asks.
 */
export function useCached<T>(queryKey: readonly unknown[]): T | undefined {
  const qc = useQueryClient();
  const hash = hashKey(queryKey);
  const subscribe = React.useCallback((fn: () => void) => qc.getQueryCache().subscribe((event) => (event.query.queryHash === hash ? fn() : undefined)), [qc, hash]);
  const read = () => qc.getQueryCache().get(hash)?.state.data as T | undefined;
  return React.useSyncExternalStore(subscribe, read, read);
}
