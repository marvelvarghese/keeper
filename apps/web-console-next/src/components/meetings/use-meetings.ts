"use client";

import * as React from "react";
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData, type QueryKey } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import type { GetTranscriptResponse, PublicMeeting, PublicMeetingTemplate } from "@saas/contracts/meetings";
import { useToast } from "@/components/ui/toast";
import { orderTemplates } from "@/lib/meetings/templates";
import { qk } from "@/lib/query-keys";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";

/**
 * Meetings on the client (KG-5): the meeting a page holds, the transcript,
 * and New meeting. A meeting page is an ordinary page; the app knows it for a
 * meeting by asking `GET …/meetings?pageId=`.
 */

interface ErrorLike {
  code?: string;
  message?: string;
}

/** The meeting the page holds, or null for an ordinary page. */
export function useMeetingByPage(orgId: string, pageId: string) {
  const { client } = useSession();
  return useQuery<PublicMeeting | null, ErrorLike>({
    queryKey: qk.meetingByPage(orgId, pageId),
    queryFn: () => client.meetings.getByPage(orgId, pageId),
  });
}

/** Put a meeting the server just answered with into the cache. */
export function useSetMeeting(orgId: string) {
  const qc = useQueryClient();
  return React.useCallback(
    (meeting: PublicMeeting) => qc.setQueryData(qk.meetingByPage(orgId, meeting.pageId), meeting),
    [qc, orgId],
  );
}

/** The workspace's meeting templates (KG-8): the built-ins first, then its own. */
export function useMeetingTemplates(orgId: string) {
  const { client } = useSession();
  return useQuery<PublicMeetingTemplate[], ErrorLike>({
    queryKey: qk.meetingTemplates(orgId),
    queryFn: async () => orderTemplates((await client.meetings.templates.list(orgId)).templates),
    staleTime: 60_000,
  });
}

const TRANSCRIPT_PAGE = 500;

/**
 * The transcript, in order, paged by 500. `pollMs` asks again on that
 * interval (KG-7: while a meeting records elsewhere and no live socket is up).
 */
export function useTranscript(orgId: string, meetingId: string, enabled: boolean, pollMs: number | false = false) {
  const { client } = useSession();
  const q = useInfiniteQuery<
    GetTranscriptResponse,
    ErrorLike,
    InfiniteData<GetTranscriptResponse, string | undefined>,
    QueryKey,
    string | undefined
  >({
    queryKey: qk.transcript(orgId, meetingId),
    queryFn: ({ pageParam }) => {
      const query: { limit: number; cursor?: string } = { limit: TRANSCRIPT_PAGE };
      if (pageParam) query.cursor = pageParam;
      return client.meetings.getTranscript(orgId, meetingId, query);
    },
    initialPageParam: undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
    refetchInterval: pollMs,
  });
  const segments = React.useMemo(() => (q.data?.pages ?? []).flatMap((p) => p.segments), [q.data]);
  return {
    segments,
    loading: q.isLoading,
    error: q.error,
    hasMore: q.hasNextPage,
    loadingMore: q.isFetchingNextPage,
    loadMore: () => void q.fetchNextPage(),
    reload: () => void q.refetch(),
  };
}

/** New meeting: makes the meeting and its page, then opens it. */
export function useCreateMeeting(orgId: string, workspaceSlug: string) {
  const { client } = useSession();
  const qc = useQueryClient();
  const router = useRouter();
  const { toast } = useToast();
  const busy = React.useRef(false);

  return React.useCallback(async (): Promise<PublicMeeting | null> => {
    if (busy.current) return null;
    busy.current = true;
    try {
      const { meeting } = await client.meetings.create(orgId, {}, { idempotencyKey: newKey() });
      qc.setQueryData(qk.meetingByPage(orgId, meeting.pageId), meeting);
      // The new page is at the top level: the sidebar's tree and Home show it.
      void qc.invalidateQueries({ queryKey: qk.pageChildren(orgId, null) });
      void qc.invalidateQueries({ queryKey: qk.meetings(orgId), refetchType: "none" });
      router.push(pagePath(workspaceSlug, meeting.pageId));
      return meeting;
    } catch (err) {
      const code = (err as ErrorLike | null)?.code;
      toast(code === "rate_limited" ? "Too many changes at once. Try again in a moment." : "Couldn't create a meeting");
      return null;
    } finally {
      busy.current = false;
    }
  }, [client, orgId, qc, router, toast, workspaceSlug]);
}

function newKey(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return `meeting-${c.randomUUID()}`;
  return `meeting-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
