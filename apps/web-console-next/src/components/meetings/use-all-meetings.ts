"use client";

import * as React from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { outboxFor, subscribeOutbox } from "@/lib/outbox-runtime";
import type { OutboxEntry } from "@/lib/outbox";
import { OFFLINE_CACHE_MAX_AGE_MS } from "@/lib/offline-cache";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { withDevice, type MeetingsShow } from "@/lib/meetings/all-meetings";

function subscribeOnline(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/** Whether the browser says it has a network. */
export function useIsOnline(): boolean {
  return React.useSyncExternalStore(subscribeOnline, () => navigator.onLine !== false, () => true);
}

const NONE: readonly OutboxEntry[] = [];

/** What still waits on this device for the workspace. */
function useWaiting(orgId: string): readonly OutboxEntry[] {
  const subscribe = React.useCallback((fn: () => void) => subscribeOutbox(orgId, fn), [orgId]);
  return React.useSyncExternalStore(subscribe, () => outboxFor(orgId)?.waiting ?? NONE, () => NONE);
}

/**
 * KG-32: every meeting the member can open, or only their own, newest first,
 * with Load more, and with what waits on this device over it. Kept on the
 * device, so the ones last seen are there offline.
 */
export function useAllMeetings(orgId: string, show: MeetingsShow, userId: string | null) {
  const { client } = useSession();
  const waiting = useWaiting(orgId);
  const query = useInfiniteQuery({
    queryKey: qk.allMeetings(orgId, show),
    queryFn: ({ pageParam }) => client.meetings.list(orgId, { mine: show === "mine", ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    // Asked again on every visit: a page may have been renamed, moved or closed since.
    staleTime: 0,
    gcTime: OFFLINE_CACHE_MAX_AGE_MS,
    refetchOnWindowFocus: true,
  });
  const meetings = React.useMemo(
    () => withDevice((query.data?.pages ?? []).flatMap((p) => p.meetings), waiting, userId),
    [query.data, waiting, userId],
  );
  return { query, meetings };
}

/** KG-32: meetings by their title and notes, asked once the typing pauses. */
export function useMeetingSearch(orgId: string, typed: string) {
  const { client } = useSession();
  const [asked, setAsked] = React.useState(typed);
  React.useEffect(() => {
    const t = window.setTimeout(() => setAsked(typed), typed ? 200 : 0);
    return () => window.clearTimeout(t);
  }, [typed]);
  const query = useQuery({
    queryKey: qk.meetingSearch(orgId, asked),
    queryFn: () => client.pages.searchMeetings(orgId, asked),
    enabled: asked.length > 0 && typed.length > 0,
    staleTime: 10_000,
    retry: false,
  });
  /** The answer is for what is typed now. */
  return { query, current: asked === typed };
}
