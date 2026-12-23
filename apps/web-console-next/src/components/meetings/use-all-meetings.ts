"use client";

import * as React from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PublicMeeting } from "@saas/contracts/meetings";
import { outboxFor, subscribeOutbox } from "@/lib/outbox-runtime";
import type { OutboxEntry } from "@/lib/outbox";
import { OFFLINE_CACHE_MAX_AGE_MS } from "@/lib/offline-cache";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { useCached } from "@/lib/use-cached";
import { landedSince, leaveMeetingList, type LandedMeeting } from "@/lib/meetings/all-meetings-cache";
import { waitingPages, withDevice, type MeetingPages, type MeetingsShow } from "@/lib/meetings/all-meetings";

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

/** The lists on screen, counted: the sidebar looks at one of them all the time (KG-33). */
const onScreen = new Map<string, number>();

const NONE: readonly OutboxEntry[] = [];

/** What still waits on this device for the workspace. */
export function useWaiting(orgId: string): readonly OutboxEntry[] {
  const subscribe = React.useCallback((fn: () => void) => subscribeOutbox(orgId, fn), [orgId]);
  return React.useSyncExternalStore(subscribe, () => outboxFor(orgId)?.waiting ?? NONE, () => NONE);
}

/**
 * KG-32: every meeting the member can open, or only their own, newest first,
 * with Load more, and with what waits on this device over it. Kept on the
 * device, so the ones last seen are there offline.
 */
export function useAllMeetings(orgId: string, show: MeetingsShow, userId: string | null, { screen = false }: { /** The list itself is on screen, with Load more: only the latest are kept once it is left. */ screen?: boolean } = {}) {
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
  const qc = useQueryClient();
  React.useEffect(() => {
    if (!screen) return;
    const key = qk.allMeetings(orgId, show);
    const id = key.join();
    onScreen.set(id, (onScreen.get(id) ?? 0) + 1);
    return () => {
      onScreen.set(id, (onScreen.get(id) ?? 1) - 1);
      void leaveMeetingList(qc, key, () => (onScreen.get(id) ?? 0) > 0);
    };
  }, [qc, orgId, show, screen]);
  // Written as meetings land (all-meetings-cache.ts), never asked for.
  const landed = useCached<LandedMeeting[]>(qk.landedMeetings(orgId));
  const meetings = React.useMemo(() => {
    const listed = (query.data?.pages ?? []).flatMap((p) => p.meetings);
    // A server from before `mine` answers with everyone's.
    const theirs = show === "mine" && userId ? listed.filter((m) => m.createdBy === userId || m.recordedBy === userId) : listed;
    // The list's own come last: a meeting in both is the server's.
    return withDevice([...landedSince(landed ?? [], query.dataUpdatedAt), ...theirs], waiting, userId);
  }, [query.data, query.dataUpdatedAt, landed, waiting, userId, show]);
  return { query, meetings };
}

/** Every meeting this device knows, from both lists: what search has without the network. */
export function useKnownMeetings(orgId: string, userId: string | null): () => PublicMeeting[] {
  const qc = useQueryClient();
  const waiting = useWaiting(orgId);
  return React.useCallback(() => {
    const lists = qc.getQueriesData<MeetingPages>({ queryKey: qk.allMeetings(orgId) });
    return withDevice(lists.flatMap(([, data]) => (data?.pages ?? []).flatMap((p) => p.meetings)), waiting, userId);
  }, [qc, orgId, waiting, userId]);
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
  const waiting = useWaiting(orgId);
  const results = React.useMemo(() => {
    const { trashed, titles } = waitingPages(waiting);
    return (query.data?.results ?? [])
      .filter((r) => !r.page.trashedAt && !trashed.has(r.page.id))
      .map((r) => (titles.has(r.page.id) ? { ...r, page: { ...r.page, title: titles.get(r.page.id)! } } : r));
  }, [query.data, waiting]);
  /** `current`: the answer is for what is typed now. */
  return { query, results, current: asked === typed };
}
