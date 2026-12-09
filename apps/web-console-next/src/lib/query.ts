"use client";

import { useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import type { ApiResult } from "./api";

export { qk } from "./query-keys";

/**
 * Client query cache.
 *
 * `useApiQuery` reads through react-query and hands back a small
 * `{ data, loading, error, reload }`: a shared cache keyed per resource+scope
 * (a visited screen paints instantly from cache), stale-while-revalidate, and
 * in-flight request dedupe.
 *
 * The queryFn unwraps the `ApiResult` envelope: on `ok` it returns the data, on
 * error it throws the `{ code, message }` body so react-query records it as an
 * error and it is re-surfaced in the same shape.
 */

export interface AsyncState<T> {
  data: T | null;
  loading: boolean;
  error: { code: string; message: string } | null;
  reload: () => void;
}

export function useApiQuery<T>(
  key: QueryKey,
  fn: () => Promise<ApiResult<T>>,
  opts?: { enabled?: boolean },
): AsyncState<T> {
  const qc = useQueryClient();
  const enabled = opts?.enabled ?? true;
  const q = useQuery<T, { code: string; message: string }>({
    queryKey: key,
    queryFn: async () => {
      const r = await fn();
      if (!r.ok) throw r.error;
      return r.data;
    },
    enabled,
  });

  return {
    data: (q.data ?? null) as T | null,
    // `isLoading` is true only on the first fetch with no cached data, so a
    // cached navigation paints immediately (no skeleton flash) while a
    // background revalidation runs.
    loading: q.isLoading,
    error: q.error ? { code: q.error.code ?? "error", message: q.error.message ?? "Request failed" } : null,
    reload: () => {
      void qc.invalidateQueries({ queryKey: key });
    },
  };
}
